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

export const STUDYPLAN_MARKER_RE = /\[studyplan:v1 key=([^\s\]]+)\]/;

export interface DesiredGoogleTask {
  key: string;
  date: string;
  materialId: string;
  round: number;
  materialName: string;
  unit: string;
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

/** Extract the next `days` worth of StudyPlan tasks grouped by date × material × round. */
export function extractDesiredTasks(
  state: AppState,
  context: PlanningContext,
  days = 14,
): { tasks: DesiredGoogleTask[]; warnings: string[]; effectiveState: AppState } {
  const { effectiveState, warnings } = buildEffectiveView(state, context);
  if (!effectiveState.plan) {
    return {
      tasks: [],
      warnings: [...warnings, '確定済みの学習計画がありません。'],
      effectiveState,
    };
  }

  const todayDate = context.date;
  const endDate = addDays(todayDate, days - 1);
  const examById = new Map(effectiveState.settings.exams.map((e) => [e.id, e]));
  const matById = new Map(effectiveState.settings.materials.map((m) => [m.id, m]));
  const visibleSessions = displayPlanSessions(effectiveState, todayDate).filter(
    (s) => s.kind === 'study' && s.count > 0 && s.date >= todayDate && s.date <= endDate,
  );

  const sessionsByKey = new Map<string, typeof visibleSessions>();
  for (const s of visibleSessions) {
    const k = `${s.date}|${s.materialId}|${s.round}`;
    const list = sessionsByKey.get(k);
    if (list) list.push(s);
    else sessionsByKey.set(k, [s]);
  }
  for (const list of sessionsByKey.values()) {
    list.sort((a, b) => a.start - b.start);
  }

  const recordSums = new Map<string, number>();
  for (const r of effectiveState.records) {
    if (r.cancelled) continue;
    const k = `${r.date}|${r.materialId}|${r.round}`;
    recordSums.set(k, (recordSums.get(k) ?? 0) + r.count);
  }

  const formatEntry = ({
    date,
    materialId,
    round,
    planned,
    recorded,
    complete,
    left,
  }: {
    date: string;
    materialId: string;
    round: number;
    planned: number;
    recorded: number;
    complete: boolean;
    left: number;
  }): DesiredGoogleTask | null => {
    const mat = matById.get(materialId);
    if (!mat) return null;
    const exam = examById.get(mat.examId);
    const unit = materialUnit(mat.unit);
    const multiRound = mat.rounds.length > 1;
    const roundText = multiRound ? ` ${round + 1}周目` : '';
    const baseTitle = `${mat.name}${roundText} ${planned}${unit}`;
    const title = !complete && recorded > 0 ? `${baseTitle}（済${recorded}/残${left}）` : baseTitle;

    const key = `${date}|${materialId}|${round}`;
    const daySessions = sessionsByKey.get(key) ?? [];
    const totalMinutes = daySessions.length
      ? Math.round(daySessions.reduce((acc, s) => acc + (s.end - s.start), 0))
      : Math.round(planned * (mat.rounds[round]?.minutes ?? 0));
    const slotsText = daySessions.map((s) => `${clock(s.start)}〜${clock(s.end)}`).join(', ');
    const statusText = complete ? '完了' : `残 ${left}${unit}`;

    const notes = [
      `試験: ${exam?.name ?? '試験'}`,
      `目安時間: ${totalMinutes}分${slotsText ? `（${slotsText}）` : ''}`,
      `実績: 済 ${recorded}${unit} / 予定 ${planned}${unit}（${statusText}）`,
      '',
      `[studyplan:v1 key=${key}]`,
    ].join('\n');

    return {
      key,
      date,
      materialId,
      round,
      materialName: mat.name,
      unit,
      planned,
      recorded,
      complete,
      left,
      totalMinutes,
      slotsText,
      title,
      due: `${date}T00:00:00.000Z`,
      status: complete ? 'completed' : 'needsAction',
      notes,
    };
  };

  const tasks: DesiredGoogleTask[] = [];

  for (const row of todayStudyRows(effectiveState, todayDate, false)) {
    const planned = row.progress.target ?? row.planned ?? 0;
    if (planned <= 0) continue;
    const recorded = row.progress.recorded ?? 0;
    const complete = !!row.progress.complete;
    const left = row.progress.left ?? Math.max(0, planned - recorded);
    const item = formatEntry({
      date: todayDate,
      materialId: row.materialId,
      round: row.round,
      planned,
      recorded,
      complete,
      left,
    });
    if (item) tasks.push(item);
  }

  for (let i = 1; i < days; i++) {
    const d = addDays(todayDate, i);
    const groups = new Map<
      string,
      { materialId: string; round: number; planned: number; firstStart: number }
    >();
    for (const s of visibleSessions) {
      if (s.date !== d) continue;
      const gk = `${s.materialId}|${s.round}`;
      const existing = groups.get(gk);
      if (existing) {
        existing.planned += s.count;
        existing.firstStart = Math.min(existing.firstStart, s.start);
      } else {
        groups.set(gk, {
          materialId: s.materialId,
          round: s.round,
          planned: s.count,
          firstStart: s.start,
        });
      }
    }
    const ordered = [...groups.values()].sort((a, b) => a.firstStart - b.firstStart);
    for (const g of ordered) {
      if (g.planned <= 0) continue;
      const recorded = recordSums.get(`${d}|${g.materialId}|${g.round}`) ?? 0;
      const complete = recorded >= g.planned;
      const left = Math.max(0, g.planned - recorded);
      const item = formatEntry({
        date: d,
        materialId: g.materialId,
        round: g.round,
        planned: g.planned,
        recorded,
        complete,
        left,
      });
      if (item) tasks.push(item);
    }
  }

  return { tasks, warnings, effectiveState };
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
  const inboundMaxDate = addDays(todayDate, days - 1);
  const sortedKeys = [...remoteByKey.keys()].sort();

  for (const key of sortedKeys) {
    const parts = key.split('|');
    if (parts.length !== 3) continue;
    const [taskDate, materialId, roundStr] = parts;
    const round = Number(roundStr);
    if (!taskDate || !materialId || !Number.isInteger(round)) continue;
    if (taskDate < inboundMinDate || taskDate > inboundMaxDate) continue;

    const remote = remoteByKey.get(key)!;
    const prev = syncTasks[key];
    const entryState = nextTasksState[key];
    const mat = reconciledState.settings.materials.find((m) => m.id === materialId);
    if (!mat || !mat.rounds[round]) continue;

    const prevStatus = prev?.lastSeenTaskStatus;

    if (remote.status === 'completed' && prevStatus !== 'completed') {
      const baseView = mutated ? workingState : reconciledState;
      const targetCount = plannedCountForTask(
        baseView,
        taskDate,
        materialId,
        round,
        todayDate,
        prev,
      );

      let recordDate = taskDate;
      let needed: number;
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

      if (changed) {
        mutations.push({
          kind: 'patch',
          key: desired.key,
          taskId: remote.id,
          title: desired.title,
          due: desired.due,
          notes: desired.notes,
          status: desired.status,
          clearCompleted: desired.status === 'needsAction' && remote.status === 'completed',
        });
        updatedKeys.push(desired.key);
      } else {
        unchangedCount += 1;
      }

      nextTasksState[desired.key] = {
        taskId: remote.id,
        lastSeenTaskStatus: desired.status,
        plannedCount: desired.planned,
        syncedRecordIds: nextTasksState[desired.key]?.syncedRecordIds ?? [],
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
