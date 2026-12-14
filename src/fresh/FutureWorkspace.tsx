import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { ProgressValue, Props, ScheduleViewSwitch, ShortfallDetails, duration } from '../components/common';
import { periodButton } from '../components/ui';
import { shortDate, shortDayLabel, startOfWeek, weekRangeLabel } from '../domain/calendar';
import { calendarDisplayQuantity, materialUnit } from '../domain/calendarQuantity';
import { Session, addDays } from '../domain/model';
import { displayPlanSessions } from '../domain/planDisplay';
import { currentPlanningStatus } from '../domain/progressAdjustment';
import { progressView } from '../domain/progressView';
import { remainingWork } from '../domain/remainingWork';
import { studyProgressView } from '../domain/studyProgress';
import { usePlanningClock } from '../hooks/usePlanningClock';

export interface FutureSelection {
  from: string;
  selectedOn: string;
}

function DuskRestartDisclosure({ onRestart }: { onRestart: (from: string) => Promise<void> }) {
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
      className="future-disclosure future-restart-panel mt-8 border-t border-line pt-3 [&>summary]:min-h-11 [&>summary]:cursor-pointer [&>summary]:content-center [&>summary]:text-[13px] [&>summary]:font-medium [&>summary]:text-muted hover:[&>summary]:text-ink"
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
          className="liquid-glass mt-3 max-w-[24rem] rounded-[18px] bg-surface p-5 [box-shadow:var(--dusk-pane-shadow)]"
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

export function FutureWorkspace({
  state,
  onCalendar,
  onProposal,
  onRestart,
  selection,
  initialWeek,
  onWeekChange,
  adjustmentNotice = false,
}: Props & {
  onCalendar: (date?: string, revealDay?: boolean) => void;
  onProposal: () => void;
  onRestart?: (from: string) => Promise<void>;
  adjustmentNotice?: boolean;
  selection?: FutureSelection | null;
  initialWeek?: string;
  onWeekChange?: (date: string) => void;
}) {
  const { date: reference, minute } = usePlanningClock();
  const [localSelection, setLocalSelection] = useState<FutureSelection | null>(() =>
    initialWeek ? { from: initialWeek, selectedOn: reference } : null,
  );
  const chosen = selection === undefined ? localSelection : selection;
  const currentWeek = startOfWeek(reference);
  const week = startOfWeek(chosen?.selectedOn === reference ? chosen.from : reference);
  const weekEnd = addDays(week, 6);
  const work = useMemo(() => remainingWork(state, reference, minute), [state, reference, minute]);
  const unavailableIds = new Set(
    work.flatMap((row) =>
      row.unavailable.filter((item) => !item.clockOnly).map(({ session }) => session.id),
    ),
  );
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

  const moveWeek = (date: string) => {
    setLocalSelection({ from: date, selectedOn: reference });
    onWeekChange?.(date);
  };

  const groups = new Map<string, Session[]>();
  for (const session of displayPlanSessions(state, reference)) {
    if (
      session.date < week ||
      session.date > addDays(week, 6) ||
      (session.kind === 'study' && session.count <= 0)
    ) {
      continue;
    }
    groups.set(session.date, [...(groups.get(session.date) ?? []), session]);
  }
  const quantities = new Map<string, ReturnType<typeof calendarDisplayQuantity>>();
  for (let offset = 0; offset < 7; offset++) {
    const date = addDays(week, offset);
    if (date > reference) continue;
    const quantity = calendarDisplayQuantity(state, date, reference);
    quantities.set(date, quantity);
    if (quantity.rows.length && !groups.has(date)) groups.set(date, []);
  }

  const shortfalls = state.plan?.shortfalls ?? [];
  const examColor = (examId?: string) =>
    state.settings.exams.find((exam) => exam.id === examId)?.color ?? 'var(--accent)';
  const materialExamColor = (materialId?: string) =>
    examColor(state.settings.materials.find((material) => material.id === materialId)?.examId);

  return (
    <div className="future-page [:where(&)_button]:min-h-11 [:where(&)_button]:max-w-full [:where(&)_button]:whitespace-normal [:where(&)_button]:wrap-anywhere [:where(&)_summary]:min-h-11 [:where(&)_summary]:cursor-pointer [:where(&)_summary]:py-2 [:where(&)_form]:scroll-my-3">
      <div className="future-heading mb-5 flex flex-wrap items-baseline justify-between gap-4">
        <h1 tabIndex={-1} className="mb-0">
          今後の予定
        </h1>
        <ScheduleViewSwitch
          calendar={false}
          onSwitch={() => onCalendar(week === currentWeek ? reference : week, false)}
        />
      </div>

      <div
        className="future-week mb-6 flex flex-wrap items-center justify-between gap-3 border-b border-line pb-4"
        role="group"
        aria-label="週間予定の表示範囲"
      >
        <div className="future-week-navigation flex min-w-0 flex-wrap items-center gap-2">
          <div className="future-week-range flex min-w-0 items-center gap-1">
            <button
              type="button"
              className={`shrink-0 p-3 ${periodButton}`}
              aria-label="前の週"
              onClick={() => moveWeek(addDays(week, -7))}
            >
              <ChevronLeft className="shrink-0" size={20} strokeWidth={1.75} aria-hidden="true" />
            </button>
            <time
              className="flex min-w-0 flex-wrap items-baseline justify-center gap-x-1.5 text-center wrap-anywhere"
              dateTime={week}
              aria-live="polite"
              aria-label={weekRangeLabel(week)}
            >
              <span className="future-week-year text-[15px] font-normal text-muted">{week.slice(0, 4)}</span>{' '}
              <strong className="font-dusk-display text-[19px] font-medium tabular-nums">
                {shortDate(week)}〜
                {week.slice(0, 4) !== weekEnd.slice(0, 4) && (
                  <>
                    <span className="future-week-year text-[15px] font-normal text-muted">
                      {weekEnd.slice(0, 4)}
                    </span>{' '}
                  </>
                )}
                {shortDate(weekEnd)}
              </strong>
            </time>
            <button
              type="button"
              className={`shrink-0 p-3 ${periodButton}`}
              aria-label="次の週"
              onClick={() => moveWeek(addDays(week, 7))}
            >
              <ChevronRight className="shrink-0" size={20} strokeWidth={1.75} aria-hidden="true" />
            </button>
          </div>
          <button
            type="button"
            className="min-h-11 rounded-pill border border-control bg-transparent px-4 py-2 text-[14px] font-medium text-ink"
            onClick={() => moveWeek(currentWeek)}
          >
            今日
          </button>
        </div>

        {state.proposal && (
          <button type="button" className="primary" onClick={onProposal}>
            計画案を確認
          </button>
        )}
      </div>

      <div role="status" aria-live="polite" aria-atomic="true" className="future-notice [&:not(:empty)]:my-2 text-[13px] font-medium text-accent">
        {adjustmentNotice && !needsReview ? '未消化分を調整しました' : ''}
      </div>

      {needsReview && (
        <p
          className="future-reconciliation my-2.5 flex flex-wrap items-center gap-2 rounded-[12px] bg-soft/60 px-3.5 py-2 text-[13px] text-ink wrap-anywhere"
          role="status"
        >
          <span aria-hidden="true" className="inline-block size-1.5 shrink-0 rounded-full bg-warning" />
          <span className="min-w-0 flex-1">{reviewReason || '再計画すると最新の予定に更新されます。'}</span>
        </p>
      )}

      <ShortfallDetails state={state} inWeek />

      {groups.size ? (
        <div className="divide-y divide-line">
          {[...groups]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([date, sessions]) => {
              const quantity = quantities.get(date) ?? calendarDisplayQuantity(state, date, reference);
              const isToday = date === reference;
              const isPast = date < reference;
              const rows = new Map<
                string,
                { session: Session; count: number; minutes: number; needsReview: boolean }
              >();
              for (const session of sessions) {
                const key = JSON.stringify([
                  session.kind,
                  session.materialId,
                  session.round,
                  session.examId,
                  session.fixed,
                ]);
                const existing = rows.get(key);
                rows.set(key, {
                  session,
                  count: (existing?.count ?? 0) + session.count,
                  minutes: (existing?.minutes ?? 0) + session.end - session.start,
                  needsReview: !!existing?.needsReview || unavailableIds.has(session.id),
                });
              }
              const studyTotals =
                date <= reference
                  ? quantity.rows.map((row) => ({ count: row.planned ?? row.actual, unit: row.unit }))
                  : [...rows.values()]
                      .filter(({ session }) => session.kind === 'study')
                      .map(({ session, count }) => ({
                        count,
                        unit: materialUnit(
                          state.settings.materials.find((material) => material.id === session.materialId)
                            ?.unit,
                        ),
                      }));
              const units = new Set(studyTotals.map((item) => item.unit));
              const totalCount =
                units.size === 1 ? studyTotals.reduce((sum, item) => sum + (item.count ?? 0), 0) : 0;
              const totalUnit = units.size === 1 ? [...units][0] : '';

              return (
                <section
                  key={date}
                  className={`future-day grid grid-cols-[12rem_minmax(0,1fr)] gap-x-6 gap-y-2 py-5 max-[640px]:grid-cols-[minmax(0,1fr)] max-[640px]:gap-2 ${
                    isToday ? 'border-s-2 border-s-accent ps-4 -ms-4 max-[640px]:ms-0 max-[640px]:ps-3' : ''
                  }`}
                >
                  <h2
                    className={`m-0 flex flex-col content-start items-start gap-1 text-[16px] max-[640px]:flex-row max-[640px]:flex-wrap max-[640px]:items-center max-[640px]:gap-x-3 ${
                      isPast ? 'text-muted' : 'text-ink'
                    }`}
                  >
                    <span className="inline-flex flex-wrap items-center gap-2">
                      {isToday && (
                        <span
                          aria-hidden="true"
                          className="inline-block size-2 shrink-0 rounded-full bg-accent"
                        />
                      )}
                      <time dateTime={date}>{shortDayLabel(date)}</time>
                      {isToday && (
                        <span className="future-today text-[12px] font-semibold text-accent">今日</span>
                      )}
                    </span>
                    {totalCount > 0 && (
                      <span className="text-[12px] font-medium text-muted tabular-nums">
                        計 {totalCount}
                        {totalUnit}
                      </span>
                    )}
                  </h2>

                  <ul className="m-0 min-w-0 list-none divide-y divide-line/60 p-0">
                    {date <= reference &&
                      quantity.rows.map((row) => {
                        const progress = isToday
                          ? studyProgressView(state, row, date, reference)
                          : progressView(row, date, reference);
                        const matching = sessions.filter(
                          (s) =>
                            s.kind === 'study' &&
                            s.materialId === row.materialId &&
                            s.round === row.round,
                        );
                        return (
                          <li
                            key={JSON.stringify([row.materialId, row.round, row.unit])}
                            className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 gap-y-1 py-2.5 first:pt-0 last:pb-0 text-[15px]"
                          >
                            <span className="inline-flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-0.5 wrap-anywhere">
                              <span
                                aria-hidden="true"
                                className="inline-block size-2.5 shrink-0 rounded-full"
                                style={{ background: materialExamColor(row.materialId) }}
                              />
                              <span className={isPast ? 'font-normal text-muted' : 'font-medium text-ink'}>
                                {row.name}
                              </span>
                              <span className="text-[12px] text-muted">{row.round + 1}周目</span>
                            </span>
                            <span className="future-quantity flex max-w-[15rem] flex-wrap items-baseline justify-end gap-x-2.5 gap-y-1 wrap-anywhere">
                              <ProgressValue value={progress} tone={isPast ? 'text-muted' : ''} />
                              {matching.some((s) => unavailableIds.has(s.id)) && (
                                <span className="text-[12px] font-medium text-warning">配置要確認</span>
                              )}
                              {matching.some((s) => s.fixed) && (
                                <span className="future-fixed text-[12px] text-muted">
                                  {matching.every((s) => s.fixed) ? '固定' : '一部固定'}
                                </span>
                              )}
                            </span>
                          </li>
                        );
                      })}
                    {[...rows.values()]
                      .filter(({ session }) => date > reference || session.kind === 'review')
                      .map(({ session, count, minutes, needsReview: rowNeedsReview }) => {
                        const title =
                          session.kind === 'review'
                            ? `${state.settings.exams.find((exam) => exam.id === session.examId)?.name ?? '試験'} 復習`
                            : (state.settings.materials.find((material) => material.id === session.materialId)
                                ?.name ?? session.materialId);
                        const badge = session.kind === 'review' ? null : `${session.round + 1}周目`;
                        const dotColor =
                          session.kind === 'review'
                            ? examColor(session.examId)
                            : materialExamColor(session.materialId);
                        return (
                          <li
                            key={`${session.kind}/${session.materialId}/${session.round}/${session.examId}/${session.fixed}`}
                            className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 gap-y-1 py-2.5 first:pt-0 last:pb-0 text-[15px]"
                          >
                            <span className="inline-flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-0.5 wrap-anywhere">
                              <span
                                aria-hidden="true"
                                className="inline-block size-2.5 shrink-0 rounded-full"
                                style={{ background: dotColor }}
                              />
                              <span className={isPast ? 'font-normal text-muted' : 'font-medium text-ink'}>
                                {title}
                              </span>
                              {badge && <span className="text-[12px] text-muted">{badge}</span>}
                            </span>
                            <span className="future-quantity flex max-w-[15rem] flex-wrap items-baseline justify-end gap-x-2.5 gap-y-1 wrap-anywhere">
                              <strong
                                className={`text-[16px] font-semibold tabular-nums ${
                                  isPast ? 'text-muted' : 'text-ink'
                                }`}
                              >
                                {session.kind === 'review'
                                  ? duration(minutes)
                                  : progressView(
                                      {
                                        planned: count,
                                        actual: 0,
                                        reported: false,
                                        unit:
                                          quantity.rows.find(
                                            (row) =>
                                              row.materialId === session.materialId &&
                                              row.round === session.round,
                                          )?.unit ??
                                          materialUnit(
                                            state.settings.materials.find(
                                              (material) => material.id === session.materialId,
                                            )?.unit,
                                          ),
                                      },
                                      date,
                                      reference,
                                    ).text}
                              </strong>
                              {session.fixed && (
                                <span className="future-fixed text-[12px] text-muted">固定</span>
                              )}
                              {rowNeedsReview && (
                                <span className="text-[12px] font-medium text-warning">配置要確認</span>
                              )}
                            </span>
                          </li>
                        );
                      })}
                  </ul>
                </section>
              );
            })}
        </div>
      ) : (
        <div className="liquid-glass rounded-[22px] bg-surface px-6 py-10 text-center [box-shadow:var(--dusk-pane-shadow)]">
          <p className="mb-0 text-muted">
            {shortfalls.length ? 'この週に配置済み予定はありません。' : 'この週の予定はありません。'}
          </p>
          {week !== currentWeek && (
            <button type="button" className="mt-4" onClick={() => moveWeek(currentWeek)}>
              今週の予定へ戻る
            </button>
          )}
        </div>
      )}

      {onRestart && !state.proposal && <DuskRestartDisclosure onRestart={onRestart} />}
    </div>
  );
}
