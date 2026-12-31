import {
  FormEvent,
  ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { CheckCircle2, ChevronRight, Pencil } from 'lucide-react';
import { ProgressValue, Props, ShortfallToast, duration } from '../components/common';
import { PartialOffsetPicker } from '../components/PartialOffsetPicker';
import { ProgressReceiptView, receiptDetailLabel, receiptOutcome } from '../components/ProgressReceiptView';
import { StudyCountInput, StudyRecordForm } from '../components/StudyRecordForm';
export interface RecordTarget {
  materialId: string;
  round: number;
  token: number;
}
import { Session, remaining, weekday } from '../domain/model';
import { todayScheduleItems } from '../domain/nowSchedule';
import { stalePlan } from '../domain/planAudit';
import { applyRecordedOffsets } from '../domain/planning';
import { currentPlanReconciliation, currentProgressAdjustment } from '../domain/progressAdjustment';
import { latestReceipt } from '../domain/progressReceipt';
import { studyInputLabel } from '../domain/studyProgress';
import { currentTerms, parallelMaterialLimit, termItemLabel } from '../domain/terms';
import { todayStudyRows } from '../domain/todayProgress';
import {
  evaluatePartialOffsets,
  offsetMinutesTenths,
  todayOffsetTargets,
  todayRecordedSurplus,
  type PartialOffsetSpec,
} from '../domain/todayScheduleEdit';
import { usePlanningClock } from '../hooks/usePlanningClock';
import {
  StudyRecordMemory,
  deleteRecordInput,
  useRecordInput,
  useStudyRecord,
} from '../hooks/useStudyRecord';
import { Page } from '../app/navigation';
import { DuskTimeline } from './DuskTimeline';

const weekdays = ['日', '月', '火', '水', '木', '金', '土'];
// Frosted-glass island shared by the record list, the memo and the timeline (see glass opacity in settings).
// Quiet inline notice inside an island: slim recessed strip with reason-first copy and a small amber dot.
const ADJUSTMENT =
  'daily-adjustment mt-4 flex flex-wrap items-center justify-between gap-2.5 rounded-[12px] bg-soft/60 px-3.5 py-2.5 text-[13px] text-ink';
const ADJUSTMENT_DOT = 'me-2 inline-block size-1.5 rounded-full bg-warning align-middle';
const ISLAND = 'liquid-glass rounded-[22px] bg-surface [box-shadow:var(--dusk-pane-shadow)]';

function RecordDisclosure({
  complete,
  expanded,
  onExpandedChange,
  unit,
  children,
}: {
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
    const form = detailsRef.current?.querySelector('form');
    if (form) form.inert = !open;
  }, [open]);
  return (
    <details
      ref={detailsRef}
      open={open}
      className="daily-record-input mt-0 min-w-0 motion-safe:[&::details-content]:opacity-0 motion-safe:[&::details-content]:[transition:opacity_var(--page-fade-duration)_var(--page-fade-easing),content-visibility_var(--page-fade-duration)_var(--page-fade-easing)_allow-discrete] motion-safe:[&[open]::details-content]:opacity-100"
    >
      <summary
        ref={summaryRef}
        hidden={!complete}
        className="min-h-11 content-center text-[13px] font-medium text-muted hover:text-ink wrap-anywhere [&[hidden]]:hidden focus:not-focus-visible:[outline:none]"
        onClick={(event) => {
          event.preventDefault();
          onExpandedChange(!open);
        }}
      >
        {unit === '問' ? '追加で解いた問題数を記録' : '追加で進めた量を記録'}
      </summary>
      {children}
    </details>
  );
}

function DuskNoteSection({ state, update }: Props) {
  const memory = useContext(StudyRecordMemory);
  const saved = state.studyNote ?? { nextTerm: '', memo: '' };
  const [memo, setMemo] = useRecordInput('study-memo', saved.memo);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const changed = memo !== saved.memo;
  const settings = state.plan?.settingsSnapshot ?? state.settings;
  const limit = parallelMaterialLimit(settings);
  const { current, next, parallel } = currentTerms({ ...state, settings });

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const revision = memory?.revisions.get('study-memo');
    setBusy(true);
    setError('');
    try {
      await update((currentState) => ({
        ...currentState,
        studyNote: { nextTerm: currentState.studyNote?.nextTerm ?? '', memo },
      }));
      if (memory && memory.revisions.get('study-memo') === revision) {
        deleteRecordInput(memory, 'study-memo');
      }
    } catch {
      setError('保存できませんでした。入力を保持しています。');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className={`study-note mt-6 px-6 py-5 max-[520px]:px-4 max-[520px]:py-4 ${ISLAND}`}
      onSubmit={(event) => void save(event)}
      aria-label="ターム・メモ"
    >
      {limit && (
        <div
          className="study-term mb-6 border-b border-line pb-5"
          role="group"
          aria-label="ターム"
        >
          <dl className="m-0 grid gap-2 text-[13px]">
            {current && (
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                <dt className="font-medium text-accent">現在のターム：</dt>
                <dd className="m-0 font-semibold text-ink wrap-anywhere">
                  {current.items.map(termItemLabel).join('、')}
                </dd>
              </div>
            )}
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
              <dt className="font-medium text-muted">次のターム：</dt>
              <dd className="m-0 font-medium text-ink wrap-anywhere">
                {next ? next.items.map(termItemLabel).join('、') : current ? 'なし（最後のターム）' : 'なし'}
              </dd>
            </div>
            {parallel.length > 0 && (
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                <dt className="font-medium text-muted">並行：</dt>
                <dd className="m-0 font-medium text-ink wrap-anywhere">
                  {parallel.map(termItemLabel).join('、')}
                </dd>
              </div>
            )}
          </dl>
        </div>
      )}

      <div className="grid gap-2">
        <label htmlFor="dusk-study-memo" className="text-[13px] font-medium text-muted">
          メモ
        </label>
        <textarea
          id="dusk-study-memo"
          name="studyMemo"
          rows={2}
          maxLength={4000}
          className="resize-y"
          value={memo}
          onChange={(event) => setMemo(event.target.value)}
        />
        <div className="mt-1 flex items-center gap-3">
          <button type="submit" disabled={busy} className="min-h-10 px-4 py-1.5 text-[13px]">
            {busy ? '保存中…' : '保存'}
          </button>
          {changed && <span className="text-[12px] font-medium text-warning">未保存</span>}
        </div>
        {error && (
          <p role="alert" className="error m-0 mt-2">
            {error}
          </p>
        )}
      </div>
    </form>
  );
}

export function TodayWorkspace({
  state,
  update,
  navigate,
  onReview,
  recordTarget,
  onRecord,
}: Props & {
  navigate: (page: Page) => void;
  onReview: () => void;
  recordTarget?: RecordTarget | null;
  onRecord?: (session: Session) => void;
}) {
  const { date: clockDate, minute } = usePlanningClock();
  const rows = useMemo(() => todayStudyRows(state, clockDate, false), [state, clockDate]);
  const todayItems = useMemo(() => todayScheduleItems(state, clockDate), [state, clockDate]);

  const inputRefs = useRef(new Map<string, HTMLInputElement>());
  const handled = useRef<number | null>(null);
  const outsideRef = useRef<HTMLDetailsElement>(null);
  const date = clockDate;
  const [drafts, setDrafts] = useRecordInput<Record<string, string>>(`today/${date}/inputs`, {});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [savedRecord, setSavedRecord] = useState<{
    id: string;
    count: number;
    unit: string;
    offsetSummary?: string;
  } | null>(null);
  const [outsideMaterial, setOutsideMaterial] = useRecordInput(
    'today/material',
    state.settings.materials[0]?.id ?? '',
  );
  const [outsideRound, setOutsideRound] = useRecordInput('today/round', 0);
  const [outsideOffsets, setOutsideOffsets] = useState<Record<string, string>>({});
  const [rowOffsets, setRowOffsets] = useState<Record<string, Record<string, string>>>({});
  const [recordedOffsets, setRecordedOffsets] = useState<Record<string, string>>({});
  const [offsetBusy, setOffsetBusy] = useState(false);
  const [offsetError, setOffsetError] = useState('');
  const [offsetNotice, setOffsetNotice] = useState<{
    summary: string;
    shortfallCount: number;
  } | null>(null);
  const [additionalInputs, setAdditionalInputs] = useState<Record<string, boolean>>({});
  const { busy: recordBusy, save: record } = useStudyRecord(update, `today/${date}`);
  const busy = recordBusy || offsetBusy;

  const key = (materialId: string, round: number) => JSON.stringify([materialId, round]);
  const savedReceipt = savedRecord ? latestReceipt(state, savedRecord.id) : undefined;
  const needsAttention =
    !!savedReceipt && ['unplaced', 'review', 'failed'].includes(savedReceipt.status);

  useEffect(() => {
    if (!state.settings.materials.some((material) => material.id === outsideMaterial)) {
      setOutsideMaterial(state.settings.materials[0]?.id ?? '');
      setOutsideRound(0);
    }
  }, [state.settings.materials, outsideMaterial]);

  useEffect(() => {
    if (!recordTarget) return;
    if (handled.current === recordTarget.token) return;
    handled.current = recordTarget.token;
    const id = key(recordTarget.materialId, recordTarget.round);
    const row = rows.find(
      (item) => item.materialId === recordTarget.materialId && item.round === recordTarget.round,
    );
    if (!row) {
      setOutsideMaterial(recordTarget.materialId);
      setOutsideRound(recordTarget.round);
      setOutsideOffsets({});
      if (outsideRef.current) outsideRef.current.open = true;
      const timer = window.setTimeout(() => {
        const input = outsideRef.current?.querySelector<HTMLInputElement>('input[inputmode="numeric"]');
        input?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        input?.focus({ preventScroll: true });
      }, 50);
      return () => window.clearTimeout(timer);
    }
    const suggested = String(Math.min(row.progress.prefill, remaining(state, recordTarget.materialId, recordTarget.round)));
    setAdditionalInputs((current) => ({ ...current, [id]: true }));
    setDrafts((current) => ({ ...current, [id]: current[id] || suggested }));
    setErrors((current) => ({ ...current, [id]: '' }));
    const timer = window.setTimeout(() => {
      const input = inputRefs.current.get(id);
      input?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      input?.focus({ preventScroll: true });
      input?.select();
    }, 50);
    return () => window.clearTimeout(timer);
  }, [recordTarget, state]);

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

  async function save(
    event: FormEvent | undefined,
    materialId: string,
    round: number,
    offsets?: readonly PartialOffsetSpec[],
    offsetSummary?: string,
  ) {
    event?.preventDefault();
    if (offsetBusy) return;
    const id = key(materialId, round);
    setErrors((current) => ({ ...current, [id]: '' }));
    setSavedRecord(null);
    setOffsetNotice(null);
    const text = drafts[id] ?? '';
    const hadFocus = !!event && !!inputRefs.current.get(id)?.form?.contains(document.activeElement);
    try {
      const result = await record({ date, materialId, round, text }, undefined, offsets);
      if (!result) return;
      setDrafts((current) => (current[id] === text ? { ...current, [id]: '' } : current));
      setAdditionalInputs((current) => ({ ...current, [id]: false }));
      if (offsets?.length) setOutsideOffsets({});
      setRowOffsets((current) => {
        if (!(id in current)) return current;
        const next = { ...current };
        delete next[id];
        return next;
      });
      setSavedRecord({ ...result, ...(offsets?.length && offsetSummary ? { offsetSummary } : {}) });
    } catch (err) {
      setErrors((current) => ({
        ...current,
        [id]: err instanceof Error ? err.message : String(err),
      }));
    } finally {
      if (hadFocus) restoreInputFocus(id);
    }
  }

  const canPartialOffset =
    !!state.plan && !state.proposal && !stalePlan(state.plan, state.settings);

  const allOffsetTargets = useMemo(() => todayOffsetTargets(state, date), [state, date]);
  const recordedSurplus = useMemo(() => todayRecordedSurplus(state, date), [state, date]);

  const recordedOffsetPlan = useMemo(() => {
    if (!canPartialOffset || recordedSurplus.remainingTenths <= 0 || allOffsetTargets.length === 0) {
      return null;
    }
    return evaluatePartialOffsets(
      allOffsetTargets,
      recordedSurplus.remainingTenths,
      recordedOffsets,
    );
  }, [canPartialOffset, recordedSurplus, allOffsetTargets, recordedOffsets]);

  const rowOffsetPlans = useMemo(() => {
    const map = new Map<string, ReturnType<typeof evaluatePartialOffsets>>();
    if (!canPartialOffset || allOffsetTargets.length === 0) return map;
    for (const row of rows) {
      const id = key(row.materialId, row.round);
      const editable = !row.progress.complete || (additionalInputs[id] ?? false);
      if (!editable || row.minutesPerUnit <= 0) continue;
      const rawText = (drafts[id] ?? '').trim();
      const parsed = /^\d+$/.test(rawText) ? Number(rawText) : 0;
      const rem = remaining(state, row.materialId, row.round);
      const validTyped = parsed >= 1 && parsed <= rem ? parsed : 0;
      const ownLeft = Math.max(0, row.progress.left ?? 0);
      const extraCount = Math.max(0, validTyped - ownLeft);
      const budgetTenths = offsetMinutesTenths(extraCount, row.minutesPerUnit);
      if (budgetTenths <= 0) continue;
      const targets = allOffsetTargets.filter(
        (target) => !(target.materialId === row.materialId && target.round === row.round),
      );
      if (targets.length === 0) continue;
      map.set(id, evaluatePartialOffsets(targets, budgetTenths, rowOffsets[id] ?? {}));
    }
    return map;
  }, [canPartialOffset, allOffsetTargets, rows, additionalInputs, drafts, state, rowOffsets]);

  async function applySurplusOffset(event: FormEvent) {
    event.preventDefault();
    if (
      busy ||
      !recordedOffsetPlan ||
      recordedOffsetPlan.error ||
      recordedOffsetPlan.activeOffsets.length === 0
    ) {
      return;
    }
    const activeOffsets = recordedOffsetPlan.activeOffsets;
    const summary = recordedOffsetPlan.summaryLabel;
    setOffsetBusy(true);
    setOffsetError('');
    setOffsetNotice(null);
    setSavedRecord(null);
    let shortfallCount = 0;
    try {
      await update((current) => {
        const next = applyRecordedOffsets(current, date, activeOffsets);
        shortfallCount = next.plan?.shortfalls.reduce((n, s) => n + s.count, 0) ?? 0;
        return next;
      });
      setRecordedOffsets({});
      setOffsetNotice({ summary, shortfallCount });
    } catch (err) {
      setOffsetError(err instanceof Error ? err.message : String(err));
    } finally {
      setOffsetBusy(false);
    }
  }

  const materialExamColor = (materialId: string) => {
    const material = state.settings.materials.find((item) => item.id === materialId);
    return state.settings.exams.find((exam) => exam.id === material?.examId)?.color ?? 'var(--accent)';
  };

  const outsideOffsetTargets = useMemo(
    () =>
      allOffsetTargets.filter(
        (target) => !(target.materialId === outsideMaterial && target.round === outsideRound),
      ),
    [allOffsetTargets, outsideMaterial, outsideRound],
  );

  const outsideOffsetPlan = useMemo(() => {
    const mat = state.settings.materials.find((item) => item.id === outsideMaterial);
    if (!mat?.rounds[outsideRound] || !state.plan || state.proposal || stalePlan(state.plan, state.settings)) {
      return null;
    }
    const rem = remaining(state, mat.id, outsideRound);
    const rawText = (drafts[key(outsideMaterial, outsideRound)] ?? '').trim();
    const parsed = /^\d+$/.test(rawText) ? Number(rawText) : 0;
    const validTyped = parsed >= 1 && parsed <= rem ? parsed : 0;
    const ownRow = rows.find((r) => r.materialId === outsideMaterial && r.round === outsideRound);
    const ownLeft = ownRow ? Math.max(0, ownRow.progress.left ?? 0) : 0;
    const extraCount = Math.max(0, validTyped - ownLeft);
    const unitMin =
      state.plan.settingsSnapshot?.materials.find((m) => m.id === mat.id)?.rounds[outsideRound]
        ?.minutes ??
      mat.rounds[outsideRound]?.minutes ??
      0;
    const budgetTenths = offsetMinutesTenths(extraCount, unitMin);
    if (budgetTenths <= 0 || outsideOffsetTargets.length === 0) return null;
    return evaluatePartialOffsets(outsideOffsetTargets, budgetTenths, outsideOffsets);
  }, [state, outsideMaterial, outsideRound, drafts, rows, outsideOffsetTargets, outsideOffsets]);

  if (!state.plan) {
    return (
      <div className="daily-page max-w-[680px]">
        <h1 tabIndex={-1} className="mb-2">
          今日
        </h1>
        <p className="mb-6">試験日・教材・勉強できる時間を入れると、毎日の予定を自動で組み立てます。</p>
        <div className="liquid-glass rounded-[22px] bg-surface p-7 [box-shadow:var(--dusk-pane-shadow)]">
          <h2 className="mb-2">学習計画をつくる</h2>
          <p className="mb-5">最初の設定を終えると、今日の記録と1日のタイムラインがここに並びます。</p>
          <button type="button" className="primary" onClick={() => navigate('setup')}>
            設定を始める <ChevronRight size={16} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
        <DuskNoteSection state={state} update={update} />
      </div>
    );
  }

  const reconciliation = currentPlanReconciliation(state);
  const adjustment = currentProgressAdjustment(state);
  const reviews = state.plan.sessions.filter(
    (session) => session.date === clockDate && session.kind === 'review',
  );
  const clearedCount = rows.filter((row) => row.progress.complete).length;
  const allCleared = rows.length > 0 && clearedCount === rows.length;

  return (
    <div className="daily-page">
      <div className="mb-6 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h1 tabIndex={-1} className="mb-0">
            今日
          </h1>
          <span className="text-[14px] font-medium text-muted tabular-nums">
            {Number(clockDate.slice(5, 7))}月{Number(clockDate.slice(8))}日（{weekdays[weekday(clockDate)]}）
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-4">
          {rows.length > 0 && (
            <span
              className={`text-[13px] tabular-nums ${
                allCleared ? 'font-semibold text-accent' : 'text-muted'
              }`}
            >
              {allCleared ? (
                <span className="inline-flex items-center gap-1.5">
                  <CheckCircle2 size={15} strokeWidth={2} aria-hidden="true" />
                  すべて完了（{rows.length}件）
                </span>
              ) : (
                <>
                  完了 <strong className="ms-1 text-[15px] font-semibold text-ink">{clearedCount}</strong> / {rows.length}件
                </>
              )}
            </span>
          )}
          <button
            type="button"
            onClick={() => navigate('today')}
            className="min-h-10 px-4 py-1.5 text-[13px]"
          >
            <Pencil size={15} strokeWidth={1.75} aria-hidden="true" />
            今日のスケジュール
          </button>
        </div>
      </div>

      <div
        className={`grid items-start gap-8 ${
          todayItems.length > 0 ? 'min-[960px]:grid-cols-[minmax(0,1.25fr)_minmax(340px,0.92fr)]' : ''
        }`}
      >
        <div className="min-w-0">
          <section
            className={`dashboard-today @container px-6 py-5 max-[520px]:px-4 max-[520px]:py-4 ${ISLAND}`}
            aria-label="今日の学習記録"
          >
            {rows.length > 0 ? (
              <div className="daily-record-list divide-y divide-line" role="list">
                {rows.map((row) => {
                  const id = key(row.materialId, row.round);
                  const rowOffsetPlan = rowOffsetPlans.get(id);
                  return (
                    <div role="listitem" key={id} className="py-3.5 first:pt-0">
                      <div
                        className={`daily-record-row${row.progress.complete ? ' is-complete' : ''} grid min-w-0 grid-cols-[minmax(120px,1.3fr)_minmax(96px,auto)_minmax(175px,auto)] items-center gap-x-4 gap-y-2 @max-[560px]:grid-cols-[minmax(0,1fr)_auto] @max-[430px]:grid-cols-[minmax(0,1fr)_auto] @max-[430px]:gap-y-2.5`}
                      >
                        <div className="daily-record-name flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-0.5 wrap-anywhere">
                          <span
                            aria-hidden="true"
                            className="inline-block size-2.5 shrink-0 rounded-full"
                            style={{ background: materialExamColor(row.materialId) }}
                          />
                          <strong
                            className={`text-[15px] font-medium ${
                              row.progress.complete ? 'text-muted' : 'text-ink'
                            }`}
                          >
                            {row.materialName}
                          </strong>
                          <span className="text-[12px] text-muted">{row.round + 1}周目</span>
                        </div>

                        <div className="daily-record-amounts flex min-w-0 flex-wrap justify-end gap-x-2 gap-y-1 text-right">
                          <ProgressValue
                            value={row.progress}
                            className="justify-end [&>span]:text-muted"
                            strongClassName="text-[15px] font-semibold"
                            tone={row.progress.complete ? 'text-accent' : 'text-ink'}
                          />
                        </div>

                        <div className="min-w-0 @max-[560px]:col-span-full">
                          <RecordDisclosure
                            complete={row.progress.complete}
                            expanded={additionalInputs[id] ?? false}
                            unit={row.unit}
                            onExpandedChange={(open) =>
                              setAdditionalInputs((current) => ({ ...current, [id]: open }))
                            }
                          >
                            <form
                              className="daily-record-form flex min-w-0 items-center justify-end gap-2 @max-[560px]:justify-start"
                              onSubmit={(event) => {
                                if (rowOffsetPlan?.error) {
                                  event.preventDefault();
                                  return;
                                }
                                void save(
                                  event,
                                  row.materialId,
                                  row.round,
                                  rowOffsetPlan?.activeOffsets,
                                  rowOffsetPlan?.summaryLabel,
                                );
                              }}
                            >
                              <StudyCountInput
                                ref={(node) => {
                                  if (node) inputRefs.current.set(id, node);
                                  else inputRefs.current.delete(id);
                                }}
                                type="text"
                                inputMode="numeric"
                                autoComplete="off"
                                className="min-h-10 w-[68px] px-2.5 py-1.5 text-right tabular-nums"
                                value={drafts[id] ?? ''}
                                disabled={busy}
                                aria-label={`${row.materialName} ${row.round + 1}周目の${studyInputLabel(row.unit)}（${row.unit}）`}
                                onChange={(event) => {
                                  const nextVal = event.target.value;
                                  setDrafts((current) => ({ ...current, [id]: nextVal }));
                                  setErrors((current) => ({ ...current, [id]: '' }));
                                  const parsed = /^\d+$/.test(nextVal.trim())
                                    ? Number(nextVal.trim())
                                    : 0;
                                  if (parsed <= Math.max(0, row.progress.left ?? 0)) {
                                    setRowOffsets((current) => {
                                      if (!(id in current)) return current;
                                      const next = { ...current };
                                      delete next[id];
                                      return next;
                                    });
                                  }
                                }}
                              />
                              <span className="text-[13px] whitespace-nowrap text-muted">{row.unit}</span>
                              <button
                                data-submit
                                type="submit"
                                disabled={busy || !!rowOffsetPlan?.error}
                                className="primary min-h-10 px-4 py-1.5 text-[13px] whitespace-nowrap"
                              >
                                記録
                              </button>
                            </form>
                          </RecordDisclosure>
                        </div>

                        {errors[id] && (
                          <p
                            className="daily-record-error col-span-full m-0 text-[13px] text-error @max-[430px]:mt-1.5"
                            role="alert"
                          >
                            {errors[id]}
                          </p>
                        )}
                      </div>

                      {rowOffsetPlan && (
                        <div className="daily-row-offset mt-2.5">
                          <PartialOffsetPicker
                            evaluation={rowOffsetPlan}
                            busy={busy}
                            onChange={(k, v) =>
                              setRowOffsets((current) => ({
                                ...current,
                                [id]: { ...(current[id] ?? {}), [k]: v },
                              }))
                            }
                          />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="mb-0 text-[14px] text-muted">今日の学習予定はありません。</p>
            )}

            {reviews.length > 0 && (
              <div className="daily-reviews mt-2 border-t border-line pt-1">
                {reviews.map((session) => (
                  <div key={session.id} className="flex items-baseline justify-between gap-3 py-2.5 text-[14px]">
                    <span className="font-medium text-ink">
                      {state.settings.exams.find((exam) => exam.id === session.examId)?.name ?? '試験'} 復習
                    </span>
                    <span className="text-[13px] text-muted tabular-nums">
                      {duration(session.end - session.start)}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {/* Calm inline prompt showing the concrete reason instead of an incident alert */}
            {reconciliation?.status === 'blocked' ? (
              <div
                className={ADJUSTMENT}
                role="status"
              >
                <span className="min-w-0 flex-1 font-medium text-ink">
                  <span aria-hidden="true" className={ADJUSTMENT_DOT} />
                  {reconciliation.detail || '再計画すると最新の予定に更新されます。'}
                </span>
                <button type="button" className="min-h-9 shrink-0 px-3.5 py-1 text-[13px]" onClick={() => navigate('future')}>
                  今後の予定を確認
                </button>
              </div>
            ) : (adjustment?.status === 'review' || adjustment?.status === 'failed') && (
              <div
                className={ADJUSTMENT}
                role="status"
              >
                <span className="min-w-0 flex-1 font-medium text-ink">
                  <span aria-hidden="true" className={ADJUSTMENT_DOT} />
                  {adjustment.detail ||
                    (adjustment.status === 'failed'
                      ? '自動調整できませんでした。再計画してください。'
                      : '確認待ちの計画案があります。')}
                </span>
                {adjustment.status === 'failed' ? (
                  <span className="flex flex-wrap gap-2">
                    <button type="button" className="min-h-9 px-3.5 py-1 text-[13px]" onClick={() => navigate('future')}>
                      今後の予定を確認
                    </button>
                    <button type="button" className="min-h-9 px-3.5 py-1 text-[13px]" onClick={() => navigate('settings')}>
                      設定を確認
                    </button>
                  </span>
                ) : (
                  <button type="button" className="min-h-9 shrink-0 px-3.5 py-1 text-[13px]" onClick={onReview}>
                    計画案を確認
                  </button>
                )}
              </div>
            )}

            <ShortfallToast state={state} onReview={() => navigate('future')} />

            {savedRecord && (
              <div className="daily-record-saved mt-4 rounded-[10px] bg-soft px-4 py-3 text-[13px] text-ink" role="status">
                <p className="m-0 text-ink">
                  {savedRecord.count}
                  {savedRecord.unit}を記録しました
                  {savedRecord.offsetSummary
                    ? `（${savedRecord.offsetSummary}を一部相殺し明日以降へ繰越）`
                    : ''}
                  。
                </p>
                {needsAttention && <p className="m-0 mt-1 text-warning">{receiptOutcome(savedReceipt)}</p>}
                {savedReceipt && needsAttention && (
                  <details className="mt-1">
                    <summary>{receiptDetailLabel(savedReceipt)}</summary>
                    <ProgressReceiptView state={state} receipt={savedReceipt} />
                  </details>
                )}
              </div>
            )}

            {offsetNotice && (
              <div className="daily-record-saved mt-4 rounded-[10px] bg-soft px-4 py-3 text-[13px] text-ink" role="status">
                <p className="m-0 text-ink">
                  {offsetNotice.summary}を一部相殺し、明日以降へ繰り越しました。
                  {offsetNotice.shortfallCount > 0 ? '（翌日以降に収まらない分があります）' : ''}
                </p>
              </div>
            )}

            {recordedOffsetPlan && (
              <details className="recorded-offset mt-4 border-t border-line pt-2">
                <summary className="min-h-11 content-center text-[13px] font-medium text-accent hover:text-ink tabular-nums">
                  今日の追加分（{recordedSurplus.remainingTenths / 10}分）で残りの予定を相殺
                </summary>
                <form
                  className="mt-2.5 grid gap-3"
                  onSubmit={(event) => void applySurplusOffset(event)}
                >
                  <p className="m-0 text-[12px] text-muted tabular-nums">
                    追加分：
                    {(() => {
                      const counts = new Map<string, number>();
                      for (const s of recordedSurplus.sources) {
                        counts.set(s.materialId, (counts.get(s.materialId) ?? 0) + 1);
                      }
                      return recordedSurplus.sources
                        .map((s) => {
                          const label =
                            (counts.get(s.materialId) ?? 0) > 1
                              ? `${s.name}（${s.round + 1}周目）`
                              : s.name;
                          return `${label} +${s.extraCount}${s.unit}（${s.minutesTenths / 10}分）`;
                        })
                        .join('・');
                    })()}
                    {recordedSurplus.usedTenths > 0
                      ? `／相殺済み ${recordedSurplus.usedTenths / 10}分`
                      : ''}
                  </p>
                  <PartialOffsetPicker
                    title="相殺する今日の予定"
                    evaluation={recordedOffsetPlan}
                    busy={busy}
                    onChange={(k, v) => {
                      setRecordedOffsets((prev) => ({ ...prev, [k]: v }));
                      setOffsetError('');
                    }}
                  />
                  {offsetError && (
                    <p className="m-0 text-[13px] text-error" role="alert">
                      {offsetError}
                    </p>
                  )}
                  <button
                    type="submit"
                    className="primary min-h-10 justify-self-start px-4 py-1.5 text-[13px]"
                    disabled={
                      busy ||
                      !!recordedOffsetPlan.error ||
                      recordedOffsetPlan.activeOffsets.length === 0
                    }
                  >
                    {offsetBusy ? '相殺中…' : '選択した分を相殺して繰越'}
                  </button>
                </form>
              </details>
            )}

            <details
              className="outside-record mt-4 border-t border-line pt-2 [&_.study-record-form]:mt-3"
              ref={outsideRef}
            >
              <summary className="text-[13px] font-medium text-muted hover:text-ink">
                予定外の学習を記録
              </summary>
              {state.settings.materials.length ? (
                <StudyRecordForm
                  state={state}
                  reference={date}
                  fixedDate
                  busy={busy}
                  value={{
                    date,
                    materialId: outsideMaterial,
                    round: outsideRound,
                    text: drafts[key(outsideMaterial, outsideRound)] ?? '',
                  }}
                  onChange={(value) => {
                    if (value.materialId !== outsideMaterial || value.round !== outsideRound) {
                      setOutsideOffsets({});
                    }
                    setOutsideMaterial(value.materialId);
                    setOutsideRound(value.round);
                    setDrafts((current) => ({
                      ...current,
                      [key(value.materialId, value.round)]: value.text,
                    }));
                    setErrors((current) => ({
                      ...current,
                      [key(value.materialId, value.round)]: '',
                    }));
                  }}
                  submitDisabled={!!outsideOffsetPlan?.error}
                  footer={
                    outsideOffsetPlan ? (
                      <PartialOffsetPicker
                        evaluation={outsideOffsetPlan}
                        busy={busy}
                        onChange={(k, v) =>
                          setOutsideOffsets((prev) => ({
                            ...prev,
                            [k]: v,
                          }))
                        }
                      />
                    ) : undefined
                  }
                  onSubmit={() =>
                    void save(
                      undefined,
                      outsideMaterial,
                      outsideRound,
                      outsideOffsetPlan?.error ? undefined : outsideOffsetPlan?.activeOffsets,
                      outsideOffsetPlan?.summaryLabel,
                    )
                  }
                  error={errors[key(outsideMaterial, outsideRound)] ?? ''}
                />
              ) : (
                <p className="mb-0">先に教材を登録してください。</p>
              )}
            </details>
          </section>

          <DuskNoteSection state={state} update={update} />
        </div>

        {todayItems.length > 0 && (
          <section
            className={`dashboard-timeline p-4 min-[960px]:sticky min-[960px]:top-[80px] ${ISLAND}`}
            aria-label="今日の予定タイムライン"
          >
            <DuskTimeline
              state={state}
              date={clockDate}
              minute={minute}
              maxHeight={480}
              onRecord={onRecord}
            />
          </section>
        )}
      </div>
    </div>
  );
}
