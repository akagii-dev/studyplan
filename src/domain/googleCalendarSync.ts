import type {
  CalendarEventDateTime,
  CalendarEventMutation,
  CalendarRemoteSnapshot,
  CalendarSyncEventEntry,
  CalendarSyncState,
  RemoteCalendarEvent,
} from '../desktopGoogleCalendar';
import { materialUnit } from './calendarQuantity';
import { removeFinishedExams } from './finishedExams';
import { addDays, AppState, clock, remaining } from './model';
import { stalePlan } from './planAudit';
import { displayPlanSessions } from './planDisplay';
import { PlanningContext } from './planner/context';
import { currentPlanReconciliation, reconcilePlanning } from './progressAdjustment';
import { todayStudyRows } from './todayProgress';

export const DEFAULT_SYNC_DAYS = 3;
export const ALLOWED_SYNC_DAYS = [3, 7, 14, 30] as const;
export const SYNC_SCHEMA_VERSION = 2;
export const CALENDAR_SYNC_SCHEMA_VERSION = 1;
export const STUDYPLAN_MARKER_RE = /\[studyplan:v[12] key=([^\s\]]+)\]/;

export interface ParsedTaskKey {
  version: 1 | 2;
  date: string;
  materialId: string;
  round: number;
  ordinal: number | null;
}

export function parseTaskKey(key: string): ParsedTaskKey | null {
  const parts = key.split('|');
  if (parts.length !== 3 && parts.length !== 4) return null;
  const [date, materialId, roundStr, slotStr] = parts;
  if (!date || !materialId) return null;
  const round = Number(roundStr);
  if (!Number.isInteger(round) || round < 0) return null;
  if (parts.length === 3) {
    return { version: 1, date, materialId, round, ordinal: null };
  }
  const slotMatch = slotStr?.match(/^s([1-9]\d*)$/);
  if (!slotMatch) return null;
  return {
    version: 2,
    date,
    materialId,
    round,
    ordinal: Number(slotMatch[1]),
  };
}

export function parseStudyPlanMarker(notes?: string | null): string | null {
  if (typeof notes !== 'string') return null;
  const match = notes.match(STUDYPLAN_MARKER_RE);
  return match ? match[1] : null;
}

export interface DesiredCalendarEvent {
  key: string;
  date: string;
  materialId: string;
  round: number;
  ordinal: number;
  daySessionCount: number;
  dayTotalPlanned: number;
  startMinutes: number | null;
  endMinutes: number | null;
  materialName: string;
  examName: string;
  unit: string;
  multiRound: boolean;
  planned: number;
  recorded: number;
  complete: boolean;
  left: number;
  totalMinutes: number;
  slotsText: string;
  summary: string;
  description: string;
  start: CalendarEventDateTime;
  end: CalendarEventDateTime;
}

export interface DaySyncSummary {
  date: string;
  taskCount: number;
  scheduledMinutes: number;
  allocatableMinutes: number | null;
  marginMinutes: number | null;
  totalsByUnit: { unit: string; planned: number; recorded: number }[];
}

export interface BeyondWindowItem {
  materialId: string;
  round: number;
  materialName: string;
  examName: string;
  unit: string;
  multiRound: boolean;
  count: number;
  minutes: number;
  sessionCount: number;
  firstDate: string;
  lastDate: string;
}

export interface BeyondWindowSummary {
  fromDate: string;
  totalSessions: number;
  totalMinutes: number;
  totalsByUnit: { unit: string; count: number }[];
  items: BeyondWindowItem[];
  shortfalls: {
    materialId: string;
    round: number;
    materialName: string;
    unit: string;
    multiRound: boolean;
    count: number;
    minutes: number;
  }[];
}

export interface ExtractDesiredCalendarEventsResult {
  events: DesiredCalendarEvent[];
  daySummaries: DaySyncSummary[];
  beyond: BeyondWindowSummary;
  warnings: string[];
  effectiveState: AppState;
}

export interface OutboundCalendarSyncPlan {
  desiredEvents: DesiredCalendarEvent[];
  mutations: CalendarEventMutation[];
  createdKeys: string[];
  updatedKeys: string[];
  deletedKeys: string[];
  unchangedCount: number;
  warnings: string[];
  nextSyncState: CalendarSyncState;
}

function pad2(n: number): string {
  return String(Math.floor(n)).padStart(2, '0');
}

/** Format `date` (`YYYY-MM-DD`) and minute-of-day into RFC 3339 with explicit offset. */
export function formatLocalDateTimeRfc3339(
  date: string,
  totalMinutes: number,
  utcOffsetMinutes?: number,
): string {
  const rounded = Math.round(totalMinutes);
  const dayOffset = Math.floor(rounded / 1440);
  const minuteOfDay = ((rounded % 1440) + 1440) % 1440;
  const targetDate = dayOffset === 0 ? date : addDays(date, dayOffset);
  const hours = Math.floor(minuteOfDay / 60);
  const mins = minuteOfDay % 60;

  let offset = utcOffsetMinutes;
  if (typeof offset !== 'number' || !Number.isFinite(offset)) {
    const [y, m, d] = targetDate.split('-').map(Number);
    offset = -new Date(y, m - 1, d, hours, mins, 0).getTimezoneOffset();
  }
  const roundedOffset = Math.round(offset);
  const sign = roundedOffset >= 0 ? '+' : '-';
  const absOffset = Math.abs(roundedOffset);
  const offsetHours = Math.floor(absOffset / 60);
  const offsetMins = absOffset % 60;

  return `${targetDate}T${pad2(hours)}:${pad2(mins)}:00${sign}${pad2(offsetHours)}:${pad2(offsetMins)}`;
}

function buildEffectiveView(state: AppState, context: PlanningContext) {
  const afterFinish = removeFinishedExams(state, context.date);
  const effectiveState = reconcilePlanning(afterFinish, context);
  const warnings: string[] = [];
  const recon = currentPlanReconciliation(effectiveState);
  if (recon?.status === 'blocked') {
    warnings.push(
      `計画の自動更新が保留されています: ${recon.detail ?? recon.reason ?? ''}`.trim(),
    );
  }
  if (effectiveState.proposal) {
    warnings.push(
      '確認待ちの計画案があります。StudyPlan 本体の計画は承認されるまで変更されません。',
    );
  }
  if (effectiveState.plan && stalePlan(effectiveState.plan, effectiveState.settings)) {
    warnings.push('計画と設定が一致していません。StudyPlan 本体で再計画・承認を行ってください。');
  }
  return { effectiveState, warnings };
}

interface SessionCredit {
  recorded: number;
  complete: boolean;
  left: number;
}

function assignSessionCredits(
  state: AppState,
  todayDate: string,
  date: string,
  materialId: string,
  round: number,
  stubs: readonly { key: string; planned: number }[],
  todayRow?: ReturnType<typeof todayStudyRows>[number],
): Map<string, SessionCredit> {
  const activeRecords = state.records.filter(
    (r) => !r.cancelled && r.date === date && r.materialId === materialId && r.round === round,
  );
  const recordSum = activeRecords.reduce((sum, r) => sum + r.count, 0);
  const canonicalDayRecorded =
    date === todayDate && todayRow ? (todayRow.progress.recorded ?? 0) : recordSum;

  let budget = canonicalDayRecorded;
  const roundRemaining = remaining(state, materialId, round);
  const rowCompleted = date === todayDate && !!todayRow?.progress.complete;
  const credits = new Map<string, SessionCredit>();

  for (const stub of stubs) {
    const recorded = Math.min(stub.planned, budget);
    budget -= recorded;
    const complete = recorded >= stub.planned || roundRemaining === 0 || rowCompleted;
    const left = complete ? 0 : Math.max(0, stub.planned - recorded);
    credits.set(stub.key, { recorded, complete, left });
  }

  return credits;
}

/** Extract the next `days` worth of timed study blocks plus a summary of day `days + 1` onward. */
export function extractDesiredCalendarEvents(
  state: AppState,
  context: PlanningContext,
  days = DEFAULT_SYNC_DAYS,
  timeZone = 'Asia/Tokyo',
  utcOffsetMinutes?: number,
): ExtractDesiredCalendarEventsResult {
  const windowDays = Math.max(1, Math.floor(days));
  const { effectiveState, warnings } = buildEffectiveView(state, context);
  const todayDate = context.date;
  const endDate = addDays(todayDate, windowDays - 1);
  const fromBeyondDate = addDays(todayDate, windowDays);

  const emptyBeyond: BeyondWindowSummary = {
    fromDate: fromBeyondDate,
    totalSessions: 0,
    totalMinutes: 0,
    totalsByUnit: [],
    items: [],
    shortfalls: [],
  };

  if (!effectiveState.plan) {
    return {
      events: [],
      daySummaries: [],
      beyond: emptyBeyond,
      warnings: [...warnings, '確定済みの学習計画がありません。'],
      effectiveState,
    };
  }

  const examById = new Map(effectiveState.settings.exams.map((e) => [e.id, e]));
  const matById = new Map(effectiveState.settings.materials.map((m) => [m.id, m]));
  const baselineSessions = effectiveState.plan.progressBaseline?.sessions;

  interface NormalizedSlot {
    date: string;
    materialId: string;
    round: number;
    start: number | null;
    end: number | null;
    id: string;
    planned: number;
  }

  const windowGroups = new Map<string, NormalizedSlot[]>();
  const beyondGroups = new Map<
    string,
    {
      materialId: string;
      round: number;
      count: number;
      minutes: number;
      sessionCount: number;
      firstDate: string;
      lastDate: string;
    }
  >();

  for (const s of displayPlanSessions(effectiveState, todayDate)) {
    if (s.kind !== 'study') continue;
    if (s.date < todayDate) continue;

    if (s.date <= endDate) {
      const baselineSlot = s.date === todayDate ? baselineSessions?.[s.id] : undefined;
      const planned = baselineSlot?.count ?? s.count;
      const end = baselineSlot?.end ?? s.end;
      if (planned <= 0) continue;

      const gk = `${s.date}|${s.materialId}|${s.round}`;
      const list = windowGroups.get(gk);
      const slot: NormalizedSlot = {
        date: s.date,
        materialId: s.materialId,
        round: s.round,
        start: s.start,
        end,
        id: s.id,
        planned,
      };
      if (list) list.push(slot);
      else windowGroups.set(gk, [slot]);
    } else {
      if (s.count <= 0) continue;
      const gk = `${s.materialId}|${s.round}`;
      const mins = Math.max(0, Math.round(s.end - s.start));
      const existing = beyondGroups.get(gk);
      if (existing) {
        existing.count += s.count;
        existing.minutes += mins;
        existing.sessionCount += 1;
        if (s.date < existing.firstDate) existing.firstDate = s.date;
        if (s.date > existing.lastDate) existing.lastDate = s.date;
      } else {
        beyondGroups.set(gk, {
          materialId: s.materialId,
          round: s.round,
          count: s.count,
          minutes: mins,
          sessionCount: 1,
          firstDate: s.date,
          lastDate: s.date,
        });
      }
    }
  }

  const todayRows = todayStudyRows(effectiveState, todayDate, false);
  const todayRowByWork = new Map<string, (typeof todayRows)[number]>();
  for (const row of todayRows) {
    const work = `${row.materialId}|${row.round}`;
    todayRowByWork.set(work, row);
    const rowPlanned = row.progress.target ?? row.planned ?? 0;
    if (rowPlanned <= 0) continue;
    const gk = `${todayDate}|${work}`;
    if (!windowGroups.has(gk)) {
      windowGroups.set(gk, [
        {
          date: todayDate,
          materialId: row.materialId,
          round: row.round,
          start: null,
          end: null,
          id: `fallback-${row.materialId}-${row.round}`,
          planned: rowPlanned,
        },
      ]);
    }
  }

  const events: DesiredCalendarEvent[] = [];
  for (const list of windowGroups.values()) {
    list.sort(
      (a, b) =>
        (a.start ?? Number.MAX_SAFE_INTEGER) - (b.start ?? Number.MAX_SAFE_INTEGER) ||
        a.id.localeCompare(b.id),
    );
    const { date, materialId, round } = list[0];
    const mat = matById.get(materialId);
    if (!mat) continue;
    const exam = examById.get(mat.examId);
    const examName = exam?.name ?? '試験';
    const unit = materialUnit(mat.unit);
    const multiRound = mat.rounds.length > 1;
    const daySessionCount = list.length;
    const dayTotalPlanned = list.reduce((sum, x) => sum + x.planned, 0);

    const stubs = list.map((x, idx) => ({
      key: `${date}|${materialId}|${round}|s${idx + 1}`,
      planned: x.planned,
      slot: x,
      ordinal: idx + 1,
    }));

    const credits = assignSessionCredits(
      effectiveState,
      todayDate,
      date,
      materialId,
      round,
      stubs,
      date === todayDate ? todayRowByWork.get(`${materialId}|${round}`) : undefined,
    );

    for (const { key, planned, slot, ordinal } of stubs) {
      const credit = credits.get(key) ?? { recorded: 0, complete: false, left: planned };
      const { recorded, complete, left } = credit;

      const hasTime = slot.start !== null && slot.end !== null;
      const startMinutes = slot.start;
      const endMinutes = hasTime ? Math.max(slot.start! + 1, slot.end!) : null;
      const slotsText = hasTime ? `${clock(slot.start!)}〜${clock(slot.end!)}` : '終日';
      const totalMinutes = hasTime
        ? Math.max(0, Math.round(slot.end! - slot.start!))
        : Math.round(planned * (mat.rounds[round]?.minutes ?? 0));

      const baseSummary = `${mat.name} ${planned}${unit}`;
      const summary = complete
        ? `✓ ${baseSummary}`
        : recorded > 0
          ? `${baseSummary}（済${recorded}/残${left}）`
          : baseSummary;
      const description = `[studyplan:v${SYNC_SCHEMA_VERSION} key=${key}]`;

      const start: CalendarEventDateTime = hasTime
        ? {
            dateTime: formatLocalDateTimeRfc3339(date, startMinutes!, utcOffsetMinutes),
            timeZone,
          }
        : { date };
      const end: CalendarEventDateTime = hasTime
        ? {
            dateTime: formatLocalDateTimeRfc3339(date, endMinutes!, utcOffsetMinutes),
            timeZone,
          }
        : { date: addDays(date, 1) };

      events.push({
        key,
        date,
        materialId,
        round,
        ordinal,
        daySessionCount,
        dayTotalPlanned,
        startMinutes,
        endMinutes,
        materialName: mat.name,
        examName,
        unit,
        multiRound,
        planned,
        recorded,
        complete,
        left,
        totalMinutes,
        slotsText,
        summary,
        description,
        start,
        end,
      });
    }
  }

  events.sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      (a.startMinutes ?? Number.MAX_SAFE_INTEGER) - (b.startMinutes ?? Number.MAX_SAFE_INTEGER) ||
      a.materialName.localeCompare(b.materialName, 'ja') ||
      a.round - b.round ||
      a.ordinal - b.ordinal,
  );

  const capByDate = new Map(effectiveState.plan.capacities.map((c) => [c.date, c]));
  const daySummaries: DaySyncSummary[] = [];
  for (let i = 0; i < windowDays; i++) {
    const d = addDays(todayDate, i);
    const dayEvents = events.filter((e) => e.date === d);
    const scheduledMinutes = dayEvents.reduce((sum, e) => sum + e.totalMinutes, 0);
    const cap = capByDate.get(d);
    const allocatableMinutes = cap ? Math.round(cap.allocatable) : null;
    const marginMinutes =
      allocatableMinutes !== null ? Math.max(0, allocatableMinutes - scheduledMinutes) : null;
    const unitTotals = new Map<string, { unit: string; planned: number; recorded: number }>();
    for (const ev of dayEvents) {
      const existing = unitTotals.get(ev.unit);
      if (existing) {
        existing.planned += ev.planned;
        existing.recorded += ev.recorded;
      } else {
        unitTotals.set(ev.unit, { unit: ev.unit, planned: ev.planned, recorded: ev.recorded });
      }
    }
    daySummaries.push({
      date: d,
      taskCount: dayEvents.length,
      scheduledMinutes,
      allocatableMinutes,
      marginMinutes,
      totalsByUnit: [...unitTotals.values()],
    });
  }

  const beyondItems: BeyondWindowItem[] = [];
  for (const entry of beyondGroups.values()) {
    const mat = matById.get(entry.materialId);
    if (!mat) continue;
    const exam = examById.get(mat.examId);
    beyondItems.push({
      materialId: entry.materialId,
      round: entry.round,
      materialName: mat.name,
      examName: exam?.name ?? '試験',
      unit: materialUnit(mat.unit),
      multiRound: mat.rounds.length > 1,
      count: entry.count,
      minutes: entry.minutes,
      sessionCount: entry.sessionCount,
      firstDate: entry.firstDate,
      lastDate: entry.lastDate,
    });
  }
  beyondItems.sort(
    (a, b) =>
      a.firstDate.localeCompare(b.firstDate) ||
      a.materialName.localeCompare(b.materialName, 'ja') ||
      a.round - b.round,
  );

  const beyondUnitTotals = new Map<string, { unit: string; count: number }>();
  let totalBeyondSessions = 0;
  let totalBeyondMinutes = 0;
  for (const item of beyondItems) {
    totalBeyondSessions += item.sessionCount;
    totalBeyondMinutes += item.minutes;
    const existing = beyondUnitTotals.get(item.unit);
    if (existing) existing.count += item.count;
    else beyondUnitTotals.set(item.unit, { unit: item.unit, count: item.count });
  }

  const shortfalls = effectiveState.plan.shortfalls
    .filter((sh) => sh.count > 0)
    .map((sh) => {
      const mat = matById.get(sh.materialId);
      return {
        materialId: sh.materialId,
        round: sh.round,
        materialName: mat?.name ?? sh.materialId,
        unit: materialUnit(mat?.unit),
        multiRound: (mat?.rounds.length ?? 1) > 1,
        count: sh.count,
        minutes: Math.round(sh.minutes),
      };
    });

  return {
    events,
    daySummaries,
    beyond: {
      fromDate: fromBeyondDate,
      totalSessions: totalBeyondSessions,
      totalMinutes: totalBeyondMinutes,
      totalsByUnit: [...beyondUnitTotals.values()],
      items: beyondItems,
      shortfalls,
    },
    warnings,
    effectiveState,
  };
}

/** Format duration in minutes into readable Japanese hours/minutes text. */
export function formatDurationJa(minutes: number): string {
  const rounded = Math.max(0, Math.round(minutes));
  if (rounded < 60) return `${rounded}分`;
  if (rounded >= 6000) {
    return `${Math.round(rounded / 60).toLocaleString('ja-JP')}時間`;
  }
  const hours = Math.floor(rounded / 60);
  const mins = rounded % 60;
  return mins > 0 ? `${hours}時間${mins}分` : `${hours}時間`;
}

/** Render a plain-text session list suitable for pasting into notes or calendars. */
export function formatPlainScheduleList(
  result: ExtractDesiredCalendarEventsResult,
  days: number,
): string {
  const windowDays = Math.max(1, Math.floor(days));
  const lines: string[] = [
    `■ 直近${windowDays}日間の学習セッション（${result.events.length}枠）`,
    '',
  ];

  for (const summary of result.daySummaries) {
    const dayEvents = result.events.filter((e) => e.date === summary.date);
    if (dayEvents.length === 0) {
      lines.push(`【${summary.date}】予定なし`);
      lines.push('');
      continue;
    }
    const marginPart =
      summary.marginMinutes !== null ? `（調整余白 ${summary.marginMinutes}分）` : '';
    lines.push(`【${summary.date}】${summary.taskCount}枠・${summary.scheduledMinutes}分${marginPart}`);
    for (const ev of dayEvents) {
      const check = ev.complete ? '[x]' : '[ ]';
      lines.push(`- ${check} ${ev.slotsText} ${ev.summary}（${ev.totalMinutes}分）`);
    }
    lines.push('');
  }

  lines.push(`【${windowDays + 1}日目以降（${result.beyond.fromDate}〜）の残量】`);
  if (result.beyond.totalSessions === 0 && result.beyond.shortfalls.length === 0) {
    lines.push('対象以降の残り予定はありません。');
  } else {
    const unitsPart = result.beyond.totalsByUnit
      .map((u) => `${u.count.toLocaleString('ja-JP')}${u.unit}`)
      .join('・');
    lines.push(
      `合計: ${unitsPart || '0'}・約${formatDurationJa(result.beyond.totalMinutes)}（${result.beyond.totalSessions.toLocaleString('ja-JP')}枠）`,
    );
    for (const item of result.beyond.items) {
      const roundText = item.multiRound ? ` ${item.round + 1}周目` : '';
      lines.push(
        `- ${item.materialName}${roundText}: ${item.count.toLocaleString('ja-JP')}${item.unit}（約${formatDurationJa(item.minutes)}）`,
      );
    }
    if (result.beyond.shortfalls.length > 0) {
      lines.push('未配置:');
      for (const sh of result.beyond.shortfalls) {
        const roundText = sh.multiRound ? ` ${sh.round + 1}周目` : '';
        lines.push(
          `- ${sh.materialName}${roundText}: ${sh.count.toLocaleString('ja-JP')}${sh.unit}（約${formatDurationJa(sh.minutes)}）`,
        );
      }
    }
  }

  return lines.join('\n').trimEnd();
}

function sameEventDateTime(
  remote?: CalendarEventDateTime | null,
  desired?: CalendarEventDateTime | null,
): boolean {
  if (!remote || !desired) return false;
  if (desired.dateTime) {
    if (!remote.dateTime || remote.date) return false;
    const rt = Date.parse(remote.dateTime);
    const dt = Date.parse(desired.dateTime);
    return Number.isFinite(rt) && Number.isFinite(dt) && rt === dt;
  }
  if (desired.date) {
    if (!remote.date || remote.dateTime) return false;
    return remote.date === desired.date;
  }
  return false;
}

/** Plan outbound one-way Google Calendar mutations without mutating `AppState`. */
export function planOutboundGoogleCalendar(
  state: AppState,
  snapshot: CalendarRemoteSnapshot,
  context: PlanningContext,
  days: number,
  calendarSummary: string,
  timeZone = 'Asia/Tokyo',
  utcOffsetMinutes?: number,
): OutboundCalendarSyncPlan {
  const { events: desiredEvents, warnings } = extractDesiredCalendarEvents(
    state,
    context,
    days,
    timeZone,
    utcOffsetMinutes,
  );

  const syncEvents = snapshot.syncState?.events ?? {};
  const idToKey = new Map<string, string>();
  for (const [k, entry] of Object.entries(syncEvents)) {
    if (entry?.eventId) idToKey.set(entry.eventId, k);
  }

  const remoteById = new Map<string, RemoteCalendarEvent>();
  const remoteByKey = new Map<string, RemoteCalendarEvent>();
  for (const ev of snapshot.events) {
    if (ev.status === 'cancelled') continue;
    remoteById.set(ev.id, ev);
    const key = ev.studyplanKey ?? parseStudyPlanMarker(ev.description) ?? idToKey.get(ev.id) ?? null;
    if (!key) continue;
    if (!remoteByKey.has(key)) remoteByKey.set(key, ev);
  }

  const desiredByKey = new Map(desiredEvents.map((e) => [e.key, e]));
  const mutations: CalendarEventMutation[] = [];
  const createdKeys: string[] = [];
  const updatedKeys: string[] = [];
  const deletedKeys: string[] = [];
  let unchangedCount = 0;

  const nextEventsState: Record<string, CalendarSyncEventEntry> = {};
  for (const [k, entry] of Object.entries(syncEvents)) {
    nextEventsState[k] = {
      eventId: entry.eventId,
      date: entry.date,
    };
  }

  for (const desired of desiredEvents) {
    const remote = remoteByKey.get(desired.key);
    if (!remote) {
      mutations.push({
        kind: 'insert',
        key: desired.key,
        summary: desired.summary,
        description: desired.description,
        start: desired.start,
        end: desired.end,
      });
      nextEventsState[desired.key] = {
        eventId: `pending-${desired.key}`,
        date: desired.date,
      };
      createdKeys.push(desired.key);
    } else {
      const changed =
        (remote.summary ?? '') !== desired.summary ||
        (remote.description ?? '') !== desired.description ||
        !sameEventDateTime(remote.start, desired.start) ||
        !sameEventDateTime(remote.end, desired.end) ||
        (remote.studyplanKey ?? '') !== desired.key;

      if (changed) {
        mutations.push({
          kind: 'patch',
          eventId: remote.id,
          key: desired.key,
          summary: desired.summary,
          description: desired.description,
          start: desired.start,
          end: desired.end,
        });
        updatedKeys.push(desired.key);
      } else {
        unchangedCount += 1;
      }

      nextEventsState[desired.key] = {
        eventId: remote.id,
        date: desired.date,
      };
    }
  }

  for (const [key, remote] of remoteByKey.entries()) {
    if (desiredByKey.has(key)) continue;
    const keyDate = parseTaskKey(key)?.date ?? key.split('|')[0] ?? '';
    if (keyDate >= context.date) {
      mutations.push({ kind: 'delete', eventId: remote.id });
      delete nextEventsState[key];
      deletedKeys.push(key);
    } else {
      nextEventsState[key] = {
        eventId: remote.id,
        date: keyDate,
      };
    }
  }

  const pruneBefore = addDays(context.date, -30);
  for (const [key, entry] of Object.entries(nextEventsState)) {
    const entryDate = entry.date || parseTaskKey(key)?.date || key.split('|')[0] || '';
    if (
      entryDate &&
      entryDate < pruneBefore &&
      !remoteById.has(entry.eventId) &&
      !desiredByKey.has(key)
    ) {
      delete nextEventsState[key];
    }
  }

  const nextSyncState: CalendarSyncState = {
    schemaVersion: CALENDAR_SYNC_SCHEMA_VERSION,
    calendarId: snapshot.calendarId ?? snapshot.syncState.calendarId ?? null,
    calendarSummary: snapshot.calendarSummary ?? calendarSummary,
    lastSyncedAt: context.timestamp,
    days,
    syncOnClose: Boolean(snapshot.syncState.syncOnClose),
    events: nextEventsState,
  };

  return {
    desiredEvents,
    mutations,
    createdKeys,
    updatedKeys,
    deletedKeys,
    unchangedCount,
    warnings,
    nextSyncState,
  };
}
