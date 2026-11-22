import { expect, it } from 'vitest';
import { initialState } from '../src/domain/model';
import { applyOffsets, setDayOffset, todayStudyRows } from '../src/domain/todayProgress';
import { contractDay, progressContractFixture } from './fixtures/progressContract';
import { backupSchema } from '../src/domain/backupSchema';

const DATE = '2026-10-21';
// A minimal progress view: only the fields the offset reads, plus the display text it replaces.
function row(materialId: string, target: number, recorded: number, minutesPerUnit = 1) {
  const complete = recorded >= target;
  const unit = '問';
  return {
    materialId, round: 0, unit, minutesPerUnit,
    progress: { complete, target, recorded, left: Math.max(0, target - recorded), text: complete ? '完了' : `あと${target - recorded}${unit}`, supplement: '' },
  } as unknown as Parameters<typeof applyOffsets>[0][number];
}

it('相殺は選んだ行だけに効き、選ぶまではクリアにしない', () => {
  const rows = [row('math', 10, 15), row('english', 10, 6)];
  const [, untouched] = applyOffsets(rows, []);
  expect(untouched.progress.complete).toBe(false);
  expect(untouched).toMatchObject({ offsetAvailable: true, offsetChosen: false, offset: 0 });

  const [math, english] = applyOffsets(rows, [{ materialId: 'english', round: 0 }]);
  expect(english.progress).toMatchObject({ complete: true, text: '相殺でクリア', supplement: 'ほかの追加分4分', left: 4, recorded: 6 });
  expect(english).toMatchObject({ offset: 4, offsetChosen: true });
  // The row that gave its extra keeps its own record and view.
  expect(math.progress).toEqual(rows[0].progress);
});

it('追加分が足りない場合は相殺しない', () => {
  const short = applyOffsets([row('math', 10, 12), row('english', 10, 6)], [{ materialId: 'english', round: 0 }]);
  expect(short[1]).toMatchObject({ offset: 0, offsetChosen: true, offsetAvailable: false });
  expect(short[1].progress.complete).toBe(false);
});

it('相殺は問題数ではなく学習時間（量×1問あたりの分数）で比べる', () => {
  // 10 extra short-answer questions at 3 min are 30 min: not enough for 2 essays at 25 min (50 min), enough for 1.
  const two = applyOffsets([row('tanto', 10, 20, 3), row('essay', 3, 1, 25)], [{ materialId: 'essay', round: 0 }]);
  expect(two[1]).toMatchObject({ offset: 0, offsetMinutes: 50, offsetAvailable: false });
  expect(two[1].progress.complete).toBe(false);
  const one = applyOffsets([row('tanto', 10, 20, 3), row('essay', 3, 2, 25)], [{ materialId: 'essay', round: 0 }]);
  expect(one[1]).toMatchObject({ offset: 25, offsetChosen: true });
  expect(one[1].progress).toMatchObject({ complete: true, text: '相殺でクリア', supplement: 'ほかの追加分25分' });
});

it('同じ追加分を二度使わない', () => {
  const rows = [row('math', 10, 15), row('english', 10, 7), row('physics', 10, 7)];
  const [, english, physics] = applyOffsets(rows, [{ materialId: 'english', round: 0 }]);
  expect(english.progress.complete).toBe(true);
  // 5 extra, 3 used: the remaining 2 cannot cover physics' 3.
  expect(physics).toMatchObject({ offsetAvailable: false });
  const both = applyOffsets(rows, [{ materialId: 'english', round: 0 }, { materialId: 'physics', round: 0 }]);
  expect(both.map((r) => r.progress.complete)).toEqual([true, true, false]);
});

it('相殺の選択は日ごとに保存され、取り消すと消え、保存形式に入る', () => {
  const english = { materialId: 'english', round: 0 };
  const on = setDayOffset(initialState(), DATE, english, true);
  expect(on.dayOffsets).toEqual({ [DATE]: [english] });
  expect(setDayOffset(on, DATE, english, true).dayOffsets).toEqual({ [DATE]: [english] });
  expect(setDayOffset(on, DATE, english, false).dayOffsets).toBeUndefined();
  const backup = { format: 'StudyPlanBackup', version: 1, createdAt: '2026-10-21T00:00:00.000Z', appVersion: '1.0.1' };
  expect(backupSchema.parse({ ...backup, data: on }).data.dayOffsets).toEqual(on.dayOffsets);
});

it('相殺はゲームUIの選択で、Fresh-UI（offsets=false）の今日の行には効かない', () => {
  const state = progressContractFixture();
  // 4 more on the over row: 16 of 10 leaves 6 extra, enough for the partial row's 4.
  state.records.push({ id: 'extra', materialId: 'over', round: 0, count: 4, date: contractDay, cancelled: false,
    createdAt: `${contractDay}T03:00:00.000Z`, updatedAt: `${contractDay}T03:00:00.000Z` });
  const chosen = setDayOffset(state, contractDay, { materialId: 'partial', round: 0 }, true);
  const partial = (offsets: boolean) => todayStudyRows(chosen, contractDay, offsets).find((r) => r.materialId === 'partial')!;
  expect(partial(true).progress).toMatchObject({ complete: true, text: '相殺でクリア' });
  expect(partial(false).progress.complete).toBe(false);
  expect(partial(false).offset).toBe(0);
});

it('予定外の記録は全量が追加分になり、予定の不足を相殺できる', () => {
  const state = progressContractFixture();
  // 'over' gives 2 extra; the unplanned 2 make the 4 that the partial row lacks.
  state.settings.materials.push({ ...state.settings.materials[0], id: 'free', name: '予定外の教材', order: 99 });
  state.records.push({ id: 'free-record', materialId: 'free', round: 0, count: 2, date: contractDay, cancelled: false,
    createdAt: `${contractDay}T03:00:00.000Z`, updatedAt: `${contractDay}T03:00:00.000Z` });
  const partial = (s: typeof state) => todayStudyRows(s, contractDay).find((r) => r.materialId === 'partial')!;
  expect(partial(state).offsetAvailable).toBe(true);
  const rows = todayStudyRows(setDayOffset(state, contractDay, { materialId: 'partial', round: 0 }, true), contractDay);
  expect(rows.some((r) => r.materialId === 'free')).toBe(false);
  expect(rows.find((r) => r.materialId === 'partial')!.progress).toMatchObject({ complete: true, text: '相殺でクリア' });
});
