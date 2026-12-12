import { ReactNode, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

const VISIBLE_MS = 9000;
const FADE_MS = 700;

/** One shared bottom-right stack so several notices never overlap. */
function toastRoot() {
  let root = document.getElementById('toast-root');
  if (!root) {
    root = document.createElement('div');
    root.id = 'toast-root';
    root.className =
      'pointer-events-none fixed right-4 bottom-4 z-50 flex w-[min(360px,calc(100vw-32px))] flex-col items-stretch gap-2 max-[700px]:bottom-[calc(76px+env(safe-area-inset-bottom,0px))]';
    document.body.append(root);
  }
  return root;
}

const tones = {
  error: {
    fresh: 'rounded-control border border-error-line bg-error-bg text-error',
    game: 'border-s-8 border-error-line bg-error-bg font-bold text-on-error-bg',
  },
  warning: {
    fresh: 'rounded-control border border-warning-line bg-warning-bg text-warning',
    game: 'border-s-8 border-warning-line bg-warning-bg font-bold text-ink',
  },
};

/**
 * A small notice in the bottom-right corner that fades out by itself.
 * Hovering or focusing it keeps it on screen; 閉じる removes it at once.
 */
export function Toast({
  tone,
  game = false,
  className = '',
  children,
  action,
  onDismiss,
}: {
  tone: 'error' | 'warning';
  game?: boolean;
  className?: string;
  children: ReactNode;
  action?: ReactNode;
  onDismiss: () => void;
}) {
  const [paused, setPaused] = useState(false);
  const [fading, setFading] = useState(false);
  const dismiss = useRef(onDismiss);
  useEffect(() => {
    dismiss.current = onDismiss;
  }, [onDismiss]);

  useEffect(() => {
    if (paused) {
      setFading(false);
      return;
    }
    const fade = window.setTimeout(() => setFading(true), VISIBLE_MS);
    const close = window.setTimeout(() => dismiss.current(), VISIBLE_MS + FADE_MS);
    return () => {
      window.clearTimeout(fade);
      window.clearTimeout(close);
    };
  }, [paused, children]);

  if (typeof document === 'undefined') return null;
  return createPortal(
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className={`pointer-events-auto flex items-start gap-2 px-3.5 py-2.5 text-[13px] backdrop-blur-md shadow-[0_6px_24px_oklch(15%_0.02_268/0.28)] transition-opacity duration-700 ease-out motion-reduce:transition-none ${
        fading ? 'opacity-0' : 'opacity-100'
      } ${tones[tone][game ? 'game' : 'fresh']} ${className}`}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setPaused(false);
      }}
    >
      <div className="grid min-w-0 flex-1 gap-1.5 [color:inherit]">
        <span className="wrap-anywhere whitespace-pre-line">{children}</span>
        {action}
      </div>
      <button
        type="button"
        className="min-h-8 shrink-0 px-2.5 py-1 text-[12px] whitespace-nowrap"
        onClick={onDismiss}
      >
        閉じる
      </button>
    </div>,
    toastRoot(),
  );
}
