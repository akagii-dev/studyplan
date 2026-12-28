import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  GoogleCalendarCancelledError,
  GoogleCalendarStatus,
  authenticateGoogleCalendar,
  cancelGoogleCalendarAuth,
  executeGoogleCalendarSync,
  importGoogleClientSecret,
  loadGoogleCalendarStatus,
  pickGoogleClientSecretFile,
  resetGoogleCalendarState,
  signOutGoogleCalendar,
  updateGoogleCalendarSettings,
  type CalendarSyncExecutionResult,
} from '../desktopGoogleCalendar';
import { shortDate, shortDayLabel } from '../domain/calendar';
import {
  ALLOWED_SYNC_DAYS,
  DEFAULT_SYNC_DAYS,
  extractDesiredCalendarEvents,
  formatDurationJa,
  type DesiredCalendarEvent,
} from '../domain/googleCalendarSync';
import { AppState } from '../domain/model';
import { PlanningContext } from '../domain/planner/context';
import { usePlanningClock } from '../hooks/usePlanningClock';
import { Field } from './common';

type PendingAction = 'load' | 'secret' | 'auth' | 'signout' | 'sync' | 'reset' | null;

const FOCUSABLE_SELECTOR =
  'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, [tabindex]:not([tabindex="-1"])';

function formatShortDateTime(value: string | number | null | undefined): string {
  if (!value) return 'まだ同期していません';
  const d = new Date(value);
  if (!Number.isFinite(d.getTime())) return String(value);
  return `最終同期 ${d.toLocaleString('ja-JP', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })}`;
}

function groupEventsByDate(events: DesiredCalendarEvent[]) {
  const groups = new Map<string, DesiredCalendarEvent[]>();
  for (const ev of events) {
    const list = groups.get(ev.date);
    if (list) list.push(ev);
    else groups.set(ev.date, [ev]);
  }
  return groups;
}

const segmentFresh = (active: boolean) =>
  `min-h-11 min-w-11 max-w-full rounded-pill [border:0] px-4 py-2 text-[0.875rem] font-medium whitespace-nowrap ${
    active
      ? 'bg-surface font-semibold text-ink [box-shadow:var(--shadow-card)] hover:enabled:bg-surface'
      : 'bg-transparent text-muted hover:enabled:bg-surface/60 hover:enabled:text-ink'
  }`;

export function GoogleCalendarSync({
  state,
  onClose,
}: {
  state: AppState;
  onClose: (restoreFocus: boolean) => void;
}) {
  const { date, minute } = usePlanningClock();
  const titleId = useId();
  const periodLabelId = useId();
  const syncOnCloseId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const settingsInitialized = useRef(false);
  const mountedRef = useRef(true);
  const pendingRef = useRef<PendingAction>('load');
  const syncAbortRef = useRef<AbortController | null>(null);

  const [status, setStatus] = useState<GoogleCalendarStatus | null>(null);
  const [days, setDays] = useState<number>(DEFAULT_SYNC_DAYS);
  const [calendarSummary, setCalendarSummary] = useState<string>('StudyPlan');
  const [syncOnClose, setSyncOnClose] = useState<boolean>(false);
  const [confirmReset, setConfirmReset] = useState<boolean>(false);
  const [pending, setPending] = useState<PendingAction>('load');
  const [error, setError] = useState<string>('');
  const [report, setReport] = useState<CalendarSyncExecutionResult | null>(null);

  pendingRef.current = pending;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (pendingRef.current === 'auth') void cancelGoogleCalendarAuth();
      syncAbortRef.current?.abort();
    };
  }, []);

  const applyStatus = useCallback((next: GoogleCalendarStatus) => {
    setStatus(next);
    setSyncOnClose(next.syncOnClose);
    if (!settingsInitialized.current) {
      settingsInitialized.current = true;
      if (next.days && (ALLOWED_SYNC_DAYS as readonly number[]).includes(next.days)) {
        setDays(next.days);
      }
      if (next.calendarSummary) {
        setCalendarSummary(next.calendarSummary);
      }
    }
  }, []);

  const refreshStatus = useCallback(async () => {
    setPending('load');
    setError('');
    try {
      const next = await loadGoogleCalendarStatus();
      if (mountedRef.current) applyStatus(next);
    } catch (cause) {
      if (mountedRef.current) setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (mountedRef.current) setPending(null);
    }
  }, [applyStatus]);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open && typeof dialog.showModal === 'function') {
      dialog.showModal();
    }
    closeButtonRef.current?.focus({ preventScroll: true });
    return () => {
      if (dialog?.open) dialog.close();
    };
  }, []);

  const timeZone = useMemo(
    () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Tokyo',
    [],
  );

  const preview = useMemo(() => {
    const context: PlanningContext = {
      date,
      minute,
      timestamp: `${date}T00:00:00.000Z`,
      idPrefix: 'gcal-preview',
    };
    return extractDesiredCalendarEvents(state, context, days, timeZone);
  }, [state, date, minute, days, timeZone]);

  const eventsByDate = useMemo(() => groupEventsByDate(preview.events), [preview.events]);
  const visibleDaySummaries = useMemo(
    () => preview.daySummaries.filter((d) => d.taskCount > 0),
    [preview.daySummaries],
  );
  const examColorById = useMemo(
    () => new Map(state.settings.exams.map((exam) => [exam.id, exam.color])),
    [state.settings.exams],
  );
  const matById = useMemo(
    () => new Map(state.settings.materials.map((mat) => [mat.id, mat])),
    [state.settings.materials],
  );

  const busy = pending !== null;
  const closeBlocked = pending === 'secret' || pending === 'signout' || pending === 'reset';
  const isReady = !!status?.hasClientSecret && !!status?.hasToken;
  const canSync = isReady && !busy;

  async function handleSelectSecret() {
    if (pending !== null) return;
    setError('');
    setPending('secret');
    try {
      const path = await pickGoogleClientSecretFile();
      if (!path) return;
      const next = await importGoogleClientSecret(path);
      if (mountedRef.current) applyStatus(next);
    } catch (cause) {
      if (mountedRef.current) setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (mountedRef.current) setPending(null);
    }
  }

  async function handleAuth() {
    if (pending !== null) return;
    setError('');
    setPending('auth');
    try {
      const next = await authenticateGoogleCalendar();
      if (mountedRef.current) applyStatus(next);
    } catch (cause) {
      if (cause instanceof GoogleCalendarCancelledError) return;
      if (mountedRef.current) setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (mountedRef.current) setPending(null);
    }
  }

  function handleCancelAuth() {
    if (pendingRef.current !== 'auth') return;
    void cancelGoogleCalendarAuth();
  }

  async function handleSignOut() {
    if (pending !== null) return;
    setError('');
    setConfirmReset(false);
    setPending('signout');
    try {
      const next = await signOutGoogleCalendar();
      if (mountedRef.current) {
        applyStatus(next);
        setReport(null);
      }
    } catch (cause) {
      if (mountedRef.current) setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (mountedRef.current) setPending(null);
    }
  }

  async function handleResetState() {
    if (pending !== null) return;
    setError('');
    setPending('reset');
    try {
      const next = await resetGoogleCalendarState();
      if (mountedRef.current) {
        applyStatus(next);
        setReport(null);
        setConfirmReset(false);
      }
    } catch (cause) {
      if (mountedRef.current) setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (mountedRef.current) setPending(null);
    }
  }

  async function saveSettings(nextSyncOnClose: boolean, nextDays: number, nextSummary: string) {
    setError('');
    try {
      const next = await updateGoogleCalendarSettings(
        nextSyncOnClose,
        nextDays,
        nextSummary.trim() || 'StudyPlan',
      );
      if (mountedRef.current) applyStatus(next);
    } catch (cause) {
      if (mountedRef.current) setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  async function handleSync() {
    if (pending !== null) return;
    setError('');
    setReport(null);
    setPending('sync');
    const controller = new AbortController();
    syncAbortRef.current = controller;
    try {
      const now = new Date();
      const result = await executeGoogleCalendarSync({
        state,
        date,
        minute: now.getHours() * 60 + now.getMinutes(),
        days,
        calendarSummary,
        dryRun: false,
        timeoutMs: 45_000,
        signal: controller.signal,
      });
      if (!mountedRef.current) return;
      if (result.status) {
        applyStatus(result.status);
      }
      setReport(result);
    } catch (cause) {
      if (cause instanceof GoogleCalendarCancelledError) return;
      if (mountedRef.current) setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (syncAbortRef.current === controller) syncAbortRef.current = null;
      if (mountedRef.current) setPending(null);
    }
  }

  function handleCancelSync() {
    syncAbortRef.current?.abort();
  }

  const resolvedCalendarSummary =
    status?.calendarSummary || calendarSummary.trim() || 'StudyPlan';

  const rangeSummary = useMemo(() => {
    if (preview.events.length === 0 || visibleDaySummaries.length === 0) {
      return '';
    }
    const first = visibleDaySummaries[0].date;
    const last = visibleDaySummaries[visibleDaySummaries.length - 1].date;
    const range = first === last ? shortDate(first) : `${shortDate(first)}〜${shortDate(last)}`;
    return `${range} の ${preview.events.length}枠`;
  }, [preview.events.length, visibleDaySummaries]);

  const setupInstructions = (
    <details className="mt-0">
      <summary className="min-h-11 content-center text-[0.875rem] font-semibold text-ink">
        Google Cloud Console の設定手順
      </summary>
      <ol className="my-2 grid gap-1.5 ps-5 text-[0.8125rem] text-muted">
        <li>
          Google Cloud Consoleでプロジェクトを作成し、<strong>Google Calendar API</strong>を有効にします。
        </li>
        <li>
          OAuth同意画面でUser Typeを「外部」、公開ステータスを「テスト」にし、自分のGoogleアカウントをテストユーザーに追加します（第三者に公開されず無料です）。
        </li>
        <li>
          「認証情報 → OAuthクライアントID」で種類「デスクトップ アプリ」を作成し、JSON（
          <code>client_secret_...json</code>
          ）をダウンロードして「JSONを選択」から読み込みます（従来のGoogle Tasks用JSONがある場合は引き継がれます）。
        </li>
        <li>
          テスト状態のトークンは7日間で期限切れになります。期限切れ表示が出たら「再認証」を押してください（GCPで「本番環境に公開」にすると、7日間で期限切れにならなくなります）。
        </li>
      </ol>
    </details>
  );

  const requestClose = (restoreFocus: boolean) => {
    if (closeBlocked) return;
    if (pendingRef.current === 'auth') {
      pendingRef.current = null;
      void cancelGoogleCalendarAuth();
    }
    if (pendingRef.current === 'sync') {
      pendingRef.current = null;
      syncAbortRef.current?.abort();
    }
    if (dialogRef.current?.open) dialogRef.current.close();
    onClose(restoreFocus);
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      aria-busy={busy}
      className="fixed inset-0 m-auto max-h-[min(85dvh,calc(100dvh-32px))] w-[min(36rem,calc(100vw-32px))] overflow-auto overscroll-contain liquid-glass rounded-[22px] border-0 bg-surface-solid p-0 text-ink [box-shadow:var(--dusk-pane-shadow),var(--shadow-dialog)] backdrop:bg-backdrop"
      onCancel={(event) => {
        event.preventDefault();
        requestClose(true);
      }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) requestClose(false);
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Tab' || !dialogRef.current) return;
        const focusables = [
          ...dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
        ].filter((el) => el.getClientRects().length > 0);
        if (!focusables.length) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (
          event.shiftKey &&
          (document.activeElement === first || document.activeElement === dialogRef.current)
        ) {
          event.preventDefault();
          last.focus({ preventScroll: true });
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus({ preventScroll: true });
        }
      }}
    >
      <div
        aria-hidden="true"
        className={`h-0.5 w-full overflow-hidden ${busy ? 'bg-line' : 'bg-transparent'}`}
      >
        {busy && (
          <span className="block h-full w-1/3 animate-curtain-bar bg-accent motion-reduce:w-full motion-reduce:animate-none" />
        )}
      </div>

      <div className="grid gap-5 p-6 max-[600px]:p-4">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 flex-wrap items-center gap-2.5">
            <h2
              id={titleId}
              className="m-0 border-0 pb-0 text-[1.25rem] leading-[1.4] font-bold"
            >
              Googleカレンダー同期
            </h2>
            {status !== null && (
              <span
                className={
                  isReady
                    ? 'inline-flex items-center rounded-full bg-accent-soft px-2.5 py-0.5 text-[0.75rem] font-semibold text-accent'
                    : 'inline-flex items-center rounded-full bg-soft px-2.5 py-0.5 text-[0.75rem] font-medium text-muted'
                }
              >
                {isReady ? resolvedCalendarSummary : '未接続'}
              </span>
            )}
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            className="min-h-11 shrink-0 whitespace-nowrap"
            disabled={closeBlocked}
            onClick={(event) => requestClose(event.detail === 0)}
          >
            閉じる
          </button>
        </header>

        {error && (
          <div className="error m-0 whitespace-pre-wrap" role="alert">
            {error}
          </div>
        )}

        {status === null && pending === 'load' ? (
          <section
            aria-label="読み込み中"
            className="grid gap-3 rounded-card bg-soft p-5"
          >
            <div className="h-4 w-28 rounded-control bg-line/70 motion-safe:animate-pulse" />
            <div className="h-11 w-full rounded-control bg-line/70 motion-safe:animate-pulse" />
            <div className="h-11 w-36 rounded-control bg-line/70 motion-safe:animate-pulse" />
          </section>
        ) : status === null ? (
          <section className="grid justify-items-start gap-3 rounded-card bg-soft p-5">
            <p className="m-0 text-[0.9375rem] text-ink">
              同期状態を取得できませんでした。もう一度お試しください。
            </p>
            <button
              type="button"
              className="primary min-h-11 whitespace-nowrap"
              disabled={busy}
              onClick={() => void refreshStatus()}
            >
              再読み込み
            </button>
          </section>
        ) : !isReady ? (
          <>
            <section
              aria-label="初期設定とログイン"
              className="grid gap-4 rounded-card bg-soft p-5"
            >
              <p className="m-0 text-[0.9375rem] text-ink">
                {!status.hasClientSecret
                  ? 'Google Cloud の認証ファイル（JSON）を読み込んでからログインしてください。'
                  : `ログインすると、専用カレンダー「${resolvedCalendarSummary}」へ学習予定を同期できます。`}
              </p>

              <div className="flex flex-wrap items-center gap-2">
                {!status.hasClientSecret ? (
                  <>
                    <button
                      type="button"
                      className="primary min-h-11 whitespace-nowrap"
                      disabled={busy}
                      onClick={() => void handleSelectSecret()}
                    >
                      JSONを選択
                    </button>
                    <button
                      type="button"
                      className="min-h-11 whitespace-nowrap"
                      disabled
                    >
                      Googleにログイン
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      className="primary min-h-11 whitespace-nowrap"
                      disabled={busy}
                      onClick={() => void handleAuth()}
                    >
                      {pending === 'auth' ? '認証中…' : 'Googleにログイン'}
                    </button>
                    {pending === 'auth' ? (
                      <button
                        type="button"
                        className="min-h-11 whitespace-nowrap"
                        onClick={handleCancelAuth}
                      >
                        キャンセル
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="min-h-11 whitespace-nowrap"
                        disabled={busy}
                        onClick={() => void handleSelectSecret()}
                      >
                        JSONを再選択
                      </button>
                    )}
                  </>
                )}
              </div>

              {!status.hasClientSecret && (
                <p className="m-0 text-[0.8125rem] text-muted">
                  先に認証ファイル（JSON）を選択するとログインできるようになります。
                </p>
              )}

              <div
                role="status"
                aria-live="polite"
                aria-atomic="true"
                className="empty:hidden text-[0.875rem] text-ink"
              >
                {pending === 'auth' &&
                  'ブラウザーが開きます。Googleアカウントで許可を完了してください。'}
              </div>
            </section>

            {setupInstructions}
          </>
        ) : (
          <>
            <section
              aria-label="同期の実行"
              className="grid gap-4 rounded-card bg-soft p-5"
            >
              <div className="grid gap-1.5">
                <span
                  id={periodLabelId}
                  className="text-[0.8125rem] font-semibold text-muted"
                >
                  同期する期間
                </span>
                <div
                  role="group"
                  aria-labelledby={periodLabelId}
                  className="flex w-fit max-w-full flex-wrap gap-1 rounded-pill border border-line bg-page p-1"
                >
                  {ALLOWED_SYNC_DAYS.map((option) => (
                    <button
                      key={option}
                      type="button"
                      className={segmentFresh(days === option)}
                      aria-pressed={days === option}
                      disabled={busy}
                      onClick={() => {
                        setDays(option);
                        if (status.hasClientSecret) {
                          void saveSettings(syncOnClose, option, calendarSummary);
                        }
                      }}
                    >
                      {option}日
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <p
                  className={`m-0 text-[0.9375rem] tabular-nums ${
                    rangeSummary ? 'font-semibold text-ink' : 'text-muted'
                  }`}
                >
                  {rangeSummary || `直近${days}日間に同期する予定はありません`}
                </p>
                <p className="m-0 text-[0.8125rem] text-muted tabular-nums">
                  {formatShortDateTime(status.lastSyncedAt)}
                </p>
              </div>

              {preview.warnings.map((w, idx) => (
                <p key={idx} className="m-0 text-[0.8125rem] text-warning">
                  {w}
                </p>
              ))}

              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  className="primary min-h-11 whitespace-nowrap"
                  disabled={!canSync}
                  onClick={() => void handleSync()}
                >
                  {pending === 'sync' ? '同期中…' : '今すぐ同期'}
                </button>
                {pending === 'sync' && (
                  <button
                    type="button"
                    className="min-h-11 whitespace-nowrap"
                    onClick={handleCancelSync}
                  >
                    キャンセル
                  </button>
                )}
              </div>

              <div
                role="status"
                aria-live="polite"
                aria-atomic="true"
                className="empty:hidden"
              >
                {pending === 'auth' ? (
                  <p className="m-0 text-[0.875rem] text-ink">
                    ブラウザーが開きます。Googleアカウントで許可を完了してください。
                  </p>
                ) : (
                  report && (
                    <div className="grid gap-2.5 rounded-control border border-accent/25 bg-accent-soft px-4 py-3 text-ink">
                      <p className="m-0 text-[0.875rem] font-semibold text-accent">
                        同期しました
                      </p>
                      <dl className="m-0 grid grid-cols-4 gap-2 tabular-nums max-[420px]:grid-cols-2">
                        <div className="min-w-0">
                          <dt className="text-[0.75rem] text-muted">新規</dt>
                          <dd className="m-0 text-[1rem] font-semibold text-ink">
                            {report.createdCount}件
                          </dd>
                        </div>
                        <div className="min-w-0">
                          <dt className="text-[0.75rem] text-muted">更新</dt>
                          <dd className="m-0 text-[1rem] font-semibold text-ink">
                            {report.updatedCount}件
                          </dd>
                        </div>
                        <div className="min-w-0">
                          <dt className="text-[0.75rem] text-muted">削除</dt>
                          <dd className="m-0 text-[1rem] font-semibold text-ink">
                            {report.deletedCount}件
                          </dd>
                        </div>
                        <div className="min-w-0">
                          <dt className="text-[0.75rem] text-muted">変更なし</dt>
                          <dd className="m-0 text-[1rem] font-semibold text-ink">
                            {report.unchangedCount}件
                          </dd>
                        </div>
                      </dl>
                      {report.warnings.map((w, idx) => (
                        <p key={idx} className="m-0 text-[0.8125rem] text-warning">
                          注意：{w}
                        </p>
                      ))}
                    </div>
                  )
                )}
              </div>
            </section>

            <details className="mt-0 border-t border-line pt-2">
              <summary className="min-h-11 content-center text-[0.9375rem] font-semibold text-ink">
                同期する予定を確認（{preview.events.length}枠）
              </summary>
              {visibleDaySummaries.length === 0 ? (
                <p className="m-0 mt-2 text-[0.875rem] text-muted">
                  対象期間に学習予定はありません。
                </p>
              ) : (
                <div className="mt-2 grid gap-3">
                  {visibleDaySummaries.map((day) => {
                    const items = eventsByDate.get(day.date) ?? [];
                    const isToday = day.date === date;
                    return (
                      <section
                        key={day.date}
                        className={`grid gap-1.5 border-t border-line pt-3 first:border-t-0 first:pt-1 ${
                          isToday
                            ? 'border-s-[3px] border-s-accent ps-3'
                            : ''
                        }`}
                      >
                        <div className="flex flex-wrap items-baseline justify-between gap-2 tabular-nums">
                          <div className="flex flex-wrap items-center gap-2">
                            <strong className="text-[0.9375rem] font-semibold text-ink">
                              {shortDayLabel(day.date)}
                            </strong>
                            {isToday && (
                              <span className="inline-flex items-center rounded-full bg-accent-soft px-2 py-0.5 text-[0.75rem] font-semibold text-accent">
                                今日
                              </span>
                            )}
                          </div>
                          <span className="text-[0.8125rem] text-muted">
                            {day.taskCount}枠 / {formatDurationJa(day.scheduledMinutes)}
                          </span>
                        </div>
                        <ul className="m-0 grid list-none gap-1 p-0">
                          {items.map((item) => {
                            const mat = matById.get(item.materialId);
                            const barColor =
                              (mat ? examColorById.get(mat.examId) : undefined) ?? 'var(--accent)';
                            return (
                              <li
                                key={item.key}
                                className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 py-1 text-[0.875rem]"
                              >
                                <span className="inline-flex min-w-0 flex-wrap items-center gap-2 wrap-anywhere">
                                  <span
                                    aria-hidden="true"
                                    className="inline-block h-3.5 w-[3px] shrink-0 rounded-full"
                                    style={{ background: barColor }}
                                  />
                                  <span className="text-[0.8125rem] text-muted tabular-nums">
                                    {item.slotsText}
                                  </span>
                                  <span
                                    className={
                                      item.complete
                                        ? 'font-semibold text-accent'
                                        : 'font-medium text-ink'
                                    }
                                  >
                                    {item.summary}
                                  </span>
                                </span>
                                <span className="shrink-0 text-[0.8125rem] text-muted tabular-nums">
                                  {item.totalMinutes}分
                                </span>
                              </li>
                            );
                          })}
                        </ul>
                      </section>
                    );
                  })}
                </div>
              )}
            </details>

            <details className="mt-0 border-t border-line pt-2">
              <summary className="min-h-11 content-center text-[0.9375rem] font-semibold text-ink">
                詳細設定・アカウント
              </summary>
              <div className="mt-3 grid gap-4 [&_.field]:mb-0">
                <label
                  htmlFor={syncOnCloseId}
                  className={`flex min-h-11 items-center gap-2.5 text-[0.875rem] select-none [&_input]:w-auto ${
                    !canSync ? 'cursor-not-allowed text-muted' : 'cursor-pointer text-ink'
                  }`}
                >
                  <input
                    id={syncOnCloseId}
                    type="checkbox"
                    className="size-4 w-auto"
                    checked={syncOnClose}
                    disabled={!canSync}
                    onChange={(event) => {
                      const checked = event.currentTarget.checked;
                      setSyncOnClose(checked);
                      void saveSettings(checked, days, calendarSummary);
                    }}
                  />
                  <span>アプリ終了時に自動で同期する</span>
                </label>

                <Field
                  label="Googleカレンダー名"
                  hint="専用サブカレンダーを使うため、メインカレンダーは変更しません。"
                >
                  <input
                    type="text"
                    value={calendarSummary}
                    disabled={busy}
                    onChange={(event) => setCalendarSummary(event.target.value)}
                    onBlur={() => {
                      if (status.hasClientSecret) {
                        void saveSettings(syncOnClose, days, calendarSummary);
                      }
                    }}
                  />
                </Field>

                <dl className="m-0 grid grid-cols-2 gap-3 text-[0.8125rem] max-[420px]:grid-cols-1">
                  <div className="min-w-0">
                    <dt className="font-semibold text-muted">認証ファイル</dt>
                    <dd className="m-0 mt-0.5 text-ink tabular-nums wrap-anywhere">
                      {status.clientIdHint || '設定済み'}
                    </dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="font-semibold text-muted">管理中の予定</dt>
                    <dd className="m-0 mt-0.5 text-ink tabular-nums">{status.trackedCount}件</dd>
                  </div>
                </dl>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className="min-h-11 whitespace-nowrap"
                    disabled={busy}
                    onClick={() => void handleAuth()}
                  >
                    {pending === 'auth' ? '認証中…' : '再認証'}
                  </button>
                  {pending === 'auth' && (
                    <button
                      type="button"
                      className="min-h-11 whitespace-nowrap"
                      onClick={handleCancelAuth}
                    >
                      キャンセル
                    </button>
                  )}
                  <button
                    type="button"
                    className="min-h-11 whitespace-nowrap"
                    disabled={busy}
                    onClick={() => void handleSelectSecret()}
                  >
                    JSONを再選択
                  </button>
                  <button
                    type="button"
                    className="min-h-11 whitespace-nowrap"
                    disabled={busy}
                    onClick={() => void handleSignOut()}
                  >
                    ログアウト
                  </button>
                  <button
                    type="button"
                    className="min-h-11 whitespace-nowrap"
                    disabled={busy}
                    onClick={() => setConfirmReset((open) => !open)}
                  >
                    同期履歴をリセット
                  </button>
                </div>

                {confirmReset && (
                  <div className="confirmation-panel m-0 grid gap-3">
                    <p className="m-0 text-[0.875rem]">
                      同期の紐付け履歴をリセットしますか？StudyPlanの学習記録やGoogleカレンダー上の予定は消えません。
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        className="min-h-11 whitespace-nowrap border-error-line text-danger"
                        disabled={busy}
                        onClick={() => void handleResetState()}
                      >
                        {pending === 'reset' ? 'リセット中…' : 'リセットする'}
                      </button>
                      <button
                        type="button"
                        className="min-h-11 whitespace-nowrap"
                        disabled={busy}
                        onClick={() => setConfirmReset(false)}
                      >
                        やめる
                      </button>
                    </div>
                  </div>
                )}

                {setupInstructions}
              </div>
            </details>
          </>
        )}
      </div>
    </dialog>
  );
}
