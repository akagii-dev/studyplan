import type { TodayScheduleItem } from '../domain/nowSchedule';

/** All-day items above a day timeline, so a whole-day plan never fills the hour grid. */
export function TimelineAllDay({ items }: { items: readonly TodayScheduleItem[] }) {
  if (!items.length) return null;
  return (
    <ul aria-label="終日の予定" className="m-0 mb-2 grid list-none gap-1 p-0 ps-[56px]">
      {items.map((item) => (
        <li
          key={item.id}
          className="flex min-w-0 items-baseline gap-2 rounded-[8px] border border-line bg-soft px-2.5 py-1.5 text-[12px] text-ink game:rounded-none game:border-2 game:border-ink"
        >
          <span className="shrink-0 text-[11px] font-medium text-muted">終日</span>
          <span className="min-w-0 truncate font-semibold">{item.title}</span>
        </li>
      ))}
    </ul>
  );
}
