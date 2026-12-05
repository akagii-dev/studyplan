import { mealEvents } from './mealEvents';
import { Plan, Session, Settings, weekday, addDays } from './model';
import { sessionPolicy, PLAN_CALCULATION_VERSION } from './sessionPolicy';
import { commuteEvents } from './commute';
import { classIsCancelled } from './classCancellations';
import { parallelMaterialLimit } from './terms';

export function sameSettings(a: Settings, b: Settings): boolean {
  const normalize = (s: Settings) =>
    JSON.stringify({
      classTransition: s.classTransition ?? 0,
      exams: s.exams,
      materials: s.materials,
      windows: s.windows,
      exceptions: s.exceptions,
      classCancellations: s.classCancellations ?? [],
      meals: s.meals ?? {},
      commute: s.commute?.enabled ? s.commute : null,
      block: s.block,
      sessionPolicy: sessionPolicy(s),
      rest: s.rest,
      buffer: s.buffer,
      parallelMaterials: parallelMaterialLimit(s) ?? null,
      periods: s.periods,
    });
  return normalize(a) === normalize(b);
}

/** Canonical string of planning-relevant settings (ignores display names, colors, and answers). */
export function planningKey(s: Settings): string {
  return JSON.stringify({
    classTransition: s.classTransition ?? 0,
    exams: s.exams.map(({ name: _name, color: _color, ...exam }) => exam),
    materials: s.materials.map(({ name: _name, ...material }) => material),
    windows: s.windows.map(({ name: _name, ...window }) => window),
    exceptions: s.exceptions.map(({ name: _name, ...exception }) => exception),
    classCancellations: s.classCancellations ?? [],
    meals: s.meals ?? {},
    commute: s.commute?.enabled ? s.commute : null,
    block: s.block,
    sessionPolicy: sessionPolicy(s),
    rest: s.rest,
    buffer: s.buffer,
    parallelMaterials: parallelMaterialLimit(s) ?? null,
    periods: s.periods,
  });
}

/** Compare only values that can change capacity, ordering, duration, or required work. */
export function samePlanningSettings(a: Settings, b: Settings): boolean {
  return planningKey(a) === planningKey(b);
}

/** Copy labels and colors without replacing the calculation inputs stored with a plan. */
export function currentPresentation(target: Settings, current: Settings): Settings {
  const exams = new Map(current.exams.map((exam) => [exam.id, exam]));
  const materials = new Map(current.materials.map((material) => [material.id, material]));
  const windows = new Map(current.windows.map((window) => [window.id, window]));
  const exceptions = new Map(current.exceptions.map((exception) => [exception.id, exception]));
  return {
    ...target,
    scheduleAnswers: current.scheduleAnswers,
    exams: target.exams.map((exam) => ({
      ...exam,
      name: exams.get(exam.id)?.name ?? exam.name,
      color: exams.get(exam.id)?.color ?? exam.color,
    })),
    materials: target.materials.map((material) => ({
      ...material,
      name: materials.get(material.id)?.name ?? material.name,
    })),
    windows: target.windows.map((window) => ({
      ...window,
      name: windows.get(window.id)?.name ?? window.name,
    })),
    exceptions: target.exceptions.map((exception) => ({
      ...exception,
      name: exceptions.get(exception.id)?.name ?? exception.name,
    })),
  };
}
export interface UnavailableEvent {
  id: string;
  name: string;
  kind: string;
  start: number;
  end: number;
}
export function blockingEvents(settings: Settings, date: string): UnavailableEvent[] {
  return [
    ...settings.windows
      .filter(
        (w) =>
          w.kind !== 'study' &&
          w.from <= date &&
          date <= w.to &&
          w.weekdays.includes(weekday(date)) &&
          (w.kind !== 'class' || !classIsCancelled(settings, w.id, date)),
      )
      .map((w) => ({ id: w.id, name: w.name, kind: w.kind, start: w.start, end: w.end })),
    ...settings.exceptions.filter((e) => e.date === date).map((e) => ({ ...e, kind: 'exception' })),
  ];
}
export function overlapsBusy(settings: Settings, session: Session) {
  return unavailableEvents(settings, session.date).filter(
    (e) => session.start < e.end && e.start < session.end,
  );
}
export function unavailableEvents(settings: Settings, date: string) {
  const gap = settings.classTransition ?? 0;
  const events = blockingEvents(settings, date);
  const classes = events.filter((e) => e.kind === 'class').sort((a, b) => a.start - b.start);
  let previousEnd: number | undefined;
  for (const c of classes) {
    if (previousEnd !== undefined && c.start > previousEnd && c.start - previousEnd <= 10)
      events.push({
        id: `${c.id}-class-break`,
        name: '授業間の移動',
        kind: 'classBreak',
        start: previousEnd,
        end: c.start,
      });
    previousEnd = Math.max(previousEnd ?? c.end, c.end);
  }
  events.push(...commuteEvents(settings, date));
  events.push(...mealEvents(settings));
  if (gap > 0)
    for (const offset of [-1, 0, 1]) {
      const day = addDays(date, offset);
      for (const c of blockingEvents(settings, day).filter((e) => e.kind === 'class')) {
        for (const [index, a, b] of [
          [0, c.start - gap, c.start],
          [1, c.end, c.end + gap],
        ]) {
          const start = Math.max(0, a + offset * 1440),
            end = Math.min(1440, b + offset * 1440);
          if (start < end)
            events.push({
              id: `${c.id}-gap-${day}-${index}`,
              name: '授業の移動・準備',
              kind: 'transition',
              start,
              end,
            });
        }
      }
    }
  return events.sort((a, b) => a.start - b.start || a.end - b.end);
}
export function stalePlan(plan: Plan | null, settings: Settings) {
  return (
    !!plan &&
    (plan.calculationVersion !== PLAN_CALCULATION_VERSION ||
      !plan.settingsSnapshot ||
      !samePlanningSettings(plan.settingsSnapshot, settings))
  );
}
export const dateTime = (iso?: string) =>
  iso
    ? new Date(iso).toLocaleString('ja-JP', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })
    : '記録なし（旧バージョンの設定）';
