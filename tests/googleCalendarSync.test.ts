import { describe, expect, it } from 'vitest';
import type {
  CalendarEventMutation,
  CalendarRemoteSnapshot,
  CalendarSyncState,
  RemoteCalendarEvent,
} from '../src/desktopGoogleCalendar';
import {
  CALENDAR_SYNC_SCHEMA_VERSION,
  DEFAULT_SYNC_DAYS,
  extractDesiredCalendarEvents,
  formatLocalDateTimeRfc3339,
  formatPlainScheduleList,
  parseTaskKey,
  planOutboundGoogleCalendar,
} from '../src/domain/googleCalendarSync';
import { addDays, AppState, initialState } from '../src/domain/model';
import { PlanningContext } from '../src/domain/planner/context';
import { approve, propose } from '../src/domain/planner/proposal';
import { recordAndAdjust } from '../src/domain/progressAdjustment';
import { settleRewards } from '../src/domain/rewards';

const TODAY = '2030-10-07';
const MINUTE = 540;
const TIME_ZONE = 'Asia/Tokyo';
const JST_OFFSET = 540;

function makeContext(date = TODAY, minute = MINUTE, idPrefix = 'gcal'): PlanningContext {
  return {
    date,
    minute,
    timestamp: `${date}T09:00:00.000Z`,
    idPrefix,
  };
}

function buildPlanState(): AppState {
  const s = initialState();
  s.settings.exams = [
    {
      id: 'exam-1',
      name: '民法試験',
      start: TODAY,
      target: addDays(TODAY, 24),
      priority: 2,
      color: '#c78341',
      reviewDays: 0,
    },
    {
      id: 'exam-2',
      name: '民訴試験',
      start: TODAY,
      target: addDays(TODAY, 24),
      priority: 2,
      color: '#287569',
      reviewDays: 0,
    },
  ];
  s.settings.materials = [
    {
      id: 'mat-minpo',
      examId: 'exam-1',
      name: '民法問題集',
      total: 90,
      order: 1,
      rounds: [
        { completed: 0, minutes: 20 },
        { completed: 0, minutes: 20 },
      ],
    },
    {
      id: 'mat-minso',
      examId: 'exam-2',
      name: '民訴問題集',
      total: 40,
      order: 1,
      rounds: [{ completed: 0, minutes: 15 }],
    },
  ];
  s.settings.windows = [
    {
      id: 'win-1',
      name: '毎日学習枠',
      kind: 'study',
      from: TODAY,
      to: addDays(TODAY, 24),
      weekdays: [0, 1, 2, 3, 4, 5, 6],
      start: 540,
      end: 1260,
    },
  ];
  const ctx = makeContext(TODAY, 540, 'seed');
  return approve(propose(s, TODAY, '初期計画', ctx), false, ctx);
}

function applyMockCalendarMutations(
  remoteEvents: RemoteCalendarEvent[],
  mutations: CalendarEventMutation[],
  syncState: CalendarSyncState,
  idPrefix = 'remote-ev',
): { events: RemoteCalendarEvent[]; syncState: CalendarSyncState } {
  const nextEvents = remoteEvents.map((e) => ({ ...e }));
  const nextSyncState: CalendarSyncState = structuredClone(syncState);
  let seq = 1;
  for (const op of mutations) {
    if (op.kind === 'insert') {
      const id = `${idPrefix}-${seq++}`;
      nextEvents.push({
        id,
        status: 'confirmed',
        summary: op.summary,
        description: op.description,
        start: op.start,
        end: op.end,
        studyplanKey: op.key,
      });
      if (nextSyncState.events[op.key]) {
        nextSyncState.events[op.key].eventId = id;
      }
    } else if (op.kind === 'patch') {
      const target = nextEvents.find((e) => e.id === op.eventId);
      if (target) {
        target.summary = op.summary;
        target.description = op.description;
        target.start = op.start;
        target.end = op.end;
        target.studyplanKey = op.key;
      }
    } else if (op.kind === 'delete') {
      const idx = nextEvents.findIndex((e) => e.id === op.eventId);
      if (idx >= 0) nextEvents.splice(idx, 1);
    }
  }
  return { events: nextEvents, syncState: nextSyncState };
}

describe('Google Calendar 片方向同期ドメインロジック', () => {
  it('既定3日分のセッションをRFC3339時刻付き・完了/進捗タイトル・管理タグのみの説明へ抽出し、24:00跨ぎ・時刻なし終日化・4日目以降総量出力を行う', () => {
    expect(formatLocalDateTimeRfc3339(TODAY, 530, JST_OFFSET)).toBe(
      `${TODAY}T08:50:00+09:00`,
    );
    expect(formatLocalDateTimeRfc3339(TODAY, 1440, JST_OFFSET)).toBe(
      `${addDays(TODAY, 1)}T00:00:00+09:00`,
    );

    const ctx = makeContext();
    const base = buildPlanState();
    // 1枠目は部分進捗、別教材の当日分を丸ごと記録して完了表記 (✓) も生じさせる
    const todayMinsoPlanned = base
      .plan!.sessions.filter(
        (s) => s.kind === 'study' && s.date === TODAY && s.materialId === 'mat-minso',
      )
      .reduce((sum, s) => sum + s.count, 0);
    let working = settleRewards(
      recordAndAdjust(
        base,
        {
          id: 'manual-partial',
          materialId: 'mat-minpo',
          round: 0,
          count: 1,
          cancelled: false,
          date: TODAY,
          createdAt: ctx.timestamp,
          updatedAt: ctx.timestamp,
        },
        ctx,
      ),
      TODAY,
    );
    working = settleRewards(
      recordAndAdjust(
        working,
        {
          id: 'manual-complete',
          materialId: 'mat-minso',
          round: 0,
          count: todayMinsoPlanned,
          cancelled: false,
          date: TODAY,
          createdAt: ctx.timestamp,
          updatedAt: ctx.timestamp,
        },
        ctx,
      ),
      TODAY,
    );

    const extracted = extractDesiredCalendarEvents(
      working,
      ctx,
      DEFAULT_SYNC_DAYS,
      TIME_ZONE,
      JST_OFFSET,
    );
    const maxDay = addDays(TODAY, DEFAULT_SYNC_DAYS - 1);
    expect(extracted.events.length).toBeGreaterThan(0);
    expect(extracted.events.every((e) => e.date >= TODAY && e.date <= maxDay)).toBe(true);
    expect(extracted.events.some((e) => e.date === addDays(TODAY, DEFAULT_SYNC_DAYS))).toBe(false);
    expect(extracted.beyond.fromDate).toBe(addDays(TODAY, DEFAULT_SYNC_DAYS));
    expect(extracted.beyond.totalSessions).toBeGreaterThan(0);

    const todayMinpoFirst = extracted.events.find(
      (e) => e.date === TODAY && e.materialId === 'mat-minpo',
    )!;
    expect(todayMinpoFirst.start.dateTime).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\+09:00$/);
    expect(todayMinpoFirst.start.timeZone).toBe(TIME_ZONE);
    expect(todayMinpoFirst.end.dateTime).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\+09:00$/);
    expect(todayMinpoFirst.summary).toMatch(/^民法問題集 \d+問（済1\/残\d+）$/);
    expect(todayMinpoFirst.description).toBe(`[studyplan:v2 key=${todayMinpoFirst.key}]`);
    expect(parseTaskKey(todayMinpoFirst.key)).toEqual({
      version: 2,
      date: TODAY,
      materialId: 'mat-minpo',
      round: 0,
      ordinal: 1,
    });

    const todayMinsoFirst = extracted.events.find(
      (e) => e.date === TODAY && e.materialId === 'mat-minso',
    )!;
    expect(todayMinsoFirst.complete).toBe(true);
    expect(todayMinsoFirst.summary).toMatch(/^✓ 民訴問題集 \d+問$/);

    // 時刻付きスロットがない場合の終日イベントフォールバック
    const noSlotToday: AppState = {
      ...working,
      plan: {
        ...working.plan!,
        sessions: working.plan!.sessions.filter(
          (s) => !(s.date === TODAY && s.materialId === 'mat-minso'),
        ),
      },
    };
    const fallbackExtracted = extractDesiredCalendarEvents(
      noSlotToday,
      ctx,
      DEFAULT_SYNC_DAYS,
      TIME_ZONE,
      JST_OFFSET,
    );
    const alldayMinso = fallbackExtracted.events.find(
      (e) => e.date === TODAY && e.materialId === 'mat-minso',
    )!;
    expect(alldayMinso.slotsText).toBe('終日');
    expect(alldayMinso.start).toEqual({ date: TODAY });
    expect(alldayMinso.end).toEqual({ date: addDays(TODAY, 1) });

    const plain = formatPlainScheduleList(extracted, DEFAULT_SYNC_DAYS);
    expect(plain).toContain(`■ 直近${DEFAULT_SYNC_DAYS}日間の学習セッション`);
    expect(plain).toContain(`【${TODAY}】`);
    expect(plain).toContain('調整余白');
    expect(plain).toContain(
      `【${DEFAULT_SYNC_DAYS + 1}日目以降（${extracted.beyond.fromDate}〜）の残量】`,
    );
  });

  it('差分計画はオフセット表記差で不要な更新を出さず、管理外予定と過去日履歴を保持しつつ当日以降の不要予定を削除する', () => {
    const ctx = makeContext();
    const base = buildPlanState();

    const emptySnap: CalendarRemoteSnapshot = {
      calendarId: 'cal-1',
      calendarSummary: 'StudyPlan',
      events: [],
      syncState: {
        schemaVersion: CALENDAR_SYNC_SCHEMA_VERSION,
        calendarId: 'cal-1',
        calendarSummary: 'StudyPlan',
        lastSyncedAt: null,
        days: DEFAULT_SYNC_DAYS,
        events: {},
      },
    };
    const out1 = planOutboundGoogleCalendar(
      base,
      emptySnap,
      ctx,
      DEFAULT_SYNC_DAYS,
      'StudyPlan',
      TIME_ZONE,
      JST_OFFSET,
    );
    expect(out1.createdKeys).toHaveLength(out1.desiredEvents.length);
    const after1 = applyMockCalendarMutations(emptySnap.events, out1.mutations, out1.nextSyncState);

    // Google が返却時に dateTime を UTC 'Z' に正規化しても不要な patch を出さない
    const normalizedEvents: RemoteCalendarEvent[] = after1.events.map((ev) => ({
      ...ev,
      start: ev.start?.dateTime
        ? { dateTime: new Date(ev.start.dateTime).toISOString(), timeZone: TIME_ZONE }
        : ev.start,
      end: ev.end?.dateTime
        ? { dateTime: new Date(ev.end.dateTime).toISOString(), timeZone: TIME_ZONE }
        : ev.end,
    }));

    const pastKey = `${addDays(TODAY, -1)}|mat-minpo|0|s1`;
    const futureObsoleteKey = `${addDays(TODAY, 1)}|mat-deleted|0|s1`;
    normalizedEvents.push(
      {
        id: 'unmanaged-1',
        status: 'confirmed',
        summary: '歯医者',
        start: { dateTime: `${TODAY}T18:00:00+09:00` },
        end: { dateTime: `${TODAY}T19:00:00+09:00` },
      },
      {
        id: 'past-study-1',
        status: 'confirmed',
        summary: '✓ 民法問題集 5問',
        description: `[studyplan:v2 key=${pastKey}]`,
        start: { dateTime: `${addDays(TODAY, -1)}T09:00:00+09:00` },
        end: { dateTime: `${addDays(TODAY, -1)}T10:00:00+09:00` },
        studyplanKey: pastKey,
      },
      {
        id: 'future-obsolete-1',
        status: 'confirmed',
        summary: '消えた教材 3問',
        description: `[studyplan:v2 key=${futureObsoleteKey}]`,
        start: { dateTime: `${addDays(TODAY, 1)}T09:00:00+09:00` },
        end: { dateTime: `${addDays(TODAY, 1)}T09:30:00+09:00` },
        studyplanKey: futureObsoleteKey,
      },
    );

    const out2 = planOutboundGoogleCalendar(
      base,
      {
        calendarId: 'cal-1',
        calendarSummary: 'StudyPlan',
        events: normalizedEvents,
        syncState: after1.syncState,
      },
      ctx,
      DEFAULT_SYNC_DAYS,
      'StudyPlan',
      TIME_ZONE,
      JST_OFFSET,
    );
    expect(out2.createdKeys).toHaveLength(0);
    expect(out2.updatedKeys).toHaveLength(0);
    expect(out2.unchangedCount).toBe(out2.desiredEvents.length);
    expect(out2.deletedKeys).toEqual([futureObsoleteKey]);
    expect(out2.mutations).toEqual([{ kind: 'delete', eventId: 'future-obsolete-1' }]);
    expect(out2.nextSyncState.events[pastKey]?.eventId).toBe('past-study-1');
  });

  it('同期状態リセット後も extendedProperties または description タグから既存予定へ再紐付けし重複作成しない', () => {
    const ctx = makeContext();
    const base = buildPlanState();

    const out1 = planOutboundGoogleCalendar(
      base,
      {
        calendarId: 'cal-1',
        calendarSummary: 'StudyPlan',
        events: [],
        syncState: {
          schemaVersion: CALENDAR_SYNC_SCHEMA_VERSION,
          calendarId: 'cal-1',
          calendarSummary: 'StudyPlan',
          lastSyncedAt: null,
          days: DEFAULT_SYNC_DAYS,
          events: {},
        },
      },
      ctx,
      DEFAULT_SYNC_DAYS,
      'StudyPlan',
      TIME_ZONE,
      JST_OFFSET,
    );
    const after1 = applyMockCalendarMutations([], out1.mutations, out1.nextSyncState);

    // 1件目は studyplanKey のみ残して description が書き換わった状態、2件目以降は description タグのみで studyplanKey 欠落
    const remoteMixed = after1.events.map((ev, idx) =>
      idx === 0
        ? { ...ev, description: '手で消された説明' }
        : { ...ev, studyplanKey: null },
    );

    const outRelink = planOutboundGoogleCalendar(
      base,
      {
        calendarId: 'cal-1',
        calendarSummary: 'StudyPlan',
        events: remoteMixed,
        syncState: {
          calendarId: null,
          calendarSummary: null,
          lastSyncedAt: null,
          days: null,
          events: {},
        },
      },
      ctx,
      DEFAULT_SYNC_DAYS,
      'StudyPlan',
      TIME_ZONE,
      JST_OFFSET,
    );
    expect(outRelink.createdKeys).toHaveLength(0);
    expect(outRelink.updatedKeys).toHaveLength(outRelink.desiredEvents.length);
    expect(outRelink.mutations.every((m) => m.kind === 'patch')).toBe(true);
    expect(Object.keys(outRelink.nextSyncState.events)).toHaveLength(outRelink.desiredEvents.length);
  });

  it('確認待ち計画案や設定不一致がある場合でも確定計画を書き換えずに警告付きで予定を抽出する', () => {
    const ctx = makeContext();
    const base = buildPlanState();

    const withProposal = propose(base, addDays(TODAY, 1), 'テスト用計画案', ctx);
    const resProposal = extractDesiredCalendarEvents(
      withProposal,
      ctx,
      DEFAULT_SYNC_DAYS,
      TIME_ZONE,
      JST_OFFSET,
    );
    expect(resProposal.warnings.some((w) => w.includes('確認待ちの計画案'))).toBe(true);
    expect(resProposal.events.length).toBeGreaterThan(0);

    const staleState: AppState = {
      ...base,
      settings: {
        ...base.settings,
        block: base.settings.block + 10,
      },
    };
    const resStale = planOutboundGoogleCalendar(
      staleState,
      {
        calendarId: 'cal-1',
        calendarSummary: 'StudyPlan',
        events: [],
        syncState: {
          calendarId: 'cal-1',
          calendarSummary: 'StudyPlan',
          lastSyncedAt: null,
          days: DEFAULT_SYNC_DAYS,
          events: {},
        },
      },
      ctx,
      DEFAULT_SYNC_DAYS,
      'StudyPlan',
      TIME_ZONE,
      JST_OFFSET,
    );
    expect(resStale.warnings.some((w) => w.includes('計画と設定が一致していません'))).toBe(true);
    expect(resStale.desiredEvents.length).toBeGreaterThan(0);
  });
});
