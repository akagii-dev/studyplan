import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  GoogleCalendarStatus,
  authenticateGoogleCalendar,
  executeGoogleCalendarSync,
  importGoogleClientSecret,
  loadGoogleCalendarStatus,
  pickGoogleClientSecretFile,
  resetGoogleCalendarState,
  signOutGoogleCalendar,
  updateGoogleCalendarSettings,
  type CalendarSyncExecutionResult,
} from '../desktopGoogleCalendar';
import {
  ALLOWED_SYNC_DAYS,
  DEFAULT_SYNC_DAYS,
  extractDesiredCalendarEvents,
  formatDurationJa,
  formatPlainScheduleList,
  type DesiredCalendarEvent,
} from '../domain/googleCalendarSync';
import { AppState } from '../domain/model';
import { PlanningContext } from '../domain/planner/context';
import { usePlanningClock } from '../hooks/usePlanningClock';
import { Field } from './common';

type PendingAction = 'load' | 'secret' | 'auth' | 'signout' | 'sync' | 'dryRun' | 'reset' | null;

const FOCUSABLE_SELECTOR =
  'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, [tabindex]:not([tabindex="-1"])';

function formatDateTime(value: string | number | null | undefined): string {
  if (!value) return '未実行';
  const d = new Date(value);
  if (!Number.isFinite(d.getTime())) return String(value);
  return d.toLocaleString('ja-JP');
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

export function GoogleCalendarSync({
  state,
  onClose,
}: {
  state: AppState;
  onClose: (restoreFocus: boolean) => void;
}) {
  const { date, minute } = usePlanningClock();
  const titleId = useId();
  const syncOnCloseId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const settingsInitialized = useRef(false);
  const copiedTimerRef = useRef<number | null>(null);

  const [status, setStatus] = useState<GoogleCalendarStatus | null>(null);
  const [days, setDays] = useState<number>(DEFAULT_SYNC_DAYS);
  const [calendarSummary, setCalendarSummary] = useState<string>('StudyPlan');
  const [syncOnClose, setSyncOnClose] = useState<boolean>(false);
  const [copied, setCopied] = useState<boolean>(false);
  const [confirmReset, setConfirmReset] = useState<boolean>(false);
  const [pending, setPending] = useState<PendingAction>('load');
  const [error, setError] = useState<string>('');
  const [report, setReport] = useState<CalendarSyncExecutionResult | null>(null);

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
      applyStatus(next);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPending(null);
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

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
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
  const beyondUnitsText = useMemo(
    () =>
      preview.beyond.totalsByUnit
        .map((u) => `${u.count.toLocaleString('ja-JP')}${u.unit}`)
        .join('・'),
    [preview.beyond.totalsByUnit],
  );

  const busy = pending !== null;
  const isReady = !!status?.hasClientSecret && !!status?.hasToken;
  const canSync = isReady && !busy;

  async function handleCopyPlainList() {
    if (busy || !preview.effectiveState.plan) return;
    setError('');
    try {
      const text = formatPlainScheduleList(preview, days);
      await navigator.clipboard.writeText(text);
      setCopied(true);
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
      copiedTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copiedTimerRef.current = null;
      }, 2000);
    } catch (cause) {
      setError(
        cause instanceof Error
          ? `クリップボードへのコピーに失敗しました: ${cause.message}`
          : 'クリップボードへのコピーに失敗しました。',
      );
    }
  }

  async function handleSelectSecret() {
    if (pending !== null) return;
    setError('');
    setPending('secret');
    try {
      const path = await pickGoogleClientSecretFile();
      if (!path) return;
      const next = await importGoogleClientSecret(path);
      applyStatus(next);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPending(null);
    }
  }

  async function handleAuth() {
    if (pending !== null) return;
    setError('');
    setPending('auth');
    try {
      const next = await authenticateGoogleCalendar();
      applyStatus(next);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPending(null);
    }
  }

  async function handleSignOut() {
    if (pending !== null) return;
    setError('');
    setConfirmReset(false);
    setPending('signout');
    try {
      const next = await signOutGoogleCalendar();
      applyStatus(next);
      setReport(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPending(null);
    }
  }

  async function handleResetState() {
    if (pending !== null) return;
    setError('');
    setPending('reset');
    try {
      const next = await resetGoogleCalendarState();
      applyStatus(next);
      setReport(null);
      setConfirmReset(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPending(null);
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
      applyStatus(next);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  async function handleSync(dryRun: boolean) {
    if (pending !== null) return;
    setError('');
    setReport(null);
    setPending(dryRun ? 'dryRun' : 'sync');
    try {
      const now = new Date();
      const result = await executeGoogleCalendarSync({
        state,
        date,
        minute: now.getHours() * 60 + now.getMinutes(),
        days,
        calendarSummary,
        dryRun,
      });
      if (!dryRun && result.status) {
        applyStatus(result.status);
      }
      setReport(result);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPending(null);
    }
  }

  const syncDaysSelect = (
    <Field label="同期日数">
      <select
        className={isReady ? 'w-auto min-w-[8.5rem]' : undefined}
        value={days}
        disabled={busy}
        onChange={(event) => {
          const nextDays = Number(event.target.value);
          setDays(nextDays);
          if (status?.hasClientSecret) {
            void saveSettings(syncOnClose, nextDays, calendarSummary);
          }
        }}
      >
        <option value={3}>3日（標準）</option>
        <option value={7}>7日</option>
        <option value={14}>14日</option>
        <option value={30}>30日</option>
      </select>
    </Field>
  );

  const setupInstructions = (
    <details className={`mt-0 ${isReady ? 'border-t border-line pt-4' : ''}`}>
      <summary className="min-h-11 content-center text-[14px] font-semibold text-ink">
        初回設定の手順（Google Cloud Console・無料）
      </summary>
      <ol className="my-2 grid gap-1.5 ps-5 text-[13px] text-muted">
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
          テスト状態のトークンは7日間で期限切れになります。期限切れ表示が出たら「再認証」を押してください（GCPで「本番環境に公開」にすると7日失効はなくなります）。
        </li>
      </ol>
    </details>
  );

  const resolvedCalendarSummary =
    status?.calendarSummary || calendarSummary.trim() || 'StudyPlan';

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      aria-busy={busy}
      className="m-auto max-h-[calc(100dvh-32px)] w-[min(40rem,calc(100vw-32px))] overflow-auto overscroll-contain rounded-card border border-line bg-surface p-0 text-ink [box-shadow:var(--shadow-dialog)] backdrop:bg-backdrop game:border-2 game:border-ink game:shadow-[8px_8px_0_var(--ink)]"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose(true);
      }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose(false);
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Tab' || !dialogRef.current) return;
        const focusables = [...dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)]
          .filter((el) => el.getClientRects().length > 0);
        if (!focusables.length) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (event.shiftKey && (document.activeElement === first || document.activeElement === dialogRef.current)) {
          event.preventDefault();
          last.focus({ preventScroll: true });
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus({ preventScroll: true });
        }
      }}
    >
      <div className="grid gap-6 p-6 max-[600px]:p-4">
        <div className="grid gap-2">
          <div className="flex items-center justify-between gap-3 border-b border-line pb-3">
            <h2 id={titleId} className="m-0 border-0 pb-0 text-[18px] leading-[1.5]">
              Googleカレンダー同期
            </h2>
            <button
              ref={closeButtonRef}
              type="button"
              className="min-h-11 shrink-0"
              disabled={busy}
              onClick={(event) => onClose(event.detail === 0)}
            >
              閉じる
            </button>
          </div>
          {busy && (
            <div aria-hidden="true" className="h-0.5 w-full overflow-hidden bg-line">
              <span className="block h-full w-1/3 animate-curtain-bar bg-accent motion-reduce:w-full motion-reduce:animate-none" />
            </div>
          )}
        </div>

        {error && (
          <div className="error" role="alert">
            <p className="m-0 whitespace-pre-wrap">{error}</p>
          </div>
        )}

        <div
          role="status"
          aria-live="polite"
          aria-atomic="true"
          className="[&:not(:empty)]:rounded-control [&:not(:empty)]:border [&:not(:empty)]:border-accent/25 [&:not(:empty)]:bg-accent-soft [&:not(:empty)]:px-4 [&:not(:empty)]:py-3 [&:not(:empty)]:text-[13px] [&:not(:empty)]:text-ink"
        >
          {report && (
            <>
              <strong className="block">
                {report.dryRun
                  ? '変更内容の確認（未反映）'
                  : `同期完了 · ${report.calendarSummary}`}
              </strong>
              <p className="m-0 mt-1 text-[13px] text-muted tabular-nums">
                新規 {report.createdCount}件 · 更新 {report.updatedCount}件 · 削除{' '}
                {report.deletedCount}件 · 変更なし {report.unchangedCount}件
              </p>
              {report.warnings.map((w, idx) => (
                <p key={idx} className="m-0 mt-1 text-[12px] text-warning">
                  注意：{w}
                </p>
              ))}
            </>
          )}
        </div>

        {isReady ? (
          <section className="grid gap-4" aria-label="同期の実行">
            <p className="m-0 text-[13px] text-muted tabular-nums">
              同期先：{resolvedCalendarSummary} · 最終同期：{formatDateTime(status?.lastSyncedAt)} · 管理中{' '}
              {status?.trackedCount ?? 0}件
            </p>
            <div className="flex flex-wrap items-end gap-3 [&_.field]:mb-0">
              {syncDaysSelect}
              <button
                type="button"
                className="primary min-h-11"
                disabled={!canSync}
                onClick={() => void handleSync(false)}
              >
                {pending === 'sync' ? '同期しています…' : '今すぐ同期'}
              </button>
              <button
                type="button"
                className="min-h-11"
                disabled={!canSync}
                onClick={() => void handleSync(true)}
              >
                {pending === 'dryRun' ? '確認しています…' : '変更内容を確認'}
              </button>
            </div>
          </section>
        ) : (
          <section className="grid gap-3" aria-label="初期設定とログイン">
            <p className="m-0 text-[13px] text-muted">
              {!status?.hasClientSecret
                ? '認証ファイル（JSON）を選択し、Googleにログインしてください。'
                : 'Googleにログインすると、専用サブカレンダーへ学習予定を同期できます。'}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className={!status?.hasClientSecret ? 'primary min-h-11' : 'min-h-11'}
                disabled={busy}
                onClick={() => void handleSelectSecret()}
              >
                {status?.hasClientSecret ? 'JSONを再選択' : 'JSONを選択'}
              </button>
              <button
                type="button"
                className={status?.hasClientSecret ? 'primary min-h-11' : 'min-h-11'}
                disabled={busy || !status?.hasClientSecret}
                onClick={() => void handleAuth()}
              >
                {pending === 'auth'
                  ? 'ブラウザーで認証を完了してください…'
                  : 'Googleにログイン'}
              </button>
            </div>
            {setupInstructions}
          </section>
        )}

        <section className="grid gap-3 border-t border-line pt-5" aria-label="同期対象の一覧">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="m-0 text-[14px] tabular-nums">
              同期対象（{days}日分 · {preview.events.length}枠）
            </h3>
            <button
              type="button"
              className="min-h-11"
              disabled={busy || !preview.effectiveState.plan}
              onClick={() => void handleCopyPlainList()}
            >
              {copied ? 'コピーしました' : '一覧をコピー'}
            </button>
          </div>
          {preview.warnings.map((w, idx) => (
            <p key={idx} className="m-0 text-[12px] text-muted">
              {w}
            </p>
          ))}
          {visibleDaySummaries.length === 0 ? (
            <p className="m-0 text-[13px] text-muted">
              直近{days}日間の同期対象はありません。
            </p>
          ) : (
            <div className="grid gap-3">
              {visibleDaySummaries.map((day) => {
                const items = eventsByDate.get(day.date) ?? [];
                return (
                  <div
                    key={day.date}
                    className="grid gap-1.5 border-t border-line pt-3 first:border-t-0 first:pt-0"
                  >
                    <div className="flex flex-wrap items-baseline justify-between gap-2 text-[13px] tabular-nums">
                      <strong className="font-semibold text-ink">{day.date}</strong>
                      <span className="text-[12px] text-muted">
                        {day.taskCount}枠 · {day.scheduledMinutes}分
                        {day.marginMinutes !== null ? ` · 余白 ${day.marginMinutes}分` : ''}
                      </span>
                    </div>
                    <ul className="m-0 grid list-none gap-1 p-0">
                      {items.map((item) => (
                        <li
                          key={item.key}
                          className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 ps-2 text-[13px]"
                        >
                          <span className="min-w-0 wrap-anywhere">
                            <span className="me-2 text-[12px] text-muted tabular-nums">
                              {item.slotsText}
                            </span>
                            <span className={item.complete ? 'font-semibold text-accent' : 'text-ink'}>
                              {item.summary}
                            </span>
                          </span>
                          <span className="shrink-0 text-[12px] text-muted tabular-nums">
                            {item.totalMinutes}分
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <section className="grid gap-2 border-t border-line pt-5" aria-label="対象期間以降の残量">
          <h3 className="m-0 text-[14px]">{days + 1}日目以降の残量</h3>
          {preview.beyond.totalSessions === 0 && preview.beyond.shortfalls.length === 0 ? (
            <p className="m-0 text-[13px] text-muted">
              {preview.beyond.fromDate}〜 の残り予定はありません。
            </p>
          ) : (
            <div className="grid gap-2">
              <p className="m-0 text-[13px] font-semibold text-ink tabular-nums">
                {preview.beyond.fromDate}〜 の残量：{beyondUnitsText || '0'} · 約
                {formatDurationJa(preview.beyond.totalMinutes)}（
                {preview.beyond.totalSessions.toLocaleString('ja-JP')}枠 /{' '}
                {preview.beyond.items.length}項目）
              </p>
              {preview.beyond.shortfalls.length > 0 && (
                <p className="m-0 text-[12px] text-warning">
                  未配置あり：
                  {preview.beyond.shortfalls
                    .map(
                      (sh) =>
                        `${sh.materialName}${sh.multiRound ? ` ${sh.round + 1}周目` : ''} ${sh.count.toLocaleString('ja-JP')}${sh.unit}`,
                    )
                    .join(' ／ ')}
                </p>
              )}
              {preview.beyond.items.length > 0 && (
                <details className="mt-0">
                  <summary className="min-h-11 content-center font-semibold text-ink">
                    内訳を表示（{preview.beyond.items.length}件）
                  </summary>
                  <ul className="m-0 mt-1 grid list-none gap-1.5 border-t border-line p-0 pt-2 text-[13px]">
                    {preview.beyond.items.map((item) => (
                      <li
                        key={`${item.materialId}|${item.round}`}
                        className="flex flex-wrap items-baseline justify-between gap-2 ps-1"
                      >
                        <span>
                          {item.materialName}
                          {item.multiRound ? ` ${item.round + 1}周目` : ''}
                        </span>
                        <span className="text-[12px] text-muted tabular-nums">
                          {item.count.toLocaleString('ja-JP')}
                          {item.unit}（約{formatDurationJa(item.minutes)} / {item.sessionCount}枠）
                        </span>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          )}
        </section>

        <details className="mt-0 border-t border-line pt-4">
          <summary className="min-h-11 content-center text-[14px] font-semibold text-ink">
            接続・詳細設定
          </summary>
          <div className="mt-3 grid gap-4 [&_.field]:mb-0">
            <dl className="m-0 grid gap-2 text-[13px]">
              <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-line pb-2">
                <dt className="font-semibold text-ink">認証ファイル</dt>
                <dd className="m-0 text-muted tabular-nums">
                  {status?.hasClientSecret
                    ? `設定済み (${status.clientIdHint ?? ''})`
                    : '未設定'}
                </dd>
              </div>
              <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-line pb-2">
                <dt className="font-semibold text-ink">Googleアカウント</dt>
                <dd className="m-0 text-muted">{status?.hasToken ? 'ログイン済み' : '未ログイン'}</dd>
              </div>
              <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-line pb-2">
                <dt className="font-semibold text-ink">同期先カレンダー</dt>
                <dd className="m-0 text-muted">
                  {status?.calendarSummary
                    ? status.calendarSummary
                    : `${resolvedCalendarSummary}（初回同期時に自動作成）`}
                </dd>
              </div>
            </dl>

            <div className={`grid gap-3 ${!isReady ? 'sm:grid-cols-2' : ''}`}>
              {!isReady && syncDaysSelect}
              <Field
                label="Googleカレンダー名"
                hint="専用サブカレンダーを使うため、メインカレンダーの予定は変更しません。"
              >
                <input
                  type="text"
                  value={calendarSummary}
                  disabled={busy}
                  onChange={(event) => setCalendarSummary(event.target.value)}
                  onBlur={() => {
                    if (status?.hasClientSecret) {
                      void saveSettings(syncOnClose, days, calendarSummary);
                    }
                  }}
                />
              </Field>
            </div>

            <label
              htmlFor={syncOnCloseId}
              className="flex min-h-11 cursor-pointer items-center gap-2.5 text-[13px] select-none [&_input]:w-auto"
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

            <div className="flex flex-wrap items-center gap-2">
              {isReady && (
                <>
                  <button
                    type="button"
                    className="min-h-11"
                    disabled={busy}
                    onClick={() => void handleSelectSecret()}
                  >
                    JSONを再選択
                  </button>
                  <button
                    type="button"
                    className="min-h-11"
                    disabled={busy || !status?.hasClientSecret}
                    onClick={() => void handleAuth()}
                  >
                    {pending === 'auth' ? 'ブラウザーで認証を完了してください…' : '再認証'}
                  </button>
                  <button
                    type="button"
                    className="min-h-11"
                    disabled={busy}
                    onClick={() => void handleSignOut()}
                  >
                    ログアウト
                  </button>
                </>
              )}
              <button
                type="button"
                className="min-h-11"
                disabled={busy}
                onClick={() => setConfirmReset((open) => !open)}
              >
                同期履歴をリセット
              </button>
            </div>

            {confirmReset && (
              <div className="grid gap-2 border-s-[3px] border-s-warning ps-3 text-[13px]">
                <p className="m-0 text-ink">
                  同期の紐付け履歴をリセットしますか？StudyPlanの学習記録やGoogleカレンダー上の予定は消えません。
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    className="primary min-h-11"
                    disabled={busy}
                    onClick={() => void handleResetState()}
                  >
                    {pending === 'reset' ? 'リセットしています…' : 'リセットを実行'}
                  </button>
                  <button
                    type="button"
                    className="min-h-11"
                    disabled={busy}
                    onClick={() => setConfirmReset(false)}
                  >
                    やめる
                  </button>
                </div>
              </div>
            )}

          </div>
        </details>
        {isReady && setupInstructions}
      </div>
    </dialog>
  );
}
