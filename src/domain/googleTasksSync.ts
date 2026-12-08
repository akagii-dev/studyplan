import type {
  RemoteSnapshot,
  RemoteTask,
  SyncState,
  SyncTaskEntry,
  TaskMutation,
} from '../desktopGoogleTasks';
import { calendarQuantity, materialUnit } from './calendarQuantity';
import { removeFinishedExams } from './finishedExams';
import { addDays, AppState, clock, Progress, remaining } from './model';
import { stalePlan } from './planAudit';
import { displayPlanSessions } from './planDisplay';
import { PlanningContext } from './planner/context';
import {
  correctAndAdjust,
  currentPlanReconciliation,
  currentProgressAdjustment,
  reconcilePlanning,
  recordAndAdjust,
} from './progressAdjustment';
import { settleRewards } from './rewards';
import { todayStudyRows } from './todayProgress';

export const DEFAULT_SYNC_DAYS = 3;
export const ALLOWED_SYNC_DAYS = [3, 7, 14, 30] as const;
export const SYNC_SCHEMA_VERSION = 2;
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

export interface DesiredGoogleTask {
  key: string;
  date: string;
  materialId: string;
  round: number;
  ordinal: number;
  daySessionCount: number;
  dayTotalPlanned: number;
  start: number | null;
  end: number | null;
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
  title: string;
  due: string;
  status: 'needsAction' | 'completed';
  notes: string;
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

export interface ExtractDesiredTasksResult {
  tasks: DesiredGoogleTask[];
  daySummaries: DaySyncSummary[];
  beyond: BeyondWindowSummary;
  warnings: string[];
  effectiveState: AppState;
}

export interface InboundRecordChange {
  key: string;
  materialName: string;
  round: number;
  count: number;
  date: string;
  id: string;
}

export interface InboundSyncResult {
  nextState: AppState;
  mutated: boolean;
  recorded: InboundRecordChange[];
  cancelled: InboundRecordChange[];
  warnings: string[];
  remoteByKey: Map<string, RemoteTask>;
  remoteById: Map<string, RemoteTask>;
  nextTasksState: Record<string, SyncTaskEntry>;
}

export interface OutboundSyncPlan {
  desiredTasks: DesiredGoogleTask[];
  mutations: TaskMutation[];
  createdKeys: string[];
  updatedKeys: string[];
  deletedKeys: string[];
  unchangedCount: number;
  warnings: string[];
  nextSyncState: SyncState;
}

export function parseStudyPlanMarker(notes?: string | null): string | null {
  if (typeof notes !== 'string') return null;
  const match = notes.match(STUDYPLAN_MARKER_RE);
  return match ? match[1] : null;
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
  trackedTasks?: Record<string, SyncTaskEntry>,
  todayRow?: ReturnType<typeof todayStudyRows>[number],
): { credits: Map<string, SessionCredit>; unallocatedBudget: number } {
  const activeRecords = state.records.filter(
    (r) => !r.cancelled && r.date === date && r.materialId === materialId && r.round === round,
  );
  const activeById = new Map(activeRecords.map((r) => [r.id, r]));
  const recordSum = activeRecords.reduce((sum, r) => sum + r.count, 0);
  const canonicalDayRecorded =
    date === todayDate && todayRow ? (todayRow.progress.recorded ?? 0) : recordSum;

  let budget = canonicalDayRecorded;
  const claimedIds = new Set<string>();
  const cappedOwn = stubs.map((stub) => {
    const entry = trackedTasks?.[stub.key];
    let ownSum = 0;
    for (const id of entry?.syncedRecordIds ?? []) {
      if (claimedIds.has(id)) continue;
      const rec = activeById.get(id);
      if (rec) {
        claimedIds.add(id);
        ownSum += rec.count;
      }
    }
    const owned = Math.min(stub.planned, ownSum, budget);
    budget -= owned;
    return owned;
  });

  const roundRemaining = remaining(state, materialId, round);
  const rowCompleted = date === todayDate && !!todayRow?.progress.complete;
  const credits = new Map<string, SessionCredit>();

  for (let i = 0; i < stubs.length; i++) {
    const stub = stubs[i];
    const own = cappedOwn[i];
    const extra = Math.min(Math.max(0, stub.planned - own), budget);
    budget -= extra;
    const recorded = own + extra;
    const complete = recorded >= stub.planned || roundRemaining === 0 || rowCompleted;
    const left = complete ? 0 : Math.max(0, stub.planned - recorded);
    credits.set(stub.key, { recorded, complete, left });
  }

  return { credits, unallocatedBudget: budget };
}

/** Extract the next `days` worth of study sessions plus a summary of day `days + 1` onward. */
export function extractDesiredTasks(
  state: AppState,
  context: PlanningContext,
  days = DEFAULT_SYNC_DAYS,
  trackedTasks?: Record<string, SyncTaskEntry>,
): ExtractDesiredTasksResult {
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
      tasks: [],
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

  const tasks: DesiredGoogleTask[] = [];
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
    const roundText = multiRound ? ` ${round + 1}周目` : '';
    const daySessionCount = list.length;
    const dayTotalPlanned = list.reduce((sum, x) => sum + x.planned, 0);

    const stubs = list.map((x, idx) => ({
      key: `${date}|${materialId}|${round}|s${idx + 1}`,
      planned: x.planned,
      slot: x,
      ordinal: idx + 1,
    }));

    const { credits } = assignSessionCredits(
      effectiveState,
      todayDate,
      date,
      materialId,
      round,
      stubs,
      trackedTasks,
      date === todayDate ? todayRowByWork.get(`${materialId}|${round}`) : undefined,
    );

    for (const { key, planned, slot, ordinal } of stubs) {
      const credit = credits.get(key) ?? { recorded: 0, complete: false, left: planned };
      const { recorded, complete, left } = credit;

      const timeRangeTitle =
        slot.start !== null && slot.end !== null ? `${clock(slot.start)}-${clock(slot.end)}` : '';
      const timeRangeNotes =
        slot.start !== null && slot.end !== null ? `${clock(slot.start)}〜${clock(slot.end)}` : '';
      const totalMinutes =
        slot.start !== null && slot.end !== null
          ? Math.max(0, Math.round(slot.end - slot.start))
          : Math.round(planned * (mat.rounds[round]?.minutes ?? 0));

      const contentSummary = `${mat.name}${roundText} ${planned}${unit}`;
      const baseTitle = timeRangeTitle ? `${timeRangeTitle} ${contentSummary}` : contentSummary;
      const title =
        !complete && recorded > 0 ? `${baseTitle}（済${recorded}/残${left}）` : baseTitle;

      let slotLine = '';
      if (timeRangeNotes && daySessionCount > 1) {
        slotLine = `枠: ${timeRangeNotes}（本日 ${ordinal}/${daySessionCount}枠・当日計 ${dayTotalPlanned}${unit}）`;
      } else if (timeRangeNotes) {
        slotLine = `枠: ${timeRangeNotes}`;
      } else if (daySessionCount > 1) {
        slotLine = `枠: 本日 ${ordinal}/${daySessionCount}枠（当日計 ${dayTotalPlanned}${unit}）`;
      }

      const statusText = complete ? '完了' : `残 ${left}${unit}`;
      const notes = [
        `内容: ${contentSummary}（目安 ${totalMinutes}分）`,
        ...(slotLine ? [slotLine] : []),
        `試験: ${examName}`,
        `進捗: 済 ${recorded}${unit} / 予定 ${planned}${unit}（${statusText}）`,
        '',
        `[studyplan:v${SYNC_SCHEMA_VERSION} key=${key}]`,
      ].join('\n');

      tasks.push({
        key,
        date,
        materialId,
        round,
        ordinal,
        daySessionCount,
        dayTotalPlanned,
        start: slot.start,
        end: slot.end,
        materialName: mat.name,
        examName,
        unit,
        multiRound,
        planned,
        recorded,
        complete,
        left,
        totalMinutes,
        slotsText: timeRangeNotes,
        title,
        due: `${date}T00:00:00.000Z`,
        status: complete ? 'completed' : 'needsAction',
        notes,
      });
    }
  }

  tasks.sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      (a.start ?? Number.MAX_SAFE_INTEGER) - (b.start ?? Number.MAX_SAFE_INTEGER) ||
      a.materialName.localeCompare(b.materialName, 'ja') ||
      a.round - b.round ||
      a.ordinal - b.ordinal,
  );

  const capByDate = new Map(effectiveState.plan.capacities.map((c) => [c.date, c]));
  const daySummaries: DaySyncSummary[] = [];
  for (let i = 0; i < windowDays; i++) {
    const d = addDays(todayDate, i);
    const dayTasks = tasks.filter((t) => t.date === d);
    const scheduledMinutes = dayTasks.reduce((sum, t) => sum + t.totalMinutes, 0);
    const cap = capByDate.get(d);
    const allocatableMinutes = cap ? Math.round(cap.allocatable) : null;
    const marginMinutes =
      allocatableMinutes !== null ? Math.max(0, allocatableMinutes - scheduledMinutes) : null;
    const unitTotals = new Map<string, { unit: string; planned: number; recorded: number }>();
    for (const t of dayTasks) {
      const existing = unitTotals.get(t.unit);
      if (existing) {
        existing.planned += t.planned;
        existing.recorded += t.recorded;
      } else {
        unitTotals.set(t.unit, { unit: t.unit, planned: t.planned, recorded: t.recorded });
      }
    }
    daySummaries.push({
      date: d,
      taskCount: dayTasks.length,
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
    tasks,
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

/** Render a simple plain-text session list suitable for pasting into task lists. */
export function formatPlainTaskList(result: ExtractDesiredTasksResult, days: number): string {
  const windowDays = Math.max(1, Math.floor(days));
  const lines: string[] = [
    `■ 直近${windowDays}日間の学習セッション（${result.tasks.length}枠）`,
    '',
  ];

  for (const summary of result.daySummaries) {
    const dayTasks = result.tasks.filter((t) => t.date === summary.date);
    if (dayTasks.length === 0) {
      lines.push(`【${summary.date}】予定なし`);
      lines.push('');
      continue;
    }
    const marginPart =
      summary.marginMinutes !== null ? `（調整余白 ${summary.marginMinutes}分）` : '';
    lines.push(`【${summary.date}】${summary.taskCount}枠・${summary.scheduledMinutes}分${marginPart}`);
    for (const task of dayTasks) {
      const check = task.complete ? '[x]' : '[ ]';
      lines.push(`- ${check} ${task.title}（${task.totalMinutes}分）`);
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

function activeRecordSumForDate(
  state: AppState,
  date: string,
  materialId: string,
  round: number,
): number {
  return state.records
    .filter((r) => !r.cancelled && r.date === date && r.materialId === materialId && r.round === round)
    .reduce((sum, r) => sum + r.count, 0);
}

function plannedCountForTask(
  state: AppState,
  taskDate: string,
  materialId: string,
  round: number,
  todayDate: string,
  prevEntry?: SyncTaskEntry,
): number {
  if (taskDate === todayDate) {
    const row = todayStudyRows(state, todayDate, false).find(
      (r) => r.materialId === materialId && r.round === round,
    );
    if (row) return row.progress.target ?? row.planned ?? 0;
  } else if (taskDate < todayDate) {
    const qty = calendarQuantity(state, taskDate, todayDate);
    const row = qty.rows.find((r) => r.materialId === materialId && r.round === round);
    if (row && row.planned !== null) return row.planned;
  } else {
    const sum = displayPlanSessions(state, todayDate)
      .filter(
        (s) =>
          s.date === taskDate &&
          s.kind === 'study' &&
          s.materialId === materialId &&
          s.round === round,
      )
      .reduce((acc, s) => acc + s.count, 0);
    if (sum > 0) return sum;
  }
  return prevEntry?.plannedCount ?? 0;
}

/** Map remote task check/uncheck changes back into a pure `AppState` transition. */
export function applyInboundGoogleTasks(
  state: AppState,
  snapshot: RemoteSnapshot,
  context: PlanningContext,
  days: number,
  createRecordId: () => string,
): InboundSyncResult {
  const todayDate = context.date;
  const syncTasks = snapshot.syncState?.tasks ?? {};
  const remoteById = new Map(snapshot.tasks.map((t) => [t.id, t]));
  const remoteByKey = new Map<string, RemoteTask>();
  const idToKey = new Map<string, string>();

  for (const [k, entry] of Object.entries(syncTasks)) {
    if (entry?.taskId) idToKey.set(entry.taskId, k);
  }
  for (const t of snapshot.tasks) {
    const key = parseStudyPlanMarker(t.notes) ?? idToKey.get(t.id) ?? null;
    if (!key) continue;
    if (!remoteByKey.has(key)) remoteByKey.set(key, t);
  }

  const nextTasksState: Record<string, SyncTaskEntry> = {};
  for (const [k, entry] of Object.entries(syncTasks)) {
    nextTasksState[k] = {
      taskId: entry.taskId,
      lastSeenTaskStatus: entry.lastSeenTaskStatus,
      plannedCount: entry.plannedCount,
      syncedRecordIds: [...(entry.syncedRecordIds ?? [])],
    };
  }
  for (const [key, remote] of remoteByKey.entries()) {
    if (!nextTasksState[key]) {
      nextTasksState[key] = {
        taskId: remote.id,
        lastSeenTaskStatus: remote.status,
        plannedCount: 0,
        syncedRecordIds: [],
      };
    } else {
      nextTasksState[key].taskId = remote.id;
    }
  }

  const afterFinish = removeFinishedExams(state, todayDate);
  const reconciledState = reconcilePlanning(afterFinish, context);
  let workingState = state;
  let mutated = false;
  const warnings: string[] = [];
  const recorded: InboundRecordChange[] = [];
  const cancelled: InboundRecordChange[] = [];

  const reconStatus = currentPlanReconciliation(reconciledState);
  const blockedReconcile = reconStatus?.status === 'blocked';
  const hasProposal = reconciledState.proposal !== null;
  const isStale =
    !reconciledState.plan || stalePlan(reconciledState.plan, reconciledState.settings);

  if (hasProposal || isStale || blockedReconcile) {
    const reason = hasProposal
      ? '確認待ちの計画案があるため'
      : isStale
        ? '計画と設定が一致していないため'
        : `自動調整が保留されているため (${reconStatus?.detail ?? ''})`;
    warnings.push(
      `Google Tasks からの実績取り込みをスキップしました（${reason}）。StudyPlan 本体で確認・更新してください。`,
    );
    return {
      nextState: state,
      mutated: false,
      recorded,
      cancelled,
      warnings,
      remoteByKey,
      remoteById,
      nextTasksState,
    };
  }

  const inboundMinDate = addDays(todayDate, -3);
  const inboundMaxDate = addDays(todayDate, Math.max(1, Math.floor(days)) - 1);
  const sortedKeys = [...remoteByKey.keys()].sort((a, b) => {
    const pa = parseTaskKey(a);
    const pb = parseTaskKey(b);
    if (!pa && !pb) return a.localeCompare(b);
    if (!pa) return 1;
    if (!pb) return -1;
    return (
      pa.date.localeCompare(pb.date) ||
      pa.materialId.localeCompare(pb.materialId) ||
      pa.round - pb.round ||
      (pa.ordinal ?? 0) - (pb.ordinal ?? 0)
    );
  });

  for (const key of sortedKeys) {
    const parsed = parseTaskKey(key);
    if (!parsed) continue;
    const { date: taskDate, materialId, round } = parsed;
    if (taskDate < inboundMinDate || taskDate > inboundMaxDate) continue;

    const remote = remoteByKey.get(key)!;
    const prev = syncTasks[key];
    const entryState = nextTasksState[key];
    const mat = reconciledState.settings.materials.find((m) => m.id === materialId);
    if (!mat || !mat.rounds[round]) continue;

    const prevStatus = prev?.lastSeenTaskStatus;

    if (remote.status === 'completed' && prevStatus !== 'completed') {
      const baseView = mutated ? workingState : reconciledState;

      let recordDate = taskDate;
      let needed: number;

      if (parsed.version === 1) {
        const targetCount = plannedCountForTask(
          baseView,
          taskDate,
          materialId,
          round,
          todayDate,
          prev,
        );
        if (taskDate === todayDate) {
          const row = todayStudyRows(baseView, todayDate, false).find(
            (r) => r.materialId === materialId && r.round === round,
          );
          if (row && (row.progress.target ?? 0) > 0) {
            needed = row.progress.complete
              ? 0
              : Math.max(0, (row.progress.target ?? 0) - (row.progress.recorded ?? 0));
          } else {
            const already = activeRecordSumForDate(baseView, taskDate, materialId, round);
            needed = Math.max(0, targetCount - already);
          }
        } else if (taskDate < todayDate) {
          const already = activeRecordSumForDate(baseView, taskDate, materialId, round);
          needed = Math.max(0, targetCount - already);
        } else {
          recordDate = todayDate;
          const alreadySynced = entryState.syncedRecordIds.some((id) =>
            baseView.records.some((r) => r.id === id && !r.cancelled),
          );
          needed = alreadySynced ? 0 : targetCount;
        }
      } else if (taskDate <= todayDate) {
        const baselineSessions = baseView.plan?.progressBaseline?.sessions;
        const planSlots = displayPlanSessions(baseView, todayDate)
          .filter(
            (s) =>
              s.kind === 'study' &&
              s.date === taskDate &&
              s.materialId === materialId &&
              s.round === round,
          )
          .map((s) => {
            const baseSlot = taskDate === todayDate ? baselineSessions?.[s.id] : undefined;
            return {
              ...s,
              planned: baseSlot?.count ?? s.count,
            };
          })
          .filter((s) => s.planned > 0)
          .sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));

        let stubs: { key: string; planned: number }[] = planSlots.map((s, idx) => ({
          key: `${taskDate}|${materialId}|${round}|s${idx + 1}`,
          planned: s.planned,
        }));

        const todayRow =
          taskDate === todayDate
            ? todayStudyRows(baseView, todayDate, false).find(
                (r) => r.materialId === materialId && r.round === round,
              )
            : undefined;

        if (stubs.length === 0) {
          if (taskDate === todayDate && todayRow && (todayRow.progress.target ?? 0) > 0) {
            stubs = [
              {
                key: `${todayDate}|${materialId}|${round}|s1`,
                planned: todayRow.progress.target ?? 0,
              },
            ];
          } else if (taskDate < todayDate) {
            stubs = Object.entries(nextTasksState)
              .map(([k, entry]) => ({ key: k, parsed: parseTaskKey(k), entry }))
              .filter(
                (x): x is { key: string; parsed: ParsedTaskKey; entry: SyncTaskEntry } =>
                  !!x.parsed &&
                  x.parsed.version === 2 &&
                  x.parsed.date === taskDate &&
                  x.parsed.materialId === materialId &&
                  x.parsed.round === round,
              )
              .sort((a, b) => (a.parsed.ordinal ?? 0) - (b.parsed.ordinal ?? 0))
              .map((x) => ({
                key: x.key,
                planned: x.entry.plannedCount,
              }));
          }
        }

        const { credits, unallocatedBudget } = assignSessionCredits(
          baseView,
          todayDate,
          taskDate,
          materialId,
          round,
          stubs,
          nextTasksState,
          todayRow,
        );
        const matchedStub = stubs.find((s) => s.key === key);
        if (matchedStub) {
          const credit = credits.get(key);
          needed = credit?.complete ? 0 : Math.max(0, matchedStub.planned - (credit?.recorded ?? 0));
        } else {
          const fallbackPlanned = prev?.plannedCount ?? 0;
          const alreadySynced = entryState.syncedRecordIds.some((id) =>
            baseView.records.some((r) => r.id === id && !r.cancelled),
          );
          needed = alreadySynced ? 0 : Math.max(0, fallbackPlanned - unallocatedBudget);
        }
      } else {
        recordDate = todayDate;
        const futureSlots = displayPlanSessions(baseView, todayDate)
          .filter(
            (s) =>
              s.kind === 'study' &&
              s.count > 0 &&
              s.date === taskDate &&
              s.materialId === materialId &&
              s.round === round,
          )
          .sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));
        const slotSession = parsed.ordinal ? futureSlots[parsed.ordinal - 1] : undefined;
        const targetPlanned = slotSession?.count ?? prev?.plannedCount ?? 0;
        const alreadySynced = entryState.syncedRecordIds.some((id) =>
          baseView.records.some((r) => r.id === id && !r.cancelled),
        );
        needed = alreadySynced ? 0 : targetPlanned;
      }

      const avail = remaining(baseView, materialId, round);
      const toRecord = Math.min(needed, avail);
      if (toRecord > 0) {
        if (!mutated) {
          workingState = reconciledState;
          mutated = true;
        }
        const recId = `gtask-${createRecordId()}`;
        const entry: Progress = {
          id: recId,
          materialId,
          round,
          count: toRecord,
          cancelled: false,
          date: recordDate,
          createdAt: context.timestamp,
          updatedAt: context.timestamp,
        };
        workingState = settleRewards(recordAndAdjust(workingState, entry, context), todayDate);
        entryState.syncedRecordIds.push(recId);
        recorded.push({
          key,
          materialName: mat.name,
          round,
          count: toRecord,
          date: recordDate,
          id: recId,
        });
        const adj = currentProgressAdjustment(workingState);
        if (adj?.status === 'failed') {
          warnings.push(`実績記録後の再配分で警告が発生しました (${mat.name}): ${adj.detail ?? ''}`);
        }
      }
      entryState.lastSeenTaskStatus = 'completed';
    } else if (remote.status === 'needsAction' && prevStatus === 'completed') {
      for (const recId of entryState.syncedRecordIds) {
        const currentView = mutated ? workingState : reconciledState;
        const rec = currentView.records.find((r) => r.id === recId);
        if (!rec || rec.cancelled) continue;
        if (!mutated) {
          workingState = reconciledState;
          mutated = true;
        }
        workingState = settleRewards(
          correctAndAdjust(workingState, recId, rec.count, true, context),
          todayDate,
        );
        cancelled.push({
          key,
          materialName: mat.name,
          round,
          count: rec.count,
          date: rec.date,
          id: recId,
        });
        const adj = currentProgressAdjustment(workingState);
        if (adj?.status === 'failed') {
          warnings.push(`実績取消後の再配分で警告が発生しました (${mat.name}): ${adj.detail ?? ''}`);
        }
      }
      entryState.syncedRecordIds = [];
      entryState.lastSeenTaskStatus = 'needsAction';
    }
  }

  return {
    // Preserve reference equality when nothing changed so UI auto-save does not fire unnecessarily.
    nextState: mutated ? workingState : state,
    mutated,
    recorded,
    cancelled,
    warnings,
    remoteByKey,
    remoteById,
    nextTasksState,
  };
}

/** Plan outbound Google Tasks mutations against the committed `AppState`. */
export function planOutboundGoogleTasks(
  committedState: AppState,
  snapshot: RemoteSnapshot,
  inbound: InboundSyncResult,
  context: PlanningContext,
  days: number,
  listTitle: string,
): OutboundSyncPlan {
  const { tasks: desiredTasks, warnings: extractWarnings } = extractDesiredTasks(
    committedState,
    context,
    days,
    inbound.nextTasksState,
  );
  const warnings = [...inbound.warnings];
  for (const w of extractWarnings) {
    if (!warnings.includes(w)) warnings.push(w);
  }

  const desiredByKey = new Map(desiredTasks.map((t) => [t.key, t]));
  const mutations: TaskMutation[] = [];
  const createdKeys: string[] = [];
  const updatedKeys: string[] = [];
  const deletedKeys: string[] = [];
  let unchangedCount = 0;

  const nextTasksState: Record<string, SyncTaskEntry> = {};
  for (const [k, entry] of Object.entries(inbound.nextTasksState)) {
    nextTasksState[k] = {
      taskId: entry.taskId,
      lastSeenTaskStatus: entry.lastSeenTaskStatus,
      plannedCount: entry.plannedCount,
      syncedRecordIds: [...entry.syncedRecordIds],
    };
  }

  for (const desired of desiredTasks) {
    const remote = inbound.remoteByKey.get(desired.key);
    if (!remote) {
      mutations.push({
        kind: 'insert',
        key: desired.key,
        title: desired.title,
        due: desired.due,
        notes: desired.notes,
        status: desired.status,
      });
      nextTasksState[desired.key] = {
        taskId: `pending-${desired.key}`,
        lastSeenTaskStatus: desired.status,
        plannedCount: desired.planned,
        syncedRecordIds: nextTasksState[desired.key]?.syncedRecordIds ?? [],
      };
      createdKeys.push(desired.key);
    } else {
      const remoteDueDay = typeof remote.due === 'string' ? remote.due.slice(0, 10) : '';
      const desiredDueDay = desired.due.slice(0, 10);
      const changed =
        (remote.title ?? '') !== desired.title ||
        remoteDueDay !== desiredDueDay ||
        (remote.notes ?? '') !== desired.notes ||
        remote.status !== desired.status;
      const clearCompleted = desired.status === 'needsAction' && remote.status === 'completed';

      if (changed) {
        mutations.push({
          kind: 'patch',
          key: desired.key,
          taskId: remote.id,
          title: desired.title,
          due: desired.due,
          notes: desired.notes,
          status: desired.status,
          clearCompleted,
        });
        updatedKeys.push(desired.key);
      } else {
        unchangedCount += 1;
      }

      nextTasksState[desired.key] = {
        taskId: remote.id,
        lastSeenTaskStatus: desired.status,
        plannedCount: desired.planned,
        syncedRecordIds: clearCompleted
          ? []
          : nextTasksState[desired.key]?.syncedRecordIds ?? [],
      };
    }
  }

  for (const [key, remote] of inbound.remoteByKey.entries()) {
    if (desiredByKey.has(key)) continue;
    if (remote.status === 'needsAction') {
      mutations.push({ kind: 'delete', key, taskId: remote.id });
      delete nextTasksState[key];
      deletedKeys.push(key);
    } else {
      nextTasksState[key] = {
        taskId: remote.id,
        lastSeenTaskStatus: remote.status,
        plannedCount: nextTasksState[key]?.plannedCount ?? 0,
        syncedRecordIds: nextTasksState[key]?.syncedRecordIds ?? [],
      };
    }
  }

  const pruneBefore = addDays(context.date, -30);
  for (const [key, entry] of Object.entries(nextTasksState)) {
    const [d] = key.split('|');
    if (d && d < pruneBefore && !inbound.remoteById.has(entry.taskId) && !desiredByKey.has(key)) {
      delete nextTasksState[key];
    }
  }

  const nextSyncState: SyncState = {
    schemaVersion: SYNC_SCHEMA_VERSION,
    taskListId: snapshot.taskListId ?? snapshot.syncState.taskListId ?? null,
    taskListTitle: snapshot.taskListTitle ?? listTitle,
    lastSyncedAt: context.timestamp,
    days,
    syncOnClose: Boolean(snapshot.syncState.syncOnClose),
    tasks: nextTasksState,
  };

  return {
    desiredTasks,
    mutations,
    createdKeys,
    updatedKeys,
    deletedKeys,
    unchangedCount,
    warnings,
    nextSyncState,
  };
}
