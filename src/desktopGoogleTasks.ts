import { invoke, isTauri } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';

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
}

export interface SyncTaskEntry {
  taskId: string;
  lastSeenTaskStatus: string;
  plannedCount: number;
  syncedRecordIds: string[];
}

export interface SyncState {
  taskListId: string | null;
  taskListTitle: string | null;
  lastSyncedAt: string | null;
  days: number | null;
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
