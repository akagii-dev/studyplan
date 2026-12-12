import { describe, expect, it } from 'vitest';
import { addDays, initialState } from '../src/domain/model';
import { nowScheduleSnapshot, scheduleItemTiming, todayScheduleItems } from '../src/domain/nowSchedule';
import { PLAN_CALCULATION_VERSION } from '../src/domain/sessionPolicy';

function sampleScheduleState() {
  const date = '2026-12-12';
  const state = initialState();
  state.settings.exams = [
    {
      id: 'exam-1',
      name: '司法試験',
      start: date,
      target: addDays(date, 30),
      priority: 2,
      color: '#287569',
      reviewDays: 0,
    },
  ];
  state.settings.materials = [
    {
      id: 'mat-1',
      examId: 'exam-1',
      name: '民法短答',
      total: 100,
      order: 1,
      rounds: [{ completed: 0, minutes: 3 }],
    },
  ];
  state.settings.windows = [
    {
      id: 'cls-1',
      name: '憲法講義',
      kind: 'class',
      from: date,
      to: addDays(date, 30),
      weekdays: [0, 1, 2, 3, 4, 5, 6],
      start: 630, // 10:30
      end: 720,   // 12:00
    },
    {
      id: 'busy-1',
      name: 'ゼミ',
      kind: 'busy',
      from: date,
      to: addDays(date, 30),
      weekdays: [0, 1, 2, 3, 4, 5, 6],
      start: 840, // 14:00
      end: 900,   // 15:00
    },
  ];
  state.settings.exceptions = [
    {
      id: 'exc-1',
      name: '面談',
      date,
      start: 960, // 16:00
      end: 990,   // 16:30
    },
  ];
  state.settings.meals = {
    breakfast: { start: 450, duration: 30 }, // 07:30-08:00
    lunch: { start: 720, duration: 45 },     // 12:00-12:45
  };
  state.settings.commute = {
    enabled: true,
    from: date,
    to: addDays(date, 30),
    mode: 'weekdays',
    weekdays: [0, 1, 2, 3, 4, 5, 6],
    outboundMinutes: 30,
    returnMinutes: 30,
    outboundStart: 510, // 08:30-09:00
    returnStart: 1020,  // 17:00-17:30
  };
  state.plan = {
    id: 'plan-1',
    from: date,
    createdAt: `${date}T00:00:00+09:00`,
    calculationVersion: PLAN_CALCULATION_VERSION,
    settingsSnapshot: structuredClone(state.settings),
    capacities: [],
    conflicts: [],
    shortfalls: [],
    sessions: [
      {
        id: 'study-1',
        date,
        start: 540, // 09:00
        end: 600,   // 10:00
        examId: 'exam-1',
        materialId: 'mat-1',
        round: 0,
        count: 15,
        fixed: false,
        kind: 'study',
      },
      {
        id: 'review-1',
        date,
        start: 780, // 13:00
        end: 825,   // 13:45
        examId: 'exam-1',
        materialId: '',
        round: 0,
        count: 0,
        fixed: false,
        kind: 'review',
      },
      {
        id: 'zero-1',
        date,
        start: 600,
        end: 600,
        examId: 'exam-1',
        materialId: 'mat-1',
        round: 0,
        count: 0,
        fixed: false,
        kind: 'study',
      },
    ],
  };
  return { date, state };
}

describe('nowSchedule', () => {
  it('進行中の学習予定・残り時間・経過率・次の予定と当日全項目の時系列を算出する', () => {
    const { date, state } = sampleScheduleState();
    const items = todayScheduleItems(state, date);
    expect(items.map((item) => [item.kind, item.start, item.end])).toEqual([
      ['meal', 450, 480],
      ['commute', 510, 540],
      ['study', 540, 600],
      ['class', 630, 720],
      ['meal', 720, 765],
      ['review', 780, 825],
      ['busy', 840, 900],
      ['exception', 960, 990],
      ['commute', 1020, 1050],
    ]);

    const snapshot = nowScheduleSnapshot(state, date, 555); // 09:15
    expect(snapshot.clockText).toBe('09:15');
    expect(snapshot.status).toBe('active');
    expect(snapshot.active.map((item) => item.id)).toEqual(['study-1']);
    expect(snapshot.remainingMinutes).toBe(45);
    expect(snapshot.next?.id).toBe('cls-1');
    expect(snapshot.untilNextMinutes).toBe(75);
    expect(snapshot.lastEndMinute).toBe(1050);
  });

  it('合間・開始前・終了後・予定なしの各状態とタイムライン項目の進行判定を区別する', () => {
    const { date, state } = sampleScheduleState();

    const gap = nowScheduleSnapshot(state, date, 610); // 10:10 (study 終了〜授業開始の間)
    expect(gap.status).toBe('upcoming');
    expect(gap.active).toEqual([]);
    expect(gap.next?.id).toBe('cls-1');
    expect(gap.untilNextMinutes).toBe(20);
    expect(gap.items.map((item) => scheduleItemTiming(item, 610, gap.next?.id ?? null))).toEqual([
      'past',
      'past',
      'past',
      'next',
      'later',
      'later',
      'later',
      'later',
      'later',
    ]);

    const finished = nowScheduleSnapshot(state, date, 1080); // 18:00
    expect(finished.status).toBe('finished');
    expect(finished.next).toBeNull();
    expect(finished.untilNextMinutes).toBeNull();
    expect(finished.lastEndMinute).toBe(1050);

    const empty = nowScheduleSnapshot(initialState(), date, 540);
    expect(empty.status).toBe('empty');
    expect(empty.items).toEqual([]);
    expect(empty.lastEndMinute).toBeNull();
  });

  it('同時刻に学習予定と授業が重複した際は学習予定を先頭にし、不正な通学設定でも例外を出さない', () => {
    const { date, state } = sampleScheduleState();
    // Make class overlap study-1 (09:00-10:00) and give invalid commute dates.
    state.settings.windows[0].start = 540;
    state.settings.windows[0].end = 600;
    state.settings.commute!.from = '2026-12-20';
    state.settings.commute!.to = '2026-12-10';

    const snapshot = nowScheduleSnapshot(state, date, 570); // 09:30
    expect(snapshot.status).toBe('active');
    expect(snapshot.active.map((item) => item.id)).toEqual(['study-1', 'cls-1']);
    expect(snapshot.items.some((item) => item.kind === 'commute')).toBe(false);
  });
});
