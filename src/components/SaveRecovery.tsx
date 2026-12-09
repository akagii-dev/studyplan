import { useState } from 'react';
import { lanMode } from '../runtime';

/** Dimmed full-window layer that keeps a save dialog in front of the app. */
export const saveOverlay =
  'fixed inset-0 z-1000 grid place-items-center bg-backdrop p-4 [&>section]:w-[min(500px,calc(100vw-32px))] [&>section]:rounded-card [&>section]:border [&>section]:border-line [&>section]:bg-surface [&>section]:p-6 [&>section]:text-ink [&>section]:[box-shadow:var(--shadow-dialog)] [&>section]:overscroll-contain game:[&>section]:border-2 game:[&>section]:border-ink game:[&>section]:shadow-[8px_8px_0_var(--ink)]';

export function SaveRecovery({
  checking,
  detail,
  retry,
  closeWithoutSaving,
  conflict = false,
  preserveInput = false,
}: {
  checking: boolean;
  detail: string;
  retry: () => void;
  closeWithoutSaving: () => Promise<void>;
  conflict?: boolean;
  preserveInput?: boolean;
}) {
  const [confirmClose, setConfirmClose] = useState(false);
  const [closing, setClosing] = useState(false);
  const [error, setError] = useState('');
  async function close() {
    if (closing) return;
    setClosing(true);
    try {
      await closeWithoutSaving();
    } catch (error) {
      setError(String(error));
      setClosing(false);
    }
  }
  return (
    <div className={saveOverlay} role="dialog" aria-modal="true" aria-label="保存状態の確認">
      <section className="save-recovery max-h-[calc(100dvh-48px)] overflow-auto [&_details_p]:wrap-anywhere">
        {confirmClose ? (
          <>
            <h2>保存を確認せずに終了しますか？</h2>
            <p>保存できていない変更は失われます。すでに保存された内容は残ります。</p>
            <div className="actions">
              <button autoFocus disabled={closing} onClick={() => setConfirmClose(false)}>
                戻る
              </button>
              <button disabled={closing} onClick={() => void close()}>
                {closing ? '終了しています…' : '終了する'}
              </button>
            </div>
          </>
        ) : (
          <>
            <h2>{checking ? '保存内容を確認しています…' : conflict ? '別の端末で更新されました' : '保存状態を確認できません'}</h2>
            <p>{conflict
              ? '記録欄の入力は保持します。最新を読み込むと、未保存の設定変更は取り消されます。'
              : '最後の変更を保存できたか不明です。確認できるまで編集を止めています。'}</p>
            {!conflict && <p>保存済みの内容を読み直した後、反映されていない変更は入力し直してください。</p>}
            {detail && (
              <details>
                <summary>エラーの詳細</summary>
                <p>{detail}</p>
              </details>
            )}
            <div className="actions">
              <button autoFocus className="primary" disabled={checking} onClick={retry}>
                {preserveInput ? '最新の保存内容を読み込む' : '保存済みの内容を読み直す'}
              </button>
              {!lanMode && <button disabled={checking} onClick={() => setConfirmClose(true)}>
                保存を確認せずに終了
              </button>}
            </div>
          </>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </section>
    </div>
  );
}
