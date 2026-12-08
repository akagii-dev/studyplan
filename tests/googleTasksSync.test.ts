import { describe, expect, it } from 'vitest';
import type { RemoteSnapshot, RemoteTask, SyncState, TaskMutation } from '../src/desktopGoogleTasks';
import {
  applyInboundGoogleTasks,
  DEFAULT_SYNC_DAYS,
  extractDesiredTasks,
  formatPlainTaskList,
  parseTaskKey,
  planOutboundGoogleTasks,
  SYNC_SCHEMA_VERSION,
} from '../src/domain/googleTasksSync';
import { addDays, AppState, initialState } from '../src/domain/model';
import { PlanningContext } from '../src/domain/planner/context';
import { approve, propose } from '../src/domain/planner/proposal';
import { recordAndAdjust } from '../src/domain/progressAdjustment';
import { settleRewards } from '../src/domain/rewards';

const TODAY = '2030-10-07';
const MINUTE = 540;

function makeContext(date = TODAY, minute = MINUTE, idPrefix = 'sync'): PlanningContext {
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

function applyMockMutations(
  remoteTasks: RemoteTask[],
  mutations: TaskMutation[],
  syncState: SyncState,
  idPrefix = 'remote',
): { tasks: RemoteTask[]; syncState: SyncState } {
  const nextTasks = remoteTasks.map((t) => ({ ...t }));
  const nextSyncState: SyncState = structuredClone(syncState);
  let seq = 1;
  for (const op of mutations) {
    if (op.kind === 'insert') {
      const id = `${idPrefix}-${seq++}`;
      nextTasks.push({
        id,
        title: op.title,
        due: op.due,
        ...(op.notes ? { notes: op.notes } : {}),
        status: op.status,
      });
      if (nextSyncState.tasks[op.key]) {
        nextSyncState.tasks[op.key].taskId = id;
      }
    } else if (op.kind === 'patch') {
      const target = nextTasks.find((t) => t.id === op.taskId);
      if (target) {
        target.title = op.title;
        target.due = op.due;
        if (op.notes) target.notes = op.notes;
        else delete target.notes;
        target.status = op.status;
        if (op.clearCompleted) delete target.completed;
      }
    } else if (op.kind === 'delete') {
      const idx = nextTasks.findIndex((t) => t.id === op.taskId);
      if (idx >= 0) nextTasks.splice(idx, 1);
    }
  }
  return { tasks: nextTasks, syncState: nextSyncState };
}

describe('Google Tasks 双方向同期ドメインロジック', () => {
  it('既定3日分をセッション単位で抽出し、4日目以降総量・プレーン出力・不要v1未完了タスク削除を行う', () => {
    const ctx = makeContext();
    let seq = 0;
    const base = buildPlanState();
    const partial = settleRewards(
      recordAndAdjust(
        base,
        {
          id: 'manual-1',
          materialId: 'mat-minso',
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

    const extracted = extractDesiredTasks(partial, ctx);
    const maxDay = addDays(TODAY, DEFAULT_SYNC_DAYS - 1);
    expect(extracted.tasks.length).toBeGreaterThan(0);
    expect(extracted.tasks.every((t) => t.date >= TODAY && t.date <= maxDay)).toBe(true);
    expect(extracted.tasks.some((t) => t.date === addDays(TODAY, DEFAULT_SYNC_DAYS))).toBe(false);
    expect(extracted.daySummaries).toHaveLength(DEFAULT_SYNC_DAYS);
    expect(extracted.daySummaries[0].marginMinutes).not.toBeNull();
    expect(extracted.beyond.fromDate).toBe(addDays(TODAY, DEFAULT_SYNC_DAYS));
    expect(extracted.beyond.totalSessions).toBeGreaterThan(0);
    expect(extracted.beyond.items.length).toBeGreaterThan(0);

    const todayMinpoSlots = extracted.tasks.filter(
      (t) => t.date === TODAY && t.materialId === 'mat-minpo',
    );
    expect(todayMinpoSlots.length).toBeGreaterThanOrEqual(2);
    expect(todayMinpoSlots[0].title).toMatch(/^\d{2}:\d{2} 民法問題集 \d+問$/);
    expect(todayMinpoSlots[0].notes).toBe('');
    expect(parseTaskKey(todayMinpoSlots[0].key)).toEqual({
      version: 2,
      date: TODAY,
      materialId: 'mat-minpo',
      round: 0,
      ordinal: 1,
    });

    const plain = formatPlainTaskList(extracted, DEFAULT_SYNC_DAYS);
    expect(plain).toContain(`■ 直近${DEFAULT_SYNC_DAYS}日間の学習セッション`);
    expect(plain).toContain(`【${TODAY}】`);
    expect(plain).toContain('調整余白');
    expect(plain).toContain(`【${DEFAULT_SYNC_DAYS + 1}日目以降（${extracted.beyond.fromDate}〜）の残量】`);

    const remoteBefore: RemoteTask[] = [
      { id: 'unmanaged', title: '手動タスク', notes: '個人メモ', status: 'needsAction' },
      {
        id: 'legacy-notes-v2',
        title: todayMinpoSlots[0].title,
        due: todayMinpoSlots[0].due,
        notes: `旧メモ付き\n\n[studyplan:v2 key=${todayMinpoSlots[0].key}]`,
        status: 'needsAction',
      },
      {
        id: 'obsolete-v1-incomplete',
        title: '旧形式の未完了タスク',
        notes: `[studyplan:v1 key=${addDays(TODAY, 1)}|mat-minpo|0]`,
        status: 'needsAction',
      },
      {
        id: 'obsolete-completed',
        title: '完了済み古い予定',
        notes: `[studyplan:v1 key=${TODAY}|mat-deleted|0]`,
        status: 'completed',
        completed: ctx.timestamp,
      },
    ];
    const snapshot: RemoteSnapshot = {
      taskListId: 'list-1',
      taskListTitle: 'StudyPlan',
      tasks: remoteBefore,
      syncState: {
        taskListId: 'list-1',
        taskListTitle: 'StudyPlan',
        lastSyncedAt: null,
        days: 14,
        tasks: {
          [todayMinpoSlots[0].key]: {
            taskId: 'legacy-notes-v2',
            lastSeenTaskStatus: 'needsAction',
            plannedCount: todayMinpoSlots[0].planned,
            syncedRecordIds: [],
          },
          [`${addDays(TODAY, 1)}|mat-minpo|0`]: {
            taskId: 'obsolete-v1-incomplete',
            lastSeenTaskStatus: 'needsAction',
            plannedCount: 2,
            syncedRecordIds: [],
          },
          [`${TODAY}|mat-deleted|0`]: {
            taskId: 'obsolete-completed',
            lastSeenTaskStatus: 'completed',
            plannedCount: 2,
            syncedRecordIds: [],
          },
        },
      },
    };

    const inbound = applyInboundGoogleTasks(
      partial,
      snapshot,
      ctx,
      DEFAULT_SYNC_DAYS,
      () => `r-${++seq}`,
    );
    const outbound = planOutboundGoogleTasks(
      inbound.nextState,
      snapshot,
      inbound,
      ctx,
      DEFAULT_SYNC_DAYS,
      'StudyPlan',
    );

    const clearNotesPatch = outbound.mutations.find(
      (m): m is Extract<TaskMutation, { kind: 'patch' }> =>
        m.kind === 'patch' && m.taskId === 'legacy-notes-v2',
    );
    expect(clearNotesPatch?.notes).toBe('');
    expect(outbound.deletedKeys).toEqual([`${addDays(TODAY, 1)}|mat-minpo|0`]);
    const deletedIds = new Set(
      outbound.mutations.filter((m) => m.kind === 'delete').map((m) => m.taskId),
    );
    expect(deletedIds.has('obsolete-v1-incomplete')).toBe(true);
    expect(deletedIds.has('unmanaged')).toBe(false);
    expect(deletedIds.has('obsolete-completed')).toBe(false);
  });

  it('変更がない2回目の同期は同一状態参照を返し API 変更も発生しない（冪等性）', () => {
    const ctx = makeContext();
    const state = buildPlanState();
    const emptySnapshot: RemoteSnapshot = {
      taskListId: 'list-1',
      taskListTitle: 'StudyPlan',
      tasks: [],
      syncState: {
        schemaVersion: SYNC_SCHEMA_VERSION,
        taskListId: 'list-1',
        taskListTitle: 'StudyPlan',
        lastSyncedAt: null,
        days: DEFAULT_SYNC_DAYS,
        syncOnClose: true,
        tasks: {},
      },
    };

    const in1 = applyInboundGoogleTasks(state, emptySnapshot, ctx, DEFAULT_SYNC_DAYS, () => 'id-1');
    expect(in1.mutated).toBe(false);
    expect(in1.nextState).toBe(state);
    const out1 = planOutboundGoogleTasks(
      in1.nextState,
      emptySnapshot,
      in1,
      ctx,
      DEFAULT_SYNC_DAYS,
      'StudyPlan',
    );
    expect(out1.createdKeys.length).toBe(out1.desiredTasks.length);
    expect(out1.nextSyncState.syncOnClose).toBe(true);
    expect(out1.nextSyncState.schemaVersion).toBe(SYNC_SCHEMA_VERSION);

    const applied = applyMockMutations(emptySnapshot.tasks, out1.mutations, out1.nextSyncState);
    const secondSnapshot: RemoteSnapshot = {
      taskListId: 'list-1',
      taskListTitle: 'StudyPlan',
      tasks: applied.tasks,
      syncState: applied.syncState,
    };
    const in2 = applyInboundGoogleTasks(
      state,
      secondSnapshot,
      ctx,
      DEFAULT_SYNC_DAYS,
      () => 'id-2',
    );
    expect(in2.mutated).toBe(false);
    expect(in2.nextState).toBe(state);
    const out2 = planOutboundGoogleTasks(
      in2.nextState,
      secondSnapshot,
      in2,
      ctx,
      DEFAULT_SYNC_DAYS,
      'StudyPlan',
    );
    expect(out2.mutations).toHaveLength(0);
    expect(out2.unchangedCount).toBe(out2.desiredTasks.length);
    expect(out2.nextSyncState.syncOnClose).toBe(true);
    expect(out2.nextSyncState.schemaVersion).toBe(SYNC_SCHEMA_VERSION);
  });

  it('同日の複数セッションを順不同（2枠目先完了）で完了しても枠ごとの進捗を保つ', () => {
    const ctx = makeContext();
    let seq = 0;
    const base = buildPlanState();

    const snap1: RemoteSnapshot = {
      taskListId: 'list-1',
      taskListTitle: 'StudyPlan',
      tasks: [],
      syncState: {
        schemaVersion: SYNC_SCHEMA_VERSION,
        taskListId: 'list-1',
        taskListTitle: 'StudyPlan',
        lastSyncedAt: null,
        days: DEFAULT_SYNC_DAYS,
        tasks: {},
      },
    };
    const in1 = applyInboundGoogleTasks(base, snap1, ctx, DEFAULT_SYNC_DAYS, () => `g-${++seq}`);
    const out1 = planOutboundGoogleTasks(
      in1.nextState,
      snap1,
      in1,
      ctx,
      DEFAULT_SYNC_DAYS,
      'StudyPlan',
    );
    const after1 = applyMockMutations(snap1.tasks, out1.mutations, out1.nextSyncState);

    const slot1Desired = out1.desiredTasks.find(
      (t) => t.date === TODAY && t.materialId === 'mat-minpo' && t.ordinal === 1,
    )!;
    const slot2Desired = out1.desiredTasks.find(
      (t) => t.date === TODAY && t.materialId === 'mat-minpo' && t.ordinal === 2,
    )!;
    expect(slot1Desired).toBeDefined();
    expect(slot2Desired).toBeDefined();

    // 2枠目だけを先に完了する（syncState.tasks の taskId 紐付けで識別）
    const remoteSlot2 = after1.tasks.find(
      (t) => t.id === after1.syncState.tasks[slot2Desired.key].taskId,
    )!;
    remoteSlot2.status = 'completed';

    const snap2: RemoteSnapshot = {
      taskListId: 'list-1',
      taskListTitle: 'StudyPlan',
      tasks: after1.tasks,
      syncState: after1.syncState,
    };
    const in2 = applyInboundGoogleTasks(base, snap2, ctx, DEFAULT_SYNC_DAYS, () => `g-${++seq}`);
    expect(in2.mutated).toBe(true);
    expect(in2.recorded).toHaveLength(1);
    expect(in2.recorded[0].key).toBe(slot2Desired.key);
    expect(in2.recorded[0].count).toBe(slot2Desired.planned);

    const out2 = planOutboundGoogleTasks(
      in2.nextState,
      snap2,
      in2,
      ctx,
      DEFAULT_SYNC_DAYS,
      'StudyPlan',
    );
    const after2 = applyMockMutations(snap2.tasks, out2.mutations, out2.nextSyncState);
    const outSlot1After = out2.desiredTasks.find((t) => t.key === slot1Desired.key)!;
    const outSlot2After = out2.desiredTasks.find((t) => t.key === slot2Desired.key)!;
    expect(outSlot1After.status).toBe('needsAction');
    expect(outSlot1After.recorded).toBe(0);
    expect(outSlot2After.status).toBe('completed');
    expect(outSlot2After.recorded).toBe(slot2Desired.planned);

    // 続けて1枠目も完了する
    const remoteSlot1 = after2.tasks.find(
      (t) => t.id === after2.syncState.tasks[slot1Desired.key].taskId,
    )!;
    remoteSlot1.status = 'completed';

    const snap3: RemoteSnapshot = {
      taskListId: 'list-1',
      taskListTitle: 'StudyPlan',
      tasks: after2.tasks,
      syncState: after2.syncState,
    };
    const in3 = applyInboundGoogleTasks(
      in2.nextState,
      snap3,
      ctx,
      DEFAULT_SYNC_DAYS,
      () => `g-${++seq}`,
    );
    expect(in3.recorded).toHaveLength(1);
    expect(in3.recorded[0].key).toBe(slot1Desired.key);
    expect(in3.recorded[0].count).toBe(slot1Desired.planned);

    const minpoSum = in3.nextState.records
      .filter((r) => !r.cancelled && r.date === TODAY && r.materialId === 'mat-minpo')
      .reduce((acc, r) => acc + r.count, 0);
    expect(minpoSum).toBe(slot1Desired.planned + slot2Desired.planned);
  });

  it('手入力部分進捗では残数のみ記録し、取消時は同期記録のみ削除して clearCompleted を送る', () => {
    const ctx = makeContext();
    let seq = 0;
    const base = buildPlanState();
    const withManual = settleRewards(
      recordAndAdjust(
        base,
        {
          id: 'user-manual-keep',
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

    const snap1: RemoteSnapshot = {
      taskListId: 'list-1',
      taskListTitle: 'StudyPlan',
      tasks: [],
      syncState: {
        schemaVersion: SYNC_SCHEMA_VERSION,
        taskListId: 'list-1',
        taskListTitle: 'StudyPlan',
        lastSyncedAt: null,
        days: DEFAULT_SYNC_DAYS,
        tasks: {},
      },
    };
    const in1 = applyInboundGoogleTasks(
      withManual,
      snap1,
      ctx,
      DEFAULT_SYNC_DAYS,
      () => `g-${++seq}`,
    );
    const out1 = planOutboundGoogleTasks(
      in1.nextState,
      snap1,
      in1,
      ctx,
      DEFAULT_SYNC_DAYS,
      'StudyPlan',
    );
    const after1 = applyMockMutations(snap1.tasks, out1.mutations, out1.nextSyncState);

    const slot1Desired = out1.desiredTasks.find(
      (t) => t.date === TODAY && t.materialId === 'mat-minpo' && t.ordinal === 1,
    )!;
    expect(slot1Desired.planned).toBeGreaterThanOrEqual(2);
    expect(slot1Desired.recorded).toBe(1);
    expect(slot1Desired.title).toContain(`済1/残${slot1Desired.planned - 1}`);

    const minpoSlot1Task = after1.tasks.find(
      (t) => t.id === after1.syncState.tasks[slot1Desired.key].taskId,
    )!;
    minpoSlot1Task.status = 'completed';

    const snap2: RemoteSnapshot = {
      taskListId: 'list-1',
      taskListTitle: 'StudyPlan',
      tasks: after1.tasks,
      syncState: after1.syncState,
    };
    const in2 = applyInboundGoogleTasks(
      withManual,
      snap2,
      ctx,
      DEFAULT_SYNC_DAYS,
      () => `g-${++seq}`,
    );
    expect(in2.mutated).toBe(true);
    expect(in2.recorded).toHaveLength(1);
    expect(in2.recorded[0].count).toBe(slot1Desired.planned - 1);

    const out2 = planOutboundGoogleTasks(
      in2.nextState,
      snap2,
      in2,
      ctx,
      DEFAULT_SYNC_DAYS,
      'StudyPlan',
    );
    const after2 = applyMockMutations(snap2.tasks, out2.mutations, out2.nextSyncState);

    const minpoAfter = after2.tasks.find((t) => t.id === minpoSlot1Task.id)!;
    minpoAfter.status = 'needsAction';
    delete minpoAfter.completed;

    const snap3: RemoteSnapshot = {
      taskListId: 'list-1',
      taskListTitle: 'StudyPlan',
      tasks: after2.tasks,
      syncState: after2.syncState,
    };
    const in3 = applyInboundGoogleTasks(
      in2.nextState,
      snap3,
      ctx,
      DEFAULT_SYNC_DAYS,
      () => `g-${++seq}`,
    );
    expect(in3.mutated).toBe(true);
    expect(in3.cancelled).toHaveLength(1);

    const manualRec = in3.nextState.records.find((r) => r.id === 'user-manual-keep')!;
    const gtaskRec = in3.nextState.records.find((r) => r.id.startsWith('gtask-'))!;
    expect(manualRec.cancelled).toBe(false);
    expect(gtaskRec.cancelled).toBe(true);

    // StudyPlan 側未完了の状態でリモートだけ completed のままなら clearCompleted を送る
    minpoAfter.status = 'completed';
    const in3b = applyInboundGoogleTasks(
      in3.nextState,
      {
        ...snap3,
        syncState: {
          ...snap3.syncState,
          tasks: {
            ...snap3.syncState.tasks,
            [slot1Desired.key]: {
              ...snap3.syncState.tasks[slot1Desired.key],
              lastSeenTaskStatus: 'completed',
            },
          },
        },
      },
      ctx,
      DEFAULT_SYNC_DAYS,
      () => `g-${++seq}`,
    );
    const out3b = planOutboundGoogleTasks(
      in3b.nextState,
      snap3,
      in3b,
      ctx,
      DEFAULT_SYNC_DAYS,
      'StudyPlan',
    );
    const patch = out3b.mutations.find(
      (m): m is Extract<TaskMutation, { kind: 'patch' }> =>
        m.kind === 'patch' && m.key === slot1Desired.key,
    );
    expect(patch?.clearCompleted).toBe(true);
  });

  it('未来日セッションの前倒し完了は当日付で記録され、同日に残作業があれば clearCompleted しつつ syncedRecordIds を初期化する', () => {
    const ctx = makeContext();
    let seq = 0;
    const base = buildPlanState();

    const snap1: RemoteSnapshot = {
      taskListId: 'list-1',
      taskListTitle: 'StudyPlan',
      tasks: [],
      syncState: {
        schemaVersion: SYNC_SCHEMA_VERSION,
        taskListId: 'list-1',
        taskListTitle: 'StudyPlan',
        lastSyncedAt: null,
        days: DEFAULT_SYNC_DAYS,
        tasks: {},
      },
    };
    const in1 = applyInboundGoogleTasks(base, snap1, ctx, DEFAULT_SYNC_DAYS, () => `g-${++seq}`);
    const out1 = planOutboundGoogleTasks(
      in1.nextState,
      snap1,
      in1,
      ctx,
      DEFAULT_SYNC_DAYS,
      'StudyPlan',
    );
    const after1 = applyMockMutations(snap1.tasks, out1.mutations, out1.nextSyncState);

    const tomorrowDate = addDays(TODAY, 1);
    const tomorrowSlotDesired = out1.desiredTasks.find(
      (t) => t.date === tomorrowDate && t.materialId === 'mat-minpo' && t.ordinal === 1,
    )!;
    const tomorrowRemote = after1.tasks.find(
      (t) => t.id === after1.syncState.tasks[tomorrowSlotDesired.key].taskId,
    )!;
    tomorrowRemote.status = 'completed';

    const snap2: RemoteSnapshot = {
      taskListId: 'list-1',
      taskListTitle: 'StudyPlan',
      tasks: after1.tasks,
      syncState: after1.syncState,
    };
    const in2 = applyInboundGoogleTasks(base, snap2, ctx, DEFAULT_SYNC_DAYS, () => `g-${++seq}`);
    expect(in2.mutated).toBe(true);
    expect(in2.recorded).toHaveLength(1);
    expect(in2.recorded[0].key).toBe(tomorrowSlotDesired.key);
    expect(in2.recorded[0].date).toBe(TODAY);

    const out2 = planOutboundGoogleTasks(
      in2.nextState,
      snap2,
      in2,
      ctx,
      DEFAULT_SYNC_DAYS,
      'StudyPlan',
    );
    const tomorrowAfterDesired = out2.desiredTasks.find((t) => t.key === tomorrowSlotDesired.key);
    expect(tomorrowAfterDesired?.status).toBe('needsAction');
    const reopenPatch = out2.mutations.find(
      (m): m is Extract<TaskMutation, { kind: 'patch' }> =>
        m.kind === 'patch' && m.key === tomorrowSlotDesired.key,
    );
    expect(reopenPatch?.clearCompleted).toBe(true);
    expect(out2.nextSyncState.tasks[tomorrowSlotDesired.key].syncedRecordIds).toEqual([]);
  });

  it('計画案がある場合は Inbound を安全スキップし、syncState 消失後も v2 マーカー再紐付けと旧 v1 完了取込を行う', () => {
    const ctx = makeContext();
    let seq = 0;
    const base = buildPlanState();

    const snap1: RemoteSnapshot = {
      taskListId: 'list-1',
      taskListTitle: 'StudyPlan',
      tasks: [],
      syncState: {
        schemaVersion: SYNC_SCHEMA_VERSION,
        taskListId: 'list-1',
        taskListTitle: 'StudyPlan',
        lastSyncedAt: null,
        days: DEFAULT_SYNC_DAYS,
        tasks: {},
      },
    };
    const in1 = applyInboundGoogleTasks(base, snap1, ctx, DEFAULT_SYNC_DAYS, () => `g-${++seq}`);
    const out1 = planOutboundGoogleTasks(
      in1.nextState,
      snap1,
      in1,
      ctx,
      DEFAULT_SYNC_DAYS,
      'StudyPlan',
    );
    const after1 = applyMockMutations(snap1.tasks, out1.mutations, out1.nextSyncState);

    // 旧 [studyplan:v2] タグ付きタスク（v2.6.0/v2.6.1 からの移行）を模擬
    const taggedLegacyTasks = after1.tasks.map((t) => {
      const matchedKey = Object.entries(after1.syncState.tasks).find(
        ([, entry]) => entry.taskId === t.id,
      )?.[0];
      return {
        ...t,
        notes: matchedKey ? `[studyplan:v2 key=${matchedKey}]` : '',
      };
    });
    taggedLegacyTasks[0].status = 'completed';
    const withProposal = propose(base, addDays(TODAY, 1), 'テスト用計画案', ctx);
    const snapLostState: RemoteSnapshot = {
      taskListId: 'list-1',
      taskListTitle: 'StudyPlan',
      tasks: taggedLegacyTasks,
      syncState: { taskListId: null, taskListTitle: null, lastSyncedAt: null, days: null, tasks: {} },
    };

    const inGuarded = applyInboundGoogleTasks(
      withProposal,
      snapLostState,
      ctx,
      DEFAULT_SYNC_DAYS,
      () => `g-${++seq}`,
    );
    expect(inGuarded.mutated).toBe(false);
    expect(inGuarded.nextState).toBe(withProposal);
    expect(inGuarded.warnings.some((w) => w.includes('確認待ちの計画案'))).toBe(true);

    taggedLegacyTasks[0].status = 'needsAction';
    const inRelink = applyInboundGoogleTasks(
      base,
      snapLostState,
      ctx,
      DEFAULT_SYNC_DAYS,
      () => `g-${++seq}`,
    );
    const outRelink = planOutboundGoogleTasks(
      inRelink.nextState,
      snapLostState,
      inRelink,
      ctx,
      DEFAULT_SYNC_DAYS,
      'StudyPlan',
    );
    expect(outRelink.createdKeys).toHaveLength(0);
    expect(outRelink.updatedKeys).toHaveLength(outRelink.desiredTasks.length);
    expect(outRelink.mutations.every((m) => m.kind === 'patch' && m.notes === '')).toBe(true);

    // 旧 v1 タスクへの未取り込み完了チェックも v1->v2 移行時に取り込む
    const v1Key = `${TODAY}|mat-minso|0`;
    const legacySnapshot: RemoteSnapshot = {
      taskListId: 'list-1',
      taskListTitle: 'StudyPlan',
      tasks: [
        {
          id: 'legacy-minso-1',
          title: '民訴問題集 2問',
          notes: `[studyplan:v1 key=${v1Key}]`,
          status: 'completed',
          completed: ctx.timestamp,
        },
      ],
      syncState: {
        taskListId: 'list-1',
        taskListTitle: 'StudyPlan',
        lastSyncedAt: ctx.timestamp,
        days: 14,
        tasks: {
          [v1Key]: {
            taskId: 'legacy-minso-1',
            lastSeenTaskStatus: 'needsAction',
            plannedCount: 2,
            syncedRecordIds: [],
          },
        },
      },
    };
    const inLegacy = applyInboundGoogleTasks(
      base,
      legacySnapshot,
      ctx,
      DEFAULT_SYNC_DAYS,
      () => `legacy-${++seq}`,
    );
    expect(inLegacy.mutated).toBe(true);
    expect(inLegacy.recorded).toHaveLength(1);
    expect(inLegacy.recorded[0].key).toBe(v1Key);
  });
});
