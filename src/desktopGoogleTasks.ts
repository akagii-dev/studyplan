import { invoke, isTauri } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import {
  applyInboundGoogleTasks,
  planOutboundGoogleTasks,
  type InboundRecordChange,
} from './domain/googleTasksSync';
import { AppState } from './domain/model';
import { PlanningContext } from './domain/planner/context';

export interface GoogleTasksStatus {
  hasClientSecret: boolean;
  hasToken: boolean;
  clientIdHint: string | null;
  tokenExpiresAt: number | null;
  taskListId: string | null;
  taskListTitle: string | null;
  lastSyncedAt: string | null;
  trackedCount: number;
  days: number | null;
  syncOnClose: boolean;
}

export interface SyncTaskEntry {
  taskId: string;
  lastSeenTaskStatus: string;
  plannedCount: number;
  syncedRecordIds: string[];
}

export interface SyncState {
  schemaVersion?: number | null;
  taskListId: string | null;
  taskListTitle: string | null;
  lastSyncedAt: string | null;
  days: number | null;
  syncOnClose?: boolean;
  tasks: Record<string, SyncTaskEntry>;
}

export interface RemoteTask {
  id: string;
  title: string;
  notes?: string | null;
  due?: string | null;
  status: string;
  completed?: string | null;
  updated?: string | null;
}

export interface RemoteSnapshot {
  taskListId: string | null;
  taskListTitle: string | null;
  tasks: RemoteTask[];
  syncState: SyncState;
}

export type TaskMutation =
  | {
      kind: 'insert';
      key: string;
      title: string;
      due: string;
      notes: string;
      status: string;
    }
  | {
      kind: 'patch';
      key: string;
      taskId: string;
      title: string;
      due: string;
      notes: string;
      status: string;
      clearCompleted: boolean;
    }
  | {
      kind: 'delete';
      key: string;
      taskId: string;
    };

export interface ApplyMutationsResult {
  createdIds: Record<string, string>;
  status: GoogleTasksStatus;
}

export const desktopGoogleTasksAvailable = () => isTauri();

export async function pickGoogleClientSecretFile(): Promise<string | null> {
  if (!isTauri()) return null;
  const selected = await open({
    multiple: false,
    directory: false,
    filters: [{ name: 'Google OAuth クライアント JSON', extensions: ['json'] }],
  });
  return typeof selected === 'string' ? selected : null;
}

export const loadGoogleTasksStatus = () => invoke<GoogleTasksStatus>('google_tasks_status');

export const importGoogleClientSecret = (path: string) =>
  invoke<GoogleTasksStatus>('google_tasks_import_secret', { path });

export const authenticateGoogleTasks = () => invoke<GoogleTasksStatus>('google_tasks_auth');

export const signOutGoogleTasks = () => invoke<GoogleTasksStatus>('google_tasks_sign_out');

export const fetchGoogleTasksSnapshot = (listTitle: string, createIfMissing: boolean) =>
  invoke<RemoteSnapshot>('google_tasks_fetch_snapshot', { listTitle, createIfMissing });

export const applyGoogleTasksMutations = (
  listId: string,
  operations: TaskMutation[],
  nextSyncState: SyncState,
) =>
  invoke<ApplyMutationsResult>('google_tasks_apply_mutations', {
    listId,
    operations,
    nextSyncState,
  });

export const resetGoogleTasksState = () => invoke<GoogleTasksStatus>('google_tasks_reset_state');

export const updateGoogleTasksSettings = (syncOnClose: boolean, days: number, listTitle: string) =>
  invoke<GoogleTasksStatus>('google_tasks_update_settings', { syncOnClose, days, listTitle });

export interface ExecuteSyncOptions {
  state: AppState;
  update: (fn: (s: AppState) => AppState) => Promise<void>;
  date: string;
  minute: number;
  days: number;
  listTitle: string;
  dryRun: boolean;
  timeoutMs?: number;
}

export interface SyncExecutionResult {
  status: GoogleTasksStatus | null;
  dryRun: boolean;
  listTitle: string;
  recorded: InboundRecordChange[];
  cancelled: InboundRecordChange[];
  createdCount: number;
  updatedCount: number;
  deletedCount: number;
  unchangedCount: number;
  warnings: string[];
}

let activeSync: Promise<void> = Promise.resolve();

async function runWithTimeout<T>(work: () => Promise<T>, timeoutMs?: number): Promise<T> {
  if (!timeoutMs || timeoutMs <= 0) return work();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(
            new Error(
              'Google タスク同期がタイムアウトしました。ネットワーク接続を確認してください。',
            ),
          );
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** Execute bidirectional Google Tasks sync, serializing concurrent runs. */
export async function executeGoogleTasksSync(
  options: ExecuteSyncOptions,
): Promise<SyncExecutionResult> {
  const work = async (): Promise<SyncExecutionResult> => {
    const trimmedList = options.listTitle.trim() || 'StudyPlan';
    const context: PlanningContext = {
      date: options.date,
      minute: options.minute,
      timestamp: new Date().toISOString(),
      idPrefix: `gtask-${crypto.randomUUID().slice(0, 8)}`,
    };
    const snapshot = await fetchGoogleTasksSnapshot(trimmedList, !options.dryRun);

    if (options.dryRun) {
      const inbound = applyInboundGoogleTasks(
        options.state,
        snapshot,
        context,
        options.days,
        () => crypto.randomUUID(),
      );
      const outbound = planOutboundGoogleTasks(
        inbound.nextState,
        snapshot,
        inbound,
        context,
        options.days,
        trimmedList,
      );
      return {
        status: null,
        dryRun: true,
        listTitle: snapshot.taskListTitle ?? trimmedList,
        recorded: inbound.recorded,
        cancelled: inbound.cancelled,
        createdCount: outbound.createdKeys.length,
        updatedCount: outbound.updatedKeys.length,
        deletedCount: outbound.deletedKeys.length,
        unchangedCount: outbound.unchangedCount,
        warnings: outbound.warnings,
      };
    }

    if (!snapshot.taskListId) {
      throw new Error('Google Tasks の同期対象リストを用意できませんでした。');
    }

    let committedState = options.state;
    let inboundResult: ReturnType<typeof applyInboundGoogleTasks> | null = null;
    await options.update((current) => {
      const computed = applyInboundGoogleTasks(
        current,
        snapshot,
        context,
        options.days,
        () => crypto.randomUUID(),
      );
      inboundResult = computed;
      committedState = computed.nextState;
      return computed.nextState;
    });

    const resolvedInbound =
      inboundResult ??
      applyInboundGoogleTasks(
        committedState,
        snapshot,
        context,
        options.days,
        () => crypto.randomUUID(),
      );

    const outbound = planOutboundGoogleTasks(
      committedState,
      snapshot,
      resolvedInbound,
      context,
      options.days,
      trimmedList,
    );
    const applied = await applyGoogleTasksMutations(
      snapshot.taskListId,
      outbound.mutations,
      outbound.nextSyncState,
    );
    return {
      status: applied.status,
      dryRun: false,
      listTitle: applied.status.taskListTitle ?? trimmedList,
      recorded: resolvedInbound.recorded,
      cancelled: resolvedInbound.cancelled,
      createdCount: outbound.createdKeys.length,
      updatedCount: outbound.updatedKeys.length,
      deletedCount: outbound.deletedKeys.length,
      unchangedCount: outbound.unchangedCount,
      warnings: outbound.warnings,
    };
  };

  const runWork = activeSync.then(work, work);
  activeSync = runWork.then(
    () => undefined,
    () => undefined,
  );
  return runWithTimeout(() => runWork, options.timeoutMs);
}
