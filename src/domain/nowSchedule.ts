import { materialUnit } from './calendarQuantity';
import { commuteErrors, commuteEvents } from './commute';
import { mealEvents } from './mealEvents';
import { AppState, DateKey, Exception, Session } from './model';
import { blockingEvents } from './planAudit';
import { displayPlanSessions } from './planDisplay';

export type ScheduleItemKind = 'study' | 'review' | 'class' | 'busy' | 'exception' | 'meal' | 'commute';

export interface TodayScheduleItem {
  id: string;
  kind: ScheduleItemKind;
  start: number;
  end: number;
  title: string;
  subtitle?: string;
  examName?: string;
  examColor?: string;
  session?: Session;
  exception?: Exception;
}

export interface LaidOutScheduleItem {
  item: TodayScheduleItem;
  column: number;
  columns: number;
}

const kindOrder: Record<ScheduleItemKind, number> = {
  study: 0,
  review: 1,
  class: 2,
  busy: 3,
  exception: 4,
  meal: 5,
  commute: 6,
};

/** Collect all scheduled study/review sessions and blocking/daily events on `date`, sorted chronologically. */
export function todayScheduleItems(state: AppState, date: DateKey): TodayScheduleItem[] {
  const exams = new Map(state.settings.exams.map((exam) => [exam.id, exam]));
  const materials = new Map(state.settings.materials.map((material) => [material.id, material]));
  const exceptions = new Map(state.settings.exceptions.map((exception) => [exception.id, exception]));
  const items: TodayScheduleItem[] = [];

  for (const session of displayPlanSessions(state, date)) {
    if (session.date !== date || (session.kind !== 'review' && session.count <= 0)) continue;
    const exam = exams.get(session.examId);
    if (session.kind === 'study') {
      const material = materials.get(session.materialId);
      items.push({
        id: session.id,
        kind: 'study',
        start: session.start,
        end: session.end,
        title: material?.name ?? session.materialId,
        subtitle: `${session.round + 1}周目 ${session.count}${materialUnit(material?.unit)}`,
        examName: exam?.name,
        examColor: exam?.color,
        session,
      });
    } else {
      items.push({
        id: session.id,
        kind: 'review',
        start: session.start,
        end: session.end,
        title: `${exam?.name ?? '試験'} 復習`,
        subtitle: '復習',
        examName: exam?.name,
        examColor: exam?.color,
        session,
      });
    }
  }

  for (const event of blockingEvents(state.settings, date)) {
    const kind: Extract<ScheduleItemKind, 'class' | 'busy' | 'exception'> =
      event.kind === 'class' ? 'class' : event.kind === 'busy' ? 'busy' : 'exception';
    const title =
      kind === 'class'
        ? event.name.trim() || '大学の授業'
        : kind === 'busy'
          ? event.name.trim() || '定期予定'
          : event.name.trim() || '予定';
    const subtitle = kind === 'class' ? '授業' : kind === 'busy' ? '定期予定' : '予定';
    items.push({
      id: event.id,
      kind,
      start: event.start,
      end: event.end,
      title,
      subtitle,
      ...(kind === 'exception' ? { exception: exceptions.get(event.id) } : {}),
    });
  }

  for (const meal of mealEvents(state.settings)) {
    items.push({
      id: meal.id,
      kind: 'meal',
      start: meal.start,
      end: meal.end,
      title: meal.name,
      subtitle: '食事',
    });
  }

  if (commuteErrors(state.settings.commute).length === 0) {
    for (const trip of commuteEvents(state.settings, date)) {
      items.push({
        id: trip.id,
        kind: 'commute',
        start: trip.start,
        end: trip.end,
        title: trip.name,
        subtitle: '通学',
      });
    }
  }

  return items
    .filter((item) => item.start < item.end)
    .sort((a, b) => a.start - b.start || a.end - b.end || kindOrder[a.kind] - kindOrder[b.kind]);
}

/** Compute the integer hour range [startHour, endHour] covering all items and the current minute. */
/** A whole-day item (e.g. a day kept free of study) is shown as an all-day band, not a 24-hour block. */
export function splitAllDayItems<T extends Pick<TodayScheduleItem, 'start' | 'end'>>(items: readonly T[]) {
  const allDay = items.filter((item) => item.start <= 0 && item.end >= 1440);
  return { allDay, timed: items.filter((item) => !allDay.includes(item)) };
}

export function timelineHourRange(
  items: readonly Pick<TodayScheduleItem, 'start' | 'end'>[],
  minute: number,
): { startHour: number; endHour: number } {
  const clampedMinute = Math.min(1440, Math.max(0, Math.floor(minute)));
  if (items.length === 0) {
    const baseHour = Math.min(23, Math.floor(clampedMinute / 60));
    const startHour = Math.max(0, baseHour - 2);
    const endHour = Math.min(24, Math.max(startHour + 4, baseHour + 3));
    return { startHour, endHour };
  }
  const minStart = Math.min(...items.map((item) => item.start), clampedMinute);
  const maxEnd = Math.max(...items.map((item) => item.end), clampedMinute);
  const startHour = Math.max(0, Math.floor(minStart / 60));
  const endHour = Math.min(24, Math.max(startHour + 1, Math.ceil(maxEnd / 60)));
  return { startHour, endHour };
}

/**
 * Assign side-by-side columns to overlapping timeline items within connected clusters.
 * When `minVisualMinutes > 0`, short consecutive blocks that would overlap visually at their
 * minimum rendered pixel height are also split into side-by-side columns so labels never clip.
 */
export function layoutTimelineItems(
  items: readonly TodayScheduleItem[],
  minVisualMinutes = 0,
): LaidOutScheduleItem[] {
  const sorted = [...items]
    .filter((item) => item.start < item.end)
    .sort((a, b) => a.start - b.start || a.end - b.end || kindOrder[a.kind] - kindOrder[b.kind]);
  const result: LaidOutScheduleItem[] = [];

  let cluster: { item: TodayScheduleItem; column: number }[] = [];
  let columnEnds: number[] = [];
  let clusterMaxEnd = -1;

  const flush = () => {
    if (!cluster.length) return;
    const columns = Math.max(1, columnEnds.length);
    for (const entry of cluster) {
      result.push({ item: entry.item, column: entry.column, columns });
    }
    cluster = [];
    columnEnds = [];
    clusterMaxEnd = -1;
  };

  for (const item of sorted) {
    const visualEnd = Math.max(item.end, item.start + minVisualMinutes);
    if (cluster.length > 0 && item.start >= clusterMaxEnd) {
      flush();
    }
    let column = columnEnds.findIndex((end) => end <= item.start);
    if (column === -1) {
      column = columnEnds.length;
      columnEnds.push(visualEnd);
    } else {
      columnEnds[column] = visualEnd;
    }
    cluster.push({ item, column });
    clusterMaxEnd = Math.max(clusterMaxEnd, visualEnd);
  }
  flush();
  return result;
}
