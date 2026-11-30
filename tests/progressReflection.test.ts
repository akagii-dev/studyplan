import { describe, expect, it } from 'vitest';
import { Plan, Progress, Session, initialState } from '../src/domain/model';
import {
  createProgressBaseline,
  originalSessionCount,
  proposalUsesCurrentProgress,
  recordTotals,
} from '../src/domain/progressReflection';

const dates = ['2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04'];
const session = (
  id: string,
  date: string,
  materialId = 'a',
  round = 0,
  count = 20,
  fixed = false,
): Session => ({
  id,
  date,
  start: 600,
  end: 600 + count * 3,
  examId: 'exam',
  materialId,
  round,
  count,
  fixed,
  kind: 'study',
});
const progress = (
  id: string,
  date: string,
  count: number,
  materialId = 'a',
  round = 0,
): Progress => ({
  id,
  date,
  materialId,
  round,
  count,
  cancelled: false,
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-10-01T00:00:00.000Z',
});
function fixture(sessions: Session[] = dates.slice(0, 3).map((date, i) => session(`s${i}`, date))) {
  const state = initialState();
  state.settings.exams = [
    {
      id: 'exam',
      name: '試験',
      start: dates[0],
      target: '2026-12-31',
      priority: 2,
      color: '#246b62',
      reviewDays: 0,
    },
  ];
  state.settings.materials = [
    {
      id: 'a',
      examId: 'exam',
      name: '教材A',
      total: 100,
      order: 1,
      rounds: [
        { completed: 0, minutes: 3 },
        { completed: 0, minutes: 3 },
      ],
    },
    {
      id: 'b',
      examId: 'exam',
      name: '教材B',
      total: 100,
      order: 2,
      rounds: [{ completed: 0, minutes: 3 }],
    },
  ];
  const plan: Plan = {
    id: 'plan',
    createdAt: '2026-09-30T00:00:00.000Z',
    calculationVersion: 11,
    settingsSnapshot: structuredClone(state.settings),
    from: dates[0],
    sessions,
    capacities: [],
    shortfalls: [],
    conflicts: [],
  };
  plan.progressBaseline = createProgressBaseline(plan, state.records);
  state.plan = plan;
  return state;
}

describe('進捗基準と累計実績の照合', () => {
  it('取り消しを除いた日別・教材・周回別の累計実績と元の予定問題数を保持する', () => {
    const state = fixture();
    const records = [
      progress('r1', dates[0], 12),
      progress('r2', dates[0], 8),
      { ...progress('r3', dates[0], 99), cancelled: true },
    ];
    expect(recordTotals(records)).toEqual({ [JSON.stringify([dates[0], 'a', 0])]: 20 });
    const plan = structuredClone(state.plan!);
    plan.sessions[0].count = 5;
    expect(originalSessionCount(plan, plan.sessions[0])).toBe(20);
    expect(originalSessionCount(null, plan.sessions[0])).toBe(5);
  });

  it('再計画に取り込み済みの記録は基準と一致し、新しい記録が増えると不一致になる', () => {
    const state = fixture();
    state.records = [progress('already', dates[0], 30)];
    const plan = structuredClone(state.plan!);
    plan.progressBaseline = createProgressBaseline(plan, state.records);
    expect(proposalUsesCurrentProgress(plan, state.records)).toBe(true);
    expect(proposalUsesCurrentProgress(plan, [...state.records, progress('next', dates[1], 1)])).toBe(false);
    delete plan.progressBaseline;
    expect(proposalUsesCurrentProgress(plan, state.records)).toBe(false);
  });

  it('開始時刻より前の予定や比較専用枠を将来の進捗基準に含めない', () => {
    const state = fixture();
    state.plan!.comparisonSessionIds = ['s2'];
    const baseline = createProgressBaseline(state.plan!, state.records, dates[1], 650);
    expect(Object.keys(baseline.sessions)).toEqual([]);
    const beforeMinute = createProgressBaseline(state.plan!, state.records, dates[1], 600);
    expect(Object.keys(beforeMinute.sessions)).toEqual(['s1']);
  });
});
