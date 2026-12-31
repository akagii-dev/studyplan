import { ReactNode, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';

const VISIBLE_MS = 4500;
const FADE_MS = 2500;

/** One shared bottom-right stack so several notices never overlap. */
function toastRoot() {
  let root = document.getElementById('toast-root');
  if (!root) {
    root = document.createElement('div');
    root.id = 'toast-root';
    root.className =
      'pointer-events-none fixed right-4 bottom-4 z-50 flex w-[min(320px,calc(100vw-32px))] flex-col items-stretch gap-2 max-[700px]:bottom-[calc(76px+env(safe-area-inset-bottom,0px))]';
    document.body.append(root);
  }
  return root;
}

const tones = {
  error: {
    className: 'liquid-glass rounded-[14px] bg-surface-solid text-ink [box-shadow:var(--dusk-pane-shadow)]',
    dot: 'bg-error',
  },
  warning: {
    className: 'liquid-glass rounded-[14px] bg-surface-solid text-ink [box-shadow:var(--dusk-pane-shadow)]',
    dot: 'bg-warning',
  },
};

/**
 * A small notice in the bottom-right corner that gradually fades out on its own.
 * Hovering or focusing pauses and restores opacity; 閉じる removes it at once.
 */
export function Toast({
  tone,
  className = '',
  children,
  action,
  onDismiss,
  onAutoClose,
}: {
  tone: 'error' | 'warning';
  className?: string;
  children: ReactNode;
  action?: ReactNode;
  onDismiss: () => void;
  onAutoClose?: () => void;
}) {
  const [paused, setPaused] = useState(false);
  const [fading, setFading] = useState(false);
  const autoClose = useRef(onAutoClose ?? onDismiss);
  useEffect(() => {
    autoClose.current = onAutoClose ?? onDismiss;
  }, [onAutoClose, onDismiss]);

  useEffect(() => {
    if (paused) {
      setFading(false);
      return;
    }
    const fade = window.setTimeout(() => setFading(true), VISIBLE_MS);
    const close = window.setTimeout(() => autoClose.current(), VISIBLE_MS + FADE_MS);
    return () => {
      window.clearTimeout(fade);
      window.clearTimeout(close);
    };
  }, [paused, children]);

  if (typeof document === 'undefined') return null;
  const spec = tones[tone];
  return createPortal(
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      data-toast="true"
      data-toast-phase={fading ? 'fading' : 'visible'}
      className={`pointer-events-auto flex items-start gap-2.5 px-3.5 py-2.5 text-[12px] leading-[1.45] motion-reduce:transition-none ${
        fading
          ? 'opacity-0 transition-opacity duration-[2500ms] ease-out'
          : 'opacity-100 transition-opacity duration-150 ease-out'
      } ${spec.className} ${className}`}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setPaused(false);
      }}
    >
      <span aria-hidden="true" className={`mt-1.5 inline-block size-2 shrink-0 rounded-full ${spec.dot}`} />
      <div className="grid min-w-0 flex-1 gap-1.5 [color:inherit]">
        <span className="wrap-anywhere whitespace-pre-line">{children}</span>
        {action}
      </div>
      <button
        type="button"
        aria-label="閉じる"
        className="inline-flex size-7 min-h-0 shrink-0 items-center justify-center rounded-pill border-0 bg-transparent p-0 text-muted hover:enabled:bg-soft hover:enabled:text-ink"
        onClick={onDismiss}
      >
        <X size={14} strokeWidth={1.75} aria-hidden="true" />
      </button>
    </div>,
    toastRoot(),
  );
}
