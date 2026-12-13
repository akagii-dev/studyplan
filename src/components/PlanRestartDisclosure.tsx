import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ShortfallDetails } from './common';
import { AppState } from '../domain/model';
import { currentPlanningStatus } from '../domain/progressAdjustment';
import { remainingWork } from '../domain/remainingWork';
import { usePlanningClock } from '../hooks/usePlanningClock';

/** Plan reconciliation notice, review warning, and unplaced shortfall summary shown on the schedule page. */
export function PlanStatusStrip({
  state,
  adjustmentNotice,
}: {
  state: AppState;
  adjustmentNotice?: boolean;
}) {
  const { date: reference } = usePlanningClock();
  const work = useMemo(() => remainingWork(state, reference), [state, reference]);
  const planningStatus = currentPlanningStatus(state);
  const needsReview =
    !!state.plan &&
    (planningStatus?.status === 'blocked' ||
      work.some(
        (row) =>
          !row.balanced ||
          row.reasons.length > 0 ||
          row.unavailable.some((item) => !item.clockOnly),
      ));
  const reviewReason =
    planningStatus?.status === 'blocked'
      ? planningStatus.detail
      : work.flatMap((row) => [
          ...row.reasons,
          ...row.unavailable.filter((item) => !item.clockOnly).map((item) => item.reason),
        ])[0];

  return (
    <>
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="future-notice [&:not(:empty)]:my-2 text-[13px] font-medium text-accent"
      >
        {adjustmentNotice && !needsReview ? '未消化分を調整しました' : ''}
      </div>
      {needsReview && (
        <p
          className="future-reconciliation my-2.5 flex flex-wrap items-center gap-2 rounded-[12px] bg-soft/60 px-3.5 py-2 text-[13px] text-ink wrap-anywhere game:rounded-none game:border-s-[3px] game:border-s-warning game:bg-transparent game:px-0 game:py-0 game:ps-3"
          role="status"
        >
          <span aria-hidden="true" className="inline-block size-1.5 shrink-0 rounded-full bg-warning game:hidden" />
          <span className="min-w-0 flex-1">{reviewReason || '再計画すると最新の予定に更新されます。'}</span>
        </p>
      )}
      <ShortfallDetails state={state} inWeek />
    </>
  );
}

/** Inline disclosure to propose restarting the remaining plan from a chosen start date. */
export function PlanRestartDisclosure({
  onRestart,
}: {
  onRestart: (from: string) => Promise<void>;
}) {
  const { date: reference } = usePlanningClock();
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState(reference);
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const trigger = useRef<HTMLElement>(null);
  const input = useRef<HTMLInputElement>(null);

  const close = () => {
    if (sending) return;
    setOpen(false);
    setError('');
    trigger.current?.focus({ preventScroll: true });
  };

  useLayoutEffect(() => {
    if (open) input.current?.focus({ preventScroll: true });
  }, [open]);

  return (
    <details
      className="future-disclosure future-restart-panel mt-6 border-t border-line pt-3 [&>summary]:min-h-11 [&>summary]:cursor-pointer [&>summary]:content-center [&>summary]:text-[13px] [&>summary]:font-medium [&>summary]:text-muted hover:[&>summary]:text-ink game:[&>summary]:text-ink"
      open={open}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.defaultPrevented && open) {
          event.preventDefault();
          close();
        }
      }}
    >
      <summary
        ref={trigger}
        aria-disabled={sending || undefined}
        onClick={(event) => {
          event.preventDefault();
          if (!sending) {
            if (open) close();
            else {
              setDate(reference);
              setOpen(true);
            }
          }
        }}
      >
        計画を仕切り直す
      </summary>
      {open && (
        <section
          className="liquid-glass mt-3 max-w-[24rem] rounded-[18px] bg-surface p-5 [box-shadow:var(--dusk-pane-shadow)] game:rounded-none game:border-2 game:border-ink game:shadow-[6px_6px_0_var(--ink)]"
          aria-label="計画の仕切り直し"
        >
          <form
            className="future-restart grid gap-3 [&_p]:m-0"
            onSubmit={(event) => {
              event.preventDefault();
              if (sending) return;
              setSending(true);
              setError('');
              void onRestart(date)
                .catch((reason) => setError(reason instanceof Error ? reason.message : String(reason)))
                .finally(() => setSending(false));
            }}
          >
            <label htmlFor="restart-date" className="text-[13px] font-medium text-muted">
              開始日
            </label>
            <input
              ref={input}
              id="restart-date"
              className="min-h-11 appearance-none"
              type="date"
              required
              min={reference}
              value={date}
              onChange={(event) => setDate(event.target.value)}
            />
            <div className="future-restart-controls flex flex-wrap items-center gap-2 pt-1">
              <button className="primary" type="submit" disabled={sending}>
                この日から案を作成
              </button>
              <button type="button" disabled={sending} onClick={close}>
                やめる
              </button>
            </div>
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
          </form>
        </section>
      )}
    </details>
  );
}
