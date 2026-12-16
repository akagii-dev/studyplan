import { commuteErrors } from './commute';
import {
  AppState,
  DateKey,
  Exception,
  Interval,
  Session,
  Settings,
  weekday,
} from './model';
import { unavailableEvents } from './planAudit';
import { displayPlanSessions, todayDisplayMinStart } from './planDisplay';
import { capacityForDate } from './planner/capacity';
import { mergeIntervals, subtractIntervals } from './planner/intervals';
import { workPrecedence } from './terms';

export const SNAP_MINUTES = 5;
export const MIN_EXCEPTION_MINUTES = 15;

const EPS = 1e-7;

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

/**
 * Move a single session on `date` to `targetStart`, automatically shifting any colliding
 * or dependent sessions forward so study order, obstacles, breaks, and block limits hold.
 */
export function moveTodaySession(
  state: AppState,
  date: DateKey,
  sessionId: string,
  targetStart: number,
): TodayScheduleEditResult {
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

  let minAllowed = Math.max(ctx.minDayStart, predMin);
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
