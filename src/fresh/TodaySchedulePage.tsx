import { FormEvent, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Plus, Trash2, Undo2, X } from 'lucide-react';
import { Empty, Props, duration } from '../components/common';
import { PartialOffsetPicker } from '../components/PartialOffsetPicker';
import { choices, deleteConfirm } from '../components/ui';
import { materialUnit } from '../domain/calendarQuantity';
import { AppState, Exception, Session, clock, remaining, uid, weekday } from '../domain/model';
import { TodayScheduleItem, todayScheduleItems } from '../domain/nowSchedule';
import { blockingEvents, stalePlan } from '../domain/planAudit';
import { displayPlanSessions } from '../domain/planDisplay';
import { addTodayUnplannedStudy } from '../domain/planning';
import { todayStudyRows } from '../domain/todayProgress';
import {
  SNAP_MINUTES,
  SessionMoveMode,
  TodayScheduleEditResult,
  addTodayException,
  deleteTodayException,
  evaluatePartialOffsets,
  moveTodaySession,
  moveTodaySessions,
  offsetMinutesTenths,
  snapMinutes,
  todayOffsetTargets,
  updateTodayException,
} from '../domain/todayScheduleEdit';
import { usePlanningClock } from '../hooks/usePlanningClock';
import { DuskTimeline, type DuskTimelineEdit } from './DuskTimeline';

const weekdays = ['日', '月', '火', '水', '木', '金', '土'];
const MAX_UNDO_HISTORY = 20;
const ISLAND = 'liquid-glass rounded-[22px] bg-surface [box-shadow:var(--dusk-pane-shadow)]';

type InspectorMode =
  | { kind: 'idle' }
  | {
      kind: 'exception-form';
      editingId: string | null;
      name: string;
      allDay: boolean;
      startText: string;
      endText: string;
    }
  | { kind: 'sessions'; sessionIds: string[] }
  | {
      kind: 'unplanned-form';
      materialId: string;
      round: number;
      inputMode: 'count' | 'minutes';
      countText: string;
      minutesText: string;
      startText: string;
      offsets: Record<string, string>;
    };

interface UndoSnapshot {
  exceptions: Exception[];
  plan: AppState['plan'];
  settingsUpdatedAt?: string;
  studyDayBaselines: AppState['studyDayBaselines'];
  history: AppState['history'];
  recordsRef: AppState['records'];
}

interface EditNotice {
  message: string;
  unplacedCount: number;
  outsideCount: number;
  futureShortfallCount?: number;
}

function parseClockInput(text: string): number | null {
  if (!/^\d{2}:\d{2}$/.test(text)) return null;
  const [h, m] = text.split(':').map(Number);
  if (!Number.isInteger(h) || !Number.isInteger(m) || h < 0 || h > 23 || m < 0 || m > 59) {
    return null;
  }
  return h * 60 + m;
}

export function TodaySchedulePage({
  state,
  update,
  onRecord,
  onReplan,
}: {
  state: AppState;
  update?: Props['update'];
  onRecord: (session: Session) => void;
  onReplan?: () => void;
}) {
  const editable = !!update;
  const { date, minute } = usePlanningClock();
  const [inspector, setInspector] = useState<InspectorMode>({ kind: 'idle' });
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<EditNotice | null>(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [undoStack, setUndoStack] = useState<UndoSnapshot[]>([]);

  const nameInputRef = useRef<HTMLInputElement>(null);
  const nameId = useId();
  const startId = useId();
  const endId = useId();
  const sessionStartId = useId();
  const unplannedMaterialId = useId();
  const unplannedRoundId = useId();
  const unplannedAmountId = useId();
  const unplannedStartId = useId();

  useEffect(() => {
    setUndoStack([]);
    setInspector({ kind: 'idle' });
    setConfirmDeleteId(null);
    setNotice(null);
    setErrorMsg('');
  }, [date]);

  useEffect(() => {
    if (inspector.kind !== 'exception-form' || !inspector.editingId) return;
    const current = state.settings.exceptions.find((ex) => ex.id === inspector.editingId);
    if (!current) {
      setInspector({ kind: 'idle' });
      return;
    }
    const nextAllDay = current.start === 0 && current.end === 1440;
    const nextStartText = clock(current.start);
    const nextEndText = clock(Math.min(1439, current.end));
    setInspector((prev) => {
      if (prev.kind !== 'exception-form' || prev.editingId !== current.id) return prev;
      if (
        prev.allDay === nextAllDay &&
        prev.startText === nextStartText &&
        prev.endText === nextEndText &&
        prev.name === current.name
      ) {
        return prev;
      }
      return {
        ...prev,
        name: current.name,
        allDay: nextAllDay,
        startText: nextStartText,
        endText: nextEndText,
      };
    });
  }, [state.settings.exceptions]);

  const study = useMemo(
    () => displayPlanSessions(state, date).filter((session) => session.date === date),
    [state, date],
  );
  const items = useMemo(() => todayScheduleItems(state, date), [state, date]);
  const classCount = useMemo(
    () => blockingEvents(state.settings, date).filter((event) => event.kind === 'class').length,
    [state.settings, date],
  );
  const todayRecords = useMemo(
    () => state.records.filter((record) => !record.cancelled && record.date === date),
    [state.records, date],
  );
  const todayExceptions = useMemo(
    () =>
      state.settings.exceptions
        .filter((ex) => ex.date === date)
        .sort((a, b) => a.start - b.start || a.end - b.end || a.id.localeCompare(b.id)),
    [state.settings.exceptions, date],
  );

  const selectedSessions = useMemo(() => {
    if (inspector.kind !== 'sessions') return [];
    const idSet = new Set(inspector.sessionIds);
    return study
      .filter((s) => idSet.has(s.id))
      .sort((a, b) => a.start - b.start || a.end - b.end || a.id.localeCompare(b.id));
  }, [inspector, study]);

  const selectedSession = selectedSessions.length === 1 ? selectedSessions[0] : null;

  const selectedIds = useMemo(
    () =>
      inspector.kind === 'sessions'
        ? selectedSessions.map((s) => s.id)
        : inspector.kind === 'exception-form' && inspector.editingId
          ? [inspector.editingId]
          : [],
    [inspector, selectedSessions],
  );

  const isStale = stalePlan(state.plan, state.settings);

  const todayRows = useMemo(() => todayStudyRows(state, date, false), [state, date]);

  const unplannedInfo = useMemo(() => {
    if (inspector.kind !== 'unplanned-form') return null;
    const material =
      state.settings.materials.find((m) => m.id === inspector.materialId) ??
      state.settings.materials[0];
    if (!material) return null;
    const round = material.rounds[inspector.round] ? inspector.round : 0;
    const unit = materialUnit(material.unit);
    const unitMinutes =
      state.plan?.settingsSnapshot?.materials.find((m) => m.id === material.id)?.rounds[round]
        ?.minutes ??
      material.rounds[round]?.minutes ??
      0;
    const rem = remaining(state, material.id, round);
    const ownRow = todayRows.find((r) => r.materialId === material.id && r.round === round);
    const ownSessionCount = study
      .filter((s) => s.kind === 'study' && s.materialId === material.id && s.round === round)
      .reduce((sum, s) => sum + s.count, 0);
    const ownLeft = ownRow ? Math.max(0, ownRow.progress.left ?? 0) : ownSessionCount;
    const maxAddable = Math.max(0, rem - ownLeft);

    let effectiveCount = 0;
    let amountError = '';
    if (maxAddable <= 0) {
      amountError = '今日の予定分以外に残りがないため追加できません。';
    } else if (inspector.inputMode === 'count') {
      const trimmed = inspector.countText.trim();
      if (!/^\d+$/.test(trimmed)) {
        amountError = '1以上の整数を入力してください。';
      } else {
        const parsed = Number(trimmed);
        if (parsed < 1 || parsed > maxAddable) {
          amountError = `1〜${maxAddable}${unit}の範囲で入力してください。`;
        } else {
          effectiveCount = parsed;
        }
      }
    } else {
      const trimmed = inspector.minutesText.trim();
      if (!/^\d+(?:\.\d+)?$/.test(trimmed)) {
        amountError = '1以上の時間（分）を入力してください。';
      } else {
        const mins = Number(trimmed);
        if (!Number.isFinite(mins) || mins <= 0 || unitMinutes <= 0) {
          amountError = '1以上の時間（分）を入力してください。';
        } else {
          effectiveCount = Math.max(1, Math.min(maxAddable, Math.round(mins / unitMinutes)));
        }
      }
    }

    const startMinute = parseClockInput(inspector.startText);
    const budgetTenths = offsetMinutesTenths(effectiveCount, unitMinutes);
    const offsetTargets = todayOffsetTargets(state, date, { materialId: material.id, round });
    const offsetEvaluation = evaluatePartialOffsets(
      offsetTargets,
      budgetTenths,
      inspector.offsets,
    );

    const examColor =
      state.settings.exams.find((e) => e.id === material.examId)?.color ?? 'var(--accent)';
    const valid =
      !amountError &&
      effectiveCount > 0 &&
      startMinute !== null &&
      !offsetEvaluation.error;

    const draftUnplanned =
      valid && unitMinutes > 0
        ? {
            title: `${material.name}（${round + 1}周目・${effectiveCount}${unit}）`,
            color: examColor,
            start: startMinute!,
            end: Math.min(
              1440,
              Math.round((startMinute! + Math.max(1, effectiveCount * unitMinutes)) * 100) / 100,
            ),
          }
        : null;

    return {
      material,
      round,
      unit,
      unitMinutes,
      maxAddable,
      effectiveCount,
      startMinute,
      amountError,
      offsetTargets,
      offsetEvaluation,
      valid,
      draftUnplanned,
    };
  }, [inspector, state, date, study, todayRows]);

  const formTimes = useMemo(() => {
    if (inspector.kind !== 'exception-form') return null;
    if (inspector.allDay) {
      return { start: 0, end: 1440, valid: true };
    }
    const start = parseClockInput(inspector.startText);
    const end = parseClockInput(inspector.endText);
    const valid = start !== null && end !== null && start < end;
    return { start, end, valid };
  }, [inspector]);

  const draftException = useMemo(() => {
    if (inspector.kind !== 'exception-form' || !formTimes?.valid) return null;
    return {
      ...(inspector.editingId ? { id: inspector.editingId } : {}),
      name: inspector.name.trim() || '勉強できない時間',
      start: formTimes.start!,
      end: formTimes.end!,
    };
  }, [inspector, formTimes]);

  const draftPreview = useMemo(() => {
    if (!editable || inspector.kind !== 'exception-form' || !draftException) return null;
    if (draftException.id) {
      return updateTodayException(state, date, draftException.id, {
        name: draftException.name,
        start: draftException.start,
        end: draftException.end,
      });
    }
    return addTodayException(
      state,
      date,
      { name: draftException.name, start: draftException.start, end: draftException.end },
      '__draft_preview__',
    );
  }, [editable, inspector.kind, draftException, state, date]);

  const openNewExceptionForm = (start?: number, end?: number) => {
    const defaultStart = snapMinutes(Math.min(1320, Math.max(540, minute)));
    const s = start ?? defaultStart;
    const e = end ?? Math.min(1435, s + 60);
    setConfirmDeleteId(null);
    setErrorMsg('');
    setInspector({
      kind: 'exception-form',
      editingId: null,
      name: '',
      allDay: s === 0 && e === 1440,
      startText: clock(s),
      endText: clock(Math.min(1439, e)),
    });
    window.requestAnimationFrame(() => nameInputRef.current?.focus({ preventScroll: true }));
  };

  const openEditExceptionForm = (ex: Exception) => {
    setConfirmDeleteId(null);
    setErrorMsg('');
    setInspector({
      kind: 'exception-form',
      editingId: ex.id,
      name: ex.name,
      allDay: ex.start === 0 && ex.end === 1440,
      startText: clock(ex.start),
      endText: clock(Math.min(1439, ex.end)),
    });
  };

  const openNewUnplannedForm = () => {
    let chosenMaterial = state.settings.materials[0];
    let chosenRound = 0;
    outer: for (const m of state.settings.materials) {
      for (let r = 0; r < m.rounds.length; r++) {
        const rem = remaining(state, m.id, r);
        const ownRow = todayRows.find((row) => row.materialId === m.id && row.round === r);
        const ownSessionCount = study
          .filter((s) => s.kind === 'study' && s.materialId === m.id && s.round === r)
          .reduce((sum, s) => sum + s.count, 0);
        const ownLeft = ownRow ? Math.max(0, ownRow.progress.left ?? 0) : ownSessionCount;
        if (rem - ownLeft > 0) {
          chosenMaterial = m;
          chosenRound = r;
          break outer;
        }
      }
    }
    const defaultStart = snapMinutes(Math.min(1320, Math.max(540, minute)));
    setConfirmDeleteId(null);
    setErrorMsg('');
    setInspector({
      kind: 'unplanned-form',
      materialId: chosenMaterial?.id ?? '',
      round: chosenRound,
      inputMode: 'count',
      countText: '1',
      minutesText: '30',
      startText: clock(defaultStart),
      offsets: {},
    });
  };

  async function runEdit<R extends TodayScheduleEditResult>(
    compute: (current: AppState) => R,
    options?: {
      emptyActionMessage?: string;
      successMessage?: (result: R) => string;
    },
  ): Promise<boolean> {
    if (!update || busy) return false;
    setBusy(true);
    setErrorMsg('');
    let result: R | null = null;
    let snapshot: UndoSnapshot | null = null;
    try {
      await update((current) => {
        const res = compute(current);
        result = res;
        if (!res.changed) return current;
        snapshot = {
          exceptions: structuredClone(current.settings.exceptions),
          plan: structuredClone(current.plan),
          settingsUpdatedAt: current.settingsUpdatedAt,
          studyDayBaselines: structuredClone(current.studyDayBaselines),
          history: structuredClone(current.history),
          recordsRef: current.records,
        };
        return res.state;
      });
      const done = result as R | null;
      if (done?.error) {
        setErrorMsg(done.error);
        return false;
      }
      if (done?.changed && snapshot) {
        setUndoStack((prev) => [...prev.slice(-(MAX_UNDO_HISTORY - 1)), snapshot!]);
        const movedCount = done.moves.length;
        const unplacedCount = done.unplacedIds.length;
        const outsideCount = done.outsideStudyWindowIds.length;
        const futureShortfallCount =
          'futureShortfallCount' in done && typeof done.futureShortfallCount === 'number'
            ? done.futureShortfallCount
            : 0;
        if (options?.successMessage) {
          setNotice({
            message: options.successMessage(done),
            unplacedCount,
            outsideCount,
            futureShortfallCount,
          });
        } else if (unplacedCount > 0 || outsideCount > 0 || movedCount > 0 || options?.emptyActionMessage) {
          const message =
            movedCount > 0
              ? `予定をずらしました（${movedCount}件移動）`
              : options?.emptyActionMessage ?? 'スケジュールを更新しました';
          setNotice({ message, unplacedCount, outsideCount, futureShortfallCount });
        } else {
          setNotice(null);
        }
        return true;
      }
      return false;
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setBusy(false);
    }
  }

  const handleMoveSession = (
    sessionId: string,
    targetStart: number,
    mode: SessionMoveMode = 'swap',
  ) => {
    void runEdit((current) => moveTodaySession(current, date, sessionId, targetStart, { mode }));
  };

  const handleMoveSessions = (sessionIds: readonly string[], deltaMinutes: number) => {
    void runEdit((current) => moveTodaySessions(current, date, sessionIds, deltaMinutes));
  };

  const handleSaveUnplannedForm = async (event: FormEvent) => {
    event.preventDefault();
    if (inspector.kind !== 'unplanned-form' || !unplannedInfo?.valid) return;
    const { material, round, effectiveCount, startMinute, offsetEvaluation } = unplannedInfo;
    const summaryLabel = offsetEvaluation.summaryLabel;
    const ok = await runEdit(
      (current) =>
        addTodayUnplannedStudy(current, date, {
          materialId: material.id,
          round,
          count: effectiveCount,
          start: startMinute!,
          offsets: offsetEvaluation.activeOffsets,
        }),
      {
        successMessage: (res) =>
          res.offsetTotalCount > 0
            ? `予定外の学習を追加しました（${summaryLabel || `${res.offsetTotalCount}件`}を相殺し明日以降へ繰越）${res.futureShortfallCount > 0 ? '。明日以降に収まらない分があります。' : ''}`
            : '予定外の学習を追加しました',
      },
    );
    if (ok) {
      setInspector({ kind: 'idle' });
      setConfirmDeleteId(null);
    }
  };

  const handleUpdateException = (exceptionId: string, patch: { start: number; end: number }) => {
    const timestamp = new Date().toISOString();
    void runEdit((current) => updateTodayException(current, date, exceptionId, patch, timestamp));
  };

  const handleDeleteException = async (exceptionId: string) => {
    const timestamp = new Date().toISOString();
    const ok = await runEdit(
      (current) => deleteTodayException(current, date, exceptionId, timestamp),
      { emptyActionMessage: '勉強できない時間を削除しました' },
    );
    if (ok) {
      setConfirmDeleteId(null);
      if (inspector.kind === 'exception-form' && inspector.editingId === exceptionId) {
        setInspector({ kind: 'idle' });
      }
    }
  };

  const handleSaveExceptionForm = async (event: FormEvent) => {
    event.preventDefault();
    if (inspector.kind !== 'exception-form' || !formTimes?.valid) return;
    const timestamp = new Date().toISOString();
    const start = formTimes.start!;
    const end = formTimes.end!;
    const name = inspector.name;
    const editingId = inspector.editingId;
    const ok = await runEdit(
      (current) =>
        editingId
          ? updateTodayException(current, date, editingId, { name, start, end }, timestamp)
          : addTodayException(current, date, { name, start, end }, uid(), timestamp),
      {
        emptyActionMessage: editingId
          ? '勉強できない時間を更新しました'
          : '勉強できない時間を追加しました',
      },
    );
    if (ok) {
      setInspector({ kind: 'idle' });
      setConfirmDeleteId(null);
    }
  };

  const handleUndo = async () => {
    if (!update || busy || undoStack.length === 0) return;
    const target = undoStack[undoStack.length - 1];
    setBusy(true);
    setErrorMsg('');
    setNotice(null);
    try {
      await update((current) => {
        if (current.records !== target.recordsRef) {
          throw new Error('直後に学習記録が変更されたため、元に戻せません。');
        }
        return {
          ...current,
          settings: {
            ...current.settings,
            exceptions: structuredClone(target.exceptions),
          },
          ...(target.settingsUpdatedAt !== undefined
            ? { settingsUpdatedAt: target.settingsUpdatedAt }
            : {}),
          studyDayBaselines: target.studyDayBaselines
            ? structuredClone(target.studyDayBaselines)
            : undefined,
          history: structuredClone(target.history),
          plan: target.plan ? structuredClone(target.plan) : null,
          proposal: null,
        };
      });
      setUndoStack((prev) => prev.slice(0, -1));
      setConfirmDeleteId(null);
      setInspector({ kind: 'idle' });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const timelineEdit: DuskTimelineEdit | undefined = editable
    ? {
        selectedIds,
        draftException,
        draftUnplanned: unplannedInfo?.draftUnplanned ?? null,
        onMoveSession: handleMoveSession,
        onMoveSessions: handleMoveSessions,
        onUpdateException: handleUpdateException,
        onCreateRange: (start, end) => openNewExceptionForm(start, end),
        onSelectItem: (item: TodayScheduleItem, options?: { toggle?: boolean }) => {
          setConfirmDeleteId(null);
          setErrorMsg('');
          if (item.session) {
            const sessionId = item.session.id;
            if (options?.toggle) {
              setInspector((prev) => {
                if (prev.kind === 'sessions') {
                  const exists = prev.sessionIds.includes(sessionId);
                  const next = exists
                    ? prev.sessionIds.filter((id) => id !== sessionId)
                    : [...prev.sessionIds, sessionId];
                  return next.length > 0 ? { kind: 'sessions', sessionIds: next } : { kind: 'idle' };
                }
                return { kind: 'sessions', sessionIds: [sessionId] };
              });
            } else {
              setInspector({ kind: 'sessions', sessionIds: [sessionId] });
            }
          } else if (item.exception) {
            openEditExceptionForm(item.exception);
          }
        },
        onClearSelection: () => {
          setConfirmDeleteId(null);
          setInspector({ kind: 'idle' });
        },
      }
    : undefined;

  return (
    <div className="today-schedule">
      <div className="mb-6 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h1 tabIndex={-1} className="mb-0">
            今日のスケジュール
          </h1>
          <span className="text-[14px] font-medium text-muted tabular-nums">
            {Number(date.slice(5, 7))}月{Number(date.slice(8))}日（{weekdays[weekday(date)]}）
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-[13px] text-muted tabular-nums">
          <span>
            勉強 <strong className="font-semibold text-ink">{study.reduce((n, x) => n + x.count, 0)}問</strong>
          </span>
          <span>{duration(study.reduce((n, x) => n + x.end - x.start, 0))}</span>
          <span>大学の授業 {classCount}件</span>
          {editable && undoStack.length > 0 && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleUndo()}
              className="min-h-10 px-3.5 py-1.5 text-[13px]"
            >
              <Undo2 size={15} strokeWidth={1.75} aria-hidden="true" />
              元に戻す
            </button>
          )}
        </div>
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-[14px] border border-error-line bg-error-bg px-4 py-2.5 text-[13px] text-error"
        >
          <span>{errorMsg}</span>
          <button
            type="button"
            aria-label="エラーを閉じる"
            onClick={() => setErrorMsg('')}
            className="min-h-8 min-w-8 rounded-control border-0 bg-transparent p-1 text-error"
          >
            <X size={15} aria-hidden="true" />
          </button>
        </div>
      )}

      {notice && (
        <div
          role="status"
          className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-[14px] bg-soft/65 px-4 py-2.5 text-[13px] text-ink"
        >
          <span className="flex min-w-0 flex-1 items-center gap-2 font-medium">
            <span
              aria-hidden="true"
              className={`inline-block size-1.5 shrink-0 rounded-full ${
                notice.unplacedCount > 0 ||
                notice.outsideCount > 0 ||
                (notice.futureShortfallCount ?? 0) > 0
                  ? 'bg-warning'
                  : 'bg-accent'
              }`}
            />
            <span>
              {notice.unplacedCount > 0
                ? `今日の空き時間に収まらない予定が${notice.unplacedCount}件あります。計画を作り直すと翌日以降へ振り替えられます。`
                : notice.outsideCount > 0
                  ? `${notice.message}（登録した学習枠の外に置かれた予定があります）`
                  : notice.message}
            </span>
          </span>
          <div className="flex items-center gap-2">
            {(notice.unplacedCount > 0 || notice.outsideCount > 0) && onReplan && !isStale && (
              <button
                type="button"
                onClick={onReplan}
                className="min-h-9 shrink-0 px-3.5 py-1 text-[13px]"
              >
                計画を作り直す
              </button>
            )}
            <button
              type="button"
              aria-label="通知を閉じる"
              onClick={() => setNotice(null)}
              className="min-h-8 min-w-8 rounded-control border-0 bg-transparent p-1 text-muted hover:text-ink"
            >
              <X size={15} aria-hidden="true" />
            </button>
          </div>
        </div>
      )}

      <div className="grid items-start gap-8 min-[960px]:grid-cols-[minmax(0,1.4fr)_minmax(280px,0.82fr)]">
        <section
          className={`${ISLAND} p-5 max-[520px]:p-3.5`}
          aria-label="今日の予定一覧"
        >
          {editable || items.length > 0 ? (
            <DuskTimeline
              state={state}
              date={date}
              minute={minute}
              onRecord={onRecord}
              edit={timelineEdit}
            />
          ) : (
            <Empty>今日の勉強・大学の予定はありません。</Empty>
          )}
        </section>

        <div className="grid min-w-0 gap-6 min-[960px]:sticky min-[960px]:top-[80px]">
          {editable && (
            <section
              className={`${ISLAND} p-5 max-[520px]:p-4`}
              aria-label="スケジュールの編集"
            >
              {inspector.kind === 'exception-form' ? (
                <form className="grid gap-3.5" onSubmit={(e) => void handleSaveExceptionForm(e)}>
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="m-0 text-[16px]">
                      {inspector.editingId ? '勉強できない時間を編集' : '勉強できない時間を追加'}
                    </h2>
                    <button
                      type="button"
                      aria-label="編集を閉じる"
                      onClick={() => {
                        setInspector({ kind: 'idle' });
                        setConfirmDeleteId(null);
                      }}
                      className="min-h-9 min-w-9 rounded-control border-0 bg-transparent p-1.5 text-muted hover:text-ink"
                    >
                      <X size={16} aria-hidden="true" />
                    </button>
                  </div>

                  <div className="grid gap-1.5">
                    <label htmlFor={nameId} className="text-[13px] font-medium text-muted">
                      予定名
                    </label>
                    <input
                      ref={nameInputRef}
                      id={nameId}
                      type="text"
                      maxLength={200}
                      placeholder="例：バイト・通院"
                      value={inspector.name}
                      disabled={busy}
                      onChange={(e) =>
                        setInspector((prev) =>
                          prev.kind === 'exception-form'
                            ? { ...prev, name: e.target.value }
                            : prev,
                        )
                      }
                    />
                  </div>

                  <div className={choices}>
                    <button
                      type="button"
                      className={!inspector.allDay ? 'selected' : ''}
                      aria-pressed={!inspector.allDay}
                      disabled={busy}
                      onClick={() =>
                        setInspector((prev) => {
                          if (prev.kind !== 'exception-form') return prev;
                          const s = parseClockInput(prev.startText) ?? 600;
                          const e = parseClockInput(prev.endText);
                          const validEnd = e !== null && e > s && e < 1440 ? e : Math.min(1435, s + 60);
                          return {
                            ...prev,
                            allDay: false,
                            startText: clock(s),
                            endText: clock(validEnd),
                          };
                        })
                      }
                    >
                      時間帯を指定
                    </button>
                    <button
                      type="button"
                      className={inspector.allDay ? 'selected' : ''}
                      aria-pressed={inspector.allDay}
                      disabled={busy}
                      onClick={() =>
                        setInspector((prev) =>
                          prev.kind === 'exception-form' ? { ...prev, allDay: true } : prev,
                        )
                      }
                    >
                      終日
                    </button>
                  </div>

                  {!inspector.allDay && (
                    <div className="grid grid-cols-2 gap-3">
                      <div className="grid gap-1.5">
                        <label htmlFor={startId} className="text-[13px] font-medium text-muted">
                          開始時刻
                        </label>
                        <input
                          id={startId}
                          type="time"
                          value={inspector.startText}
                          disabled={busy}
                          onChange={(e) =>
                            setInspector((prev) =>
                              prev.kind === 'exception-form'
                                ? { ...prev, startText: e.target.value }
                                : prev,
                            )
                          }
                        />
                      </div>
                      <div className="grid gap-1.5">
                        <label htmlFor={endId} className="text-[13px] font-medium text-muted">
                          終了時刻
                        </label>
                        <input
                          id={endId}
                          type="time"
                          value={inspector.endText}
                          disabled={busy}
                          onChange={(e) =>
                            setInspector((prev) =>
                              prev.kind === 'exception-form'
                                ? { ...prev, endText: e.target.value }
                                : prev,
                            )
                          }
                        />
                      </div>
                    </div>
                  )}

                  {!formTimes?.valid ? (
                    <p className="m-0 text-[13px] text-error" role="alert">
                      終了時刻は開始時刻より後にしてください。
                    </p>
                  ) : draftPreview ? (
                    <p
                      className={`m-0 text-[13px] ${
                        draftPreview.unplacedIds.length > 0
                          ? 'font-medium text-warning'
                          : draftPreview.moves.length > 0
                            ? 'font-medium text-ink'
                            : 'text-muted'
                      }`}
                    >
                      {draftPreview.unplacedIds.length > 0
                        ? `この設定では今日の空き時間に収まらない予定が${draftPreview.unplacedIds.length}件あります`
                        : draftPreview.moves.length > 0
                          ? `この設定で${draftPreview.moves.length}件の予定がずれます`
                          : '既存の学習予定とは重なりません'}
                    </p>
                  ) : null}

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button
                      type="submit"
                      className="primary min-h-10 px-4 py-1.5 text-[13px]"
                      disabled={busy || !formTimes?.valid}
                    >
                      {inspector.editingId ? '更新する' : '追加する'}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setInspector({ kind: 'idle' });
                        setConfirmDeleteId(null);
                      }}
                      className="min-h-10 px-4 py-1.5 text-[13px]"
                    >
                      キャンセル
                    </button>
                  </div>

                  {inspector.editingId && (
                    <div className="border-t border-line pt-3">
                      {confirmDeleteId === inspector.editingId ? (
                        <div
                          className={deleteConfirm}
                          role="group"
                          aria-label="勉強できない時間の削除確認"
                        >
                          <span className="text-ink">削除しますか？</span>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleDeleteException(inspector.editingId!)}
                            className="min-h-9 px-3 py-1 text-[12px] text-error"
                          >
                            削除する
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => setConfirmDeleteId(null)}
                            className="min-h-9 px-3 py-1 text-[12px]"
                          >
                            やめる
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setConfirmDeleteId(inspector.editingId)}
                          className="min-h-9 px-3 py-1 text-[13px]"
                        >
                          <Trash2 size={14} aria-hidden="true" />
                          この予定を削除
                        </button>
                      )}
                    </div>
                  )}
                </form>
              ) : inspector.kind === 'unplanned-form' && unplannedInfo ? (
                <form className="grid gap-3.5" onSubmit={(e) => void handleSaveUnplannedForm(e)}>
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="m-0 text-[16px]">予定外の学習を追加</h2>
                    <button
                      type="button"
                      aria-label="追加を閉じる"
                      onClick={() => {
                        setInspector({ kind: 'idle' });
                        setConfirmDeleteId(null);
                      }}
                      className="min-h-9 min-w-9 rounded-control border-0 bg-transparent p-1.5 text-muted hover:text-ink"
                    >
                      <X size={16} aria-hidden="true" />
                    </button>
                  </div>

                  <div className="grid gap-2 sm:grid-cols-2">
                    <div className="grid gap-1">
                      <label htmlFor={unplannedMaterialId} className="text-[13px] font-medium text-muted">
                        教材
                      </label>
                      <select
                        id={unplannedMaterialId}
                        disabled={busy}
                        value={unplannedInfo.material.id}
                        onChange={(e) => {
                          const nextId = e.target.value;
                          setInspector((prev) =>
                            prev.kind === 'unplanned-form'
                              ? { ...prev, materialId: nextId, round: 0, offsets: {} }
                              : prev,
                          );
                        }}
                      >
                        {state.settings.materials.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="grid gap-1">
                      <label htmlFor={unplannedRoundId} className="text-[13px] font-medium text-muted">
                        周回
                      </label>
                      <select
                        id={unplannedRoundId}
                        disabled={busy}
                        value={unplannedInfo.round}
                        onChange={(e) => {
                          const nextRound = Number(e.target.value);
                          setInspector((prev) =>
                            prev.kind === 'unplanned-form'
                              ? { ...prev, round: nextRound, offsets: {} }
                              : prev,
                          );
                        }}
                      >
                        {unplannedInfo.material.rounds.map((_, r) => (
                          <option key={r} value={r}>
                            {r + 1}周目
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <p className="m-0 text-[12px] text-muted tabular-nums">
                    追加できる残り {unplannedInfo.maxAddable}
                    {unplannedInfo.unit}（1{unplannedInfo.unit}あたり {unplannedInfo.unitMinutes}分）
                  </p>

                  <div className={choices}>
                    <button
                      type="button"
                      className={inspector.inputMode === 'count' ? 'selected' : ''}
                      aria-pressed={inspector.inputMode === 'count'}
                      disabled={busy}
                      onClick={() =>
                        setInspector((prev) =>
                          prev.kind === 'unplanned-form'
                            ? {
                                ...prev,
                                inputMode: 'count',
                                countText: String(
                                  Math.max(1, Math.min(unplannedInfo.maxAddable || 1, unplannedInfo.effectiveCount || 1)),
                                ),
                              }
                            : prev,
                        )
                      }
                    >
                      量で指定
                    </button>
                    <button
                      type="button"
                      className={inspector.inputMode === 'minutes' ? 'selected' : ''}
                      aria-pressed={inspector.inputMode === 'minutes'}
                      disabled={busy}
                      onClick={() =>
                        setInspector((prev) =>
                          prev.kind === 'unplanned-form'
                            ? {
                                ...prev,
                                inputMode: 'minutes',
                                minutesText: String(
                                  Math.max(
                                    5,
                                    Math.round(
                                      (unplannedInfo.effectiveCount || 1) * unplannedInfo.unitMinutes,
                                    ),
                                  ),
                                ),
                              }
                            : prev,
                        )
                      }
                    >
                      時間で指定
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div className="grid gap-1.5">
                      <label htmlFor={unplannedAmountId} className="text-[13px] font-medium text-muted">
                        {inspector.inputMode === 'count'
                          ? `追加する量（${unplannedInfo.unit}）`
                          : '学習時間（分）'}
                      </label>
                      <input
                        id={unplannedAmountId}
                        type="text"
                        inputMode="numeric"
                        value={
                          inspector.inputMode === 'count'
                            ? inspector.countText
                            : inspector.minutesText
                        }
                        disabled={busy || unplannedInfo.maxAddable <= 0}
                        onChange={(e) => {
                          const val = e.target.value;
                          setInspector((prev) =>
                            prev.kind === 'unplanned-form'
                              ? prev.inputMode === 'count'
                                ? { ...prev, countText: val }
                                : { ...prev, minutesText: val }
                              : prev,
                          );
                        }}
                      />
                    </div>
                    <div className="grid gap-1.5">
                      <label htmlFor={unplannedStartId} className="text-[13px] font-medium text-muted">
                        開始時刻
                      </label>
                      <input
                        id={unplannedStartId}
                        type="time"
                        value={inspector.startText}
                        disabled={busy}
                        onChange={(e) => {
                          const val = e.target.value;
                          setInspector((prev) =>
                            prev.kind === 'unplanned-form' ? { ...prev, startText: val } : prev,
                          );
                        }}
                      />
                    </div>
                  </div>

                  {unplannedInfo.amountError ? (
                    <p className="m-0 text-[13px] text-error" role="alert">
                      {unplannedInfo.amountError}
                    </p>
                  ) : (
                    <p className="m-0 text-[12px] text-muted tabular-nums">
                      追加予定：{unplannedInfo.effectiveCount}
                      {unplannedInfo.unit}（約
                      {Math.round(unplannedInfo.effectiveCount * unplannedInfo.unitMinutes * 10) / 10}
                      分）
                    </p>
                  )}

                  {unplannedInfo.offsetTargets.length > 0 && unplannedInfo.effectiveCount > 0 && (
                    <PartialOffsetPicker
                      evaluation={unplannedInfo.offsetEvaluation}
                      busy={busy}
                      onChange={(k, v) =>
                        setInspector((prev) =>
                          prev.kind === 'unplanned-form'
                            ? { ...prev, offsets: { ...prev.offsets, [k]: v } }
                            : prev,
                        )
                      }
                    />
                  )}

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button
                      type="submit"
                      className="primary min-h-10 px-4 py-1.5 text-[13px]"
                      disabled={busy || !unplannedInfo.valid}
                    >
                      追加して調整
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setInspector({ kind: 'idle' });
                        setConfirmDeleteId(null);
                      }}
                      className="min-h-10 px-4 py-1.5 text-[13px]"
                    >
                      キャンセル
                    </button>
                  </div>
                </form>
              ) : inspector.kind === 'sessions' && selectedSessions.length >= 2 ? (
                <div className="grid gap-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="m-0 text-[16px] tabular-nums">
                      {selectedSessions.length}件の予定を選択中
                    </h2>
                    <button
                      type="button"
                      aria-label="選択を解除"
                      onClick={() => setInspector({ kind: 'idle' })}
                      className="min-h-9 min-w-9 rounded-control border-0 bg-transparent p-1.5 text-muted hover:text-ink"
                    >
                      <X size={16} aria-hidden="true" />
                    </button>
                  </div>
                  <p className="m-0 text-[12px] text-muted">
                    ドラッグまたは下のボタンでまとめてずらせます。
                  </p>
                  <ul className="m-0 grid max-h-44 list-none gap-1.5 overflow-y-auto p-0">
                    {selectedSessions.map((session) => {
                      const examColor =
                        state.settings.exams.find((e) => e.id === session.examId)?.color ??
                        'var(--accent)';
                      const label =
                        session.kind === 'review'
                          ? `${state.settings.exams.find((e) => e.id === session.examId)?.name ?? '試験'} 復習`
                          : (state.settings.materials.find((m) => m.id === session.materialId)
                              ?.name ?? session.materialId);
                      return (
                        <li
                          key={session.id}
                          className="flex items-center justify-between gap-2 rounded-[10px] bg-soft/65 px-3 py-1.5 text-[13px]"
                        >
                          <span className="flex min-w-0 items-center gap-2">
                            <span
                              aria-hidden="true"
                              className="inline-block size-2 shrink-0 rounded-full"
                              style={{ background: examColor }}
                            />
                            <span className="truncate font-medium text-ink">{label}</span>
                          </span>
                          <span className="shrink-0 text-[12px] text-muted tabular-nums">
                            {clock(session.start)}–{clock(session.end)}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                  <div className="flex flex-wrap items-center gap-2">
                    {([-30, -15, 15, 30] as const).map((delta) => (
                      <button
                        key={delta}
                        type="button"
                        disabled={busy}
                        onClick={() => handleMoveSessions(selectedIds, delta)}
                        className="min-h-10 px-3 py-1.5 text-[13px] tabular-nums"
                      >
                        {delta > 0 ? `+${delta}分` : `${delta}分`}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => setInspector({ kind: 'idle' })}
                      className="ms-auto min-h-10 px-3.5 py-1.5 text-[13px]"
                    >
                      選択を解除
                    </button>
                  </div>
                </div>
              ) : inspector.kind === 'sessions' && selectedSession ? (
                <div className="grid gap-3.5">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span
                        aria-hidden="true"
                        className="inline-block size-2.5 shrink-0 rounded-full"
                        style={{
                          background:
                            state.settings.exams.find((e) => e.id === selectedSession.examId)
                              ?.color ?? 'var(--accent)',
                        }}
                      />
                      <h2 className="m-0 text-[16px] wrap-anywhere">
                        {selectedSession.kind === 'review'
                          ? `${state.settings.exams.find((e) => e.id === selectedSession.examId)?.name ?? '試験'} 復習`
                          : (state.settings.materials.find(
                              (m) => m.id === selectedSession.materialId,
                            )?.name ?? selectedSession.materialId)}
                      </h2>
                    </div>
                    <p className="m-0 mt-1 flex flex-wrap items-baseline gap-x-2 text-[13px] text-muted tabular-nums">
                      <span>
                        {clock(selectedSession.start)}–{clock(selectedSession.end)}
                      </span>
                      {selectedSession.kind === 'study' && (
                        <span>
                          {selectedSession.round + 1}周目 {selectedSession.count}
                          {materialUnit(
                            state.settings.materials.find(
                              (m) => m.id === selectedSession.materialId,
                            )?.unit,
                          )}
                        </span>
                      )}
                    </p>
                  </div>

                  <div className="grid gap-1.5">
                    <label
                      htmlFor={sessionStartId}
                      className="text-[13px] font-medium text-muted"
                    >
                      開始時刻
                    </label>
                    <input
                      id={sessionStartId}
                      type="time"
                      value={clock(selectedSession.start)}
                      disabled={busy}
                      onChange={(e) => {
                        const next = parseClockInput(e.target.value);
                        if (next !== null && Math.abs(next - selectedSession.start) > 0.01) {
                          handleMoveSession(selectedSession.id, next, 'push');
                        }
                      }}
                    />
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={busy || selectedSession.start <= 0}
                      onClick={() =>
                        handleMoveSession(
                          selectedSession.id,
                          Math.max(0, snapMinutes(selectedSession.start - 15, SNAP_MINUTES)),
                          'push',
                        )
                      }
                      className="min-h-10 px-3.5 py-1.5 text-[13px] tabular-nums"
                    >
                      -15分
                    </button>
                    <button
                      type="button"
                      disabled={
                        busy ||
                        selectedSession.start + (selectedSession.end - selectedSession.start) >= 1440
                      }
                      onClick={() => {
                        const dur = selectedSession.end - selectedSession.start;
                        const maxStart = Math.max(0, 1440 - Math.ceil(dur));
                        handleMoveSession(
                          selectedSession.id,
                          Math.min(maxStart, snapMinutes(selectedSession.start + 15, SNAP_MINUTES)),
                          'push',
                        );
                      }}
                      className="min-h-10 px-3.5 py-1.5 text-[13px] tabular-nums"
                    >
                      +15分
                    </button>
                    <button
                      type="button"
                      onClick={() => setInspector({ kind: 'idle' })}
                      className="min-h-10 px-3.5 py-1.5 text-[13px]"
                    >
                      閉じる
                    </button>
                    {selectedSession.kind === 'study' && (
                      <button
                        type="button"
                        className="primary ms-auto min-h-10 px-4 py-1.5 text-[13px]"
                        onClick={() => onRecord(selectedSession)}
                      >
                        進捗を記録
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <div className="grid gap-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="m-0 text-[16px]">勉強できない時間</h2>
                    <div className="flex flex-wrap items-center gap-2">
                      {state.plan && !state.proposal && !isStale && state.settings.materials.length > 0 && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={openNewUnplannedForm}
                          className="min-h-10 px-3.5 py-1.5 text-[13px]"
                        >
                          <Plus size={15} strokeWidth={1.75} aria-hidden="true" />
                          予定外の学習を追加
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => openNewExceptionForm()}
                        className="primary min-h-10 px-3.5 py-1.5 text-[13px]"
                      >
                        <Plus size={15} strokeWidth={1.75} aria-hidden="true" />
                        勉強できない時間を追加
                      </button>
                    </div>
                  </div>

                  {todayExceptions.length > 0 ? (
                    <ul className="m-0 list-none divide-y divide-line border-t border-line p-0">
                      {todayExceptions.map((ex) => {
                        const timeLabel =
                          ex.start === 0 && ex.end === 1440
                            ? '終日'
                            : `${clock(ex.start)}–${clock(ex.end)}`;
                        const label = ex.name.trim() || '勉強できない時間';
                        return (
                          <li
                            key={ex.id}
                            className="flex flex-wrap items-center justify-between gap-2 py-2.5"
                          >
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => openEditExceptionForm(ex)}
                              className="min-h-10 min-w-0 flex-1 justify-start rounded-control border-0 bg-transparent px-2 py-1.5 text-left hover:enabled:bg-soft"
                            >
                              <span className="min-w-0 truncate font-medium text-ink">
                                {label}
                              </span>
                              <span className="ms-auto shrink-0 text-[12px] text-muted tabular-nums">
                                {timeLabel}
                              </span>
                            </button>
                            {confirmDeleteId === ex.id ? (
                              <div
                                className={deleteConfirm}
                                role="group"
                                aria-label={`${label}の削除確認`}
                              >
                                <span className="text-ink">削除しますか？</span>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => void handleDeleteException(ex.id)}
                                  className="min-h-9 px-2.5 py-1 text-[12px] text-error"
                                >
                                  削除する
                                </button>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => setConfirmDeleteId(null)}
                                  className="min-h-9 px-2.5 py-1 text-[12px]"
                                >
                                  やめる
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                disabled={busy}
                                aria-label={`${label}を削除`}
                                onClick={() => setConfirmDeleteId(ex.id)}
                                className="min-h-9 px-2.5 py-1 text-[12px]"
                              >
                                削除
                              </button>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  ) : (
                    <p className="m-0 text-[13px] text-muted">
                      今日の勉強できない時間は登録されていません。
                    </p>
                  )}
                  <p className="m-0 border-t border-line pt-3 text-[12px] text-muted">
                    ドラッグで順序を入れ替え、Ctrl+クリックで複数選択してまとめてずらせます。
                  </p>
                </div>
              )}
            </section>
          )}

          <section
            className="min-w-0 border-t border-line pt-4 min-[960px]:border-t-0 min-[960px]:pt-0"
            aria-label="今日の学習実績"
          >
            <h2 className="mb-3 text-[16px]">今日の学習実績</h2>
            {todayRecords.length > 0 ? (
              <ul className="m-0 list-none divide-y divide-line border-t border-line p-0">
                {todayRecords.map((record) => {
                  const material = state.settings.materials.find(
                    (m) => m.id === record.materialId,
                  );
                  return (
                    <li
                      key={record.id}
                      className="flex items-baseline justify-between gap-3 py-2.5 text-[14px]"
                    >
                      <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                        <span className="font-medium text-ink">
                          {material?.name ?? record.materialId}
                        </span>
                        <span className="text-[12px] text-muted">{record.round + 1}周目</span>
                      </span>
                      <strong className="shrink-0 font-semibold text-accent tabular-nums">
                        ＋{record.count}
                        {materialUnit(material?.unit)}
                      </strong>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="mb-0 text-[13px] text-muted">まだ記録はありません。</p>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
