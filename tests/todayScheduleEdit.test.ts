import { describe, expect, it } from 'vitest';
import { AppState, Plan, initialState } from '../src/domain/model';
import { stalePlan } from '../src/domain/planAudit';
import { capacityForDate } from '../src/domain/planner/capacity';
import { createProgressBaseline } from '../src/domain/progressReflection';
import { remainingWork } from '../src/domain/remainingWork';
import { PLAN_CALCULATION_VERSION } from '../src/domain/sessionPolicy';
import {
  addTodayException,
  deleteTodayException,
  moveTodaySession,
  updateTodayException,
} from '../src/domain/todayScheduleEdit';

const DAY = '2030-10-07';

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
});
