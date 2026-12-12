import { describe, expect, it } from 'vitest';
import { contrastTextOn, examColors, hexLuminance } from '../src/domain/model';
import {
  TodayScheduleItem,
  layoutTimelineItems,
  splitAllDayItems,
  timelineHourRange,
  todayScheduleItems,
} from '../src/domain/nowSchedule';
import { contractDay, progressContractFixture } from './fixtures/progressContract';

function contrastRatio(hexA: string, hexB: string): number {
  const a = hexLuminance(hexA);
  const b = hexLuminance(hexB);
  const hi = Math.max(a, b);
  const lo = Math.min(a, b);
  return (hi + 0.05) / (lo + 0.05);
}

describe('当日のタイムライン集計・レイアウト・試験カラーパレット', () => {
  it('学習・復習・授業・予定・食事・通学を時系列で集約し、不正な通学設定でも落ちない', () => {
    const state = progressContractFixture();
    state.settings.windows.push({
      id: 'class-1',
      kind: 'class',
      name: '刑法特講II',
      from: contractDay,
      to: contractDay,
      weekdays: [4],
      start: 650,
      end: 750,
    });
    state.settings.meals = {
      lunch: { start: 750, duration: 40 },
    };
    state.settings.commute = {
      enabled: true,
      mode: 'classDays',
      weekdays: [],
      from: contractDay,
      to: '2026-09-01', // invalid date range must be ignored safely
      outboundMinutes: 30,
      returnMinutes: 30,
      outboundStart: 480,
      returnStart: 1080,
    };
    state.plan!.sessions.push({
      id: 'review-1',
      date: contractDay,
      examId: 'exam',
      materialId: '',
      round: 0,
      kind: 'review',
      count: 0,
      fixed: false,
      start: 900,
      end: 945,
    });

    const items = todayScheduleItems(state, contractDay);
    expect(items.some((item) => item.kind === 'study')).toBe(true);
    expect(
      items.some(
        (item) => item.kind === 'review' && item.title === `${state.settings.exams[0].name} 復習`,
      ),
    ).toBe(true);
    expect(items.some((item) => item.kind === 'class' && item.title === '刑法特講II')).toBe(true);
    expect(items.some((item) => item.kind === 'meal')).toBe(true);
    expect(items.some((item) => item.kind === 'commute')).toBe(false);
    for (let i = 1; i < items.length; i++) {
      expect(items[i].start).toBeGreaterThanOrEqual(items[i - 1].start);
    }
  });

  it('重なりクラスタごとに横並び列を割り当て、分離した予定は全幅に戻し、表示時間軸を現在時刻と予定から算出する', () => {
    const sample: TodayScheduleItem[] = [
      { id: 'a', kind: 'study', start: 600, end: 660, title: 'A' },
      { id: 'b', kind: 'class', start: 630, end: 690, title: 'B' },
      { id: 'c', kind: 'study', start: 660, end: 720, title: 'C' },
      { id: 'd', kind: 'meal', start: 780, end: 810, title: 'D' },
    ];
    const laidOut = layoutTimelineItems(sample);
    const byId = new Map(laidOut.map((entry) => [entry.item.id, entry]));
    expect(byId.get('a')).toMatchObject({ column: 0, columns: 2 });
    expect(byId.get('b')).toMatchObject({ column: 1, columns: 2 });
    expect(byId.get('c')).toMatchObject({ column: 0, columns: 2 });
    expect(byId.get('d')).toMatchObject({ column: 0, columns: 1 });

    expect(timelineHourRange(sample, 570)).toEqual({ startHour: 9, endHour: 14 });
    expect(timelineHourRange(sample, 1020)).toEqual({ startHour: 10, endHour: 17 });
    expect(timelineHourRange([], 750)).toEqual({ startHour: 10, endHour: 15 });

    // Short consecutive 15-min blocks split into columns when minVisualMinutes prevents vertical clipping
    const shortBlocks: TodayScheduleItem[] = [
      { id: 's1', kind: 'study', start: 420, end: 435, title: 'S1' },
      { id: 's2', kind: 'study', start: 435, end: 450, title: 'S2' },
      { id: 's3', kind: 'study', start: 450, end: 465, title: 'S3' },
    ];
    const visual = layoutTimelineItems(shortBlocks, 35);
    expect(visual.map((entry) => [entry.item.id, entry.column, entry.columns])).toEqual([
      ['s1', 0, 3],
      ['s2', 1, 3],
      ['s3', 2, 3],
    ]);
  });

  it('終日の予定（勉強しない日）は時間軸の塊にせず終日帯へ分け、時間軸と列の割り当てから外す', () => {
    const state = progressContractFixture();
    state.settings.exceptions.push({ id: 'off', name: '', date: contractDay, start: 0, end: 1440 });
    const items = todayScheduleItems(state, contractDay);
    const { allDay, timed } = splitAllDayItems(items);
    expect(allDay.map((item) => [item.kind, item.title])).toEqual([['exception', '予定']]);
    expect(timed.length).toBe(items.length - 1);
    expect(timelineHourRange(timed, 600).startHour).toBeGreaterThan(0);
    expect(layoutTimelineItems(timed).every((entry) => entry.item.id !== 'off')).toBe(true);
  });

  it('Googleカレンダー24色パレットのすべてでcontrastTextOnが4.5:1以上のコントラストを保つ', () => {
    expect(examColors).toHaveLength(24);
    expect(new Set(examColors.map((c) => c.value)).size).toBe(24);
    for (const color of examColors) {
      const text = contrastTextOn(color.value);
      expect(contrastRatio(color.value, text)).toBeGreaterThanOrEqual(4.5);
    }
  });
});
