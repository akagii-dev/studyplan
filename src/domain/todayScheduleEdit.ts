import { calendarDisplayQuantity, materialUnit } from './calendarQuantity';
import { commuteErrors } from './commute';
import {
  AppState,
  DateKey,
  Exception,
  Interval,
  Progress,
  Session,
  Settings,
  remaining,
  weekday,
} from './model';
import { stalePlan, unavailableEvents } from './planAudit';
import { displayPlanSessions, todayDisplayMinStart } from './planDisplay';
import { compactHistory } from './planHistory';
import { PlanningContext } from './planner/context';
import { capacityForDate } from './planner/capacity';
import { mergeIntervals, subtractIntervals } from './planner/intervals';
import { allocateProgress, prepareAdjustment } from './progressAllocation';
import {
  currentProgressAdjustment,
  recordAndAdjust as recordAndAdjustWithContext,
} from './progressAdjustment';
import { settleRewards } from './rewards';
import { workPrecedence } from './terms';
import { todayStudyRows } from './todayProgress';

export const SNAP_MINUTES = 5;
export const MIN_EXCEPTION_MINUTES = 15;

const EPS = 1e-7;

export type SessionMoveMode = 'swap' | 'push';

export interface SessionMove {
  id: string;
  fromStart: number;
  fromEnd: number;
  toStart: number;
  toEnd: number;
}

export interface TodayScheduleEditResult {
  state: AppState;
  changed: boolean;
  moves: SessionMove[];
  outsideStudyWindowIds: string[];
  unplacedIds: string[];
  error?: string;
}

interface PlacedSlot {
  start: number;
  end: number;
  session: Session;
}

type ExceptionMutation =
  | { kind: 'none' }
  | { kind: 'add'; exception: Exception }
  | { kind: 'update'; exception: Exception }
  | { kind: 'delete'; id: string };

const round2 = (n: number) => Math.round(n * 100) / 100;

const bySessionOrder = (a: Session, b: Session) =>
  a.date.localeCompare(b.date) || a.start - b.start || a.end - b.end || a.id.localeCompare(b.id);

export function snapMinutes(value: number, step = SNAP_MINUTES): number {
  if (!Number.isFinite(value)) return 0;
  const clamped = Math.min(1440, Math.max(0, value));
  return Math.min(1440, Math.max(0, Math.round(clamped / step) * step));
}

/** Merged study windows active on `date`. */
export function studyWindowsForDate(settings: Settings, date: DateKey): Interval[] {
  const day = weekday(date);
  return mergeIntervals(
    settings.windows
      .filter(
        (w) =>
          w.kind === 'study' &&
          w.from <= date &&
          date <= w.to &&
          w.weekdays.includes(day),
      )
      .map((w) => [Math.max(0, w.start), Math.min(1440, w.end)] as Interval)
      .filter(([a, b]) => a < b),
  );
}

function safeSettingsForDate(settings: Settings): Settings {
  if (commuteErrors(settings.commute).length === 0) return settings;
  return { ...settings, commute: undefined };
}

function blockedIntervalsForDate(settings: Settings, date: DateKey): Interval[] {
  const safe = safeSettingsForDate(settings);
  return mergeIntervals(
    unavailableEvents(safe, date)
      .map((e) => [Math.max(0, e.start), Math.min(1440, e.end)] as Interval)
      .filter(([a, b]) => a < b),
  );
}

function hasBlockedBetween(blocked: readonly Interval[], a: number, b: number): boolean {
  if (b - a <= EPS) return false;
  return blocked.some(([bs, be]) => bs < b - EPS && be > a + EPS);
}

function overlapsAny(intervals: readonly Interval[], start: number, end: number): boolean {
  return intervals.some(([a, b]) => a < end - EPS && start < b - EPS);
}

function insertPlaced(placed: PlacedSlot[], entry: PlacedSlot): void {
  placed.push(entry);
  placed.sort((a, b) => a.start - b.start || a.end - b.end);
}

function continuousNeighborCheck(
  placed: readonly PlacedSlot[],
  start: number,
  end: number,
  block: number,
  rest: number,
  blocked: readonly Interval[],
): { ok: boolean; nextCursor?: number } {
  const dur = end - start;
  let beforeEnd: number | undefined;
  let beforeRun = 0;
  let afterStart: number | undefined;
  let afterEndMax = end;
  let afterRun = 0;

  let prevCursor = start;
  for (let i = placed.length - 1; i >= 0; i--) {
    const slot = placed[i];
    if (slot.end > start + EPS) continue;
    if (prevCursor - slot.end >= rest - EPS || hasBlockedBetween(blocked, slot.end, prevCursor)) {
      break;
    }
    if (beforeEnd === undefined) beforeEnd = slot.end;
    beforeRun += slot.end - slot.start;
    prevCursor = slot.start;
  }

  let nextCursor = end;
  for (let i = 0; i < placed.length; i++) {
    const slot = placed[i];
    if (slot.start < end - EPS) continue;
    if (slot.start - nextCursor >= rest - EPS || hasBlockedBetween(blocked, nextCursor, slot.start)) {
      break;
    }
    if (afterStart === undefined) afterStart = slot.start;
    afterRun += slot.end - slot.start;
    afterEndMax = slot.end;
    nextCursor = slot.end;
  }

  if (beforeEnd !== undefined && beforeRun + dur > block + EPS) {
    return { ok: false, nextCursor: round2(beforeEnd + rest) };
  }
  if (afterStart !== undefined && beforeRun + dur + afterRun > block + EPS) {
    return {
      ok: false,
      nextCursor: round2(dur + afterRun > block + EPS ? afterEndMax + rest : afterEndMax),
    };
  }
  return { ok: true };
}

function findEarliestSlot(
  minStart: number,
  maxEnd: number,
  dur: number,
  intervals: readonly Interval[],
  placed: readonly PlacedSlot[],
  block: number,
  rest: number,
  blocked: readonly Interval[],
): [number, number] | null {
  for (const [rawA, rawB] of intervals) {
    const a = Math.max(rawA, minStart);
    const b = Math.min(rawB, maxEnd);
    if (b - a + EPS < dur) continue;
    let cursor = round2(a);
    let guard = 0;
    while (cursor + dur <= b + EPS && guard++ < 512) {
      const end = Math.min(b, round2(cursor + dur));
      const conflict = placed.find((p) => p.start < end - EPS && cursor < p.end - EPS);
      if (conflict) {
        cursor = round2(Math.max(cursor + 0.01, conflict.end));
        continue;
      }
      const check = continuousNeighborCheck(placed, cursor, end, block, rest, blocked);
      if (!check.ok) {
        cursor = round2(Math.max(cursor + 0.01, check.nextCursor ?? cursor + rest));
        continue;
      }
      return [cursor, Math.min(1440, round2(cursor + dur))];
    }
  }
  return null;
}

function resolveNonObstacleStart(
  targetStart: number,
  dur: number,
  openDay: readonly Interval[],
  minAllowed: number,
): number | null {
  let best: number | null = null;
  let bestDist = Infinity;
  for (const [rawA, b] of openDay) {
    const lo = Math.max(rawA, minAllowed);
    const hi = b - dur;
    if (hi + EPS < lo) continue;
    const candidate = round2(Math.min(Math.max(lo, targetStart), hi));
    const dist = Math.abs(candidate - targetStart);
    if (
      dist < bestDist - EPS ||
      (Math.abs(dist - bestDist) <= EPS && best !== null && candidate > best)
    ) {
      best = candidate;
      bestDist = dist;
    }
  }
  return best;
}

interface ReflowContext {
  settings: Settings;
  date: DateKey;
  minDayStart: number;
  blocked: Interval[];
  openDay: Interval[];
  studyWindows: Interval[];
  studyFree: Interval[];
  block: number;
  rest: number;
}

function buildContext(state: AppState, settings: Settings, date: DateKey): ReflowContext {
  const minDayStart = todayDisplayMinStart(state, date);
  const blocked = blockedIntervalsForDate(settings, date);
  const openDay = subtractIntervals([[minDayStart, 1440]], blocked);
  const studyWindows = studyWindowsForDate(settings, date);
  const studyFree = studyWindows.length
    ? subtractIntervals(
        studyWindows
          .map(([a, b]) => [Math.max(minDayStart, a), b] as Interval)
          .filter(([a, b]) => a < b),
        blocked,
      )
    : [];
  const block = Math.max(1, settings.block || 50);
  const rest = Math.max(0, settings.rest ?? 10);
  return { settings, date, minDayStart, blocked, openDay, studyWindows, studyFree, block, rest };
}

function reflowSessions(
  ctx: ReflowContext,
  sessions: readonly Session[],
  initialPlaced: readonly PlacedSlot[],
): { placed: PlacedSlot[]; moves: SessionMove[]; unplacedIds: string[] } {
  const precedes = workPrecedence(ctx.settings);
  const placed: PlacedSlot[] = [...initialPlaced].sort(
    (a, b) => a.start - b.start || a.end - b.end,
  );
  const moves: SessionMove[] = [];
  const unplacedIds: string[] = [];
  let lastShiftedEnd = 0;

  for (const s of sessions) {
    const dur = Math.max(0.01, round2(s.end - s.start));
    let predFloor = ctx.minDayStart;
    let succCeiling = 1440;
    for (const p of placed) {
      if (precedes(p.session, s)) predFloor = Math.max(predFloor, p.end);
      if (precedes(s, p.session)) succCeiling = Math.min(succCeiling, p.start);
    }

    const canStay =
      s.start >= predFloor - EPS &&
      s.end <= succCeiling + EPS &&
      !overlapsAny(ctx.blocked, s.start, s.end) &&
      !placed.some((p) => p.start < s.end - EPS && s.start < p.end - EPS) &&
      continuousNeighborCheck(placed, s.start, s.end, ctx.block, ctx.rest, ctx.blocked).ok;

    if (canStay) {
      insertPlaced(placed, { start: s.start, end: s.end, session: s });
      continue;
    }

    const orderFloor = Math.max(s.start, predFloor, lastShiftedEnd);
    const forwardFloor = Math.max(s.start, predFloor);
    const slot =
      findEarliestSlot(
        orderFloor,
        succCeiling,
        dur,
        ctx.studyFree,
        placed,
        ctx.block,
        ctx.rest,
        ctx.blocked,
      ) ??
      findEarliestSlot(
        forwardFloor,
        succCeiling,
        dur,
        ctx.studyFree,
        placed,
        ctx.block,
        ctx.rest,
        ctx.blocked,
      ) ??
      findEarliestSlot(
        orderFloor,
        succCeiling,
        dur,
        ctx.openDay,
        placed,
        ctx.block,
        ctx.rest,
        ctx.blocked,
      ) ??
      findEarliestSlot(
        predFloor,
        succCeiling,
        dur,
        ctx.studyFree,
        placed,
        ctx.block,
        ctx.rest,
        ctx.blocked,
      ) ??
      findEarliestSlot(
        predFloor,
        succCeiling,
        dur,
        ctx.openDay,
        placed,
        ctx.block,
        ctx.rest,
        ctx.blocked,
      );

    if (!slot) {
      unplacedIds.push(s.id);
      continue;
    }

    const [toStart, toEnd] = slot;
    lastShiftedEnd = Math.max(lastShiftedEnd, toEnd);
    insertPlaced(placed, { start: toStart, end: toEnd, session: { ...s, start: toStart, end: toEnd } });
    if (Math.abs(toStart - s.start) > EPS || Math.abs(toEnd - s.end) > EPS) {
      moves.push({
        id: s.id,
        fromStart: s.start,
        fromEnd: s.end,
        toStart,
        toEnd,
      });
    }
  }

  return { placed, moves, unplacedIds };
}

function applyExceptionMutation(
  exceptions: readonly Exception[],
  mutation: ExceptionMutation,
): Exception[] {
  if (mutation.kind === 'none') return [...exceptions];
  if (mutation.kind === 'add') return [...exceptions, mutation.exception];
  if (mutation.kind === 'delete') return exceptions.filter((e) => e.id !== mutation.id);
  const exists = exceptions.some((e) => e.id === mutation.exception.id);
  return exists
    ? exceptions.map((e) => (e.id === mutation.exception.id ? mutation.exception : e))
    : [...exceptions, mutation.exception];
}

function commitTodayState(
  state: AppState,
  date: DateKey,
  nextSettings: Settings,
  exceptionMutation: ExceptionMutation,
  placed: readonly PlacedSlot[],
  moves: readonly SessionMove[],
  unplacedIds: readonly string[],
  studyWindows: readonly Interval[],
  timestamp?: string,
): TodayScheduleEditResult {
  const hasExceptionChange = exceptionMutation.kind !== 'none';
  if (!hasExceptionChange && moves.length === 0) {
    return {
      state,
      changed: false,
      moves: [],
      outsideStudyWindowIds: [],
      unplacedIds: [...unplacedIds],
    };
  }

  const moveById = new Map(moves.map((m) => [m.id, m]));
  let nextPlan = state.plan;
  if (nextPlan) {
    const nextSessions = nextPlan.sessions
      .map((s) => {
        const move = moveById.get(s.id);
        return move ? { ...s, start: move.toStart, end: move.toEnd } : s;
      })
      .sort(bySessionOrder);

    let nextBaseline = nextPlan.progressBaseline;
    if (nextBaseline && moveById.size > 0) {
      const nextBaseSessions = { ...nextBaseline.sessions };
      let touched = false;
      for (const [id, move] of moveById) {
        const entry = nextBaseSessions[id];
        if (!entry) continue;
        const delta = move.toStart - move.fromStart;
        nextBaseSessions[id] = {
          ...entry,
          end: Math.min(1440, Math.max(move.toStart, round2(entry.end + delta))),
        };
        touched = true;
      }
      if (touched) nextBaseline = { ...nextBaseline, sessions: nextBaseSessions };
    }

    let nextBasis = nextPlan.adjustmentBasis;
    if (nextBasis && nextBasis.date === date && moveById.size > 0) {
      nextBasis = {
        ...nextBasis,
        sessions: nextBasis.sessions
          .map((s) => {
            const move = moveById.get(s.id);
            if (!move) return s;
            const delta = move.toStart - move.fromStart;
            const start = Math.max(0, round2(s.start + delta));
            const end = Math.min(1440, Math.max(start, round2(s.end + delta)));
            return { ...s, start, end };
          })
          .sort(bySessionOrder),
      };
    }

    let nextSnapshot = nextPlan.settingsSnapshot;
    let nextCapacities = nextPlan.capacities;
    if (hasExceptionChange && unplacedIds.length === 0 && nextSnapshot) {
      nextSnapshot = {
        ...nextSnapshot,
        exceptions: applyExceptionMutation(nextSnapshot.exceptions, exceptionMutation),
      };
      const cap = capacityForDate(safeSettingsForDate(nextSnapshot), date);
      nextCapacities = nextPlan.capacities.map((c) => (c.date === date ? cap : c));
    }

    nextPlan = {
      ...nextPlan,
      sessions: nextSessions,
      ...(nextBaseline ? { progressBaseline: nextBaseline } : {}),
      ...(nextBasis ? { adjustmentBasis: nextBasis } : {}),
      ...(nextSnapshot ? { settingsSnapshot: nextSnapshot } : {}),
      capacities: nextCapacities,
    };
  }

  const outsideStudyWindowIds = studyWindows.length
    ? placed
        .filter(
          (slot) =>
            !studyWindows.some(([a, b]) => slot.start >= a - EPS && slot.end <= b + EPS),
        )
        .map((slot) => slot.session.id)
    : [];

  return {
    state: {
      ...state,
      ...(hasExceptionChange
        ? {
            settings: nextSettings,
            ...(timestamp ? { settingsUpdatedAt: timestamp } : {}),
          }
        : {}),
      plan: nextPlan,
      proposal: null,
    },
    changed: true,
    moves: [...moves],
    outsideStudyWindowIds,
    unplacedIds: [...unplacedIds],
  };
}

function daySessionsOf(state: AppState, date: DateKey): Session[] {
  return displayPlanSessions(state, date)
    .filter((s) => s.date === date && (s.kind === 'review' || s.count > 0))
    .sort(bySessionOrder);
}

function pinSessionAndReflow(
  state: AppState,
  date: DateKey,
  ctx: ReflowContext,
  precedes: ReturnType<typeof workPrecedence>,
  target: Session,
  others: readonly Session[],
  targetStart: number,
  dur: number,
  minAllowedStart: number,
): TodayScheduleEditResult {
  let minAllowed = minAllowedStart;
  // If `targetStart` falls within `rest` of a predecessor that already fills or would exceed
  // `block`, enforce the break floor here so we never move the predecessor backward/out of order.
  for (;;) {
    const resolved = resolveNonObstacleStart(targetStart, dur, ctx.openDay, minAllowed);
    if (resolved === null) {
      return {
        state,
        changed: false,
        moves: [],
        outsideStudyWindowIds: [],
        unplacedIds: [],
        error: 'この位置には空き時間が足りず移動できません。',
      };
    }
    const predSlots: PlacedSlot[] = others
      .filter(
        (p) =>
          precedes(p, target) ||
          (p.end <= targetStart + EPS && p.end <= resolved + EPS),
      )
      .map((p) => ({ start: p.start, end: p.end, session: p }));
    const check = continuousNeighborCheck(
      predSlots,
      resolved,
      round2(resolved + dur),
      ctx.block,
      ctx.rest,
      ctx.blocked,
    );
    if (check.ok || !check.nextCursor || check.nextCursor <= minAllowed + EPS) {
      const pinnedEnd = Math.min(1440, round2(resolved + dur));
      const pinned: PlacedSlot = {
        start: resolved,
        end: pinnedEnd,
        session: { ...target, start: resolved, end: pinnedEnd },
      };
      const reflow = reflowSessions(ctx, others, [pinned]);
      if (reflow.unplacedIds.length > 0) {
        return {
          state,
          changed: false,
          moves: [],
          outsideStudyWindowIds: [],
          unplacedIds: reflow.unplacedIds,
          error: 'この位置へ移動すると今日の空き時間に収まらない予定が出ます。',
        };
      }
      const moves: SessionMove[] = [...reflow.moves];
      if (Math.abs(resolved - target.start) > EPS || Math.abs(pinnedEnd - target.end) > EPS) {
        moves.unshift({
          id: target.id,
          fromStart: target.start,
          fromEnd: target.end,
          toStart: resolved,
          toEnd: pinnedEnd,
        });
      }
      return commitTodayState(
        state,
        date,
        state.settings,
        { kind: 'none' },
        reflow.placed,
        moves,
        [],
        ctx.studyWindows,
      );
    }
    minAllowed = check.nextCursor;
  }
}

function swapSessionChain(
  state: AppState,
  date: DateKey,
  ctx: ReflowContext,
  precedes: ReturnType<typeof workPrecedence>,
  others: readonly Session[],
  oldChain: readonly Session[],
  newOrder: readonly Session[],
): TodayScheduleEditResult {
  const chainIdSet = new Set(oldChain.map((s) => s.id));
  const beforeChain = others.filter((o) => !chainIdSet.has(o.id) && o.end <= oldChain[0].start + EPS);
  const afterChain = others.filter((o) => !chainIdSet.has(o.id) && o.end > oldChain[0].start + EPS);

  const floors: number[] = oldChain.map((slot, i) => {
    if (i === 0) return slot.start;
    const prev = oldChain[i - 1];
    const gap = slot.start - prev.end;
    const hasGapOrObstacle =
      gap > ctx.rest + EPS || hasBlockedBetween(ctx.blocked, prev.end, slot.start);
    return hasGapOrObstacle ? slot.start : oldChain[0].start;
  });

  const placed: PlacedSlot[] = beforeChain.map((s) => ({
    start: s.start,
    end: s.end,
    session: s,
  }));
  let prevEnd = ctx.minDayStart;
  const reorderedMoves: SessionMove[] = [];

  for (let i = 0; i < newOrder.length; i++) {
    const s = newOrder[i];
    const origSlot = oldChain[i];
    const sDur = Math.max(0.01, round2(s.end - s.start));
    const predFloor = placed
      .filter((p) => precedes(p.session, s))
      .reduce((max, p) => Math.max(max, p.end), ctx.minDayStart);
    const minStart = Math.max(ctx.minDayStart, floors[i], predFloor, prevEnd);
    const inStudy =
      ctx.studyWindows.length > 0 &&
      ctx.studyWindows.some(([a, b]) => origSlot.start >= a - EPS && origSlot.end <= b + EPS);

    const slot = inStudy
      ? (findEarliestSlot(
          minStart,
          1440,
          sDur,
          ctx.studyFree,
          placed,
          ctx.block,
          ctx.rest,
          ctx.blocked,
        ) ??
        findEarliestSlot(
          minStart,
          1440,
          sDur,
          ctx.openDay,
          placed,
          ctx.block,
          ctx.rest,
          ctx.blocked,
        ))
      : findEarliestSlot(
          minStart,
          1440,
          sDur,
          ctx.openDay,
          placed,
          ctx.block,
          ctx.rest,
          ctx.blocked,
        );

    if (!slot) {
      return {
        state,
        changed: false,
        moves: [],
        outsideStudyWindowIds: [],
        unplacedIds: [],
        error: 'この位置へ移動すると今日の空き時間に収まらない予定が出ます。',
      };
    }

    const [toStart, toEnd] = slot;
    insertPlaced(placed, {
      start: toStart,
      end: toEnd,
      session: { ...s, start: toStart, end: toEnd },
    });
    prevEnd = toEnd;
    if (Math.abs(toStart - s.start) > EPS || Math.abs(toEnd - s.end) > EPS) {
      reorderedMoves.push({
        id: s.id,
        fromStart: s.start,
        fromEnd: s.end,
        toStart,
        toEnd,
      });
    }
  }

  const reflow = reflowSessions(ctx, afterChain, placed);
  if (reflow.unplacedIds.length > 0) {
    return {
      state,
      changed: false,
      moves: [],
      outsideStudyWindowIds: [],
      unplacedIds: reflow.unplacedIds,
      error: 'この位置へ移動すると今日の空き時間に収まらない予定が出ます。',
    };
  }

  return commitTodayState(
    state,
    date,
    state.settings,
    { kind: 'none' },
    reflow.placed,
    [...reorderedMoves, ...reflow.moves],
    [],
    ctx.studyWindows,
  );
}

/**
 * Move a single session on `date` to `targetStart`.
 * By default (`mode: 'swap'`), crossing onto/past swappable sessions reorders them sequentially
 * in place, while dropping into open space moves only the session. Pass `mode: 'push'` for
 * strict forward-push behavior.
 */
export function moveTodaySession(
  state: AppState,
  date: DateKey,
  sessionId: string,
  targetStart: number,
  options?: { mode?: SessionMoveMode },
): TodayScheduleEditResult {
  const mode: SessionMoveMode = options?.mode ?? 'swap';
  const daySessions = daySessionsOf(state, date);
  const target = daySessions.find((s) => s.id === sessionId);
  if (!target) {
    return {
      state,
      changed: false,
      moves: [],
      outsideStudyWindowIds: [],
      unplacedIds: [],
      error: '対象の予定が見つかりません。',
    };
  }

  const ctx = buildContext(state, state.settings, date);
  const dur = Math.max(0.01, round2(target.end - target.start));
  const others = daySessions.filter((s) => s.id !== sessionId);
  const precedes = workPrecedence(state.settings);
  const predMin = others
    .filter((p) => precedes(p, target))
    .reduce((max, p) => Math.max(max, p.end), 0);

  if (targetStart < predMin - EPS) {
    return {
      state,
      changed: false,
      moves: [],
      outsideStudyWindowIds: [],
      unplacedIds: [],
      error: '先行する教材・周回より前には移動できません。',
    };
  }

  const minAllowed = Math.max(ctx.minDayStart, predMin);
  if (mode === 'push') {
    return pinSessionAndReflow(state, date, ctx, precedes, target, others, targetStart, dur, minAllowed);
  }

  const resolved = resolveNonObstacleStart(targetStart, dur, ctx.openDay, minAllowed);
  if (resolved === null) {
    return {
      state,
      changed: false,
      moves: [],
      outsideStudyWindowIds: [],
      unplacedIds: [],
      error: 'この位置には空き時間が足りず移動できません。',
    };
  }

  const proposedStart = resolved;
  const proposedEnd = Math.min(1440, round2(resolved + dur));
  if (Math.abs(proposedStart - target.start) <= EPS) {
    return {
      state,
      changed: false,
      moves: [],
      outsideStudyWindowIds: [],
      unplacedIds: [],
    };
  }

  const otherSlots: PlacedSlot[] = others.map((o) => ({ start: o.start, end: o.end, session: o }));
  const overlapping = others.filter((o) => o.start < proposedEnd - EPS && proposedStart < o.end - EPS);
  const neighborCheck =
    overlapping.length > 0
      ? { ok: false as const }
      : continuousNeighborCheck(
          otherSlots,
          proposedStart,
          proposedEnd,
          ctx.block,
          ctx.rest,
          ctx.blocked,
        );
  const hasCollision = overlapping.length > 0 || !neighborCheck.ok;

  if (!hasCollision) {
    if (others.some((o) => precedes(target, o) && o.start < proposedEnd - EPS)) {
      return pinSessionAndReflow(state, date, ctx, precedes, target, others, targetStart, dur, minAllowed);
    }
    const pinned: PlacedSlot = {
      start: proposedStart,
      end: proposedEnd,
      session: { ...target, start: proposedStart, end: proposedEnd },
    };
    const nextPlaced = [...otherSlots, pinned].sort((a, b) => a.start - b.start || a.end - b.end);
    return commitTodayState(
      state,
      date,
      state.settings,
      { kind: 'none' },
      nextPlaced,
      [
        {
          id: target.id,
          fromStart: target.start,
          fromEnd: target.end,
          toStart: proposedStart,
          toEnd: proposedEnd,
        },
      ],
      [],
      ctx.studyWindows,
    );
  }

  if (proposedStart > target.start + EPS) {
    const passed = others.filter(
      (o) => o.start >= target.start - EPS && proposedEnd >= (o.start + o.end) / 2 - EPS,
    );
    if (passed.length === 0) {
      const collidesStrictSuccessor = overlapping.some(
        (o) => o.start >= target.start - EPS && precedes(target, o),
      );
      if (collidesStrictSuccessor) {
        return pinSessionAndReflow(state, date, ctx, precedes, target, others, targetStart, dur, minAllowed);
      }
      return {
        state,
        changed: false,
        moves: [],
        outsideStudyWindowIds: [],
        unplacedIds: [],
      };
    }
    if (passed.some((o) => precedes(target, o))) {
      return pinSessionAndReflow(state, date, ctx, precedes, target, others, targetStart, dur, minAllowed);
    }
    return swapSessionChain(
      state,
      date,
      ctx,
      precedes,
      others,
      [target, ...passed],
      [...passed, target],
    );
  }

  if (proposedStart < target.start - EPS) {
    const passed = others.filter(
      (o) => o.start < target.start - EPS && proposedStart <= (o.start + o.end) / 2 + EPS,
    );
    if (passed.length === 0) {
      return {
        state,
        changed: false,
        moves: [],
        outsideStudyWindowIds: [],
        unplacedIds: [],
      };
    }
    if (passed.some((o) => precedes(o, target))) {
      return {
        state,
        changed: false,
        moves: [],
        outsideStudyWindowIds: [],
        unplacedIds: [],
        error: '先行する教材・周回より前には移動できません。',
      };
    }
    return swapSessionChain(
      state,
      date,
      ctx,
      precedes,
      others,
      [...passed, target],
      [target, ...passed],
    );
  }

  return {
    state,
    changed: false,
    moves: [],
    outsideStudyWindowIds: [],
    unplacedIds: [],
  };
}

/**
 * Shift multiple selected sessions on `date` together by `deltaMinutes`, avoiding
 * immovable obstacles and pushing any colliding unselected sessions cleanly forward.
 */
export function moveTodaySessions(
  state: AppState,
  date: DateKey,
  sessionIds: readonly string[],
  deltaMinutes: number,
): TodayScheduleEditResult {
  const idSet = new Set(sessionIds);
  const daySessions = daySessionsOf(state, date);
  const selected = daySessions.filter((s) => idSet.has(s.id));
  const unselected = daySessions.filter((s) => !idSet.has(s.id));

  if (selected.length === 0) {
    return {
      state,
      changed: false,
      moves: [],
      outsideStudyWindowIds: [],
      unplacedIds: [],
      error: '対象の予定が見つかりません。',
    };
  }
  if (!Number.isFinite(deltaMinutes) || Math.abs(deltaMinutes) <= EPS) {
    return {
      state,
      changed: false,
      moves: [],
      outsideStudyWindowIds: [],
      unplacedIds: [],
    };
  }

  const ctx = buildContext(state, state.settings, date);
  const precedes = workPrecedence(state.settings);
  const minStartOfSelected = selected[0].start;
  const maxEndOfSelected = Math.max(...selected.map((s) => s.end));
  const clampedDelta =
    deltaMinutes < 0
      ? Math.max(deltaMinutes, round2(ctx.minDayStart - minStartOfSelected))
      : Math.min(deltaMinutes, round2(1440 - maxEndOfSelected));

  if (Math.abs(clampedDelta) <= EPS) {
    return {
      state,
      changed: false,
      moves: [],
      outsideStudyWindowIds: [],
      unplacedIds: [],
    };
  }

  for (const s of selected) {
    const desiredStart = round2(s.start + clampedDelta);
    const predMin = unselected
      .filter((u) => precedes(u, s))
      .reduce((max, u) => Math.max(max, u.end), 0);
    if (desiredStart < predMin - EPS) {
      return {
        state,
        changed: false,
        moves: [],
        outsideStudyWindowIds: [],
        unplacedIds: [],
        error: '先行する教材・周回より前には移動できません。',
      };
    }
  }

  const groupPlaced: PlacedSlot[] = [];
  const selectedMoves: SessionMove[] = [];

  for (const s of selected) {
    const dur = Math.max(0.01, round2(s.end - s.start));
    const desiredStart = round2(s.start + clampedDelta);
    const unselectedPredSlots: PlacedSlot[] = unselected
      .filter((u) => precedes(u, s))
      .map((u) => ({ start: u.start, end: u.end, session: u }));
    const predEnd = unselectedPredSlots.reduce((max, p) => Math.max(max, p.end), ctx.minDayStart);
    const groupEnd = groupPlaced.length > 0 ? groupPlaced[groupPlaced.length - 1].end : ctx.minDayStart;
    let minAllowed = Math.max(ctx.minDayStart, predEnd, groupEnd);

    let placedSlot: [number, number] | null = null;
    if (clampedDelta >= 0) {
      placedSlot = findEarliestSlot(
        Math.max(desiredStart, minAllowed),
        1440,
        dur,
        ctx.openDay,
        [...unselectedPredSlots, ...groupPlaced],
        ctx.block,
        ctx.rest,
        ctx.blocked,
      );
    } else {
      const checkPlaced = [...unselectedPredSlots, ...groupPlaced];
      let guard = 0;
      while (guard++ < 64) {
        const resolved = resolveNonObstacleStart(desiredStart, dur, ctx.openDay, minAllowed);
        if (resolved === null) break;
        const resolvedEnd = Math.min(1440, round2(resolved + dur));
        const hasOverlap = checkPlaced.some(
          (p) => p.start < resolvedEnd - EPS && resolved < p.end - EPS,
        );
        const check = hasOverlap
          ? { ok: false as const, nextCursor: Math.max(...checkPlaced.map((p) => p.end)) }
          : continuousNeighborCheck(
              checkPlaced,
              resolved,
              resolvedEnd,
              ctx.block,
              ctx.rest,
              ctx.blocked,
            );
        if (check.ok) {
          placedSlot = [resolved, resolvedEnd];
          break;
        }
        if (!check.nextCursor || check.nextCursor <= minAllowed + EPS) {
          break;
        }
        minAllowed = check.nextCursor;
      }
      if (!placedSlot) {
        placedSlot = findEarliestSlot(
          minAllowed,
          1440,
          dur,
          ctx.openDay,
          checkPlaced,
          ctx.block,
          ctx.rest,
          ctx.blocked,
        );
      }
    }

    if (!placedSlot) {
      return {
        state,
        changed: false,
        moves: [],
        outsideStudyWindowIds: [],
        unplacedIds: [],
        error: 'この位置へ移動すると今日の空き時間に収まらない予定が出ます。',
      };
    }

    const [toStart, toEnd] = placedSlot;
    insertPlaced(groupPlaced, {
      start: toStart,
      end: toEnd,
      session: { ...s, start: toStart, end: toEnd },
    });
    if (Math.abs(toStart - s.start) > EPS || Math.abs(toEnd - s.end) > EPS) {
      selectedMoves.push({
        id: s.id,
        fromStart: s.start,
        fromEnd: s.end,
        toStart,
        toEnd,
      });
    }
  }

  const reflow = reflowSessions(ctx, unselected, groupPlaced);
  if (reflow.unplacedIds.length > 0) {
    return {
      state,
      changed: false,
      moves: [],
      outsideStudyWindowIds: [],
      unplacedIds: reflow.unplacedIds,
      error: 'この位置へ移動すると今日の空き時間に収まらない予定が出ます。',
    };
  }

  return commitTodayState(
    state,
    date,
    state.settings,
    { kind: 'none' },
    reflow.placed,
    [...selectedMoves, ...reflow.moves],
    [],
    ctx.studyWindows,
  );
}

function reflowWithExceptionChange(
  state: AppState,
  date: DateKey,
  mutation: ExceptionMutation,
  timestamp?: string,
): TodayScheduleEditResult {
  const nextSettings: Settings = {
    ...state.settings,
    exceptions: applyExceptionMutation(state.settings.exceptions, mutation),
  };
  const ctx = buildContext(state, nextSettings, date);
  const daySessions = daySessionsOf(state, date);
  const reflow = reflowSessions(ctx, daySessions, []);
  return commitTodayState(
    state,
    date,
    nextSettings,
    mutation,
    reflow.placed,
    reflow.moves,
    reflow.unplacedIds,
    ctx.studyWindows,
    timestamp,
  );
}

function validateExceptionTimes(start: number, end: number): string | null {
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end > 1440 || start >= end) {
    return '開始時刻は終了時刻より前にしてください。';
  }
  return null;
}

/** Add a study-unavailable exception on `date` and shift overlapping sessions forward. */
export function addTodayException(
  state: AppState,
  date: DateKey,
  input: { name: string; start: number; end: number },
  exceptionId: string,
  timestamp?: string,
): TodayScheduleEditResult {
  const timeError = validateExceptionTimes(input.start, input.end);
  if (timeError) {
    return {
      state,
      changed: false,
      moves: [],
      outsideStudyWindowIds: [],
      unplacedIds: [],
      error: timeError,
    };
  }
  const exception: Exception = {
    id: exceptionId,
    name: input.name.trim() || '勉強できない時間',
    date,
    start: round2(input.start),
    end: round2(input.end),
  };
  return reflowWithExceptionChange(state, date, { kind: 'add', exception }, timestamp);
}

/** Update an existing exception on `date` and shift overlapping sessions forward. */
export function updateTodayException(
  state: AppState,
  date: DateKey,
  exceptionId: string,
  patch: { name?: string; start?: number; end?: number },
  timestamp?: string,
): TodayScheduleEditResult {
  const existing = state.settings.exceptions.find((e) => e.id === exceptionId);
  if (!existing) {
    return {
      state,
      changed: false,
      moves: [],
      outsideStudyWindowIds: [],
      unplacedIds: [],
      error: '対象の予定が見つかりません。',
    };
  }
  const nextStart = patch.start !== undefined ? round2(patch.start) : existing.start;
  const nextEnd = patch.end !== undefined ? round2(patch.end) : existing.end;
  const timeError = validateExceptionTimes(nextStart, nextEnd);
  if (timeError) {
    return {
      state,
      changed: false,
      moves: [],
      outsideStudyWindowIds: [],
      unplacedIds: [],
      error: timeError,
    };
  }
  const nextName = patch.name !== undefined ? patch.name.trim() || '勉強できない時間' : existing.name;
  if (
    nextName === existing.name &&
    Math.abs(nextStart - existing.start) <= EPS &&
    Math.abs(nextEnd - existing.end) <= EPS &&
    existing.date === date
  ) {
    return {
      state,
      changed: false,
      moves: [],
      outsideStudyWindowIds: [],
      unplacedIds: [],
    };
  }
  const updated: Exception = {
    ...existing,
    date,
    name: nextName,
    start: nextStart,
    end: nextEnd,
  };
  return reflowWithExceptionChange(state, date, { kind: 'update', exception: updated }, timestamp);
}

/** Delete an exception on `date` (keeps sessions stable unless they collide with remaining obstacles). */
export function deleteTodayException(
  state: AppState,
  date: DateKey,
  exceptionId: string,
  timestamp?: string,
): TodayScheduleEditResult {
  if (!state.settings.exceptions.some((e) => e.id === exceptionId)) {
    return {
      state,
      changed: false,
      moves: [],
      outsideStudyWindowIds: [],
      unplacedIds: [],
    };
  }
  return reflowWithExceptionChange(state, date, { kind: 'delete', id: exceptionId }, timestamp);
}

export interface PartialOffsetSpec {
  materialId: string;
  round: number;
  count: number;
}

export interface TodayOffsetTarget {
  materialId: string;
  round: number;
  examId: string;
  name: string;
  unit: string;
  minutesPerUnit: number;
  plannedToday: number;
  recordedToday: number;
  remainingToday: number;
}

export interface AddTodayUnplannedInput {
  materialId: string;
  round: number;
  count: number;
  start: number;
  offsets?: readonly PartialOffsetSpec[];
}

export interface AddTodayUnplannedResult extends TodayScheduleEditResult {
  addedSessionId?: string;
  offsetTotalCount: number;
  futureShortfallCount: number;
}

const tenths = (count: number, minutesPerUnit: number) => Math.round(count * minutesPerUnit * 10);

/** Exact tenth-minutes for comparing unplanned study time against partial offset limits. */
export function offsetMinutesTenths(count: number, minutesPerUnit: number): number {
  if (!Number.isFinite(count) || !Number.isFinite(minutesPerUnit) || count <= 0 || minutesPerUnit <= 0) {
    return 0;
  }
  return tenths(count, minutesPerUnit);
}

export interface PartialOffsetEntry {
  target: TodayOffsetTarget;
  key: string;
  raw: string;
  count: number;
  usedTenths: number;
  maxForRow: number;
  invalid: boolean;
}

export interface PartialOffsetEvaluation {
  budgetTenths: number;
  usedTenths: number;
  remainingTenths: number;
  entries: PartialOffsetEntry[];
  activeOffsets: PartialOffsetSpec[];
  error: string;
  summaryLabel: string;
}

/** Pure UI helper that evaluates user-entered partial offset counts against `budgetTenths`. */
export function evaluatePartialOffsets(
  targets: readonly TodayOffsetTarget[],
  budgetTenths: number,
  inputs: Readonly<Record<string, string>>,
): PartialOffsetEvaluation {
  let usedTenths = 0;
  let hasInvalid = false;

  const prelim = targets.map((target) => {
    const key = JSON.stringify([target.materialId, target.round]);
    const raw = (inputs[key] ?? '').trim();
    if (raw === '' || raw === '0') {
      return { target, key, raw, count: 0, usedTenths: 0, invalid: false };
    }
    if (!/^\d+$/.test(raw)) {
      hasInvalid = true;
      return { target, key, raw, count: 0, usedTenths: 0, invalid: true };
    }
    const count = Number(raw);
    const invalid = count > target.remainingToday;
    if (invalid) hasInvalid = true;
    const rowTenths = tenths(count, target.minutesPerUnit);
    usedTenths += rowTenths;
    return { target, key, raw, count, usedTenths: rowTenths, invalid };
  });

  const entries: PartialOffsetEntry[] = prelim.map((entry) => {
    const rowBudget = Math.max(0, budgetTenths - (usedTenths - entry.usedTenths));
    const perUnitTenths = tenths(1, entry.target.minutesPerUnit);
    const maxForRow = Math.min(
      entry.target.remainingToday,
      perUnitTenths > 0 ? Math.floor(rowBudget / perUnitTenths) : 0,
    );
    return { ...entry, maxForRow };
  });

  const overBudget = usedTenths > budgetTenths;
  const error = hasInvalid
    ? '相殺数は各教材ごとに今日の残数以内の整数にしてください。'
    : overBudget
      ? `相殺する合計時間（${usedTenths / 10}分）が相殺枠（${budgetTenths / 10}分）を超えています。`
      : '';

  const activeEntries = entries.filter((e) => e.count > 0);
  const activeOffsets: PartialOffsetSpec[] = activeEntries.map((e) => ({
    materialId: e.target.materialId,
    round: e.target.round,
    count: e.count,
  }));
  const materialCounts = new Map<string, number>();
  for (const target of targets) {
    materialCounts.set(target.materialId, (materialCounts.get(target.materialId) ?? 0) + 1);
  }
  const summaryLabel = activeEntries
    .map((e) => {
      const nameWithRound =
        (materialCounts.get(e.target.materialId) ?? 0) > 1
          ? `${e.target.name}（${e.target.round + 1}周目）`
          : e.target.name;
      return `${nameWithRound} ${e.count}${e.target.unit}`;
    })
    .join('・');

  return {
    budgetTenths,
    usedTenths,
    remainingTenths: Math.max(0, budgetTenths - usedTenths),
    entries,
    activeOffsets,
    error,
    summaryLabel,
  };
}

function unitMinutesOf(state: AppState, materialId: string, round: number): number {
  const from = (settings?: Settings) =>
    settings?.materials.find((m) => m.id === materialId)?.rounds[round]?.minutes;
  return from(state.plan?.settingsSnapshot) ?? from(state.settings) ?? 0;
}

/** Study targets on `date` eligible to have remaining today work partially trimmed and deferred. */
export function todayOffsetTargets(
  state: AppState,
  date: DateKey,
  exclude?: { materialId: string; round: number },
): TodayOffsetTarget[] {
  if (!state.plan) return [];
  const daySessions = daySessionsOf(state, date);
  return todayStudyRows(state, date, false).flatMap((row) => {
    if (exclude && row.materialId === exclude.materialId && row.round === exclude.round) {
      return [];
    }
    const sessionCountToday = daySessions
      .filter(
        (s) => s.kind === 'study' && s.materialId === row.materialId && s.round === row.round,
      )
      .reduce((sum, s) => sum + s.count, 0);
    const recordedToday = row.progress.recorded;
    const remainingToday = Math.min(
      row.progress.left ?? 0,
      Math.max(0, sessionCountToday - recordedToday),
    );
    if (remainingToday <= 0 || row.minutesPerUnit <= 0) return [];
    return [
      {
        materialId: row.materialId,
        round: row.round,
        examId: row.examId,
        name: row.materialName,
        unit: row.unit,
        minutesPerUnit: row.minutesPerUnit,
        plannedToday: row.progress.target ?? sessionCountToday,
        recordedToday,
        remainingToday,
      },
    ];
  });
}

export interface TodayRecordedSurplusSource {
  materialId: string;
  round: number;
  name: string;
  unit: string;
  extraCount: number;
  minutesTenths: number;
}

export interface TodayRecordedSurplus {
  totalTenths: number;
  usedTenths: number;
  remainingTenths: number;
  sources: TodayRecordedSurplusSource[];
}

/**
 * Extra study time recorded on `date` (over-planned completions plus unplanned records)
 * minus the tenth-minutes already spent on partial offsets on `date`.
 */
export function todayRecordedSurplus(state: AppState, date: DateKey): TodayRecordedSurplus {
  if (!state.plan || state.proposal || stalePlan(state.plan, state.settings)) {
    return { totalTenths: 0, usedTenths: 0, remainingTenths: 0, sources: [] };
  }
  const plannedRows = todayStudyRows(state, date, false);
  const plannedKeys = new Set(
    plannedRows.map((row) => JSON.stringify([row.materialId, row.round])),
  );
  const sources: TodayRecordedSurplusSource[] = [];
  let totalTenths = 0;

  for (const row of plannedRows) {
    const target = row.progress.target;
    if (target === null || row.progress.recorded <= target || row.minutesPerUnit <= 0) continue;
    const extraCount = row.progress.recorded - target;
    const minutesTenths = tenths(extraCount, row.minutesPerUnit);
    if (minutesTenths <= 0) continue;
    totalTenths += minutesTenths;
    sources.push({
      materialId: row.materialId,
      round: row.round,
      name: row.materialName,
      unit: row.unit,
      extraCount,
      minutesTenths,
    });
  }

  for (const row of calendarDisplayQuantity(state, date, date).rows) {
    if (plannedKeys.has(JSON.stringify([row.materialId, row.round]))) continue;
    if (!row.reported || row.actual <= 0) continue;
    const unitMin = unitMinutesOf(state, row.materialId, row.round);
    if (unitMin <= 0) continue;
    const minutesTenths = tenths(row.actual, unitMin);
    if (minutesTenths <= 0) continue;
    totalTenths += minutesTenths;
    sources.push({
      materialId: row.materialId,
      round: row.round,
      name: row.name,
      unit: row.unit,
      extraCount: row.actual,
      minutesTenths,
    });
  }

  const usedTenths =
    state.plan.todayOffsetUsed?.date === date
      ? Math.max(0, state.plan.todayOffsetUsed.tenths)
      : 0;
  return {
    totalTenths,
    usedTenths,
    remainingTenths: Math.max(0, totalTenths - usedTenths),
    sources,
  };
}

function normalizeAndValidateOffsets(
  state: AppState,
  date: DateKey,
  budgetTenths: number,
  offsets: readonly PartialOffsetSpec[],
  exclude?: { materialId: string; round: number },
): { normalized: PartialOffsetSpec[]; usedTenths: number; error?: string } {
  const merged = new Map<string, PartialOffsetSpec>();
  for (const spec of offsets) {
    if (spec.count === 0) continue;
    if (!Number.isInteger(spec.count) || spec.count < 0) {
      return { normalized: [], usedTenths: 0, error: '相殺する量は0以上の整数にしてください。' };
    }
    const key = JSON.stringify([spec.materialId, spec.round]);
    const prev = merged.get(key);
    merged.set(key, {
      materialId: spec.materialId,
      round: spec.round,
      count: (prev?.count ?? 0) + spec.count,
    });
  }
  if (merged.size === 0) return { normalized: [], usedTenths: 0 };

  const targets = todayOffsetTargets(state, date, exclude);
  let usedTenths = 0;
  for (const spec of merged.values()) {
    const target = targets.find(
      (t) => t.materialId === spec.materialId && t.round === spec.round,
    );
    if (!target || spec.count > target.remainingToday) {
      return {
        normalized: [],
        usedTenths: 0,
        error: '相殺する数量が今日の残り予定数を超えています。',
      };
    }
    usedTenths += tenths(spec.count, target.minutesPerUnit);
  }
  if (usedTenths > budgetTenths) {
    return {
      normalized: [],
      usedTenths: 0,
      error: '相殺する合計時間が相殺枠を超えています。',
    };
  }
  return { normalized: [...merged.values()], usedTenths };
}

function applyOffsetsToTodayPlan(
  state: AppState,
  date: DateKey,
  offsets: readonly PartialOffsetSpec[],
  recordUsedTenths = 0,
): { state: AppState; moves: SessionMove[]; offsetTotalCount: number } {
  if (!state.plan || offsets.length === 0) {
    return { state, moves: [], offsetTotalCount: 0 };
  }
  const plan = structuredClone(state.plan);
  const removedIds = new Set<string>();
  const resizedById = new Map<string, { count: number; end: number }>();
  const moves: SessionMove[] = [];
  let offsetTotalCount = 0;

  for (const offset of offsets) {
    offsetTotalCount += offset.count;
    let remainingToTrim = offset.count;
    const candidates = plan.sessions
      .filter(
        (s) =>
          s.date === date &&
          s.kind === 'study' &&
          s.materialId === offset.materialId &&
          s.round === offset.round &&
          !plan.comparisonSessionIds?.includes(s.id),
      )
      .sort((a, b) => Number(a.fixed) - Number(b.fixed) || b.start - a.start);

    const unitMin = unitMinutesOf(state, offset.materialId, offset.round);
    for (const s of candidates) {
      if (remainingToTrim <= 0) break;
      const take = Math.min(s.count, remainingToTrim);
      if (take <= 0) continue;
      remainingToTrim -= take;
      const nextCount = s.count - take;
      if (nextCount <= 0) {
        removedIds.add(s.id);
      } else {
        const minNeeded = nextCount * unitMin;
        const proportional = ((s.end - s.start) * nextCount) / s.count;
        const nextDuration = Math.min(s.end - s.start, Math.max(minNeeded, round2(proportional)));
        const nextEnd = Math.min(1440, round2(s.start + Math.max(1, nextDuration)));
        resizedById.set(s.id, { count: nextCount, end: nextEnd });
        moves.push({
          id: s.id,
          fromStart: s.start,
          fromEnd: s.end,
          toStart: s.start,
          toEnd: nextEnd,
        });
      }
    }
  }

  plan.sessions = plan.sessions
    .flatMap((s) => {
      if (removedIds.has(s.id)) return [];
      const patch = resizedById.get(s.id);
      return patch ? [{ ...s, count: patch.count, end: patch.end }] : [s];
    })
    .sort(bySessionOrder);

  if (plan.progressBaseline) {
    const nextBase = { ...plan.progressBaseline.sessions };
    for (const id of removedIds) delete nextBase[id];
    for (const [id, patch] of resizedById) {
      const entry = nextBase[id];
      if (entry) nextBase[id] = { count: patch.count, end: patch.end };
    }
    plan.progressBaseline = { ...plan.progressBaseline, sessions: nextBase };
  }

  if (plan.adjustmentBasis && plan.adjustmentBasis.date === date) {
    plan.adjustmentBasis = {
      ...plan.adjustmentBasis,
      sessions: plan.adjustmentBasis.sessions
        .flatMap((s) => {
          if (removedIds.has(s.id)) return [];
          const patch = resizedById.get(s.id);
          return patch ? [{ ...s, count: patch.count, end: patch.end }] : [s];
        })
        .sort(bySessionOrder),
    };
  }

  let nextBaselines = state.studyDayBaselines;
  if (nextBaselines?.[date]) {
    const trimmedByKey = new Map(
      offsets.map((o) => [JSON.stringify([o.materialId, o.round]), o.count]),
    );
    const nextRows = nextBaselines[date].rows.flatMap((row) => {
      const trim = trimmedByKey.get(JSON.stringify([row.materialId, row.round]));
      if (!trim) return [row];
      const nextCount = row.count - trim;
      return nextCount > 0 ? [{ ...row, count: nextCount }] : [];
    });
    nextBaselines = {
      ...nextBaselines,
      [date]: { ...nextBaselines[date], rows: nextRows },
    };
  }

  if (recordUsedTenths > 0) {
    const prevUsed =
      plan.todayOffsetUsed?.date === date ? Math.max(0, plan.todayOffsetUsed.tenths) : 0;
    plan.todayOffsetUsed = { date, tenths: prevUsed + recordUsedTenths };
  }

  return {
    state: {
      ...state,
      ...(nextBaselines ? { studyDayBaselines: nextBaselines } : {}),
      plan,
    },
    moves,
    offsetTotalCount,
  };
}

/**
 * Add an unplanned study session onto `date`'s timeline while optionally trimming and deferring
 * an equivalent or smaller time budget from other today sessions via `allocateProgress`.
 */
export function addTodayUnplannedStudy(
  state: AppState,
  date: DateKey,
  input: AddTodayUnplannedInput,
  context: PlanningContext,
): AddTodayUnplannedResult {
  const fail = (error: string): AddTodayUnplannedResult => ({
    state,
    changed: false,
    moves: [],
    outsideStudyWindowIds: [],
    unplacedIds: [],
    offsetTotalCount: 0,
    futureShortfallCount: 0,
    error,
  });

  if (!state.plan) {
    return fail('計画を作成してから予定外の学習を追加してください。');
  }
  if (state.proposal) {
    return fail('確認待ちの計画案があるため追加できません。先に計画案を確認してください。');
  }
  if (stalePlan(state.plan, state.settings)) {
    return fail('設定変更が計画に未反映のため追加できません。先に再計画してください。');
  }

  const material = state.settings.materials.find((m) => m.id === input.materialId);
  if (!material?.rounds[input.round]) {
    return fail('教材と周回を選択してください。');
  }

  const rem = remaining(state, material.id, input.round);
  const currentDaySessions = daySessionsOf(state, date);
  const ownRow = todayStudyRows(state, date, false).find(
    (r) => r.materialId === material.id && r.round === input.round,
  );
  const ownSessionCount = currentDaySessions
    .filter((s) => s.kind === 'study' && s.materialId === material.id && s.round === input.round)
    .reduce((sum, s) => sum + s.count, 0);
  const ownLeft = ownRow ? Math.max(0, ownRow.progress.left ?? 0) : ownSessionCount;
  const maxAddable = Math.max(0, rem - ownLeft);

  if (!Number.isInteger(input.count) || input.count < 1 || input.count > maxAddable) {
    return fail('今日の未消化分を除いた残り問題数を超えています。');
  }

  const unitMin = unitMinutesOf(state, material.id, input.round);
  if (unitMin <= 0) {
    return fail('この教材・周回の1問あたりの時間が設定されていません。');
  }
  const budgetTenths = tenths(input.count, unitMin);
  const { normalized, error: offsetError } = normalizeAndValidateOffsets(
    state,
    date,
    budgetTenths,
    input.offsets ?? [],
    { materialId: material.id, round: input.round },
  );
  if (offsetError) return fail(offsetError);

  const prepared = prepareAdjustment(state, context);
  if (prepared.plan?.adjustmentBasis?.date !== date) {
    return fail('再計画してから予定外の学習を追加してください。');
  }

  const trimmed = applyOffsetsToTodayPlan(prepared, date, normalized);
  const offsetState = trimmed.state;
  const ctx = buildContext(offsetState, offsetState.settings, date);
  const daySessions = daySessionsOf(offsetState, date);
  const dur = Math.max(1, round2(input.count * unitMin));
  const precedes = workPrecedence(offsetState.settings);
  const predMin = daySessions
    .filter((p) => precedes(p, { materialId: material.id, round: input.round }))
    .reduce((max, p) => Math.max(max, p.end), 0);

  const resolvedStart = resolveNonObstacleStart(
    input.start,
    dur,
    ctx.openDay,
    Math.max(ctx.minDayStart, predMin),
  );
  if (resolvedStart === null) {
    return fail('この位置には空き時間が足りず追加できません。');
  }

  const existingIds = new Set(offsetState.plan!.sessions.map((s) => s.id));
  let addedId = `${context.idPrefix}-unplanned`;
  let suffix = 1;
  while (existingIds.has(addedId)) {
    addedId = `${context.idPrefix}-unplanned-${++suffix}`;
  }

  const newSession: Session = {
    id: addedId,
    date,
    start: resolvedStart,
    end: Math.min(1440, round2(resolvedStart + dur)),
    examId: material.examId,
    materialId: material.id,
    round: input.round,
    count: input.count,
    fixed: false,
    kind: 'study',
  };

  const reflow = reflowSessions(ctx, daySessions, [
    { start: newSession.start, end: newSession.end, session: newSession },
  ]);
  if (reflow.unplacedIds.length > 0) {
    return fail('この位置へ追加すると今日の空き時間に収まらない予定が出ます。');
  }

  const moveById = new Map(reflow.moves.map((m) => [m.id, m]));
  const nextPlan = structuredClone(offsetState.plan!);
  nextPlan.sessions = [
    ...nextPlan.sessions.map((s) => {
      const m = moveById.get(s.id);
      return m ? { ...s, start: m.toStart, end: m.toEnd } : s;
    }),
    newSession,
  ].sort(bySessionOrder);

  if (nextPlan.adjustmentBasis) {
    nextPlan.adjustmentBasis = {
      ...nextPlan.adjustmentBasis,
      sessions: [
        ...nextPlan.adjustmentBasis.sessions.map((s) => {
          const m = moveById.get(s.id);
          if (!m) return s;
          const delta = m.toStart - m.fromStart;
          const start = Math.max(0, round2(s.start + delta));
          const end = Math.min(1440, Math.max(start, round2(s.end + delta)));
          return { ...s, start, end };
        }),
        newSession,
      ].sort(bySessionOrder),
    };
  }

  if (nextPlan.progressBaseline) {
    const nextBase = { ...nextPlan.progressBaseline.sessions };
    for (const [id, m] of moveById) {
      const entry = nextBase[id];
      if (!entry) continue;
      const delta = m.toStart - m.fromStart;
      nextBase[id] = {
        ...entry,
        end: Math.min(1440, Math.max(m.toStart, round2(entry.end + delta))),
      };
    }
    nextBase[newSession.id] = { count: newSession.count, end: newSession.end };
    nextPlan.progressBaseline = { ...nextPlan.progressBaseline, sessions: nextBase };
  }

  let nextBaselines = offsetState.studyDayBaselines;
  if (nextBaselines?.[date]) {
    const dayRows = [...nextBaselines[date].rows];
    const idx = dayRows.findIndex(
      (r) => r.materialId === material.id && r.round === input.round,
    );
    if (idx >= 0) {
      dayRows[idx] = { ...dayRows[idx], count: dayRows[idx].count + input.count };
    } else {
      dayRows.push({
        materialId: material.id,
        round: input.round,
        examId: material.examId,
        name: material.name,
        unit: materialUnit(material.unit),
        count: input.count,
      });
    }
    nextBaselines = {
      ...nextBaselines,
      [date]: { ...nextBaselines[date], rows: dayRows },
    };
  }

  const candidateState: AppState = {
    ...offsetState,
    ...(nextBaselines ? { studyDayBaselines: nextBaselines } : {}),
    plan: nextPlan,
    proposal: null,
  };

  let allocatedPlan;
  try {
    allocatedPlan = allocateProgress(candidateState, context).plan;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('順序を守れません')) {
      return fail(
        '先行する教材・周回が残っているため、この教材は今日の予定枠に追加できません。完了済みの学習として記録・相殺する場合は「今日」画面の「予定外の学習を記録」を使ってください。',
      );
    }
    return fail(msg);
  }

  const outsideStudyWindowIds = ctx.studyWindows.length
    ? reflow.placed
        .filter(
          (slot) =>
            !ctx.studyWindows.some(([a, b]) => slot.start >= a - EPS && slot.end <= b + EPS),
        )
        .map((slot) => slot.session.id)
    : [];

  const finalState = compactHistory(
    {
      ...candidateState,
      plan: allocatedPlan,
      history: [...state.history, state.plan],
    },
    date,
  );

  return {
    state: finalState,
    changed: true,
    moves: [...trimmed.moves, ...reflow.moves],
    outsideStudyWindowIds,
    unplacedIds: [],
    addedSessionId: newSession.id,
    offsetTotalCount: trimmed.offsetTotalCount,
    futureShortfallCount: allocatedPlan.shortfalls.reduce((n, s) => n + s.count, 0),
  };
}

/**
 * Record unplanned study work on `date` and simultaneously trim and defer selected planned
 * items for `date` into future days (atomic: rolls back if future allocation fails).
 */
export function recordUnplannedWithOffsets(
  state: AppState,
  entry: Progress,
  offsets: readonly PartialOffsetSpec[],
  context: PlanningContext,
): AppState {
  const activeOffsets = offsets.filter((o) => o.count !== 0);
  if (activeOffsets.length === 0) {
    const next = recordAndAdjustWithContext(state, entry, context);
    return next === state ? state : settleRewards(next, context.date);
  }
  if (!state.plan || state.proposal || stalePlan(state.plan, state.settings)) {
    throw new Error('計画が最新でないため相殺できません。先に再計画してください。');
  }
  const material = state.settings.materials.find((m) => m.id === entry.materialId);
  if (!material?.rounds[entry.round]) {
    throw new Error('教材と周回を選択してください。');
  }
  if (!Number.isInteger(entry.count) || entry.count < 1) {
    throw new Error('相殺するには1以上の学習量を入力してください。');
  }
  if (entry.count > remaining(state, entry.materialId, entry.round)) {
    throw new Error('残り問題数を超えています。');
  }

  const ownRow = todayStudyRows(state, entry.date, false).find(
    (r) => r.materialId === entry.materialId && r.round === entry.round,
  );
  const ownLeft = ownRow ? Math.max(0, ownRow.progress.left ?? 0) : 0;
  const extraCount = Math.max(0, entry.count - ownLeft);
  const budgetTenths = tenths(extraCount, unitMinutesOf(state, entry.materialId, entry.round));

  const { normalized, usedTenths, error } = normalizeAndValidateOffsets(
    state,
    entry.date,
    budgetTenths,
    activeOffsets,
    { materialId: entry.materialId, round: entry.round },
  );
  if (error) throw new Error(error);

  const prepared = prepareAdjustment(state, context);
  if (prepared.plan?.adjustmentBasis?.date !== entry.date) {
    throw new Error('再計画してから相殺してください。');
  }
  const offsetPrepared = applyOffsetsToTodayPlan(
    prepared,
    entry.date,
    normalized,
    usedTenths,
  ).state;
  const adjusted = recordAndAdjustWithContext(offsetPrepared, entry, context);
  const status = currentProgressAdjustment(adjusted);
  if (status?.status === 'failed' || status?.status === 'review') {
    throw new Error(status.detail || '相殺分を翌日以降へ繰り越せませんでした。');
  }
  return settleRewards(adjusted, context.date);
}

/**
 * Spend already-recorded surplus study time on `date` to trim and defer selected remaining
 * today items into future days (atomic: throws without mutating state on failure).
 */
export function applyRecordedOffsets(
  state: AppState,
  date: DateKey,
  offsets: readonly PartialOffsetSpec[],
  context: PlanningContext,
): AppState {
  const activeOffsets = offsets.filter((o) => o.count !== 0);
  if (activeOffsets.length === 0) return state;
  if (!state.plan || state.proposal || stalePlan(state.plan, state.settings)) {
    throw new Error('計画が最新でないため相殺できません。先に再計画してください。');
  }
  const surplus = todayRecordedSurplus(state, date);
  if (surplus.remainingTenths <= 0) {
    throw new Error('相殺に使える今日の追加分がありません。');
  }

  const { normalized, usedTenths, error } = normalizeAndValidateOffsets(
    state,
    date,
    surplus.remainingTenths,
    activeOffsets,
  );
  if (error) throw new Error(error);
  if (normalized.length === 0) return state;

  const prepared = prepareAdjustment(state, context);
  if (prepared.plan?.adjustmentBasis?.date !== date) {
    throw new Error('再計画してから相殺してください。');
  }
  const trimmed = applyOffsetsToTodayPlan(prepared, date, normalized, usedTenths).state;
  const allocatedPlan = allocateProgress(trimmed, context).plan;
  return compactHistory(
    {
      ...trimmed,
      plan: allocatedPlan,
      history: [...state.history, state.plan],
    },
    date,
  );
}
