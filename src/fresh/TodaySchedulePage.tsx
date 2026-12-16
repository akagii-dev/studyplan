import { FormEvent, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Plus, Trash2, Undo2, X } from 'lucide-react';
import { Empty, Props, duration } from '../components/common';
import { choices, deleteConfirm } from '../components/ui';
import { materialUnit } from '../domain/calendarQuantity';
import { AppState, Exception, Session, clock, uid, weekday } from '../domain/model';
import { TodayScheduleItem, todayScheduleItems } from '../domain/nowSchedule';
import { blockingEvents, stalePlan } from '../domain/planAudit';
import { displayPlanSessions } from '../domain/planDisplay';
import {
  SNAP_MINUTES,
  TodayScheduleEditResult,
  addTodayException,
  deleteTodayException,
  moveTodaySession,
  snapMinutes,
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
  | { kind: 'session'; sessionId: string };

interface UndoSnapshot {
  exceptions: Exception[];
  plan: AppState['plan'];
  settingsUpdatedAt?: string;
  recordsRef: AppState['records'];
}

interface EditNotice {
  message: string;
  unplacedCount: number;
  outsideCount: number;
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

  const selectedSession = useMemo(() => {
    if (inspector.kind !== 'session') return null;
    return study.find((s) => s.id === inspector.sessionId) ?? null;
  }, [inspector, study]);

  const selectedId =
    inspector.kind === 'session'
      ? inspector.sessionId
      : inspector.kind === 'exception-form'
        ? inspector.editingId
        : null;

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

  async function runEdit(
    compute: (current: AppState) => TodayScheduleEditResult,
    options?: { emptyActionMessage?: string },
  ): Promise<boolean> {
    if (!update || busy) return false;
    setBusy(true);
    setErrorMsg('');
    let result: TodayScheduleEditResult | null = null;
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
          recordsRef: current.records,
        };
        return res.state;
      });
      const done = result as TodayScheduleEditResult | null;
      if (done?.error) {
        setErrorMsg(done.error);
        return false;
      }
      if (done?.changed && snapshot) {
        setUndoStack((prev) => [...prev.slice(-(MAX_UNDO_HISTORY - 1)), snapshot!]);
        const movedCount = done.moves.length;
        const unplacedCount = done.unplacedIds.length;
        const outsideCount = done.outsideStudyWindowIds.length;
        if (unplacedCount > 0 || outsideCount > 0 || movedCount > 0 || options?.emptyActionMessage) {
          const message =
            movedCount > 0
              ? `予定をずらしました（${movedCount}件移動）`
              : options?.emptyActionMessage ?? 'スケジュールを更新しました';
          setNotice({ message, unplacedCount, outsideCount });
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

  const handleMoveSession = (sessionId: string, targetStart: number) => {
    void runEdit((current) => moveTodaySession(current, date, sessionId, targetStart));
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
        selectedId,
        draftException,
        onMoveSession: handleMoveSession,
        onUpdateException: handleUpdateException,
        onCreateRange: (start, end) => openNewExceptionForm(start, end),
        onSelectItem: (item: TodayScheduleItem) => {
          setConfirmDeleteId(null);
          setErrorMsg('');
          if (item.session) {
            setInspector({ kind: 'session', sessionId: item.session.id });
          } else if (item.exception) {
            openEditExceptionForm(item.exception);
          }
        },
      }
    : undefined;

  const isStale = stalePlan(state.plan, state.settings);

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
                notice.unplacedCount > 0 || notice.outsideCount > 0 ? 'bg-warning' : 'bg-accent'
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
                          className="min-h-9 px-3 py-1 text-[13px] text-error"
                        >
                          <Trash2 size={14} aria-hidden="true" />
                          この予定を削除
                        </button>
                      )}
                    </div>
                  )}
                </form>
              ) : inspector.kind === 'session' && selectedSession ? (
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
                    <p className="m-0 mt-1 text-[13px] text-muted tabular-nums">
                      {clock(selectedSession.start)}–{clock(selectedSession.end)}
                      {selectedSession.kind === 'study' && (
                        <>
                          {' · '}
                          {selectedSession.round + 1}周目 {selectedSession.count}
                          {materialUnit(
                            state.settings.materials.find(
                              (m) => m.id === selectedSession.materialId,
                            )?.unit,
                          )}
                        </>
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
                          handleMoveSession(selectedSession.id, next);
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
                                className="min-h-9 px-2.5 py-1 text-[12px] text-error"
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
              <p className="mb-0 text-[13px] text-muted">まだ報告はありません。</p>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
