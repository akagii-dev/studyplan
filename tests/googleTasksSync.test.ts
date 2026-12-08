import { describe, expect, it } from 'vitest';
import type { RemoteSnapshot, RemoteTask, SyncState, TaskMutation } from '../src/desktopGoogleTasks';
import {
  applyInboundGoogleTasks,
  extractDesiredTasks,
  planOutboundGoogleTasks,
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
        notes: op.notes,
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
        target.notes = op.notes;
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
  it('14日分のみ抽出し、時間帯メモ・部分進捗を記載し、不要な未完了管理タスクだけを削除する', () => {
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

    const { tasks: desired } = extractDesiredTasks(partial, ctx, 14);
    const maxDay = addDays(TODAY, 13);
    expect(desired.length).toBeGreaterThan(0);
    expect(desired.every((t) => t.date >= TODAY && t.date <= maxDay)).toBe(true);
    expect(desired.some((t) => t.date === addDays(TODAY, 14))).toBe(false);

    const todayMinso = desired.find((t) => t.date === TODAY && t.materialId === 'mat-minso')!;
    expect(todayMinso.title).toContain('済1/残');
    expect(todayMinso.notes).toContain('目安時間:');
    expect(todayMinso.notes).toContain(`[studyplan:v1 key=${todayMinso.key}]`);

    const remoteBefore: RemoteTask[] = [
      { id: 'unmanaged', title: '手動タスク', notes: '個人メモ', status: 'needsAction' },
      {
        id: 'obsolete-incomplete',
        title: '古い予定',
        notes: `[studyplan:v1 key=${addDays(TODAY, 2)}|mat-deleted|0]`,
        status: 'needsAction',
      },
      {
        id: 'obsolete-completed',
        title: '完了済み古い予定',
        notes: `[studyplan:v1 key=${addDays(TODAY, 1)}|mat-deleted|0]`,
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
          [`${addDays(TODAY, 2)}|mat-deleted|0`]: {
            taskId: 'obsolete-incomplete',
            lastSeenTaskStatus: 'needsAction',
            plannedCount: 2,
            syncedRecordIds: [],
          },
          [`${addDays(TODAY, 1)}|mat-deleted|0`]: {
            taskId: 'obsolete-completed',
            lastSeenTaskStatus: 'completed',
            plannedCount: 2,
            syncedRecordIds: [],
          },
        },
      },
    };

    const inbound = applyInboundGoogleTasks(partial, snapshot, ctx, 14, () => `r-${++seq}`);
    const outbound = planOutboundGoogleTasks(inbound.nextState, snapshot, inbound, ctx, 14, 'StudyPlan');

    expect(outbound.deletedKeys).toEqual([`${addDays(TODAY, 2)}|mat-deleted|0`]);
    const deletedIds = new Set(
      outbound.mutations.filter((m) => m.kind === 'delete').map((m) => m.taskId),
    );
    expect(deletedIds.has('obsolete-incomplete')).toBe(true);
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
        taskListId: 'list-1',
        taskListTitle: 'StudyPlan',
        lastSyncedAt: null,
        days: 14,
        syncOnClose: true,
        tasks: {},
      },
    };

    const in1 = applyInboundGoogleTasks(state, emptySnapshot, ctx, 14, () => 'id-1');
    expect(in1.mutated).toBe(false);
    expect(in1.nextState).toBe(state);
    const out1 = planOutboundGoogleTasks(in1.nextState, emptySnapshot, in1, ctx, 14, 'StudyPlan');
    expect(out1.createdKeys.length).toBe(out1.desiredTasks.length);
    expect(out1.nextSyncState.syncOnClose).toBe(true);

    const applied = applyMockMutations(emptySnapshot.tasks, out1.mutations, out1.nextSyncState);
    const secondSnapshot: RemoteSnapshot = {
      taskListId: 'list-1',
      taskListTitle: 'StudyPlan',
      tasks: applied.tasks,
      syncState: applied.syncState,
    };
    const in2 = applyInboundGoogleTasks(state, secondSnapshot, ctx, 14, () => 'id-2');
    expect(in2.mutated).toBe(false);
    expect(in2.nextState).toBe(state);
    const out2 = planOutboundGoogleTasks(in2.nextState, secondSnapshot, in2, ctx, 14, 'StudyPlan');
    expect(out2.mutations).toHaveLength(0);
    expect(out2.unchangedCount).toBe(out2.desiredTasks.length);
    expect(out2.nextSyncState.syncOnClose).toBe(true);
  });

  it('部分進捗ありの完了は残数のみ記録し、未来日の前倒し完了は当日付で記録する', () => {
    const ctx = makeContext();
    let seq = 0;
    const base = buildPlanState();
    const withPartial = settleRewards(
      recordAndAdjust(
        base,
        {
          id: 'manual-keep',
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

    const snap1: RemoteSnapshot = {
      taskListId: 'list-1',
      taskListTitle: 'StudyPlan',
      tasks: [],
      syncState: { taskListId: 'list-1', taskListTitle: 'StudyPlan', lastSyncedAt: null, days: 14, tasks: {} },
    };
    const in1 = applyInboundGoogleTasks(withPartial, snap1, ctx, 14, () => `g-${++seq}`);
    const out1 = planOutboundGoogleTasks(in1.nextState, snap1, in1, ctx, 14, 'StudyPlan');
    const afterOut1 = applyMockMutations(snap1.tasks, out1.mutations, out1.nextSyncState);

    const minsoTodayPlanned = out1.desiredTasks.find(
      (t) => t.date === TODAY && t.materialId === 'mat-minso',
    )!.planned;
    const tomorrowDate = addDays(TODAY, 1);
    const tomorrowTask = afterOut1.tasks.find(
      (t) => t.due?.startsWith(tomorrowDate) && t.title.includes('民法問題集'),
    )!;
    const todayMinsoTask = afterOut1.tasks.find(
      (t) => t.due?.startsWith(TODAY) && t.title.includes('民訴問題集'),
    )!;
    todayMinsoTask.status = 'completed';
    tomorrowTask.status = 'completed';

    const snap2: RemoteSnapshot = {
      taskListId: 'list-1',
      taskListTitle: 'StudyPlan',
      tasks: afterOut1.tasks,
      syncState: afterOut1.syncState,
    };
    const in2 = applyInboundGoogleTasks(withPartial, snap2, ctx, 14, () => `g-${++seq}`);
    expect(in2.mutated).toBe(true);
    expect(in2.recorded.length).toBe(2);

    const minsoTodaySum = in2.nextState.records
      .filter((r) => !r.cancelled && r.materialId === 'mat-minso')
      .reduce((acc, r) => acc + r.count, 0);
    expect(minsoTodaySum).toBe(minsoTodayPlanned);

    const minpoRecorded = in2.recorded.find((r) => r.key.startsWith(`${tomorrowDate}|mat-minpo`))!;
    expect(minpoRecorded.date).toBe(TODAY);

    const out2 = planOutboundGoogleTasks(in2.nextState, snap2, in2, ctx, 14, 'StudyPlan');
    expect(out2.desiredTasks.length).toBeGreaterThan(0);
  });

  it('完了チェックを外すと同期が作成した gtask-* 記録のみ取り消し手入力記録は保持し clearCompleted を送る', () => {
    const ctx = makeContext();
    let seq = 0;
    const base = buildPlanState();
    const withManual = settleRewards(
      recordAndAdjust(
        base,
        {
          id: 'user-manual-keep',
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

    const snap1: RemoteSnapshot = {
      taskListId: 'list-1',
      taskListTitle: 'StudyPlan',
      tasks: [],
      syncState: { taskListId: 'list-1', taskListTitle: 'StudyPlan', lastSyncedAt: null, days: 14, tasks: {} },
    };
    const in1 = applyInboundGoogleTasks(withManual, snap1, ctx, 14, () => `g-${++seq}`);
    const out1 = planOutboundGoogleTasks(in1.nextState, snap1, in1, ctx, 14, 'StudyPlan');
    const after1 = applyMockMutations(snap1.tasks, out1.mutations, out1.nextSyncState);

    const minsoTask = after1.tasks.find(
      (t) => t.due?.startsWith(TODAY) && t.title.includes('民訴問題集'),
    )!;
    minsoTask.status = 'completed';

    const snap2: RemoteSnapshot = {
      taskListId: 'list-1',
      taskListTitle: 'StudyPlan',
      tasks: after1.tasks,
      syncState: after1.syncState,
    };
    const in2 = applyInboundGoogleTasks(withManual, snap2, ctx, 14, () => `g-${++seq}`);
    const out2 = planOutboundGoogleTasks(in2.nextState, snap2, in2, ctx, 14, 'StudyPlan');
    const after2 = applyMockMutations(snap2.tasks, out2.mutations, out2.nextSyncState);

    // Clear completion back on Google Tasks
    const minsoAfter = after2.tasks.find((t) => t.id === minsoTask.id)!;
    minsoAfter.status = 'needsAction';
    delete minsoAfter.completed;

    const snap3: RemoteSnapshot = {
      taskListId: 'list-1',
      taskListTitle: 'StudyPlan',
      tasks: after2.tasks,
      syncState: after2.syncState,
    };
    const in3 = applyInboundGoogleTasks(in2.nextState, snap3, ctx, 14, () => `g-${++seq}`);
    expect(in3.mutated).toBe(true);
    expect(in3.cancelled).toHaveLength(1);

    const manualRec = in3.nextState.records.find((r) => r.id === 'user-manual-keep')!;
    const gtaskRec = in3.nextState.records.find((r) => r.id.startsWith('gtask-'))!;
    expect(manualRec.cancelled).toBe(false);
    expect(gtaskRec.cancelled).toBe(true);

    // If StudyPlan marks it incomplete, clearCompleted should be true when patching a completed remote task
    minsoAfter.status = 'completed';
    const in3b = applyInboundGoogleTasks(
      in3.nextState,
      {
        ...snap3,
        syncState: {
          ...snap3.syncState,
          tasks: {
            ...snap3.syncState.tasks,
            [`${TODAY}|mat-minso|0`]: {
              ...snap3.syncState.tasks[`${TODAY}|mat-minso|0`],
              lastSeenTaskStatus: 'completed',
            },
          },
        },
      },
      ctx,
      14,
      () => `g-${++seq}`,
    );
    const out3b = planOutboundGoogleTasks(in3b.nextState, snap3, in3b, ctx, 14, 'StudyPlan');
    const patch = out3b.mutations.find(
      (m): m is Extract<TaskMutation, { kind: 'patch' }> =>
        m.kind === 'patch' && m.key === `${TODAY}|mat-minso|0`,
    );
    expect(patch?.clearCompleted).toBe(true);
  });

  it('確認待ち計画案がある場合は Inbound を安全スキップし、syncState 消失後もマーカーで重複作成しない', () => {
    const ctx = makeContext();
    const base = buildPlanState();

    // First sync populates Google Tasks
    const snap1: RemoteSnapshot = {
      taskListId: 'list-1',
      taskListTitle: 'StudyPlan',
      tasks: [],
      syncState: { taskListId: 'list-1', taskListTitle: 'StudyPlan', lastSyncedAt: null, days: 14, tasks: {} },
    };
    const in1 = applyInboundGoogleTasks(base, snap1, ctx, 14, () => 'g-1');
    const out1 = planOutboundGoogleTasks(in1.nextState, snap1, in1, ctx, 14, 'StudyPlan');
    const after1 = applyMockMutations(snap1.tasks, out1.mutations, out1.nextSyncState);

    // Mark completed, then test proposal guard
    after1.tasks[0].status = 'completed';
    const withProposal = propose(base, addDays(TODAY, 1), 'テスト用計画案', ctx);
    const snapLostState: RemoteSnapshot = {
      taskListId: 'list-1',
      taskListTitle: 'StudyPlan',
      tasks: after1.tasks,
      syncState: { taskListId: null, taskListTitle: null, lastSyncedAt: null, days: null, tasks: {} },
    };

    const inGuarded = applyInboundGoogleTasks(withProposal, snapLostState, ctx, 14, () => 'g-2');
    expect(inGuarded.mutated).toBe(false);
    expect(inGuarded.nextState).toBe(withProposal);
    expect(inGuarded.warnings.some((w) => w.includes('確認待ちの計画案'))).toBe(true);

    // Reset remote status back to needsAction and sync base without syncState -> 0 new inserts via marker match
    after1.tasks[0].status = 'needsAction';
    const inRelink = applyInboundGoogleTasks(base, snapLostState, ctx, 14, () => 'g-3');
    const outRelink = planOutboundGoogleTasks(inRelink.nextState, snapLostState, inRelink, ctx, 14, 'StudyPlan');
    expect(outRelink.createdKeys).toHaveLength(0);
    expect(outRelink.unchangedCount).toBe(outRelink.desiredTasks.length);
  });
});
