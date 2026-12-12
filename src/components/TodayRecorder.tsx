import { FormEvent, ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2 } from 'lucide-react';
import { studyInputLabel } from '../domain/studyProgress';
import { Props, ProgressValue } from './common';
import { clock, remaining, today } from '../domain/model';
import { displayPlanSessions } from '../domain/planDisplay';
import { StudyRecordForm, StudyCountInput } from './StudyRecordForm';
import { useRecordInput, useStudyRecord } from '../hooks/useStudyRecord';
import { setDayOffset, todayStudyRows } from '../domain/todayProgress';
import { latestReceipt } from '../domain/progressReceipt';
import { usePlanningClock } from '../hooks/usePlanningClock';
import { ProgressReceiptView, receiptDetailLabel, receiptOutcome } from './ProgressReceiptView';
import { ClearStamp, TodayClear, useNewlyCleared } from './TodayClear';
import { useGameUi } from '../app/uiStyle';

function RecordInputDisclosure({ complete, expanded, onExpandedChange, unit, children }: {
  complete: boolean;
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  unit: string;
  children: ReactNode;
}) {
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const summaryRef = useRef<HTMLElement>(null);
  const open = !complete || expanded;
  useLayoutEffect(() => {
    if (!open && detailsRef.current?.contains(document.activeElement)) {
      summaryRef.current?.focus({ preventScroll: true });
    }
    // The native details content may remain painted during its fade, but is no longer interactive.
    const form = detailsRef.current?.querySelector('form');
    if (form) form.inert = !open;
  }, [open]);
  return <details ref={detailsRef} open={open}
    className="daily-record-input mt-0 min-w-0 @max-[700px]:col-start-2 @max-[700px]:row-span-2 @max-[700px]:row-start-1 motion-safe:[&::details-content]:opacity-0 motion-safe:[&::details-content]:[transition:opacity_var(--page-fade-duration)_var(--page-fade-easing),content-visibility_var(--page-fade-duration)_var(--page-fade-easing)_allow-discrete] motion-safe:[&[open]::details-content]:opacity-100">
    <summary className="min-h-11 content-center text-[.875rem] text-ink wrap-anywhere [&[hidden]]:hidden focus:not-focus-visible:[outline:none]" ref={summaryRef} hidden={!complete} onClick={event => {
      event.preventDefault();
      onExpandedChange(!open);
    }}>
      {unit === '問' ? '追加で解いた問題数を記録' : '追加で進めた量を記録'}
    </summary>
    {children}
  </details>;
}

/** Game UI: the material name and its round share one title style; a cleared row puts both on ink plates. */
const rowTitle = (complete: boolean) =>
  `text-[17px] font-display font-black italic ${complete ? '-rotate-[1.5deg] -skew-x-[10deg] bg-ink px-2.5 text-surface shadow-[3px_3px_0_var(--accent)]' : ''}`;

export interface RecordTarget {
  materialId: string;
  round: number;
  token: number;
}
export function TodayRecorder({ state, update, target }: Props & { target?: RecordTarget | null }) {
  const { date: clockDate, minute } = usePlanningClock();
  const game = useGameUi();
  const rows = useMemo(() => todayStudyRows(state, clockDate, game), [state, clockDate, game]);
  const activeSessions = useMemo(() => {
    const map = new Map<string, { start: number; end: number }>();
    for (const session of displayPlanSessions(state, clockDate)) {
      if (
        session.date === clockDate &&
        session.kind === 'study' &&
        session.count > 0 &&
        session.start <= minute &&
        minute < session.end
      ) {
        const id = JSON.stringify([session.materialId, session.round]);
        if (!map.has(id)) map.set(id, { start: session.start, end: session.end });
      }
    }
    return map;
  }, [state, clockDate, minute]);
  const inputRefs = useRef(new Map<string, HTMLInputElement>());
  const handled = useRef<number | null>(null);
  const outsideRef = useRef<HTMLDetailsElement>(null);
  const date = today();
  const [drafts, setDrafts] = useRecordInput<Record<string, string>>(`today/${date}/inputs`, {});
  const [additionalInputs, setAdditionalInputs] = useState<Record<string, boolean>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [savedRecord, setSavedRecord] = useState<{ id: string; count: number; unit: string } | null>(null);
  const [outsideMaterial, setOutsideMaterial] = useRecordInput('today/material', state.settings.materials[0]?.id ?? '');
  const [outsideRound, setOutsideRound] = useRecordInput('today/round', 0);
  const { busy, save: record } = useStudyRecord(update, `today/${date}`);
  const key = (materialId: string, round: number) => JSON.stringify([materialId, round]);
  const landed = useNewlyCleared(rows, (row) => key(row.materialId, row.round));
  const savedReceipt = savedRecord ? latestReceipt(state, savedRecord.id) : undefined;
  const needsAttention = savedReceipt && ['unplaced', 'review', 'failed'].includes(savedReceipt.status);
  // Game UI: points of this record, plus the login bonus when it was the day's first counted record.
  const earned = game && savedRecord ? (() => {
    const entries = state.rewards?.entries ?? [];
    const own = entries.find((e) => e.recordId === savedRecord.id);
    const first = state.records.find((r) => r.date === date && !r.cancelled && r.count > 0);
    const login = first?.id === savedRecord.id ? entries.find((e) => e.kind === 'login' && e.date === date)?.points ?? 0 : 0;
    return (own?.points ?? 0) + login;
  })() : 0;

  useEffect(() => {
    if (!target || handled.current === target.token) return;
    const row = rows.find((r) => r.materialId === target.materialId && r.round === target.round);
    const id = key(target.materialId, target.round);
    if (row) {
      setAdditionalInputs(current => ({ ...current, [id]: true }));
      setDrafts((current) => ({
        ...current,
        [id]: current[id] || String(Math.min(row.progress.prefill, remaining(state, row.materialId, row.round))),
      }));
    } else {
      if (!state.settings.materials.some(material => material.id === target.materialId && material.rounds[target.round])) return;
      setOutsideMaterial(target.materialId);
      setOutsideRound(target.round);
      if (outsideRef.current) outsideRef.current.open = true;
    }
    // AppShell restores its heading in a frame; the explicit recording target wins afterwards.
    const timer = window.setTimeout(() => {
      handled.current = target.token;
      const input = row ? inputRefs.current.get(id) :
        outsideRef.current?.querySelector<HTMLInputElement>('input[inputmode="numeric"]');
      input?.focus();
      input?.scrollIntoView({ block: 'center' });
      input?.select();
    }, 50);
    return () => window.clearTimeout(timer);
  }, [target, state]);

  const [offsetBusy, setOffsetBusy] = useState(false);
  /** Game UI: covers (or stops covering) a row's shortfall with today's extra work; records and the plan stay as they are. */
  async function offset(row: { materialId: string; round: number }, on: boolean) {
    if (offsetBusy) return;
    setOffsetBusy(true);
    try {
      await update((current) => setDayOffset(current, clockDate, row, on));
    } finally {
      setOffsetBusy(false);
    }
  }

  async function save(event: FormEvent | undefined, materialId: string, round: number) {
    event?.preventDefault();
    const id = key(materialId, round);
    setErrors((current) => ({ ...current, [id]: '' }));
    setSavedRecord(null);
    const text = drafts[id] ?? '';
    // Disabling the input while saving drops focus; a row that stays open gets it back below.
    const hadFocus = !!event && !!inputRefs.current.get(id)?.form?.contains(document.activeElement);
    try {
      const result = await record({ date, materialId, round, text });
      if (!result) return;
      setDrafts((current) => current[id] === text ? { ...current, [id]: '' } : current);
      setAdditionalInputs(current => ({ ...current, [id]: false }));
      setSavedRecord(result);
    } catch (error) {
      setErrors((current) => ({ ...current, [id]: error instanceof Error ? error.message : String(error) }));
    } finally {
      if (hadFocus) restoreInputFocus(id);
    }
  }
  /** Waits for the re-enabled input; a closed (inert) row is left to its disclosure heading. */
  function restoreInputFocus(id: string, frames = 5) {
    window.requestAnimationFrame(() => {
      const input = inputRefs.current.get(id);
      if (!input || input.form?.inert) return;
      const active = document.activeElement;
      if (active && active !== document.body) return;
      if (input.disabled) {
        if (frames > 1) restoreInputFocus(id, frames - 1);
        return;
      }
      input.focus({ preventScroll: true });
    });
  }

  const clearedCount = rows.filter((row) => row.progress.complete).length;
  const allCleared = rows.length > 0 && clearedCount === rows.length;

  return (
    <>
      {game && <TodayClear rows={rows} />}
      {!game && rows.length > 0 && (
        allCleared ? (
          <div className="daily-all-clear mb-4 flex items-center gap-2.5 rounded-control border border-accent/25 bg-accent-soft px-4 py-3 text-[1rem] font-semibold text-accent tabular-nums">
            <CheckCircle2 size={18} strokeWidth={2} aria-hidden="true" className="shrink-0" />
            <span>今日の予定をすべて完了（{rows.length}件）</span>
          </div>
        ) : (
          <p className="mb-3 text-[13px] font-semibold text-muted tabular-nums">
            今日の完了 <strong className="ms-1 text-[15px] text-ink">{clearedCount}</strong> / {rows.length}件
          </p>
        )
      )}
      {rows.length ? (
        <div className="daily-record-list border-t border-line" role="list">
          {rows.map((row) => {
            const id = key(row.materialId, row.round);
            const activeSlot = activeSessions.get(id);
            return (
              <div role="listitem" key={id} className={`daily-record-row${row.progress.complete ? ' is-complete' : ''} grid min-w-0 grid-cols-[minmax(130px,1.3fr)_minmax(160px,1fr)_minmax(185px,auto)] items-center gap-x-4 gap-y-2 border-b border-line py-4 @max-[700px]:grid-cols-[minmax(0,1fr)_auto] @max-[430px]:block`}>
                {game ? (
                  <div className="daily-record-name flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 wrap-anywhere @max-[430px]:mb-1.5">
                    <strong className={rowTitle(row.progress.complete)}>{row.materialName}</strong>
                    <span className={rowTitle(row.progress.complete)}>{row.round + 1}周目</span>
                    {activeSlot && (
                      <span className="now-row-badge font-display text-[12px] font-black italic text-accent tabular-nums">
                        いま {clock(activeSlot.start)}–{clock(activeSlot.end)}
                      </span>
                    )}
                    {row.progress.complete && <ClearStamp animate={landed.has(id)} />}
                  </div>
                ) : (
                  <div className="daily-record-name flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 wrap-anywhere @max-[430px]:mb-1.5">
                    <strong className={`text-[16px] ${row.progress.complete ? 'font-semibold text-muted' : 'text-ink'}`}>{row.materialName}</strong>
                    <span className="inline-flex items-center rounded-control bg-soft px-2 py-0.5 text-[12px] font-medium text-muted">{row.round + 1}周目</span>
                    {activeSlot && (
                      <span className="now-row-badge text-[12px] font-semibold text-accent tabular-nums">
                        いま {clock(activeSlot.start)}–{clock(activeSlot.end)}
                      </span>
                    )}
                  </div>
                )}
                <div className="daily-record-amounts flex min-w-0 flex-wrap justify-end gap-x-2.5 gap-y-1 text-right @max-[700px]:col-start-1 @max-[430px]:mb-1.5 @max-[430px]:justify-start @max-[430px]:text-left">
                  <ProgressValue value={row.progress}
                    className="justify-end @max-[430px]:justify-start [&>span]:text-muted"
                    strongClassName={`text-[16px] ${row.progress.complete ? 'inline-flex items-center gap-1 wrap-anywhere' : ''}`}
                    tone={row.progress.complete ? 'text-accent' : 'text-ink'} />
                </div>
                <RecordInputDisclosure complete={row.progress.complete} expanded={additionalInputs[id] ?? false}
                  unit={row.unit} onExpandedChange={open => setAdditionalInputs(current => ({ ...current, [id]: open }))}>
                  <form
                    className="daily-record-form flex min-w-0 items-end gap-1.5 @max-[430px]:justify-start"
                    onSubmit={(event) => void save(event, row.materialId, row.round)}
                  >
                    <label className="grid min-w-0 gap-[3px] text-[.875rem]">
                      <StudyCountInput
                        ref={(node) => {
                          if (node) inputRefs.current.set(id, node);
                          else inputRefs.current.delete(id);
                        }}
                        type="text"
                        inputMode="numeric"
                        autoComplete="off"
                        className="mt-[3px] w-[72px]"
                        value={drafts[id] ?? ''}
                        disabled={busy}
                        aria-label={`${row.materialName} ${row.round + 1}周目の${studyInputLabel(row.unit)}（${row.unit}）`}
                        onChange={(event) => {
                          setDrafts((current) => ({ ...current, [id]: event.target.value }));
                          setErrors((current) => ({ ...current, [id]: '' }));
                        }}
                      />
                    </label>
                    <span className="whitespace-nowrap pb-[11px]">{row.unit}</span>
                    <button data-submit className="primary min-h-11 whitespace-nowrap" type="submit" disabled={busy}>
                      記録
                    </button>
                  </form>
                </RecordInputDisclosure>
                {game && (row.offsetAvailable || row.offsetChosen) && (
                  <div className="col-span-full flex flex-wrap items-center gap-x-3 gap-y-1 text-[.875rem] @max-[430px]:mt-1.5">
                    {row.offsetChosen && !row.offset && <span className="text-muted">ほかの追加分が足りないため、相殺していません。</span>}
                    <button type="button" className="min-h-11" disabled={busy || offsetBusy}
                      aria-label={`${row.materialName} ${row.round + 1}周目の${row.offsetChosen ? '相殺を取り消す' : `残り${row.progress.left}${row.unit}（${row.offsetMinutes}分）を、ほかの教材の追加分で相殺する`}`}
                      onClick={() => void offset(row, !row.offsetChosen)}>
                      {row.offsetChosen ? '相殺を取り消す' : `ほかの追加分で相殺（${row.offsetMinutes}分）`}
                    </button>
                  </div>
                )}
                {errors[id] && (
                  <p className="daily-record-error col-span-full m-0 text-error @max-[430px]:mt-1.5" role="alert">
                    {errors[id]}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <p>今日の学習予定はありません。</p>
      )}
      <details className="outside-record mt-4 [&_.study-record-form]:mt-3" ref={outsideRef}>
        <summary>予定外の学習を記録</summary>
        {state.settings.materials.length ? (
          <StudyRecordForm state={state} reference={date} fixedDate busy={busy}
            value={{ date, materialId: outsideMaterial, round: outsideRound, text: drafts[key(outsideMaterial, outsideRound)] ?? '' }}
            onChange={(value) => {
              setOutsideMaterial(value.materialId); setOutsideRound(value.round);
              setDrafts((current) => ({ ...current, [key(value.materialId, value.round)]: value.text }));
              setErrors((current) => ({ ...current, [key(value.materialId, value.round)]: '' }));
            }}
            onSubmit={() => void save(undefined, outsideMaterial, outsideRound)}
            error={errors[key(outsideMaterial, outsideRound)] ?? ''} />
        ) : (
          <p>先に問題集を登録してください。</p>
        )}
      </details>
      {savedRecord && (
        <div className="daily-record-saved mt-3 text-ink" role="status">
          <p>
            {savedRecord.count}{savedRecord.unit}を記録しました。
            {earned > 0 && <strong className="ms-2 font-display font-black italic text-accent">+{earned.toLocaleString('ja-JP')}pt</strong>}
          </p>
          {needsAttention && <p>{receiptOutcome(savedReceipt)}</p>}
          {savedReceipt && (needsAttention || savedReceipt.changes.length > 0) && (
            <details>
              <summary>{receiptDetailLabel(savedReceipt)}</summary>
              <ProgressReceiptView state={state} receipt={savedReceipt} />
            </details>
          )}
        </div>
      )}
    </>
  );
}
