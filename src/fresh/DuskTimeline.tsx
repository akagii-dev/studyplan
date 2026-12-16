import { Check, GripVertical } from 'lucide-react';
import {
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { AppState, DateKey, Session, clock, contrastTextOn } from '../domain/model';
import {
  ScheduleItemKind,
  TodayScheduleItem,
  layoutTimelineItems,
  splitAllDayItems,
  timelineHourRange,
  todayScheduleItems,
} from '../domain/nowSchedule';
import { subtractIntervals } from '../domain/planner/intervals';
import {
  MIN_EXCEPTION_MINUTES,
  SNAP_MINUTES,
  SessionMoveMode,
  TodayScheduleEditResult,
  addTodayException,
  moveTodaySession,
  moveTodaySessions,
  snapMinutes,
  studyWindowsForDate,
  updateTodayException,
} from '../domain/todayScheduleEdit';
import { TimelineAllDay } from '../components/TimelineAllDay';
import { todayStudyRows } from '../domain/todayProgress';

const HOUR_HEIGHT = 48;
const PX_PER_MIN = HOUR_HEIGHT / 60;
const MIN_BLOCK_HEIGHT = 26;
const MIN_VISUAL_MINUTES = Math.ceil((MIN_BLOCK_HEIGHT + 2) / PX_PER_MIN);
const TOP_PAD = 10;
const BOTTOM_PAD = 14;
const PREVIEW_ID = '__draft_exception__';
const SWAP_PREVIEW_DWELL_MS = 110;
const SWAP_TRANSITION_BASE_DELAY_MS = 70;
const SWAP_TRANSITION_STAGGER_MS = 50;
const SWAP_TRANSITION_MAX_DELAY_MS = 320;

const snapDeltaMinutes = (delta: number) => Math.round(delta / SNAP_MINUTES) * SNAP_MINUTES;
const roundStart = (n: number) => Math.round(n * 100) / 100;

export interface DuskTimelineEdit {
  selectedIds: readonly string[];
  draftException?: { id?: string; name: string; start: number; end: number } | null;
  draftUnplanned?: { title: string; color: string; start: number; end: number } | null;
  onMoveSession: (sessionId: string, targetStart: number, mode?: SessionMoveMode) => void;
  onMoveSessions: (sessionIds: readonly string[], deltaMinutes: number) => void;
  onUpdateException: (exceptionId: string, patch: { start: number; end: number }) => void;
  onCreateRange: (start: number, end: number) => void;
  onSelectItem: (item: TodayScheduleItem, options?: { toggle?: boolean }) => void;
  onClearSelection: () => void;
}

type DragState =
  | {
      kind: 'move-session';
      sessionId: string;
      pointerId: number;
      startY: number;
      currentY: number;
      initialStart: number;
      currentStart: number;
      duration: number;
      moved: boolean;
    }
  | {
      kind: 'move-sessions';
      sessionIds: string[];
      anchorSessionId: string;
      pointerId: number;
      startY: number;
      currentY: number;
      initialStarts: Record<string, number>;
      anchorDuration: number;
      minDelta: number;
      maxDelta: number;
      deltaMinutes: number;
      moved: boolean;
    }
  | {
      kind: 'move-exception';
      exceptionId: string;
      name: string;
      pointerId: number;
      startY: number;
      initialStart: number;
      initialEnd: number;
      currentStart: number;
      currentEnd: number;
      moved: boolean;
    }
  | {
      kind: 'resize-exception';
      exceptionId: string;
      name: string;
      edge: 'top' | 'bottom';
      pointerId: number;
      startY: number;
      initialStart: number;
      initialEnd: number;
      currentStart: number;
      currentEnd: number;
      moved: boolean;
    }
  | {
      kind: 'create-exception';
      pointerId: number;
      startY: number;
      anchorMinute: number;
      currentMinute: number;
      moved: boolean;
    };

const kindColors: Record<Exclude<ScheduleItemKind, 'study' | 'review'>, string> = {
  class: '#b39ddb',
  busy: '#616161',
  exception: '#616161',
  meal: '#a79b8e',
  commute: '#78909c',
};

function itemColor(item: TodayScheduleItem): string {
  if (item.kind === 'study' || item.kind === 'review') {
    return item.examColor ?? '#0b8043';
  }
  return kindColors[item.kind];
}

export function DuskTimeline({
  state,
  date,
  minute,
  maxHeight,
  onRecord,
  edit,
}: {
  state: AppState;
  date: DateKey;
  minute: number;
  maxHeight?: number;
  onRecord?: (session: Session) => void;
  edit?: DuskTimelineEdit;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const didInitialScroll = useRef(false);
  const suppressClickRef = useRef(false);
  const anchorStartRef = useRef<number | null>(null);
  const recentlyDroppedIdsRef = useRef<Set<string>>(new Set());
  const prevItemStartsRef = useRef<Map<string, number>>(new Map());
  const lastDelayMapRef = useRef<{ sig: string; delays: Map<string, number> }>({
    sig: '',
    delays: new Map(),
  });
  const [drag, setDrag] = useState<DragState | null>(null);
  const dragRef = useRef<DragState | null>(null);
  dragRef.current = drag;
  const editRef = useRef(edit);
  editRef.current = edit;

  const clampedMinute = Math.min(1440, Math.max(0, Math.floor(minute)));

  const baseItems = useMemo(() => todayScheduleItems(state, date), [state, date]);
  const studyWindows = useMemo(
    () => (edit ? studyWindowsForDate(state.settings, date) : []),
    [edit, state.settings, date],
  );

  const rawPreviewResult = useMemo(() => {
    if (!edit) return null;
    if (drag?.moved) {
      if (drag.kind === 'move-session') {
        return moveTodaySession(state, date, drag.sessionId, drag.currentStart, { mode: 'swap' });
      }
      if (drag.kind === 'move-sessions') {
        return moveTodaySessions(state, date, drag.sessionIds, drag.deltaMinutes);
      }
      if (drag.kind === 'move-exception' || drag.kind === 'resize-exception') {
        return updateTodayException(state, date, drag.exceptionId, {
          start: drag.currentStart,
          end: drag.currentEnd,
        });
      }
      if (drag.kind === 'create-exception') {
        const lo = Math.min(drag.anchorMinute, drag.currentMinute);
        const hi = Math.max(drag.anchorMinute, drag.currentMinute);
        if (hi - lo >= MIN_EXCEPTION_MINUTES) {
          return addTodayException(
            state,
            date,
            { name: '勉強できない時間', start: lo, end: hi },
            PREVIEW_ID,
          );
        }
      }
      return null;
    }
    const draft = edit.draftException;
    if (draft && draft.start < draft.end) {
      if (draft.id && state.settings.exceptions.some((ex) => ex.id === draft.id)) {
        return updateTodayException(state, date, draft.id, {
          name: draft.name,
          start: draft.start,
          end: draft.end,
        });
      }
      return addTodayException(
        state,
        date,
        { name: draft.name, start: draft.start, end: draft.end },
        PREVIEW_ID,
      );
    }
    return null;
  }, [edit, drag, state, date]);

  const rawPreviewRef = useRef<TodayScheduleEditResult | null>(rawPreviewResult);
  rawPreviewRef.current = rawPreviewResult;

  const isDelayedSessionDrag =
    !!drag?.moved && (drag.kind === 'move-session' || drag.kind === 'move-sessions');
  const rawPreviewSignature = useMemo(() => {
    if (!rawPreviewResult) return '';
    if (rawPreviewResult.error) return `err:${rawPreviewResult.error}`;
    if (!rawPreviewResult.changed) return 'noop';
    return rawPreviewResult.moves.map((m) => `${m.id}:${m.toStart}:${m.toEnd}`).join('|');
  }, [rawPreviewResult]);

  const [delayedPreview, setDelayedPreview] = useState<TodayScheduleEditResult | null>(null);

  useEffect(() => {
    if (!isDelayedSessionDrag) {
      setDelayedPreview(null);
      return;
    }
    const timer = window.setTimeout(() => {
      setDelayedPreview(rawPreviewRef.current);
    }, SWAP_PREVIEW_DWELL_MS);
    return () => window.clearTimeout(timer);
  }, [isDelayedSessionDrag, rawPreviewSignature]);

  const previewResult = isDelayedSessionDrag ? delayedPreview : rawPreviewResult;

  const effectiveItems = useMemo(
    () =>
      previewResult && previewResult.state !== state
        ? todayScheduleItems(previewResult.state, date)
        : baseItems,
    [previewResult, state, date, baseItems],
  );

  const activeDraggedIds = useMemo(() => {
    if (!drag?.moved) return new Set<string>();
    if (drag.kind === 'move-session') return new Set([drag.sessionId]);
    if (drag.kind === 'move-sessions') return new Set(drag.sessionIds);
    return new Set<string>();
  }, [drag]);

  if (drag?.moved) {
    if (drag.kind === 'move-session') {
      anchorStartRef.current = drag.initialStart;
    } else if (drag.kind === 'move-sessions') {
      anchorStartRef.current = drag.initialStarts[drag.anchorSessionId] ?? null;
    }
  }

  const itemsSig = useMemo(
    () => effectiveItems.map((item) => `${item.id}:${roundStart(item.start)}:${roundStart(item.end)}`).join('|'),
    [effectiveItems],
  );

  let delayMap = lastDelayMapRef.current.delays;
  if (itemsSig !== lastDelayMapRef.current.sig) {
    const nextDelays = new Map<string, number>();
    if (prevItemStartsRef.current.size > 0) {
      const movedEntries = effectiveItems.flatMap((item) => {
        if (activeDraggedIds.has(item.id) || recentlyDroppedIdsRef.current.has(item.id)) return [];
        const prevStart = prevItemStartsRef.current.get(item.id);
        if (prevStart === undefined || Math.abs(item.start - prevStart) <= 0.01) return [];
        return [{ id: item.id, prevStart }];
      });
      if (movedEntries.length > 0) {
        const anchor =
          anchorStartRef.current ?? Math.min(...movedEntries.map((m) => m.prevStart));
        movedEntries.sort(
          (a, b) =>
            Math.abs(a.prevStart - anchor) - Math.abs(b.prevStart - anchor) ||
            a.prevStart - b.prevStart,
        );
        movedEntries.forEach((entry, rank) => {
          nextDelays.set(
            entry.id,
            Math.min(
              SWAP_TRANSITION_MAX_DELAY_MS,
              SWAP_TRANSITION_BASE_DELAY_MS + rank * SWAP_TRANSITION_STAGGER_MS,
            ),
          );
        });
      }
    }
    lastDelayMapRef.current = { sig: itemsSig, delays: nextDelays };
    delayMap = nextDelays;
  }

  useEffect(() => {
    prevItemStartsRef.current = new Map(effectiveItems.map((item) => [item.id, item.start]));
    if (!drag) {
      recentlyDroppedIdsRef.current.clear();
    }
  }, [effectiveItems, drag]);

  const movedIds = useMemo(() => {
    const ids = new Set((previewResult?.moves ?? []).map((m) => m.id));
    if (drag?.moved) {
      if (drag.kind === 'move-session') ids.add(drag.sessionId);
      if (drag.kind === 'move-sessions') {
        for (const id of drag.sessionIds) ids.add(id);
      }
      if (drag.kind === 'move-exception' || drag.kind === 'resize-exception') {
        ids.add(drag.exceptionId);
      }
      if (drag.kind === 'create-exception') ids.add(PREVIEW_ID);
    } else if (edit?.draftException) {
      ids.add(edit.draftException.id ?? PREVIEW_ID);
    }
    return ids;
  }, [previewResult, drag, edit?.draftException]);

  const { allDay, timed: items } = useMemo(
    () => splitAllDayItems(effectiveItems),
    [effectiveItems],
  );
  const laidOut = useMemo(() => layoutTimelineItems(items, MIN_VISUAL_MINUTES), [items]);
  const { startHour, endHour } = useMemo(() => {
    const base = timelineHourRange(items, clampedMinute);
    if (!edit) return base;
    const studyMinHour = studyWindows.length
      ? Math.floor(Math.min(...studyWindows.map(([a]) => a)) / 60)
      : undefined;
    const studyMaxHour = studyWindows.length
      ? Math.ceil(Math.max(...studyWindows.map(([, b]) => b)) / 60)
      : undefined;
    const start = Math.max(0, Math.min(base.startHour, studyMinHour ?? 6, 6));
    const end = Math.min(24, Math.max(base.endHour, studyMaxHour ?? 24, 24, start + 1));
    return { startHour: start, endHour: end };
  }, [items, clampedMinute, edit, studyWindows]);

  const nonStudyBands = useMemo(() => {
    if (!edit || studyWindows.length === 0) return [];
    return subtractIntervals([[startHour * 60, endHour * 60]], studyWindows);
  }, [edit, studyWindows, startHour, endHour]);

  const completedStudy = useMemo(() => {
    const done = new Set<string>();
    for (const row of todayStudyRows(state, date, false)) {
      if (row.progress.complete) {
        done.add(JSON.stringify([row.materialId, row.round]));
      }
    }
    return done;
  }, [state, date]);

  const hours = useMemo(
    () => Array.from({ length: endHour - startHour + 1 }, (_, index) => startHour + index),
    [startHour, endHour],
  );
  const totalHeight = TOP_PAD + (endHour - startHour) * HOUR_HEIGHT + BOTTOM_PAD;
  const nowTop = TOP_PAD + (clampedMinute - startHour * 60) * PX_PER_MIN;

  useEffect(() => {
    if (!maxHeight || didInitialScroll.current || !containerRef.current) return;
    containerRef.current.scrollTop = Math.max(0, nowTop - maxHeight * 0.35);
    didInitialScroll.current = true;
  }, [maxHeight, nowTop]);

  useEffect(() => {
    if (!drag) return;

    const toMinuteFromClientY = (clientY: number) => {
      const rect = gridRef.current?.getBoundingClientRect();
      if (!rect) return startHour * 60;
      const raw = startHour * 60 + (clientY - rect.top - TOP_PAD) / PX_PER_MIN;
      return Math.max(startHour * 60, Math.min(endHour * 60, snapMinutes(raw)));
    };

    const updateDrag = (next: DragState | null) => {
      dragRef.current = next;
      setDrag(next);
    };

    const onPointerMove = (event: PointerEvent) => {
      const current = dragRef.current;
      if (!current || event.pointerId !== current.pointerId) return;
      const dy = event.clientY - current.startY;
      const threshold = current.kind === 'create-exception' ? 10 : 5;
      const moved = current.moved || Math.abs(dy) >= threshold;
      const deltaMinutes = dy / PX_PER_MIN;

      if (current.kind === 'move-session') {
        const maxStart = Math.max(0, 1440 - Math.ceil(current.duration));
        const nextStart = Math.min(
          maxStart,
          Math.max(0, snapMinutes(current.initialStart + deltaMinutes)),
        );
        updateDrag({ ...current, moved, currentY: event.clientY, currentStart: nextStart });
      } else if (current.kind === 'move-sessions') {
        const snappedDelta = snapDeltaMinutes(deltaMinutes);
        const clampedDelta = Math.max(
          current.minDelta,
          Math.min(current.maxDelta, snappedDelta),
        );
        updateDrag({
          ...current,
          moved,
          currentY: event.clientY,
          deltaMinutes: clampedDelta,
        });
      } else if (current.kind === 'move-exception') {
        const dur = current.initialEnd - current.initialStart;
        const maxStart = Math.max(0, 1440 - dur);
        const nextStart = Math.min(
          maxStart,
          Math.max(0, snapMinutes(current.initialStart + deltaMinutes)),
        );
        updateDrag({ ...current, moved, currentStart: nextStart, currentEnd: nextStart + dur });
      } else if (current.kind === 'resize-exception') {
        if (current.edge === 'top') {
          const nextStart = Math.min(
            current.initialEnd - MIN_EXCEPTION_MINUTES,
            Math.max(0, snapMinutes(current.initialStart + deltaMinutes)),
          );
          updateDrag({ ...current, moved, currentStart: nextStart });
        } else {
          const nextEnd = Math.max(
            current.initialStart + MIN_EXCEPTION_MINUTES,
            Math.min(1440, snapMinutes(current.initialEnd + deltaMinutes)),
          );
          updateDrag({ ...current, moved, currentEnd: nextEnd });
        }
      } else {
        const nextMinute = toMinuteFromClientY(event.clientY);
        updateDrag({ ...current, moved, currentMinute: nextMinute });
      }
    };

    const finishDrag = (event: PointerEvent, commit: boolean) => {
      const current = dragRef.current;
      if (!current || event.pointerId !== current.pointerId) return;
      updateDrag(null);
      const activeEdit = editRef.current;
      if (!commit || !current.moved || !activeEdit) return;

      suppressClickRef.current = true;
      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 0);

      if (current.kind === 'move-session') {
        anchorStartRef.current = current.initialStart;
        recentlyDroppedIdsRef.current = new Set([current.sessionId]);
        if (Math.abs(current.currentStart - current.initialStart) > 0.01) {
          activeEdit.onMoveSession(current.sessionId, current.currentStart, 'swap');
        }
      } else if (current.kind === 'move-sessions') {
        anchorStartRef.current = current.initialStarts[current.anchorSessionId] ?? null;
        recentlyDroppedIdsRef.current = new Set(current.sessionIds);
        if (Math.abs(current.deltaMinutes) > 0.01) {
          activeEdit.onMoveSessions(current.sessionIds, current.deltaMinutes);
        }
      } else if (current.kind === 'move-exception' || current.kind === 'resize-exception') {
        if (
          current.currentStart !== current.initialStart ||
          current.currentEnd !== current.initialEnd
        ) {
          activeEdit.onUpdateException(current.exceptionId, {
            start: current.currentStart,
            end: current.currentEnd,
          });
        }
      } else {
        const lo = Math.min(current.anchorMinute, current.currentMinute);
        const hi = Math.max(current.anchorMinute, current.currentMinute);
        if (hi - lo >= MIN_EXCEPTION_MINUTES) {
          activeEdit.onCreateRange(lo, hi);
        }
      }
    };

    const onPointerUp = (event: PointerEvent) => finishDrag(event, true);
    const onPointerCancel = (event: PointerEvent) => finishDrag(event, false);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        updateDrag(null);
      }
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerCancel);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [!!drag, startHour, endHour]);

  useEffect(() => {
    if (!edit || edit.selectedIds.length === 0 || drag) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      const target = event.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;
      event.preventDefault();
      editRef.current?.onClearSelection();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [!!edit, edit?.selectedIds.length, !!drag]);

  const handleGridPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    suppressClickRef.current = false;
    if (!edit) return;
    if (event.button !== 0 || event.pointerType === 'touch') return;
    if (event.target !== event.currentTarget) return;
    const rect = gridRef.current?.getBoundingClientRect();
    if (!rect) return;
    const raw = startHour * 60 + (event.clientY - rect.top - TOP_PAD) / PX_PER_MIN;
    const snapped = Math.max(startHour * 60, Math.min(endHour * 60, snapMinutes(raw)));
    const nextDrag: DragState = {
      kind: 'create-exception',
      pointerId: event.pointerId,
      startY: event.clientY,
      anchorMinute: snapped,
      currentMinute: snapped,
      moved: false,
    };
    dragRef.current = nextDrag;
    setDrag(nextDrag);
  };

  const handleBlockKeyDown = (
    event: ReactKeyboardEvent<HTMLButtonElement>,
    item: TodayScheduleItem,
  ) => {
    suppressClickRef.current = false;
    if (!edit) return;
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    const step = event.shiftKey ? SNAP_MINUTES : 15;
    const delta = event.key === 'ArrowUp' ? -step : step;
    if (item.session) {
      if (edit.selectedIds.includes(item.session.id) && edit.selectedIds.length >= 2) {
        edit.onMoveSessions(edit.selectedIds, delta);
        return;
      }
      const dur = item.end - item.start;
      const maxStart = Math.max(0, 1440 - Math.ceil(dur));
      const nextStart = Math.max(
        0,
        Math.min(maxStart, snapMinutes(item.start + delta, SNAP_MINUTES)),
      );
      if (Math.abs(nextStart - item.start) > 0.01) {
        edit.onMoveSession(item.session.id, nextStart, 'push');
      }
    } else if (item.exception) {
      const dur = item.end - item.start;
      const maxStart = Math.max(0, 1440 - dur);
      const nextStart = Math.max(
        0,
        Math.min(maxStart, snapMinutes(item.start + delta, SNAP_MINUTES)),
      );
      if (nextStart !== item.start) {
        edit.onUpdateException(item.exception.id, { start: nextStart, end: nextStart + dur });
      }
    }
  };

  const showCreateOverlay =
    drag?.kind === 'create-exception' &&
    drag.moved &&
    Math.abs(drag.currentMinute - drag.anchorMinute) > 0;
  const createLo = showCreateOverlay ? Math.min(drag.anchorMinute, drag.currentMinute) : 0;
  const createHi = showCreateOverlay ? Math.max(drag.anchorMinute, drag.currentMinute) : 0;

  const selectedIdSet = new Set(edit?.selectedIds ?? []);
  const singleSelectedId = edit && edit.selectedIds.length === 1 ? edit.selectedIds[0] : null;
  const isMultiSessionSelected = !!edit && edit.selectedIds.length >= 2;
  const multiDragDyBounds = (() => {
    if (!drag || drag.kind !== 'move-sessions' || !drag.moved) return { minDy: 0, maxDy: 0 };
    const starts = Object.values(drag.initialStarts);
    const minInitial = Math.min(...starts);
    const maxInitialEnd = Math.max(
      ...baseItems
        .filter((b) => drag.sessionIds.includes(b.id))
        .map((b) => b.end),
    );
    return {
      minDy: (startHour * 60 - minInitial) * PX_PER_MIN,
      maxDy: (endHour * 60 - maxInitialEnd) * PX_PER_MIN,
    };
  })();

  const errorBannerPos = (() => {
    if (!rawPreviewResult?.error || !drag?.moved) return null;
    if (drag.kind === 'move-session') {
      return {
        start: drag.currentStart,
        duration: drag.duration,
      };
    }
    if (drag.kind === 'move-sessions') {
      const anchorInit = drag.initialStarts[drag.anchorSessionId];
      if (anchorInit === undefined) return null;
      return {
        start: Math.max(0, Math.min(1440 - drag.anchorDuration, anchorInit + drag.deltaMinutes)),
        duration: drag.anchorDuration,
      };
    }
    return null;
  })();

  return (
    <>
      <TimelineAllDay
        items={allDay}
        selectedId={singleSelectedId}
        onSelectItem={edit?.onSelectItem}
      />
      <div
        ref={containerRef}
        tabIndex={maxHeight ? 0 : undefined}
        role={maxHeight ? 'region' : undefined}
        aria-label={maxHeight ? '今日のタイムライン' : undefined}
        className={
          maxHeight
            ? 'today-timeline overflow-y-auto overscroll-contain focus-visible:outline-2 focus-visible:outline-accent'
            : 'today-timeline'
        }
        style={maxHeight ? { maxHeight } : undefined}
      >
        <div className="relative w-full select-none" style={{ height: totalHeight }}>
          {nonStudyBands.map(([a, b]) => (
            <div
              key={`non-study-${a}-${b}`}
              aria-hidden="true"
              className="pointer-events-none absolute right-0 left-[56px] bg-soft/35"
              style={{
                top: TOP_PAD + (a - startHour * 60) * PX_PER_MIN,
                height: (b - a) * PX_PER_MIN,
              }}
            />
          ))}

          <div
            className="pointer-events-none absolute top-0 bottom-0 left-[52px] w-px bg-line"
            aria-hidden="true"
          />
          {hours.map((hour, index) => {
            const top = TOP_PAD + (hour - startHour) * HOUR_HEIGHT;
            return (
              <div key={hour} aria-hidden="true">
                <span
                  className="pointer-events-none absolute left-0 w-[44px] -translate-y-1/2 text-right text-[11px] font-medium text-muted tabular-nums"
                  style={{ top }}
                >
                  {clock(hour * 60)}
                </span>
                <div
                  className="pointer-events-none absolute right-0 left-[47px] border-t border-line"
                  style={{ top }}
                />
                {edit && index < hours.length - 1 && (
                  <div
                    className="pointer-events-none absolute right-0 left-[56px] border-t border-dashed border-line/50"
                    style={{ top: top + HOUR_HEIGHT / 2 }}
                  />
                )}
              </div>
            );
          })}

          <div
            ref={gridRef}
            onPointerDown={handleGridPointerDown}
            className={`absolute inset-y-0 right-1 left-[56px]${edit ? ' cursor-crosshair' : ''}`}
          >
            {showCreateOverlay && createHi - createLo < MIN_EXCEPTION_MINUTES && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute right-0 left-0 z-10 rounded-[8px] border-2 border-dashed border-accent bg-surface/90 px-2 py-0.5 text-[11px] font-medium text-ink"
                style={{
                  top: TOP_PAD + (createLo - startHour * 60) * PX_PER_MIN,
                  height: Math.max(12, (createHi - createLo) * PX_PER_MIN),
                }}
              >
                {clock(createLo)}–{clock(createHi)}（15分以上で作成）
              </div>
            )}

            {errorBannerPos && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute right-0 left-0 z-20 rounded-[8px] border-2 border-dashed border-error bg-soft/75 px-2 py-1 text-[11px] font-medium text-error"
                style={{
                  top: TOP_PAD + (errorBannerPos.start - startHour * 60) * PX_PER_MIN,
                  height: Math.max(MIN_BLOCK_HEIGHT, errorBannerPos.duration * PX_PER_MIN - 2),
                }}
              >
                {clock(errorBannerPos.start)}（ここには移動できません）
              </div>
            )}

            {!drag?.moved &&
              edit?.draftUnplanned &&
              edit.draftUnplanned.start < edit.draftUnplanned.end && (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute right-0 left-0 z-10 overflow-hidden rounded-[8px] border-2 border-dashed bg-surface/90 px-2.5 py-1 text-[11px] font-medium text-ink"
                  style={{
                    top: TOP_PAD + (edit.draftUnplanned.start - startHour * 60) * PX_PER_MIN,
                    height: Math.max(
                      MIN_BLOCK_HEIGHT,
                      (edit.draftUnplanned.end - edit.draftUnplanned.start) * PX_PER_MIN - 2,
                    ),
                    borderColor: edit.draftUnplanned.color,
                  }}
                >
                  <span className="block truncate font-semibold">{edit.draftUnplanned.title}</span>
                  <span className="block tabular-nums">
                    {clock(edit.draftUnplanned.start)}–{clock(edit.draftUnplanned.end)}（追加予定）
                  </span>
                </div>
              )}

            {activeDraggedIds.size > 0 &&
              previewResult &&
              !previewResult.error &&
              previewResult.changed &&
              laidOut
                .filter(({ item }) => activeDraggedIds.has(item.id))
                .map(({ item, column, columns }) => (
                  <div
                    key={`drop-slot-${item.id}`}
                    aria-hidden="true"
                    className="pointer-events-none absolute z-10 overflow-hidden rounded-[8px] border-2 border-dashed border-accent/70 bg-accent/10 px-2 py-0.5 text-[11px] font-medium text-ink motion-safe:transition-[top,height] motion-safe:duration-[220ms] motion-safe:ease-[cubic-bezier(0.22,1,0.36,1)]"
                    style={{
                      top: TOP_PAD + (item.start - startHour * 60) * PX_PER_MIN,
                      height: Math.max(MIN_BLOCK_HEIGHT, (item.end - item.start) * PX_PER_MIN - 2),
                      left: `${(column / columns) * 100}%`,
                      width: `calc(${100 / columns}% - 3px)`,
                    }}
                  >
                    <span className="tabular-nums">
                      {clock(item.start)}–{clock(item.end)}
                    </span>
                  </div>
                ))}

            {laidOut.map(({ item, column, columns }) => {
              const bg = itemColor(item);
              const fg = contrastTextOn(bg);
              const isComplete =
                item.kind === 'study' && item.session
                  ? completedStudy.has(
                      JSON.stringify([item.session.materialId, item.session.round]),
                    )
                  : false;
              const isActivelyDragged = activeDraggedIds.has(item.id);
              const baseTop = TOP_PAD + (item.start - startHour * 60) * PX_PER_MIN;
              let top = baseTop;
              let left = `${(column / columns) * 100}%`;
              let width = `calc(${100 / columns}% - 3px)`;
              if (isActivelyDragged && drag?.moved) {
                if (drag.kind === 'move-session') {
                  const rawDy = drag.currentY - drag.startY;
                  const initialTop = TOP_PAD + (drag.initialStart - startHour * 60) * PX_PER_MIN;
                  const minTop = TOP_PAD;
                  const maxTop =
                    TOP_PAD + (endHour * 60 - startHour * 60 - drag.duration) * PX_PER_MIN;
                  top = Math.max(minTop, Math.min(maxTop, initialTop + rawDy));
                  left = '0%';
                  width = 'calc(100% - 3px)';
                } else if (drag.kind === 'move-sessions') {
                  const initStart = drag.initialStarts[item.id] ?? item.start;
                  const initialTop = TOP_PAD + (initStart - startHour * 60) * PX_PER_MIN;
                  const clampedDy = Math.max(
                    multiDragDyBounds.minDy,
                    Math.min(multiDragDyBounds.maxDy, drag.currentY - drag.startY),
                  );
                  top = initialTop + clampedDy;
                  left = '0%';
                  width = 'calc(100% - 3px)';
                }
              }
              const height = Math.max(MIN_BLOCK_HEIGHT, (item.end - item.start) * PX_PER_MIN - 2);
              const compact = height < 36;
              const tall = height >= 56;
              const timeRange = `${clock(item.start)}–${clock(item.end)}`;
              const displayTitle = isComplete ? `✓ ${item.title}` : item.title;
              const transitionDelayMs = !isActivelyDragged ? (delayMap.get(item.id) ?? 0) : 0;
              const style = {
                top,
                height,
                left,
                width,
                backgroundColor: bg,
                color: fg,
                ...(edit && !isActivelyDragged && transitionDelayMs > 0
                  ? { transitionDelay: `${transitionDelayMs}ms` }
                  : {}),
              };

              const isPreview = item.id === PREVIEW_ID;
              const isEditableSession = !!edit && !!item.session;
              const isEditableException =
                !!edit && item.kind === 'exception' && !!item.exception && !isPreview;
              const isEditable = isEditableSession || isEditableException;
              const isSelected = !!edit && selectedIdSet.has(item.id);
              const showMultiCheck = isMultiSessionSelected && isSelected && !!item.session;
              const isMoved = movedIds.has(item.id);
              const hasDragError =
                !!rawPreviewResult?.error &&
                drag?.moved &&
                ((drag.kind === 'move-session' && drag.sessionId === item.session?.id) ||
                  (drag.kind === 'move-sessions' &&
                    !!item.session &&
                    drag.sessionIds.includes(item.session.id)));

              const gripOrCheck = isEditable ? (
                showMultiCheck ? (
                  <Check size={12} strokeWidth={2.5} aria-hidden="true" className="shrink-0" />
                ) : (
                  <GripVertical size={12} strokeWidth={2} aria-hidden="true" className="shrink-0" />
                )
              ) : null;

              const inner = compact ? (
                <div className="flex h-full min-w-0 items-center justify-between gap-1.5 overflow-hidden px-2">
                  <span className="flex min-w-0 items-center gap-1">
                    {gripOrCheck}
                    <span
                      className={`min-w-0 truncate text-[12px] leading-none font-semibold${
                        isComplete ? ' line-through' : ''
                      }`}
                    >
                      {displayTitle}
                    </span>
                  </span>
                  <span className="shrink-0 text-[11px] leading-none tabular-nums">
                    {item.subtitle ?? timeRange}
                  </span>
                </div>
              ) : tall ? (
                <div className="flex h-full min-w-0 flex-col justify-start overflow-hidden px-2.5 py-1 leading-tight">
                  <span className="flex min-w-0 items-center gap-1">
                    {gripOrCheck}
                    <span
                      className={`truncate text-[12px] font-semibold${isComplete ? ' line-through' : ''}`}
                    >
                      {displayTitle}
                    </span>
                  </span>
                  <span className="truncate text-[11px] tabular-nums">{timeRange}</span>
                  {item.subtitle && <span className="truncate text-[11px]">{item.subtitle}</span>}
                </div>
              ) : (
                <div className="flex h-full min-w-0 flex-col justify-start overflow-hidden px-2.5 py-1 leading-tight">
                  <span className="flex min-w-0 items-center gap-1">
                    {gripOrCheck}
                    <span
                      className={`truncate text-[12px] font-semibold${isComplete ? ' line-through' : ''}`}
                    >
                      {displayTitle}
                    </span>
                  </span>
                  <span className="truncate text-[11px] tabular-nums">
                    {timeRange}
                    {item.subtitle ? ` ${item.subtitle}` : ''}
                  </span>
                </div>
              );

              if (edit && isEditable) {
                const startBodyDrag = (event: ReactPointerEvent<HTMLButtonElement>) => {
                  suppressClickRef.current = false;
                  if (event.button !== 0) return;
                  event.stopPropagation();
                  if (item.session) {
                    if (
                      edit.selectedIds.includes(item.session.id) &&
                      edit.selectedIds.length >= 2
                    ) {
                      const selectedSessions = baseItems.filter(
                        (b) => !!b.session && edit.selectedIds.includes(b.session.id),
                      );
                      const initialStarts: Record<string, number> = {};
                      for (const sItem of selectedSessions) {
                        initialStarts[sItem.session!.id] = sItem.start;
                      }
                      const starts = selectedSessions.map((sItem) => sItem.start);
                      const ends = selectedSessions.map((sItem) => sItem.end);
                      const nextDrag: DragState = {
                        kind: 'move-sessions',
                        sessionIds: selectedSessions.map((sItem) => sItem.session!.id),
                        anchorSessionId: item.session.id,
                        pointerId: event.pointerId,
                        startY: event.clientY,
                        currentY: event.clientY,
                        initialStarts,
                        anchorDuration: item.end - item.start,
                        minDelta: -Math.min(...starts),
                        maxDelta: 1440 - Math.max(...ends),
                        deltaMinutes: 0,
                        moved: false,
                      };
                      dragRef.current = nextDrag;
                      setDrag(nextDrag);
                      return;
                    }
                    const nextDrag: DragState = {
                      kind: 'move-session',
                      sessionId: item.session.id,
                      pointerId: event.pointerId,
                      startY: event.clientY,
                      currentY: event.clientY,
                      initialStart: item.start,
                      currentStart: item.start,
                      duration: item.end - item.start,
                      moved: false,
                    };
                    dragRef.current = nextDrag;
                    setDrag(nextDrag);
                  } else if (item.exception) {
                    const nextDrag: DragState = {
                      kind: 'move-exception',
                      exceptionId: item.exception.id,
                      name: item.title,
                      pointerId: event.pointerId,
                      startY: event.clientY,
                      initialStart: item.start,
                      initialEnd: item.end,
                      currentStart: item.start,
                      currentEnd: item.end,
                      moved: false,
                    };
                    dragRef.current = nextDrag;
                    setDrag(nextDrag);
                  }
                };

                const startResize = (edge: 'top' | 'bottom') => (event: ReactPointerEvent<HTMLDivElement>) => {
                  suppressClickRef.current = false;
                  if (!item.exception || event.button !== 0) return;
                  event.stopPropagation();
                  const nextDrag: DragState = {
                    kind: 'resize-exception',
                    exceptionId: item.exception.id,
                    name: item.title,
                    edge,
                    pointerId: event.pointerId,
                    startY: event.clientY,
                    initialStart: item.start,
                    initialEnd: item.end,
                    currentStart: item.start,
                    currentEnd: item.end,
                    moved: false,
                  };
                  dragRef.current = nextDrag;
                  setDrag(nextDrag);
                };

                const ringClass = hasDragError
                  ? 'ring-2 ring-error'
                  : isSelected && isMultiSessionSelected
                    ? 'ring-2 ring-accent ring-offset-1 ring-offset-surface'
                    : isSelected || isMoved
                      ? 'ring-2 ring-accent'
                      : '';
                const motionClass = isActivelyDragged
                  ? 'z-30 shadow-lg opacity-95 transition-none'
                  : 'motion-safe:transition-[top,left,width,height,box-shadow] motion-safe:duration-[320ms] motion-safe:ease-[cubic-bezier(0.22,1,0.36,1)]';

                return (
                  <div
                    key={item.id}
                    data-item-id={item.id}
                    data-item-kind={item.kind}
                    style={style}
                    className={`today-timeline-item absolute overflow-hidden rounded-[8px] ${motionClass} ${ringClass}`}
                  >
                    <button
                      type="button"
                      aria-label={
                        item.exception
                          ? `${displayTitle} ${timeRange} 勉強できない時間を編集`
                          : `${displayTitle} ${timeRange}${item.subtitle ? ` ${item.subtitle}` : ''} を編集`
                      }
                      aria-pressed={isSelected}
                      onPointerDown={startBodyDrag}
                      onKeyDown={(event) => handleBlockKeyDown(event, item)}
                      onClick={(event) => {
                        if (suppressClickRef.current) {
                          suppressClickRef.current = false;
                          return;
                        }
                        edit.onSelectItem(item, { toggle: event.ctrlKey || event.metaKey });
                      }}
                      className="block size-full min-h-0 touch-none cursor-grab rounded-[8px] border-0 bg-transparent p-0 text-left text-inherit transition-[filter] hover:brightness-95 active:cursor-grabbing focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent dark:hover:brightness-110"
                    >
                      {inner}
                    </button>
                    {isEditableException && (
                      <>
                        <div
                          aria-hidden="true"
                          onPointerDown={startResize('top')}
                          className="absolute inset-x-0 top-0 h-1.5 touch-none cursor-ns-resize"
                        />
                        <div
                          aria-hidden="true"
                          onPointerDown={startResize('bottom')}
                          className="absolute inset-x-0 bottom-0 h-1.5 touch-none cursor-ns-resize"
                        />
                      </>
                    )}
                  </div>
                );
              }

              if (item.session && onRecord && !edit) {
                const session = item.session;
                return (
                  <button
                    key={item.id}
                    type="button"
                    style={style}
                    aria-label={`${displayTitle} ${timeRange}${item.subtitle ? ` ${item.subtitle}` : ''} を記録`}
                    className="today-timeline-item absolute block min-h-0 cursor-pointer overflow-hidden rounded-[8px] border-0 p-0 text-left transition-[filter] hover:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent dark:hover:brightness-110"
                    onClick={() => onRecord(session)}
                  >
                    {inner}
                  </button>
                );
              }

              return (
                <div
                  key={item.id}
                  data-item-id={item.id}
                  data-item-kind={item.kind}
                  style={style}
                  className={`today-timeline-item absolute block overflow-hidden rounded-[8px] p-0 text-left${
                    edit
                      ? ' motion-safe:transition-[top,left,width,height,box-shadow] motion-safe:duration-[320ms] motion-safe:ease-[cubic-bezier(0.22,1,0.36,1)]'
                      : ''
                  }${isPreview ? ' ring-2 ring-accent opacity-90' : ''}`}
                >
                  {inner}
                </div>
              );
            })}
          </div>

          <div
            className="today-now-line pointer-events-none absolute right-0 left-[47px] z-20 flex h-2.5 -translate-y-1/2 items-center"
            style={{ top: nowTop }}
            role="img"
            aria-label={`現在時刻 ${clock(Math.min(1439, clampedMinute))}`}
          >
            <span className="size-2.5 shrink-0 rounded-full bg-now-line" />
            <span className="h-[2px] flex-1 bg-now-line" />
          </div>
        </div>
      </div>
    </>
  );
}
