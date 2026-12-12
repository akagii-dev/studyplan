import { materialUnit } from './calendarQuantity';
import { commuteErrors, commuteEvents } from './commute';
import { mealEvents } from './mealEvents';
import { AppState, DateKey, Session, clock } from './model';
import { blockingEvents } from './planAudit';
import { displayPlanSessions } from './planDisplay';

export type ScheduleItemKind = 'study' | 'review' | 'class' | 'busy' | 'exception' | 'meal' | 'commute';
export type NowScheduleStatus = 'active' | 'upcoming' | 'finished' | 'empty';
export type ScheduleItemTiming = 'past' | 'now' | 'next' | 'later';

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
}

export interface NowScheduleSnapshot {
  date: DateKey;
  minute: number;
  clockText: string;
  status: NowScheduleStatus;
  items: TodayScheduleItem[];
  active: TodayScheduleItem[];
  next: TodayScheduleItem | null;
  remainingMinutes: number;
  untilNextMinutes: number | null;
  lastEndMinute: number | null;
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
        subtitle: `${session.round + 1}周目 · ${session.count}${materialUnit(material?.unit)}`,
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
        title: `${exam?.name ?? '試験'} · 復習`,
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

/** Build a presentation snapshot of the schedule for `date` at `minute` (minutes since midnight). */
export function nowScheduleSnapshot(state: AppState, date: DateKey, minute: number): NowScheduleSnapshot {
  const items = todayScheduleItems(state, date);
  const active = items.filter((item) => item.start <= minute && minute < item.end);
  const activeIds = new Set(active.map((item) => item.id));
  const next = items.find((item) => item.start > minute && !activeIds.has(item.id)) ?? null;
  const status: NowScheduleStatus =
    active.length > 0 ? 'active' : next ? 'upcoming' : items.length > 0 ? 'finished' : 'empty';
  const primary = active[0] ?? null;
  const remainingMinutes = primary ? Math.max(0, primary.end - minute) : 0;
  const untilNextMinutes = next ? Math.max(0, next.start - minute) : null;
  const lastEndMinute = items.length ? Math.max(...items.map((item) => item.end)) : null;
  const clockText = clock(Math.min(1439, Math.max(0, Math.floor(minute))));

  return {
    date,
    minute,
    clockText,
    status,
    items,
    active,
    next,
    remainingMinutes,
    untilNextMinutes,
    lastEndMinute,
  };
}

/** Determine whether a timeline item is past, currently active, immediately next, or later today. */
export function scheduleItemTiming(
  item: { id: string; start: number; end: number },
  minute: number,
  nextId: string | null,
): ScheduleItemTiming {
  if (item.start <= minute && minute < item.end) return 'now';
  if (item.end <= minute) return 'past';
  if (nextId !== null && item.id === nextId) return 'next';
  return 'later';
}
