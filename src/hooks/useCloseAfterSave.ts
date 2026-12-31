import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { GoogleCalendarAuthError, GoogleCalendarCancelledError } from '../desktopGoogleCalendar';

export type ClosingPhase = false | 'saving' | 'syncing';
/** Why close-time sync failed; `authRequired` lets the dialog offer signing in again. */
export type CloseSyncError = { message: string; authRequired: boolean };

export function useCloseAfterSave(
  queue: RefObject<Promise<void>>,
  pending: RefObject<number>,
  generation: RefObject<number>,
  unconfirmed: RefObject<boolean>,
  onError: (message: string) => void,
  syncOnClose?: (onBeginSync: () => void, signal: AbortSignal) => Promise<void>,
) {
  const [closing, setClosing] = useState<ClosingPhase>(false);
  const [closeSyncError, setCloseSyncError] = useState<CloseSyncError | null>(null);
  const inFlight = useRef(false);
  const syncAbort = useRef<AbortController | null>(null);
  const syncRef = useRef(syncOnClose);
  syncRef.current = syncOnClose;

  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void getCurrentWindow()
      .onCloseRequested(async (event) => {
        if (disposed || inFlight.current) {
          event.preventDefault();
          return;
        }
        if (unconfirmed.current) {
          event.preventDefault();
          onError(
            '保存状態を確認できないため終了を中止しました。確認画面から再試行または終了を選んでください。',
          );
          return;
        }
        inFlight.current = true;
        setCloseSyncError(null);
        const started = generation.current;
        try {
          await invoke('save_window_state');
          if (pending.current) {
            setClosing('saving');
            // Wait for every queued edit, including any already-dispatched input handlers.
            while (pending.current) await queue.current;
            if (generation.current !== started) {
              event.preventDefault();
              onError(
                '保存に失敗したため終了を中止しました。保存済みの内容を確認し、最後の変更を入力し直してください。',
              );
              return;
            }
          }
          if (syncRef.current) {
            const controller = new AbortController();
            syncAbort.current = controller;
            try {
              await syncRef.current(() => setClosing('syncing'), controller.signal);
              if (pending.current) {
                setClosing('saving');
                while (pending.current) await queue.current;
              }
              if (generation.current !== started || unconfirmed.current) {
                event.preventDefault();
                onError(
                  '保存に失敗したため終了を中止しました。保存済みの内容を確認し、最後の変更を入力し直してください。',
                );
                return;
              }
            } catch (syncError) {
              event.preventDefault();
              if (generation.current !== started || unconfirmed.current) {
                onError(
                  '保存に失敗したため終了を中止しました。保存済みの内容を確認し、最後の変更を入力し直してください。',
                );
              } else if (
                !controller.signal.aborted &&
                !(syncError instanceof GoogleCalendarCancelledError)
              ) {
                setCloseSyncError({
                  message: syncError instanceof Error ? syncError.message : String(syncError),
                  authRequired: syncError instanceof GoogleCalendarAuthError,
                });
              }
            } finally {
              if (syncAbort.current === controller) syncAbort.current = null;
            }
          }
        } catch (error) {
          event.preventDefault();
          const detail = error instanceof Error ? error.message : String(error);
          onError(`保存を確認できないため終了を中止しました。${detail}`);
        } finally {
          inFlight.current = false;
          setClosing(false);
        }
        // Tauri destroys the window only after this async handler resolves without preventDefault.
      })
      .then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      })
      .catch((error) => {
        if (!disposed) {
          const detail = error instanceof Error ? error.message : String(error);
          onError(
            `終了時の保存確認を開始できませんでした。保存済みであることを確認してから終了してください。${detail}`,
          );
        }
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [queue, pending, generation, unconfirmed, onError]);

  const dismissCloseSyncError = useCallback(() => setCloseSyncError(null), []);
  const cancelCloseSync = useCallback(() => {
    syncAbort.current?.abort();
  }, []);

  return {
    closing,
    closeSyncError,
    dismissCloseSyncError,
    cancelCloseSync,
    closeWithoutSaving: async () => {
      if (!unconfirmed.current || pending.current)
        throw new Error('保存処理が終わるまでお待ちください。');
      // This bypass is available only after the user explicitly confirms the loss of unsaved input.
      await getCurrentWindow().destroy();
    },
    closeWithoutSync: async () => {
      if (pending.current || unconfirmed.current)
        throw new Error('保存処理が終わるまでお待ちください。');
      syncAbort.current?.abort();
      setCloseSyncError(null);
      await getCurrentWindow().destroy();
    },
    /** Ask to close again, so the save and sync above run once more (after signing in again). */
    retryCloseSync: async () => {
      setCloseSyncError(null);
      await getCurrentWindow().close();
    },
  };
}
