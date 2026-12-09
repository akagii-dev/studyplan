import { useGameUi } from './uiStyle';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { progressView } from '../domain/progressView';
import { studyProgressView } from '../domain/studyProgress';
import { calendarDisplayQuantity, materialUnit } from '../domain/calendarQuantity';
import { Props, duration, ProgressValue, ScheduleViewSwitch, ShortfallDetails } from '../components/common';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { shortDate, shortDayLabel, startOfWeek, weekRangeLabel } from '../domain/calendar';
import { Session, addDays } from '../domain/model';
import { remainingWork } from '../domain/remainingWork';
import { currentPlanningStatus } from '../domain/progressAdjustment';
import { displayPlanSessions } from '../domain/planDisplay';
import { usePlanningClock } from '../hooks/usePlanningClock';
import { periodButton } from '../components/ui';

export interface FutureSelection { from: string; selectedOn: string }

function FutureRestart({ onRestart }: {
  onRestart: (from: string) => Promise<void>;
}) {
  const { date: reference } = usePlanningClock();
  const game = useGameUi();
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState(reference);
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const trigger = useRef<HTMLElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const close = () => {
    if (sending) return;
    setOpen(false); setError('');
    trigger.current?.focus({ preventScroll: true });
  };
  useLayoutEffect(() => {
    if (open) input.current?.focus({ preventScroll: true });
  }, [open]);
  return <details className={`future-disclosure future-restart-panel my-4 [&>summary]:min-h-11 [&>summary]:cursor-pointer [&>summary]:content-center ${game ? '' : 'rounded-card border border-line bg-surface px-5 py-1.5 [box-shadow:var(--shadow-card)] [&>summary]:text-[13px] [&>summary]:font-semibold [&>summary]:text-ink'}`} open={open} onKeyDown={(event) => {
    if (event.key === 'Escape' && !event.defaultPrevented && open) { event.preventDefault(); close(); }
  }}>
    <summary ref={trigger} aria-disabled={sending || undefined}
      onClick={(event) => { event.preventDefault(); if (!sending) { if (open) close(); else { setDate(reference); setOpen(true); } } }}>計画を仕切り直す</summary>
    {open && <section className={game ? undefined : 'mt-1 border-t border-line pt-3 pb-3'} aria-label="計画の仕切り直し">
      <form className="future-restart grid w-[20rem] max-w-full gap-2 p-1 [&_p]:m-0 [&_p]:text-[1rem]" onSubmit={(event) => {
        event.preventDefault();
        if (sending) return;
        setSending(true); setError('');
        void onRestart(date).catch((reason) => setError(reason instanceof Error ? reason.message : String(reason)))
          .finally(() => setSending(false));
      }}>
        <label htmlFor="restart-date" className="font-semibold">開始日</label>
        <input ref={input} id="restart-date" className="min-h-11 appearance-none" type="date" required min={reference} value={date}
          onChange={(event) => setDate(event.target.value)} />
        <div className="future-restart-controls flex flex-wrap items-center gap-2">
          <button className="primary" type="submit" disabled={sending}>この日から案を作成</button>
          <button type="button" disabled={sending} onClick={close}>やめる</button>
        </div>
        {error && <p className="error" role="alert">{error}</p>}
      </form>
    </section>}
  </details>;
}
/** Year shown before a week date. */
const weekYear =
  'future-week-year text-[1rem] font-normal text-muted';
/** A material line with its quantity at the end. */
const quantityRow = (game: boolean) =>
  `grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 gap-y-1 text-[1rem] ${
    game ? 'py-1.5' : '-mx-2 rounded-control px-2 py-2 transition-colors [@media(hover:hover)]:hover:bg-soft/45 [&+li]:border-t [&+li]:border-line/50'}`;
/** Planned and recorded quantity of a line. */
const quantityText =
  'future-quantity flex max-w-[15rem] flex-wrap items-baseline justify-end gap-x-2.5 gap-y-1 wrap-anywhere';

export function Future({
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
  const game = useGameUi();
  const [localSelection, setLocalSelection] = useState<FutureSelection | null>(() => initialWeek ? { from: initialWeek, selectedOn: reference } : null);
  const chosen = selection === undefined ? localSelection : selection;
  const currentWeek = startOfWeek(reference);
  const week = startOfWeek(chosen?.selectedOn === reference ? chosen.from : reference);
  const weekEnd = addDays(week, 6);
  const work = useMemo(() => remainingWork(state, reference, minute), [state, reference, minute]);
  const unavailableIds = new Set(work.flatMap((row) => row.unavailable.filter((item) => !item.clockOnly).map(({ session }) => session.id)));
  const planningStatus = currentPlanningStatus(state);
  const needsReview = !!state.plan && (planningStatus?.status === 'blocked' || work.some((row) => !row.balanced || row.reasons.length > 0 || row.unavailable.some((item) => !item.clockOnly)));
  const reviewReason = planningStatus?.status === 'blocked' ? planningStatus.detail :
    work.flatMap((row) => [...row.reasons, ...row.unavailable.filter((item) => !item.clockOnly).map((item) => item.reason)])[0];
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
    )
      continue;
    groups.set(session.date, [...(groups.get(session.date) ?? []), session]);
  }
  // Days up to today show recorded or unreported quantities too; compute each day once.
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
    <div className="future-page game:max-w-[960px] [:where(&)_button]:min-h-11 [:where(&)_button]:max-w-full [:where(&)_button]:whitespace-normal [:where(&)_button]:wrap-anywhere [:where(&)_summary]:min-h-11 [:where(&)_summary]:cursor-pointer [:where(&)_summary]:py-2 [:where(&)_form]:scroll-my-3">
      <div className={`future-week mb-4 flex flex-wrap items-center gap-x-2 gap-y-2 ${game ? 'mb-1' : 'rounded-card border border-line bg-surface px-3.5 py-2.5 [box-shadow:var(--shadow-card)]'}`} role="group" aria-label="週間予定の表示範囲">
        <div className="future-week-navigation flex min-w-0 flex-wrap items-center gap-2">
        <div className="future-week-range flex min-w-0 items-center gap-1">
          <button className={`shrink-0 p-3 ${periodButton}`} aria-label="前の週" onClick={() => moveWeek(addDays(week, -7))}><ChevronLeft className="shrink-0" size={20} strokeWidth={1.75} aria-hidden="true" /></button>
          <time className="flex min-w-0 flex-wrap items-baseline justify-center gap-x-1.5 text-center wrap-anywhere" dateTime={week} aria-live="polite" aria-label={weekRangeLabel(week)}>
            <span className={weekYear}>{week.slice(0, 4)}</span>{' '}
            <strong className="text-[1.125rem] tabular-nums">{shortDate(week)}–{week.slice(0, 4) !== weekEnd.slice(0, 4) && <><span className={weekYear}>{weekEnd.slice(0, 4)}</span>{' '}</>}{shortDate(weekEnd)}</strong>
          </time>
          <button className={`shrink-0 p-3 ${periodButton}`} aria-label="次の週" onClick={() => moveWeek(addDays(week, 7))}><ChevronRight className="shrink-0" size={20} strokeWidth={1.75} aria-hidden="true" /></button>
        </div>
        {game
          ? <button className={`${periodButton} font-display font-black italic`} aria-label="今日" onClick={() => moveWeek(currentWeek)}><span lang="en">TODAY</span></button>
          : <button className="min-h-11 rounded-control border border-control bg-surface px-3.5 py-2 text-[.875rem] font-semibold text-ink" onClick={() => moveWeek(currentWeek)}>今日</button>}
        </div>
        <ScheduleViewSwitch calendar={false} onSwitch={() => onCalendar(week === currentWeek ? reference : week, false)} />
      </div>
      {state.proposal && <button className="primary mb-3" onClick={onProposal}>計画案を確認</button>}
      <div role="status" aria-live="polite" aria-atomic="true" className="future-notice [&:not(:empty)]:my-2">{adjustmentNotice && !needsReview ? '未消化分を調整しました' : ''}</div>
      {needsReview && <p className="future-reconciliation my-3 rounded-control border border-warning-line bg-warning-bg px-4 py-3 text-warning wrap-anywhere game:rounded-none game:border-0 game:border-s-[3px] game:border-s-warning game:bg-transparent game:px-0 game:py-0 game:ps-3 game:text-ink" role="status">
        調整未反映・要確認。現在の計画を保持しています。{reviewReason ? ` ${reviewReason}` : ''}
      </p>}
      <ShortfallDetails state={state} inWeek />
      {groups.size ? (
        <div className={game ? '' : 'overflow-hidden rounded-card border border-line bg-surface px-6 py-1 [box-shadow:var(--shadow-card)] max-[600px]:px-4'}>
        {[...groups]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([date, sessions]) => {
            const quantity = quantities.get(date) ?? calendarDisplayQuantity(state, date, reference);
            const isToday = date === reference;
            const isPast = date < reference;
            const rows = new Map<string, { session: Session; count: number; minutes: number; needsReview: boolean }>();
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
            const studyTotals = date <= reference
              ? quantity.rows.map((row) => ({ count: row.planned ?? row.actual, unit: row.unit }))
              : [...rows.values()]
                  .filter(({ session }) => session.kind === 'study')
                  .map(({ session, count }) => ({
                    count,
                    unit: materialUnit(state.settings.materials.find((material) => material.id === session.materialId)?.unit),
                  }));
            const units = new Set(studyTotals.map((item) => item.unit));
            const totalCount = units.size === 1 ? studyTotals.reduce((sum, item) => sum + (item.count ?? 0), 0) : 0;
            const totalUnit = units.size === 1 ? [...units][0] : '';
            return (
              <section
                className={`future-day grid gap-x-4 gap-y-2 py-4 [.future-day+&]:border-t [.future-day+&]:border-t-line max-[600px]:grid-cols-[minmax(0,1fr)] max-[600px]:gap-1 ${
                  game
                    ? 'grid-cols-[9.5rem_minmax(0,1fr)]'
                    : `grid-cols-[11rem_minmax(0,1fr)] ${
                        isToday ? '-mx-6 border-s-[3px] border-s-accent px-6 max-[600px]:-mx-4 max-[600px]:px-4' : ''
                      }`
                }`}
                key={date}
              >
                <h2 className={`m-0 flex flex-col content-start items-start gap-1 text-[16px] max-[600px]:flex-row max-[600px]:flex-wrap max-[600px]:items-center max-[600px]:gap-x-2 game:flex-row game:flex-wrap game:items-center game:gap-x-2 game:gap-y-1 game:font-display game:text-[18px] game:font-black game:italic ${!game && isPast ? 'text-muted' : ''}`}>
                  <span className="inline-flex flex-wrap items-center gap-2">
                    <time dateTime={date}>{shortDayLabel(date)}</time>
                    {isToday && (game
                      ? <span className="future-today ms-0 -skew-x-[12deg] bg-accent px-2 text-[.8125rem] font-display font-black italic text-on-accent"><span aria-hidden="true" lang="en">TODAY</span><span className="sr-only">今日</span></span>
                      : <span className="future-today ms-0 inline-flex items-center rounded-full bg-accent-soft px-2.5 py-0.5 text-[12px] font-semibold text-accent">今日</span>)}
                  </span>
                  {!game && totalCount > 0 && (
                    <span className="text-[12px] font-medium text-muted tabular-nums">
                      計 {totalCount}{totalUnit}
                    </span>
                  )}
                </h2>
                <ul className="m-0 min-w-0 list-none p-0">
                  {date <= reference && quantity.rows.map((row) => {
                      const progress = isToday ? studyProgressView(state, row, date, reference) : progressView(row, date, reference);
                      const matching = sessions.filter(
                        (s) =>
                          s.kind === 'study' &&
                          s.materialId === row.materialId &&
                          s.round === row.round,
                      );
                      return (
                        <li className={quantityRow(game)} key={JSON.stringify([row.materialId, row.round, row.unit])}>
                          {game ? (
                            <span className="min-w-0 wrap-anywhere">
                              {row.name} · {row.round + 1}周目
                            </span>
                          ) : (
                            <span className="inline-flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 wrap-anywhere">
                              <span aria-hidden="true" className="inline-block h-3.5 w-[3px] shrink-0 rounded-full" style={{ background: materialExamColor(row.materialId) }} />
                              <span className={isPast ? 'font-medium text-muted' : 'font-semibold text-ink'}>{row.name}</span>
                              <span className="inline-flex items-center rounded-control bg-soft px-2 py-0.5 text-[12px] font-medium text-muted">{row.round + 1}周目</span>
                            </span>
                          )}
                          <span className={quantityText}>
                            <ProgressValue value={progress} tone={!game && isPast ? 'text-muted' : ''} />
                            {matching.some((s) => unavailableIds.has(s.id)) && <span>配置要確認</span>}
                            {matching.some((s) => s.fixed) && (
                              <span className="future-fixed text-[1rem] text-muted">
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
                      const title = session.kind === 'review'
                        ? `${state.settings.exams.find((exam) => exam.id === session.examId)?.name ?? '試験'} · 復習`
                        : (state.settings.materials.find((material) => material.id === session.materialId)?.name ?? session.materialId);
                      const badge = session.kind === 'review' ? null : `${session.round + 1}周目`;
                      const barColor = session.kind === 'review' ? examColor(session.examId) : materialExamColor(session.materialId);
                      return (
                      <li className={quantityRow(game)}
                        key={`${session.kind}/${session.materialId}/${session.round}/${session.examId}/${session.fixed}`}
                      >
                        {game ? (
                          <span className="min-w-0 wrap-anywhere">
                            {badge ? `${title} · ${badge}` : title}
                          </span>
                        ) : (
                          <span className="inline-flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 wrap-anywhere">
                            <span aria-hidden="true" className="inline-block h-3.5 w-[3px] shrink-0 rounded-full" style={{ background: barColor }} />
                            <span className={isPast ? 'font-medium text-muted' : 'font-semibold text-ink'}>{title}</span>
                            {badge && <span className="inline-flex items-center rounded-control bg-soft px-2 py-0.5 text-[12px] font-medium text-muted">{badge}</span>}
                          </span>
                        )}
                        <span className={quantityText}><strong className={`text-[1.125rem] tabular-nums game:font-display game:font-black game:italic ${!game && isPast ? 'text-muted' : ''}`}>
                          {session.kind === 'review' ? duration(minutes) : progressView({
                            planned: count, actual: 0, reported: false,
                            unit: quantity.rows.find(row => row.materialId === session.materialId && row.round === session.round)?.unit ??
                              materialUnit(state.settings.materials.find((material) => material.id === session.materialId)?.unit),
                          }, date, reference).text}
                        </strong>
                        {session.fixed && <span className="future-fixed text-[1rem] text-muted">固定</span>}
                        {rowNeedsReview && <span>配置要確認</span>}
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
        <div className={game ? '' : 'rounded-card border border-line bg-surface px-6 py-8 text-center [box-shadow:var(--shadow-card)]'}>
          <p className={game ? '' : 'mb-0 text-muted'}>
            {shortfalls.length ? 'この週に配置済み予定はありません。' : 'この週の予定はありません。'}
          </p>
          {!game && week !== currentWeek && (
            <button type="button" className="mt-4" onClick={() => moveWeek(currentWeek)}>
              今週の予定へ戻る
            </button>
          )}
        </div>
      )}
      {onRestart && !state.proposal && <FutureRestart onRestart={onRestart} />}

    </div>
  );
}
