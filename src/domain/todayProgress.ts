import { calendarDisplayQuantity } from './calendarQuantity';
import { displayPlanSessions } from './planDisplay';
import { studyProgressView } from './studyProgress';
import { AppState, DateKey, Settings, today } from './model';

/** A planned row of one day that the user chose to cover with extra work done on other rows that day. */
export interface DayOffset {
  materialId: string;
  round: number;
}

const sameRow = (a: DayOffset, b: DayOffset) => a.materialId === b.materialId && a.round === b.round;

/** Estimated minutes of one unit, from the approved plan's settings first (the ones the day was planned with). */
function unitMinutes(state: AppState, materialId: string, round: number) {
  const find = (settings?: Settings) => settings?.materials.find((m) => m.id === materialId)?.rounds[round]?.minutes;
  return find(state.plan?.settingsSnapshot) ?? find(state.settings) ?? 0;
}

/**
 * Today input rows require planned work; actual-only rows remain in shared totals/history.
 * Offsets are a game UI choice: the Fresh UI passes `offsets = false` and shows plain progress.
 */
export function todayStudyRows(state: AppState, date = today(), offsets = true) {
  const planned = new Set(displayPlanSessions(state, date)
    .filter(session => session.date === date && session.kind === 'study')
    .map(session => JSON.stringify([session.materialId, session.round])));
  const all = calendarDisplayQuantity(state, date, date).rows;
  const shown = (row: (typeof all)[number]) => planned.has(JSON.stringify([row.materialId, row.round])) ||
    (row.planned ?? 0) > 0 || (row.currentRemaining ?? 0) > 0;
  // Unplanned records of the day are extra work as a whole, so they can cover a planned shortfall too.
  const unplanned = all.filter((row) => !shown(row) && row.reported && row.actual > 0)
    .map((row) => ({ amount: row.actual, minutesPerUnit: unitMinutes(state, row.materialId, row.round) }));
  const rows = all.filter(shown)
    .map((row) => ({
      ...row,
      materialName: row.name,
      minutesPerUnit: unitMinutes(state, row.materialId, row.round),
      progress: studyProgressView(state, row, date, date),
    }));
  return applyOffsets(rows, offsets ? state.dayOffsets?.[date] ?? [] : [], unplanned);
}

// Minutes are configured in 0.1 steps; whole tenths keep the comparisons exact.
const tenths = (amount: number, minutesPerUnit: number) => Math.round(amount * minutesPerUnit * 10);

/**
 * Extra work beyond a cleared row's target may cover another row's shortfall, measured in study time
 * (amount × the round's minutes per unit), only where the user chose so. A unit of a long material is
 * not covered by a unit of a short one. It changes the day's clear only: records, remaining amounts and
 * the plan stay as they are, so the covered work is still owed. `unplanned` is the day's recorded work
 * outside the rows (unplanned records), which counts as extra in full.
 */
export function applyOffsets<Row extends { materialId: string; round: number; minutesPerUnit: number; progress: ReturnType<typeof studyProgressView> }>(
  rows: Row[], chosen: DayOffset[], unplanned: readonly { amount: number; minutesPerUnit: number }[] = [],
) {
  let pool = 0;
  for (const { amount, minutesPerUnit } of unplanned) pool += tenths(amount, minutesPerUnit);
  for (const row of rows) {
    const { complete, recorded, target } = row.progress;
    if (complete && target !== null && recorded > target) pool += tenths(recorded - target, row.minutesPerUnit);
  }
  const need = (row: Row) => (row.progress.complete ? 0 : tenths(row.progress.left ?? 0, row.minutesPerUnit));
  const covered = new Map<Row, number>();
  for (const choice of chosen) {
    const row = rows.find((r) => sameRow(r, choice));
    const left = row ? need(row) : 0;
    if (!row || left <= 0 || pool < left) continue;
    pool -= left;
    covered.set(row, left);
  }
  return rows.map((row) => {
    const offset = covered.get(row);
    const left = need(row);
    const offsetChosen = chosen.some((c) => sameRow(c, row));
    // The surplus left after the chosen offsets, which could still cover this row.
    const offsetAvailable = !offsetChosen && left > 0 && pool >= left;
    const offsetMinutes = left / 10;
    if (offset === undefined) return { ...row, offset: 0, offsetMinutes, offsetChosen, offsetAvailable };
    return { ...row, offset: offset / 10, offsetMinutes, offsetChosen, offsetAvailable: false,
      progress: { ...row.progress, complete: true, text: '相殺でクリア', supplement: `ほかの追加分${offset / 10}分` } };
  });
}

/** Chooses, or stops choosing, to cover a row's shortfall on `date` with that day's extra work. */
export function setDayOffset(state: AppState, date: DateKey, row: DayOffset, on: boolean): AppState {
  const current = (state.dayOffsets?.[date] ?? []).filter((c) => !sameRow(c, row));
  const next = on ? [...current, { materialId: row.materialId, round: row.round }] : current;
  const { [date]: _, ...others } = state.dayOffsets ?? {};
  const dayOffsets = next.length ? { ...others, [date]: next } : others;
  return { ...state, dayOffsets: Object.keys(dayOffsets).length ? dayOffsets : undefined };
}
