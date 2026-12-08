import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  GoogleTasksStatus,
  authenticateGoogleTasks,
  executeGoogleTasksSync,
  importGoogleClientSecret,
  loadGoogleTasksStatus,
  pickGoogleClientSecretFile,
  resetGoogleTasksState,
  signOutGoogleTasks,
  updateGoogleTasksSettings,
  type SyncExecutionResult,
} from '../desktopGoogleTasks';
import {
  extractDesiredTasks,
  type DesiredGoogleTask,
} from '../domain/googleTasksSync';
import { AppState } from '../domain/model';
import { PlanningContext } from '../domain/planner/context';
import { usePlanningClock } from '../hooks/usePlanningClock';
import { Field, Update } from './common';

type PendingAction = 'load' | 'secret' | 'auth' | 'signout' | 'sync' | 'dryRun' | 'reset' | null;

function formatDateTime(value: string | number | null | undefined): string {
  if (!value) return '未実行';
  const d = new Date(value);
  if (!Number.isFinite(d.getTime())) return String(value);
  return d.toLocaleString('ja-JP');
}

function groupPreviewByDate(tasks: DesiredGoogleTask[]) {
  const groups = new Map<string, DesiredGoogleTask[]>();
  for (const task of tasks) {
    const list = groups.get(task.date);
    if (list) list.push(task);
    else groups.set(task.date, [task]);
  }
  return [...groups.entries()];
}

export function GoogleTasksSync({
  state,
  update,
  onClose,
}: {
  state: AppState;
  update: Update;
  onClose: (restoreFocus: boolean) => void;
}) {
  const { date, minute } = usePlanningClock();
  const titleId = useId();
  const syncOnCloseId = useId();
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const daysInitialized = useRef(false);

  const [status, setStatus] = useState<GoogleTasksStatus | null>(null);
  const [days, setDays] = useState<number>(14);
  const [listTitle, setListTitle] = useState<string>('StudyPlan');
  const [syncOnClose, setSyncOnClose] = useState<boolean>(false);
  const [pending, setPending] = useState<PendingAction>('load');
  const [error, setError] = useState<string>('');
  const [report, setReport] = useState<SyncExecutionResult | null>(null);

  const applyStatus = useCallback((next: GoogleTasksStatus) => {
    setStatus(next);
    setSyncOnClose(next.syncOnClose);
    if (!daysInitialized.current) {
      daysInitialized.current = true;
      if (next.days && [7, 14, 30].includes(next.days)) {
        setDays(next.days);
      }
      if (next.taskListTitle) {
        setListTitle(next.taskListTitle);
      }
    }
  }, []);

  const refreshStatus = useCallback(async () => {
    setPending('load');
    setError('');
    try {
      const next = await loadGoogleTasksStatus();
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
    closeButtonRef.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && pending === null) {
        event.preventDefault();
        onClose(true);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose, pending]);

  const preview = useMemo(() => {
    const context: PlanningContext = {
      date,
      minute,
      timestamp: `${date}T00:00:00.000Z`,
      idPrefix: 'gtask-preview',
    };
    return extractDesiredTasks(state, context, days);
  }, [state, date, minute, days]);

  const groupedPreview = useMemo(() => groupPreviewByDate(preview.tasks), [preview.tasks]);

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
      const next = await authenticateGoogleTasks();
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
    setPending('signout');
    try {
      const next = await signOutGoogleTasks();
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
    if (!window.confirm('同期の紐付け履歴をリセットしますか？ StudyPlan の学習記録や Google タスク自体は消えません。')) {
      return;
    }
    setError('');
    setPending('reset');
    try {
      const next = await resetGoogleTasksState();
      applyStatus(next);
      setReport(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPending(null);
    }
  }

  async function saveSettings(nextSyncOnClose: boolean, nextDays: number, nextTitle: string) {
    setError('');
    try {
      const next = await updateGoogleTasksSettings(
        nextSyncOnClose,
        nextDays,
        nextTitle.trim() || 'StudyPlan',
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
      const result = await executeGoogleTasksSync({
        state,
        update,
        date,
        minute: now.getHours() * 60 + now.getMinutes(),
        days,
        listTitle,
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

  const busy = pending !== null;
  const canSync = !!status?.hasClientSecret && !!status?.hasToken && !busy;

  return (
    <div
      className="fixed inset-0 z-30 grid place-items-center bg-[#0006] p-4"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose(false);
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-busy={busy}
        className="grid max-h-[calc(100dvh-32px)] w-[min(42rem,calc(100vw-32px))] gap-4 overflow-auto rounded-card border border-line bg-surface p-5 text-ink shadow-[0_12px_32px_#0004]"
      >
        <div className="flex flex-wrap items-start justify-between gap-2 border-b border-line pb-3">
          <div>
            <h2 id={titleId} className="m-0 border-0 pb-0 text-[1.125rem]">
              Google タスク同期
            </h2>
            <p className="m-0 mt-1 text-[12px] text-muted">
              直近の予定を Google Tasks と手動で双方向同期します（日付のみ期限・時刻はメモ欄に記載）。
            </p>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            className="min-h-11"
            disabled={busy}
            onClick={(event) => onClose(event.detail === 0)}
          >
            閉じる
          </button>
        </div>

        {error && (
          <div className="error" role="alert">
            <p className="m-0 whitespace-pre-wrap">{error}</p>
          </div>
        )}

        <div className="grid gap-2 rounded-[6px] border border-line bg-soft p-3 text-[13px]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-[650]">認証ファイル</span>
            <span>
              {status?.hasClientSecret
                ? `設定済み (${status.clientIdHint ?? ''})`
                : '未設定'}
            </span>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-[650]">Google アカウント</span>
            <span>
              {status?.hasToken ? 'ログイン済み' : '未ログイン'}
            </span>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-[650]">最終同期</span>
            <span>
              {formatDateTime(status?.lastSyncedAt)}
              {status ? `（管理中 ${status.trackedCount}件）` : ''}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="min-h-11" disabled={busy} onClick={() => void handleSelectSecret()}>
            {status?.hasClientSecret ? 'JSON を再選択' : 'JSON を選択'}
          </button>
          <button
            type="button"
            className="min-h-11"
            disabled={busy || !status?.hasClientSecret}
            onClick={() => void handleAuth()}
          >
            {pending === 'auth'
              ? 'ブラウザーで認証を完了してください…'
              : status?.hasToken
                ? '再認証'
                : 'Google にログイン'}
          </button>
          {status?.hasToken && (
            <button type="button" className="min-h-11" disabled={busy} onClick={() => void handleSignOut()}>
              ログアウト
            </button>
          )}
        </div>

        <details className="rounded-[6px] border border-line bg-surface px-3 py-2 text-[12px]">
          <summary className="min-h-10 cursor-pointer content-center font-[650]">
            初回設定の手順（Google Cloud Console・無料）
          </summary>
          <ol className="my-2 grid gap-1.5 pl-5 text-muted">
            <li>Google Cloud Console でプロジェクトを作成し、<strong>Google Tasks API</strong> を有効にします。</li>
            <li>OAuth 同意画面で User Type を「外部」、公開ステータスを「テスト」にし、自分の Google アカウントをテストユーザーに追加します（第三者に公開されず無料です）。</li>
            <li>「認証情報 → OAuth クライアント ID」で種類「デスクトップ アプリ」を作成し、JSON（<code>client_secret_...json</code>）をダウンロードして上の「JSON を選択」で読み込みます。</li>
            <li>テスト状態のトークンは 7 日間で期限切れになります。期限切れ表示が出たら「再認証」を押してください（GCP で「本番環境に公開」にすると 7 日失効はなくなります）。</li>
          </ol>
        </details>

        <div className="grid gap-3 border-t border-line pt-3 sm:grid-cols-2">
          <Field label="同期日数">
            <select
              value={days}
              disabled={busy}
              onChange={(event) => {
                const nextDays = Number(event.target.value);
                setDays(nextDays);
                if (status?.hasClientSecret) {
                  void saveSettings(syncOnClose, nextDays, listTitle);
                }
              }}
            >
              <option value={7}>7日</option>
              <option value={14}>14日（標準）</option>
              <option value={30}>30日</option>
            </select>
          </Field>
          <Field label="Google タスクリスト名">
            <input
              type="text"
              value={listTitle}
              disabled={busy}
              onChange={(event) => setListTitle(event.target.value)}
              onBlur={() => {
                if (status?.hasClientSecret) {
                  void saveSettings(syncOnClose, days, listTitle);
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
            disabled={busy || !status?.hasClientSecret || !status?.hasToken}
            onChange={(event) => {
              const checked = event.currentTarget.checked;
              setSyncOnClose(checked);
              void saveSettings(checked, days, listTitle);
            }}
          />
          <span>アプリ終了時に自動で同期する</span>
        </label>

        <div className="flex flex-wrap items-center gap-2">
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
            {pending === 'dryRun' ? '差分を確認しています…' : '差分を確認（ドライラン）'}
          </button>
          <button
            type="button"
            className="min-h-11"
            disabled={busy}
            onClick={() => void handleResetState()}
          >
            同期状態をリセット
          </button>
        </div>

        {report && (
          <div
            role="status"
            className="grid gap-2 rounded-[6px] border border-line bg-soft p-3 text-[13px]"
          >
            <strong>
              {report.dryRun ? '差分確認（ドライラン・変更なし）' : `同期完了（リスト: ${report.listTitle}）`}
            </strong>
            <p className="m-0">
              StudyPlan 反映: 完了記録 {report.recorded.length}件 / 取消 {report.cancelled.length}件
            </p>
            <p className="m-0">
              Google Tasks 反映: 新規 {report.createdCount}件 / 更新 {report.updatedCount}件 / 削除{' '}
              {report.deletedCount}件 / 変更なし {report.unchangedCount}件
            </p>
            {report.warnings.map((w, idx) => (
              <p key={idx} className="m-0 text-[12px] text-warning">
                注意: {w}
              </p>
            ))}
          </div>
        )}

        <div className="grid gap-2 border-t border-line pt-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="m-0 text-[14px]">同期対象の予定プレビュー（{days}日分・計 {preview.tasks.length}件）</h3>
          </div>
          {preview.warnings.map((w, idx) => (
            <p key={idx} className="m-0 text-[12px] text-muted">
              {w}
            </p>
          ))}
          {groupedPreview.length === 0 ? (
            <p className="m-0 text-[12px] text-muted">直近 {days} 日間の同期対象タスクはありません。</p>
          ) : (
            <div className="grid max-h-56 gap-2 overflow-auto rounded-[6px] border border-line bg-soft p-3 text-[12px]">
              {groupedPreview.map(([dayKey, items]) => (
                <div key={dayKey} className="grid gap-1">
                  <strong className="text-ink">{dayKey}</strong>
                  {items.map((item) => (
                    <div key={item.key} className="flex flex-wrap items-baseline justify-between gap-2 pl-2">
                      <span>
                        [{item.complete ? '完' : '未'}] {item.title}
                      </span>
                      <span className="text-muted tabular-nums">
                        {item.totalMinutes}分{item.slotsText ? ` (${item.slotsText})` : ''}
                      </span>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
