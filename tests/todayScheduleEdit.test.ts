import { describe, expect, it } from 'vitest';
import { AppState, Plan, initialState } from '../src/domain/model';
import { stalePlan } from '../src/domain/planAudit';
import { capacityForDate } from '../src/domain/planner/capacity';
import { undoPlan } from '../src/domain/planner/proposal';
import { recordAndAdjust } from '../src/domain/progressAdjustment';
import { createProgressBaseline } from '../src/domain/progressReflection';
import { assertRemainingBalance } from '../src/domain/remainingAllocation';
import { remainingWork } from '../src/domain/remainingWork';
import { PLAN_CALCULATION_VERSION } from '../src/domain/sessionPolicy';
import {
  addTodayException,
  addTodayUnplannedStudy,
  applyRecordedOffsets,
  deleteTodayException,
  evaluatePartialOffsets,
  moveTodaySession,
  moveTodaySessions,
  recordUnplannedWithOffsets,
  todayOffsetTargets,
  todayRecordedSurplus,
  updateTodayException,
} from '../src/domain/todayScheduleEdit';

const DAY = '2030-10-07';
const DAY_NEXT = '2030-10-08';

function scheduleEditFixture(): AppState {
  const state = initialState();
  state.settings.block = 50;
  state.settings.rest = 10;
  state.settings.buffer = 0.2;
  state.settings.exams = [
    {
      id: 'exam1',
      name: '法律試験',
      start: DAY,
      target: '2030-10-20',
      priority: 2,
      color: '#0b8043',
      reviewDays: 0,
    },
  ];
  state.settings.materials = [
    {
      id: 'm1',
      examId: 'exam1',
      name: '民法問題集',
      total: 20,
      order: 1,
      rounds: [
        { completed: 0, minutes: 3 },
        { completed: 0, minutes: 3 },
      ],
    },
    {
      id: 'm2',
      examId: 'exam1',
      name: '憲法問題集',
      total: 10,
      order: 2,
      rounds: [{ completed: 0, minutes: 3 }],
    },
  ];
  state.settings.windows = [
    {
      id: 'study-win',
      name: '学習枠',
      kind: 'study',
      from: DAY,
      to: '2030-10-20',
      weekdays: [0, 1, 2, 3, 4, 5, 6],
      start: 540,
      end: 1020,
    },
    {
      id: 'class-1',
      name: '民事訴訟法',
      kind: 'class',
      from: DAY,
      to: '2030-10-20',
      weekdays: [1],
      start: 780,
      end: 880,
    },
  ];
  state.settings.meals = {
    lunch: { start: 720, duration: 45 },
  };

  const sessions = [
    {
      id: 's1',
      date: DAY,
      start: 540,
      end: 570,
      examId: 'exam1',
      materialId: 'm1',
      round: 0,
      count: 10,
      fixed: false,
      kind: 'study' as const,
    },
    {
      id: 's2',
      date: DAY,
      start: 600,
      end: 630,
      examId: 'exam1',
      materialId: 'm1',
      round: 1,
      count: 10,
      fixed: false,
      kind: 'study' as const,
    },
    {
      id: 's3',
      date: DAY,
      start: 630,
      end: 660,
      examId: 'exam1',
      materialId: 'm2',
      round: 0,
      count: 10,
      fixed: false,
      kind: 'study' as const,
    },
    {
      id: 's4',
      date: DAY,
      start: 690,
      end: 720,
      examId: 'exam1',
      materialId: 'm1',
      round: 0,
      count: 10,
      fixed: false,
      kind: 'study' as const,
    },
  ];
  // Split m1 round 0 across s1 (10) and remaining 10 in s4 -> adjust s3 order vs m1:
  // Ensure m1 rounds stay strictly before m2 by placing s4 at round 0 only after m1 round 0?
  // Let s4 be m2 round 0, and s3 be m1 round 1 only? Better: give m2 total=20 (s3=10, s4=10).
  state.settings.materials[0].total = 10;
  state.settings.materials[1].total = 20;
  sessions[3].materialId = 'm2';
  sessions[3].round = 0;

  const plan: Plan = {
    id: 'plan-1',
    from: DAY,
    createdAt: `${DAY}T00:00:00+09:00`,
    approvedAt: `${DAY}T00:00:00+09:00`,
    calculationVersion: PLAN_CALCULATION_VERSION,
    settingsSnapshot: structuredClone(state.settings),
    sessions,
    capacities: [capacityForDate(state.settings, DAY)],
    shortfalls: [],
    conflicts: [],
  };
  plan.progressBaseline = createProgressBaseline(plan, [], DAY, 0);
  plan.adjustmentBasis = {
    date: DAY,
    records: {},
    sessions: structuredClone(sessions),
  };
  state.plan = plan;
  return state;
}

describe('当日スケジュールのドラッグ編集・勉強できない時間の挿入と自動シフト', () => {
  it('勉強できない時間を追加すると重なる予定と後続の玉突き予定が昼食・授業・休憩上限・順序を守って後ろへずれ、計画と基準の整合を保つ', () => {
    const base = scheduleEditFixture();
    // 09:00-10:00 に通院を入れると s1 (09:00-09:30) が押し出され、玉突きで s2, s3, s4 が昼食・授業を避けて後続へずれる
    const res = addTodayException(
      base,
      DAY,
      { name: '通院', start: 540, end: 600 },
      'ex-clinic',
      `${DAY}T08:00:00+09:00`,
    );

    expect(res.error).toBeUndefined();
    expect(res.changed).toBe(true);
    expect(res.unplacedIds).toEqual([]);
    expect(res.outsideStudyWindowIds).toEqual([]);
    expect(stalePlan(res.state.plan, res.state.settings)).toBe(false);

    const byId = new Map(res.state.plan!.sessions.map((s) => [s.id, s]));
    // s1 (30分): 10:00-10:30
    expect(byId.get('s1')).toMatchObject({ start: 600, end: 630 });
    // s2 (30分): s1 のあと連続上限(50分)超過のため 10分休憩後の 10:40-11:10
    expect(byId.get('s2')).toMatchObject({ start: 640, end: 670 });
    // s3 (30分): s2 と連続だと60分>50分なので 10分休憩後の 11:20-11:50
    expect(byId.get('s3')).toMatchObject({ start: 680, end: 710 });
    // s4 (30分): 11:50 は昼食(12:00-12:45)・授業(13:00-14:40)と干渉するため 14:40-15:10 へシフト
    expect(byId.get('s4')).toMatchObject({ start: 880, end: 910 });

    // progressBaseline と adjustmentBasis の時刻・終了時刻も同期されていること
    expect(res.state.plan!.progressBaseline!.sessions.s4.end).toBe(910);
    expect(res.state.plan!.adjustmentBasis!.sessions.find((s) => s.id === 's4')).toMatchObject({
      start: 880,
      end: 910,
    });

    // remainingWork で誤って「休憩枠ズレ」の要確認扱いにならないこと
    const work = remainingWork(res.state, DAY, 0);
    expect(work.every((row) => !row.needsReview && row.unavailable.length === 0)).toBe(true);
  });

  it('学習セッションの移動で衝突予定が玉突きシフトし、障害物上への移動は直近位置へ補正され、先行周回より前への移動は拒否される', () => {
    const base = scheduleEditFixture();

    // (a) s2 (10:00-10:30) を s3 (10:30-11:00) の位置へ移動すると s3 が休憩後へ玉突きし、さらに s4 と干渉すれば s4 もずれる
    const moved = moveTodaySession(base, DAY, 's2', 630);
    expect(moved.error).toBeUndefined();
    expect(moved.changed).toBe(true);
    const byId = new Map(moved.state.plan!.sessions.map((s) => [s.id, s]));
    expect(byId.get('s2')).toMatchObject({ start: 630, end: 660 });
    expect(byId.get('s3')).toMatchObject({ start: 670, end: 700 });
    // s4 (元 690-720) は s3(670-700) と重なり、かつ昼食(720-765)・授業(780-880)を避けて 880-910 へシフト
    expect(byId.get('s4')).toMatchObject({ start: 880, end: 910 });

    // (b) s4 を昼食時間帯 (735 = 12:15) へドロップすると、昼食と重ならない直近位置へ補正される
    const onMeal = moveTodaySession(base, DAY, 's4', 735);
    expect(onMeal.error).toBeUndefined();
    const s4Moved = onMeal.state.plan!.sessions.find((s) => s.id === 's4')!;
    expect(s4Moved.end <= 720 || s4Moved.start >= 765).toBe(true);

    // (c) s2 (m1 2周目) を先行する s1 (m1 1周目 09:00-09:30) より前 (08:30) へ移動しようとすると拒否される
    const reverse = moveTodaySession(base, DAY, 's2', 510);
    expect(reverse.changed).toBe(false);
    expect(reverse.error).toContain('先行');
    expect(reverse.state).toBe(base);
  });

  it('学習枠に入りきらない場合は同日空き時間へ逃がし、終日ブロックで収まらない場合は予定を破壊せず未配置と再計画案内を返す', () => {
    const base = scheduleEditFixture();
    // 学習枠を 09:00-10:30 (540-630) に狭める
    base.settings.windows = [
      {
        id: 'study-win',
        name: '学習枠',
        kind: 'study',
        from: DAY,
        to: '2030-10-20',
        weekdays: [0, 1, 2, 3, 4, 5, 6],
        start: 540,
        end: 630,
      },
    ];
    base.plan!.sessions = base.plan!.sessions.slice(0, 2); // s1 (09:00-09:30), s2 (10:00-10:30)
    base.plan!.settingsSnapshot = structuredClone(base.settings);

    // 09:00-10:00 をブロック -> s1 は学習枠(10:00-10:30)へ収まるが、s2 は学習枠外の 10:40-11:10 へ逃げる
    const overflow = addTodayException(base, DAY, { name: '用事', start: 540, end: 600 }, 'ex-ov');
    expect(overflow.changed).toBe(true);
    expect(overflow.unplacedIds).toEqual([]);
    expect(overflow.outsideStudyWindowIds).toEqual(['s2']);
    expect(overflow.state.plan!.sessions.find((s) => s.id === 's2')).toMatchObject({
      start: 640,
      end: 670,
    });

    // 終日 (00:00-24:00) をブロック -> 同日に収まらず unplacedIds を返し、予定自体は保持し stalePlan が true になる
    const allDay = addTodayException(base, DAY, { name: '終日予定', start: 0, end: 1440 }, 'ex-all');
    expect(allDay.changed).toBe(true);
    expect(allDay.unplacedIds).toEqual(['s1', 's2']);
    expect(allDay.state.plan!.sessions).toHaveLength(2);
    expect(stalePlan(allDay.state.plan, allDay.state.settings)).toBe(true);
  });

  it('当日の例外の移動・伸縮・削除および計画未作成 (plan === null) の状態を安全に処理できる', () => {
    const empty = initialState();
    const added = addTodayException(empty, DAY, { name: '', start: 600, end: 660 }, 'ex-a');
    expect(added.changed).toBe(true);
    expect(added.state.settings.exceptions[0]).toMatchObject({
      id: 'ex-a',
      name: '勉強できない時間',
      date: DAY,
      start: 600,
      end: 660,
    });

    const invalidUpdate = updateTodayException(added.state, DAY, 'ex-a', { start: 700, end: 660 });
    expect(invalidUpdate.changed).toBe(false);
    expect(invalidUpdate.error).toBeTruthy();

    const resized = updateTodayException(added.state, DAY, 'ex-a', {
      name: 'バイト',
      start: 630,
      end: 720,
    });
    expect(resized.changed).toBe(true);
    expect(resized.state.settings.exceptions[0]).toMatchObject({
      name: 'バイト',
      start: 630,
      end: 720,
    });

    const removed = deleteTodayException(resized.state, DAY, 'ex-a');
    expect(removed.changed).toBe(true);
    expect(removed.state.settings.exceptions).toEqual([]);
  });

  function parallelFixture(opts?: { differentDurations?: boolean }): AppState {
    const state = initialState();
    state.settings.block = 50;
    state.settings.rest = 10;
    state.settings.buffer = 0.2;
    state.settings.parallelMaterials = 4;
    state.settings.exams = [
      {
        id: 'exam1',
        name: '試験A',
        start: DAY,
        target: '2030-10-20',
        priority: 2,
        color: '#0b8043',
        reviewDays: 0,
      },
    ];
    state.settings.materials = ['a', 'b', 'c', 'd'].map((id, i) => ({
      id,
      examId: 'exam1',
      name: `教材${id.toUpperCase()}`,
      total: 10,
      order: i + 1,
      rounds: [{ completed: 0, minutes: opts?.differentDurations && i === 0 ? 3 : 5 }],
    }));
    state.settings.windows = [
      {
        id: 'study-win',
        name: '学習枠',
        kind: 'study',
        from: DAY,
        to: '2030-10-20',
        weekdays: [0, 1, 2, 3, 4, 5, 6],
        start: 540,
        end: 1020,
      },
    ];
    state.settings.meals = {
      lunch: { start: 720, duration: 45 },
    };
    const sessions = opts?.differentDurations
      ? [
          { id: 'sa', date: DAY, start: 540, end: 570, examId: 'exam1', materialId: 'a', round: 0, count: 10, fixed: false, kind: 'study' as const },
          { id: 'sb', date: DAY, start: 580, end: 630, examId: 'exam1', materialId: 'b', round: 0, count: 10, fixed: false, kind: 'study' as const },
          { id: 'sc', date: DAY, start: 640, end: 690, examId: 'exam1', materialId: 'c', round: 0, count: 10, fixed: false, kind: 'study' as const },
          { id: 'sd', date: DAY, start: 780, end: 830, examId: 'exam1', materialId: 'd', round: 0, count: 10, fixed: false, kind: 'study' as const },
        ]
      : [
          { id: 'sa', date: DAY, start: 540, end: 590, examId: 'exam1', materialId: 'a', round: 0, count: 10, fixed: false, kind: 'study' as const },
          { id: 'sb', date: DAY, start: 600, end: 650, examId: 'exam1', materialId: 'b', round: 0, count: 10, fixed: false, kind: 'study' as const },
          { id: 'sc', date: DAY, start: 660, end: 710, examId: 'exam1', materialId: 'c', round: 0, count: 10, fixed: false, kind: 'study' as const },
          { id: 'sd', date: DAY, start: 780, end: 830, examId: 'exam1', materialId: 'd', round: 0, count: 10, fixed: false, kind: 'study' as const },
        ];
    const plan: Plan = {
      id: 'parallel-plan',
      from: DAY,
      createdAt: `${DAY}T00:00:00+09:00`,
      approvedAt: `${DAY}T00:00:00+09:00`,
      calculationVersion: PLAN_CALCULATION_VERSION,
      settingsSnapshot: structuredClone(state.settings),
      sessions,
      capacities: [capacityForDate(state.settings, DAY)],
      shortfalls: [],
      conflicts: [],
    };
    plan.progressBaseline = createProgressBaseline(plan, [], DAY, 0);
    plan.adjustmentBasis = { date: DAY, records: {}, sessions: structuredClone(sessions) };
    state.plan = plan;
    return state;
  }

  it('デフォルトの移動は上から下・下から上とも他予定を押し下げず順々にスワップし、空き枠は単独移動し異長でも整合する', () => {
    const base = parallelFixture();
    const mapOf = (s: AppState) => new Map(s.plan!.sessions.map((x) => [x.id, x]));

    // 1段下スワップ: A (09:00) -> B (10:00)
    const swap1 = moveTodaySession(base, DAY, 'sa', 600);
    expect(swap1.error).toBeUndefined();
    expect(swap1.changed).toBe(true);
    expect(mapOf(swap1.state).get('sb')).toMatchObject({ start: 540, end: 590 });
    expect(mapOf(swap1.state).get('sa')).toMatchObject({ start: 600, end: 650 });
    expect(mapOf(swap1.state).get('sc')).toMatchObject({ start: 660, end: 710 });
    expect(mapOf(swap1.state).get('sd')).toMatchObject({ start: 780, end: 830 });

    // 2段下スワップ: A (09:00) -> C (11:00)
    const swap2 = moveTodaySession(base, DAY, 'sa', 660);
    expect(mapOf(swap2.state).get('sb')).toMatchObject({ start: 540, end: 590 });
    expect(mapOf(swap2.state).get('sc')).toMatchObject({ start: 600, end: 650 });
    expect(mapOf(swap2.state).get('sa')).toMatchObject({ start: 660, end: 710 });
    expect(mapOf(swap2.state).get('sd')).toMatchObject({ start: 780, end: 830 });

    // 上方向スワップ: C (11:00) -> A (09:00)
    const swapUp = moveTodaySession(base, DAY, 'sc', 540);
    expect(mapOf(swapUp.state).get('sc')).toMatchObject({ start: 540, end: 590 });
    expect(mapOf(swapUp.state).get('sa')).toMatchObject({ start: 600, end: 650 });
    expect(mapOf(swapUp.state).get('sb')).toMatchObject({ start: 660, end: 710 });

    // 昼食越しスワップ: A (09:00) -> D (13:00)
    const swapLunch = moveTodaySession(base, DAY, 'sa', 780);
    expect(mapOf(swapLunch.state).get('sb')).toMatchObject({ start: 540, end: 590 });
    expect(mapOf(swapLunch.state).get('sc')).toMatchObject({ start: 600, end: 650 });
    expect(mapOf(swapLunch.state).get('sd')).toMatchObject({ start: 660, end: 710 });
    expect(mapOf(swapLunch.state).get('sa')).toMatchObject({ start: 780, end: 830 });

    // 中央未達の微小移動 (09:15): changed: false
    const tiny = moveTodaySession(base, DAY, 'sa', 555);
    expect(tiny.changed).toBe(false);

    // 空き時間帯への単独移動 (A -> 14:00)
    const solo = moveTodaySession(base, DAY, 'sa', 840);
    expect(solo.changed).toBe(true);
    expect(mapOf(solo.state).get('sa')).toMatchObject({ start: 840, end: 890 });
    expect(mapOf(solo.state).get('sb')).toMatchObject({ start: 600, end: 650 });
    expect(mapOf(solo.state).get('sc')).toMatchObject({ start: 660, end: 710 });

    // 異長ブロック (30分 と 50分) のスワップ + progressBaseline/adjustmentBasis/remainingWork 整合
    const diffBase = parallelFixture({ differentDurations: true });
    const diffSwap = moveTodaySession(diffBase, DAY, 'sa', 580);
    expect(diffSwap.changed).toBe(true);
    expect(mapOf(diffSwap.state).get('sb')).toMatchObject({ start: 540, end: 590 });
    expect(mapOf(diffSwap.state).get('sa')).toMatchObject({ start: 600, end: 630 });
    expect(mapOf(diffSwap.state).get('sc')).toMatchObject({ start: 640, end: 690 });
    expect(diffSwap.state.plan!.progressBaseline!.sessions.sa.end).toBe(630);
    expect(diffSwap.state.plan!.adjustmentBasis!.sessions.find((x) => x.id === 'sb')).toMatchObject({
      start: 540,
      end: 590,
    });
    const work = remainingWork(diffSwap.state, DAY, 0);
    expect(work.every((row) => !row.needsReview && row.unavailable.length === 0)).toBe(true);
  });

  it('複数選択したセッションを一括シフトし、昼食回避・未選択予定の玉突き・先行制約拒否を正しく処理する', () => {
    const base = parallelFixture();
    const mapOf = (s: AppState) => new Map(s.plan!.sessions.map((x) => [x.id, x]));

    // [A, B] を +60分 -> A:10:00-10:50, B:11:00-11:50, 未選択 C は昼食(12:00-12:45)後の 12:45-13:35, D は 13:45-14:35
    const groupForward = moveTodaySessions(base, DAY, ['sa', 'sb'], 60);
    expect(groupForward.error).toBeUndefined();
    expect(groupForward.changed).toBe(true);
    expect(mapOf(groupForward.state).get('sa')).toMatchObject({ start: 600, end: 650 });
    expect(mapOf(groupForward.state).get('sb')).toMatchObject({ start: 660, end: 710 });
    expect(mapOf(groupForward.state).get('sc')).toMatchObject({ start: 765, end: 815 });
    expect(mapOf(groupForward.state).get('sd')).toMatchObject({ start: 825, end: 875 });
    expect(groupForward.state.plan!.progressBaseline!.sessions.sc.end).toBe(815);
    expect(
      remainingWork(groupForward.state, DAY, 0).every(
        (row) => !row.needsReview && row.unavailable.length === 0,
      ),
    ).toBe(true);

    // [B, C] を +120分 -> 昼食をまたいで 12:45-13:35 / 13:45-14:35, D は 14:45-15:35
    const crossLunch = moveTodaySessions(base, DAY, ['sb', 'sc'], 120);
    expect(crossLunch.error).toBeUndefined();
    expect(mapOf(crossLunch.state).get('sb')).toMatchObject({ start: 765, end: 815 });
    expect(mapOf(crossLunch.state).get('sc')).toMatchObject({ start: 825, end: 875 });
    expect(mapOf(crossLunch.state).get('sd')).toMatchObject({ start: 885, end: 935 });

    // 非連続選択 [A, C] を +30分 -> 重複せず、未選択 B も空きに配置される
    const nonContiguous = moveTodaySessions(base, DAY, ['sa', 'sc'], 30);
    expect(nonContiguous.error).toBeUndefined();
    const sorted = [...nonContiguous.state.plan!.sessions].sort((x, y) => x.start - y.start);
    for (let i = 1; i < sorted.length; i++) {
      expect(sorted[i].start).toBeGreaterThanOrEqual(sorted[i - 1].end);
    }

    // 先行制約違反の負シフトは拒否され元状態を保持する
    const strictBase = scheduleEditFixture();
    const denied = moveTodaySessions(strictBase, DAY, ['s2'], -60);
    expect(denied.changed).toBe(false);
    expect(denied.error).toContain('先行');
    expect(denied.state).toBe(strictBase);
  });

  function unplannedOffsetFixture(): AppState {
    const state = initialState();
    state.settings.block = 50;
    state.settings.rest = 10;
    state.settings.buffer = 0.2;
    state.settings.parallelMaterials = 4;
    state.settings.exams = [
      {
        id: 'exam1',
        name: '法律試験',
        start: DAY,
        target: '2030-10-20',
        priority: 2,
        color: '#0b8043',
        reviewDays: 0,
      },
    ];
    state.settings.materials = [
      { id: 'm2', examId: 'exam1', name: '憲法問題集', total: 20, order: 1, rounds: [{ completed: 0, minutes: 3 }] },
      { id: 'm3', examId: 'exam1', name: '行政法百選', total: 10, order: 2, rounds: [{ completed: 0, minutes: 5 }] },
    ];
    state.settings.windows = [
      {
        id: 'study-win',
        name: '学習枠',
        kind: 'study',
        from: DAY,
        to: '2030-10-20',
        weekdays: [0, 1, 2, 3, 4, 5, 6],
        start: 540,
        end: 1020,
      },
    ];
    const sessions = [
      { id: 's-m2-today', date: DAY, start: 540, end: 570, examId: 'exam1', materialId: 'm2', round: 0, count: 10, fixed: false, kind: 'study' as const },
      { id: 's-m2-next', date: DAY_NEXT, start: 540, end: 570, examId: 'exam1', materialId: 'm2', round: 0, count: 10, fixed: false, kind: 'study' as const },
      { id: 's-m3-next', date: DAY_NEXT, start: 600, end: 650, examId: 'exam1', materialId: 'm3', round: 0, count: 10, fixed: false, kind: 'study' as const },
    ];
    const plan: Plan = {
      id: 'offset-plan',
      from: DAY,
      createdAt: `${DAY}T00:00:00+09:00`,
      approvedAt: `${DAY}T00:00:00+09:00`,
      calculationVersion: PLAN_CALCULATION_VERSION,
      settingsSnapshot: structuredClone(state.settings),
      sessions,
      capacities: [capacityForDate(state.settings, DAY), capacityForDate(state.settings, DAY_NEXT)],
      shortfalls: [],
      conflicts: [],
    };
    plan.progressBaseline = createProgressBaseline(plan, [], DAY, 0);
    plan.adjustmentBasis = { date: DAY, records: {}, sessions: structuredClone(sessions) };
    state.plan = plan;
    return state;
  }

  it('予定外の学習追加および予定外記録で他教材を一部相殺し、当日枠短縮と翌日以降の繰越・残量整合を保つ', () => {
    const ctx = { timestamp: `${DAY}T08:00:00+09:00`, date: DAY, minute: 480, idPrefix: 'unp1' };
    const base = unplannedOffsetFixture();

    // (1) addTodayUnplannedStudy: m3 (5分/問) を 3問 (15分) 追加しつつ m2 (3分/問・10問) を 3問 (9分、一部相殺)
    const added = addTodayUnplannedStudy(
      base,
      DAY,
      {
        materialId: 'm3',
        round: 0,
        count: 3,
        start: 600,
        offsets: [{ materialId: 'm2', round: 0, count: 3 }],
      },
      ctx,
    );
    expect(added.error).toBeUndefined();
    expect(added.changed).toBe(true);
    expect(added.offsetTotalCount).toBe(3);

    const todayM2AfterAdd = added.state.plan!.sessions.filter(
      (s) => s.date === DAY && s.materialId === 'm2',
    );
    const todayM3AfterAdd = added.state.plan!.sessions.filter(
      (s) => s.date === DAY && s.materialId === 'm3',
    );
    expect(todayM2AfterAdd).toHaveLength(1);
    expect(todayM2AfterAdd[0]).toMatchObject({ count: 7, start: 540, end: 561 });
    expect(todayM3AfterAdd).toHaveLength(1);
    expect(todayM3AfterAdd[0]).toMatchObject({ count: 3, start: 600, end: 615 });

    const futureM2 = added.state.plan!.sessions
      .filter((s) => s.date >= DAY_NEXT && s.materialId === 'm2')
      .reduce((n, s) => n + s.count, 0);
    const futureM3 = added.state.plan!.sessions
      .filter((s) => s.date >= DAY_NEXT && s.materialId === 'm3')
      .reduce((n, s) => n + s.count, 0);
    expect(futureM2).toBe(13);
    expect(futureM3).toBe(7);
    expect(() => assertRemainingBalance(added.state, DAY)).not.toThrow();
    expect(
      remainingWork(added.state, DAY, 0).every(
        (row) => !row.needsReview && row.unavailable.length === 0,
      ),
    ).toBe(true);

    // (2) recordUnplannedWithOffsets: m3 を 3問 (15分) 記録しつつ m2 を 5問 (15分) 一部相殺
    const recorded = recordUnplannedWithOffsets(
      base,
      {
        id: 'rec-unp',
        date: DAY,
        materialId: 'm3',
        round: 0,
        count: 3,
        cancelled: false,
        createdAt: ctx.timestamp,
        updatedAt: ctx.timestamp,
      },
      [{ materialId: 'm2', round: 0, count: 5 }],
      ctx,
    );
    expect(recorded.records).toHaveLength(1);
    const recTodayM2 = recorded.plan!.sessions.find((s) => s.date === DAY && s.materialId === 'm2')!;
    expect(recTodayM2).toMatchObject({ count: 5, start: 540, end: 555 });
    expect(
      recorded.plan!.sessions
        .filter((s) => s.date >= DAY_NEXT && s.materialId === 'm2')
        .reduce((n, s) => n + s.count, 0),
    ).toBe(15);
    expect(
      recorded.plan!.sessions
        .filter((s) => s.date >= DAY_NEXT && s.materialId === 'm3')
        .reduce((n, s) => n + s.count, 0),
    ).toBe(7);
    expect(() => assertRemainingBalance(recorded, DAY)).not.toThrow();

    // (3) 相殺合計時間が予定外学習時間を超える場合は拒否され元の状態を維持
    expect(() =>
      recordUnplannedWithOffsets(
        base,
        {
          id: 'rec-over',
          date: DAY,
          materialId: 'm3',
          round: 0,
          count: 2, // 10分
          cancelled: false,
          createdAt: ctx.timestamp,
          updatedAt: ctx.timestamp,
        },
        [{ materialId: 'm2', round: 0, count: 4 }], // 12分 > 10分
        ctx,
      ),
    ).toThrow('超えています');

    // (4) 全量相殺時は当日セッションが削除され、全10問が翌日以降へ繰り越される
    const fullOffset = recordUnplannedWithOffsets(
      base,
      {
        id: 'rec-full',
        date: DAY,
        materialId: 'm3',
        round: 0,
        count: 6, // 30分
        cancelled: false,
        createdAt: ctx.timestamp,
        updatedAt: ctx.timestamp,
      },
      [{ materialId: 'm2', round: 0, count: 10 }], // 30分
      ctx,
    );
    expect(fullOffset.plan!.sessions.some((s) => s.date === DAY && s.materialId === 'm2')).toBe(
      false,
    );
    expect(
      fullOffset.plan!.sessions
        .filter((s) => s.date >= DAY_NEXT && s.materialId === 'm2')
        .reduce((n, s) => n + s.count, 0),
    ).toBe(20);
    expect(() => assertRemainingBalance(fullOffset, DAY)).not.toThrow();

    // (5) 相殺完了サマリー label が教材名・複数教材・同一教材の複数周回を区別して明示すること
    const targetsSingle = todayOffsetTargets(base, DAY, { materialId: 'm3', round: 0 });
    expect(evaluatePartialOffsets(targetsSingle, 150, { [JSON.stringify(['m2', 0])]: '3' }).summaryLabel).toBe(
      '憲法問題集 3問',
    );
    const twoRoundTargets = [
      ...targetsSingle,
      {
        materialId: 'm2',
        round: 1,
        examId: 'exam1',
        name: '憲法問題集',
        unit: '問',
        minutesPerUnit: 3,
        plannedToday: 5,
        recordedToday: 0,
        remainingToday: 5,
      },
      {
        materialId: 'm4',
        round: 0,
        examId: 'exam1',
        name: '商法判例',
        unit: 'ページ',
        minutesPerUnit: 4,
        plannedToday: 5,
        recordedToday: 0,
        remainingToday: 5,
      },
    ];
    expect(
      evaluatePartialOffsets(twoRoundTargets, 300, {
        [JSON.stringify(['m2', 0])]: '2',
        [JSON.stringify(['m2', 1])]: '1',
        [JSON.stringify(['m4', 0])]: '2',
      }).summaryLabel,
    ).toBe('憲法問題集（1周目） 2問・憲法問題集（2周目） 1問・商法判例 2ページ');
  });

  it('記録済みの予定超過分から後付け相殺でき、消費済み相殺枠の二重使用防止と元戻しを保つ', () => {
    const ctx = { timestamp: `${DAY}T09:00:00+09:00`, date: DAY, minute: 540, idPrefix: 'surplus' };
    const base = unplannedOffsetFixture();
    // m3 にも当日予定 2問（10分）を置く：m3 に 5問記録 -> +3問(15分)超過
    base.plan!.sessions.push({
      id: 's-m3-today',
      date: DAY,
      start: 600,
      end: 610,
      examId: 'exam1',
      materialId: 'm3',
      round: 0,
      count: 2,
      fixed: false,
      kind: 'study',
    });
    const nextM3 = base.plan!.sessions.find((s) => s.id === 's-m3-next')!;
    nextM3.count = 8;
    nextM3.end = 640;
    base.plan!.progressBaseline = createProgressBaseline(base.plan!, [], DAY, 0);
    base.plan!.adjustmentBasis = { date: DAY, records: {}, sessions: structuredClone(base.plan!.sessions) };

    const recorded = recordAndAdjust(
      base,
      {
        id: 'rec-m3-over',
        date: DAY,
        materialId: 'm3',
        round: 0,
        count: 5,
        cancelled: false,
        createdAt: ctx.timestamp,
        updatedAt: ctx.timestamp,
      },
      ctx,
    );

    const surplusBefore = todayRecordedSurplus(recorded, DAY);
    expect(surplusBefore.totalTenths).toBe(150);
    expect(surplusBefore.usedTenths).toBe(0);
    expect(surplusBefore.remainingTenths).toBe(150);
    expect(surplusBefore.sources).toHaveLength(1);
    expect(surplusBefore.sources[0]).toMatchObject({ materialId: 'm3', extraCount: 3, minutesTenths: 150 });

    // 1回目の後付け相殺：m2（3分/問）を 3問(9分) 相殺
    const afterFirst = applyRecordedOffsets(
      recorded,
      DAY,
      [{ materialId: 'm2', round: 0, count: 3 }],
      { ...ctx, idPrefix: 'surplus-1' },
    );
    expect(afterFirst.plan!.sessions.find((s) => s.date === DAY && s.materialId === 'm2')).toMatchObject({
      count: 7,
      start: 540,
      end: 561,
    });
    expect(todayRecordedSurplus(afterFirst, DAY)).toMatchObject({
      totalTenths: 150,
      usedTenths: 90,
      remainingTenths: 60,
    });
    expect(() => assertRemainingBalance(afterFirst, DAY)).not.toThrow();

    // 残り6分を超える 3問(9分) の2回目相殺は拒否される（二重相殺防止）
    expect(() =>
      applyRecordedOffsets(
        afterFirst,
        DAY,
        [{ materialId: 'm2', round: 0, count: 3 }],
        { ...ctx, idPrefix: 'surplus-over' },
      ),
    ).toThrow('超えています');

    // 残り6分ちょうど（2問=6分）の2回目相殺は通り、相殺枠が 0 になる
    const afterSecond = applyRecordedOffsets(
      afterFirst,
      DAY,
      [{ materialId: 'm2', round: 0, count: 2 }],
      { ...ctx, idPrefix: 'surplus-2' },
    );
    expect(afterSecond.plan!.sessions.find((s) => s.date === DAY && s.materialId === 'm2')).toMatchObject({
      count: 5,
      start: 540,
      end: 555,
    });
    expect(
      afterSecond.plan!.sessions
        .filter((s) => s.date >= DAY_NEXT && s.materialId === 'm2')
        .reduce((n, s) => n + s.count, 0),
    ).toBe(15);
    expect(todayRecordedSurplus(afterSecond, DAY).remainingTenths).toBe(0);
    expect(() => assertRemainingBalance(afterSecond, DAY)).not.toThrow();
    expect(
      remainingWork(afterSecond, DAY, 0).every(
        (row) => !row.needsReview && row.unavailable.length === 0,
      ),
    ).toBe(true);

    // 前の計画へ戻すと、2回目の消費済み相殺枠も元に戻る
    const undone = undoPlan(afterSecond, DAY);
    expect(todayRecordedSurplus(undone, DAY)).toMatchObject({
      totalTenths: 150,
      usedTenths: 90,
      remainingTenths: 60,
    });
  });

  it('記録と同時の相殺で使った分を差し引いた残り枠だけ後付け相殺に使える', () => {
    const ctx = { timestamp: `${DAY}T09:00:00+09:00`, date: DAY, minute: 540, idPrefix: 'mix' };
    const base = unplannedOffsetFixture();

    // 予定外 m3 を 3問(15分)記録しつつ m2 を 3問(9分)同時相殺 -> 残り枠 6分
    const recorded = recordUnplannedWithOffsets(
      base,
      {
        id: 'rec-mix',
        date: DAY,
        materialId: 'm3',
        round: 0,
        count: 3,
        cancelled: false,
        createdAt: ctx.timestamp,
        updatedAt: ctx.timestamp,
      },
      [{ materialId: 'm2', round: 0, count: 3 }],
      ctx,
    );
    expect(todayRecordedSurplus(recorded, DAY)).toMatchObject({
      totalTenths: 150,
      usedTenths: 90,
      remainingTenths: 60,
    });

    // 残り6分で m2 をさらに 2問(6分)後付け相殺できる
    const afterFollowUp = applyRecordedOffsets(
      recorded,
      DAY,
      [{ materialId: 'm2', round: 0, count: 2 }],
      { ...ctx, idPrefix: 'mix-2' },
    );
    expect(afterFollowUp.plan!.sessions.find((s) => s.date === DAY && s.materialId === 'm2')).toMatchObject({
      count: 5,
      start: 540,
      end: 555,
    });
    expect(todayRecordedSurplus(afterFollowUp, DAY).remainingTenths).toBe(0);
    expect(() => assertRemainingBalance(afterFollowUp, DAY)).not.toThrow();
  });
});
