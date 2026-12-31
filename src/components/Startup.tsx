import { isTauri } from '@tauri-apps/api/core';
import { RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { demoMode, lanMode } from '../runtime';
import { getLanKey, setLanKey } from '../lanStore';
import { errorMessage } from './common';

export function Startup({
  error,
  loading,
  retry,
}: {
  error: string;
  loading: boolean;
  retry: () => void;
}) {
  const desktop = isTauri();
  const canRetry = desktop || demoMode || lanMode;
  const [key, setKey] = useState(() => (lanMode ? getLanKey() : ''));
  const [keyError, setKeyError] = useState('');
  const keyRequired = !key || /接続キー|認証|401/.test(error);
  const connect = () => {
    try {
      setLanKey(key);
      setKeyError('');
      retry();
    } catch (cause) {
      setKeyError(errorMessage(cause));
    }
  };
  return (
    <main className="m-0 grid min-h-[100dvh] w-full place-items-center p-8">
      <section className="card w-[min(100%,520px)] text-left [&_button]:mt-4" aria-busy={loading}>
        <h1 className="mx-0 mt-0 mb-5 font-dusk-display text-[28px] font-semibold tracking-[-0.022em]">
          StudyPlan
        </h1>
        {!error ? (
          <p role="status" className="mb-0">学習データを読み込んでいます…</p>
        ) : (
          <>
            <h2 className="text-[19px]">{canRetry ? '学習データを開けませんでした' : 'デスクトップ版で開いてください'}</h2>
            <p>
              {desktop
                ? '保存済みのデータはそのままです。'
                : lanMode
                  ? 'Windowsの学習データに接続できません。配信PCと接続キーを確認してください。'
                  : demoMode
                    ? 'このブラウザーの保存データを確認してください。'
                    : 'StudyPlan.exeを起動すると、設定と記録を保存できます。'}
            </p>
            {lanMode && (
              <details className="startup-details mt-6 text-left" open={keyRequired}>
                <summary>接続キーを入力・変更</summary>
                <form
                  className="mt-2 grid gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    connect();
                  }}
                >
                  <label htmlFor="lan-access-key" className="text-[13px] font-medium text-muted">接続キー</label>
                  <input
                    id="lan-access-key"
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    value={key}
                    onChange={(event) => setKey(event.target.value)}
                    maxLength={64}
                  />
                  <div>
                    <button type="submit" disabled={loading}>接続する</button>
                  </div>
                </form>
                {keyError && <p className="error mt-2" role="alert">{keyError}</p>}
              </details>
            )}
            {demoMode && <p className="error" role="alert">{error}</p>}
            {canRetry && (
              <button type="button" className="primary" onClick={retry} disabled={loading}>
                <RefreshCw size={15} aria-hidden="true" />
                {loading ? '読み込み中…' : 'もう一度読み込む'}
              </button>
            )}
            {!demoMode && (
              <details className="startup-details mt-6 text-left">
                <summary>エラーの詳細</summary>
                <p className="m-0 rounded-control bg-soft p-3 text-[12px] text-ink whitespace-pre-wrap wrap-anywhere">{error}</p>
              </details>
            )}
          </>
        )}
      </section>
    </main>
  );
}
