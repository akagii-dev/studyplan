import { invoke, isTauri } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import { planOutboundGoogleCalendar } from './domain/googleCalendarSync';
import { addDays, AppState } from './domain/model';
import { PlanningContext } from './domain/planner/context';

export interface GoogleCalendarStatus {
  hasClientSecret: boolean;
  hasToken: boolean;
  clientIdHint: string | null;
  tokenExpiresAt: number | null;
  calendarId: string | null;
  calendarSummary: string | null;
  lastSyncedAt: string | null;
  trackedCount: number;
  days: number | null;
  syncOnClose: boolean;
}

export interface CalendarSyncEventEntry {
  eventId: string;
  date: string;
}

export interface CalendarSyncState {
  schemaVersion?: number | null;
  calendarId: string | null;
  calendarSummary: string | null;
  lastSyncedAt: string | null;
  days: number | null;
  syncOnClose?: boolean;
  events: Record<string, CalendarSyncEventEntry>;
}

export interface CalendarEventDateTime {
  dateTime?: string | null;
  date?: string | null;
  timeZone?: string | null;
}

export interface RemoteCalendarEvent {
  id: string;
  status?: string | null;
  summary?: string | null;
  description?: string | null;
  start?: CalendarEventDateTime | null;
  end?: CalendarEventDateTime | null;
  studyplanKey?: string | null;
  updated?: string | null;
}

export interface CalendarRemoteSnapshot {
  calendarId: string | null;
  calendarSummary: string | null;
  events: RemoteCalendarEvent[];
  syncState: CalendarSyncState;
}

export type CalendarEventMutation =
  | {
      kind: 'insert';
      key: string;
      summary: string;
      description: string;
      start: CalendarEventDateTime;
      end: CalendarEventDateTime;
    }
  | {
      kind: 'patch';
      eventId: string;
      key: string;
      summary: string;
      description: string;
      start: CalendarEventDateTime;
      end: CalendarEventDateTime;
    }
  | {
      kind: 'delete';
      eventId: string;
    };

export interface CalendarApplyMutationsResult {
  createdIds: Record<string, string>;
  status: GoogleCalendarStatus;
}

export const desktopGoogleCalendarAvailable = () => isTauri();

/** A sync failure that signing in to Google again can fix (expired or missing grant). */
export class GoogleCalendarAuthError extends Error {}

/** Sync commands reject with `{ authRequired, message }`; turn that into an Error callers can test. */
function syncError(cause: unknown): Error {
  if (cause instanceof Error) return cause;
  if (cause && typeof cause === 'object' && typeof (cause as { message?: unknown }).message === 'string') {
    const { message, authRequired } = cause as { message: string; authRequired?: unknown };
    return authRequired === true ? new GoogleCalendarAuthError(message) : new Error(message);
  }
  return new Error(String(cause));
}

export async function pickGoogleClientSecretFile(): Promise<string | null> {
  if (!isTauri()) return null;
  const selected = await open({
    multiple: false,
    directory: false,
    filters: [{ name: 'Google OAuth クライアント JSON', extensions: ['json'] }],
  });
  return typeof selected === 'string' ? selected : null;
}

export const loadGoogleCalendarStatus = () =>
  invoke<GoogleCalendarStatus>('google_calendar_status');

export const importGoogleClientSecret = (path: string) =>
  invoke<GoogleCalendarStatus>('google_calendar_import_secret', { path });

export const authenticateGoogleCalendar = () =>
  invoke<GoogleCalendarStatus>('google_calendar_auth');

export const signOutGoogleCalendar = () =>
  invoke<GoogleCalendarStatus>('google_calendar_sign_out');

export const fetchGoogleCalendarSnapshot = (
  calendarSummary: string,
  timeZone: string,
  createIfMissing: boolean,
  timeMin: string,
) =>
  invoke<CalendarRemoteSnapshot>('google_calendar_fetch_snapshot', {
    calendarSummary,
    timeZone,
    createIfMissing,
    timeMin,
  }).catch((cause: unknown) => {
    throw syncError(cause);
  });

export const applyGoogleCalendarMutations = (
  calendarId: string,
  operations: CalendarEventMutation[],
  nextSyncState: CalendarSyncState,
) =>
  invoke<CalendarApplyMutationsResult>('google_calendar_apply_mutations', {
    calendarId,
    operations,
    nextSyncState,
  }).catch((cause: unknown) => {
    throw syncError(cause);
  });

export const resetGoogleCalendarState = () =>
  invoke<GoogleCalendarStatus>('google_calendar_reset_state');

export const updateGoogleCalendarSettings = (
  syncOnClose: boolean,
  days: number,
  calendarSummary: string,
) =>
  invoke<GoogleCalendarStatus>('google_calendar_update_settings', {
    syncOnClose,
    days,
    calendarSummary,
  });

export interface ExecuteCalendarSyncOptions {
  state: AppState;
  date: string;
  minute: number;
  days: number;
  calendarSummary: string;
  dryRun: boolean;
  timeoutMs?: number;
}

export interface CalendarSyncExecutionResult {
  status: GoogleCalendarStatus | null;
  dryRun: boolean;
  calendarSummary: string;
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
              '通信に時間がかかり、同期を完了できませんでした。同期せずに終了しても、次回の同期でまとめて反映されます。',
            ),
          );
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** Execute one-way Google Calendar sync, serializing concurrent runs. */
export async function executeGoogleCalendarSync(
  options: ExecuteCalendarSyncOptions,
): Promise<CalendarSyncExecutionResult> {
  const work = async (): Promise<CalendarSyncExecutionResult> => {
    const trimmedSummary = options.calendarSummary.trim() || 'StudyPlan';
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Tokyo';
    const timeMin = `${addDays(options.date, -1)}T00:00:00Z`;
    const context: PlanningContext = {
      date: options.date,
      minute: options.minute,
      timestamp: new Date().toISOString(),
      idPrefix: `gcal-${crypto.randomUUID().slice(0, 8)}`,
    };
    const snapshot = await fetchGoogleCalendarSnapshot(
      trimmedSummary,
      timeZone,
      !options.dryRun,
      timeMin,
    );

    const outbound = planOutboundGoogleCalendar(
      options.state,
      snapshot,
      context,
      options.days,
      trimmedSummary,
      timeZone,
    );

    if (options.dryRun) {
      return {
        status: null,
        dryRun: true,
        calendarSummary: snapshot.calendarSummary ?? trimmedSummary,
        createdCount: outbound.createdKeys.length,
        updatedCount: outbound.updatedKeys.length,
        deletedCount: outbound.deletedKeys.length,
        unchangedCount: outbound.unchangedCount,
        warnings: outbound.warnings,
      };
    }

    if (!snapshot.calendarId) {
      throw new Error('Google カレンダーの同期先カレンダーを用意できませんでした。');
    }

    const applied = await applyGoogleCalendarMutations(
      snapshot.calendarId,
      outbound.mutations,
      outbound.nextSyncState,
    );
    return {
      status: applied.status,
      dryRun: false,
      calendarSummary: applied.status.calendarSummary ?? trimmedSummary,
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
