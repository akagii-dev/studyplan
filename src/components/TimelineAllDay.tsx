import type { TodayScheduleItem } from '../domain/nowSchedule';

/** All-day items above a day timeline, so a whole-day plan never fills the hour grid. */
export function TimelineAllDay({
  items,
  selectedId,
  onSelectItem,
}: {
  items: readonly TodayScheduleItem[];
  selectedId?: string | null;
  onSelectItem?: (item: TodayScheduleItem) => void;
}) {
  if (!items.length) return null;
  return (
    <ul aria-label="終日の予定" className="m-0 mb-2 grid list-none gap-1 p-0 ps-[56px]">
      {items.map((item) => {
        const selectable = !!onSelectItem && item.kind === 'exception';
        const isSelected = selectable && selectedId === item.id;
        return (
          <li key={item.id}>
            {selectable ? (
              <button
                type="button"
                onClick={() => onSelectItem(item)}
                className={`flex min-h-9 w-full min-w-0 items-baseline gap-2 rounded-[8px] border px-2.5 py-1.5 text-left text-[12px] text-ink transition-colors hover:enabled:bg-soft/90 focus-visible:outline-2 focus-visible:outline-accent ${
                  isSelected ? 'border-accent bg-accent-soft' : 'border-line bg-soft'
                }`}
              >
                <span className="shrink-0 text-[11px] font-medium text-muted">終日</span>
                <span className="min-w-0 truncate font-semibold">{item.title}</span>
              </button>
            ) : (
              <div className="flex min-w-0 items-baseline gap-2 rounded-[8px] border border-line bg-soft px-2.5 py-1.5 text-[12px] text-ink">
                <span className="shrink-0 text-[11px] font-medium text-muted">終日</span>
                <span className="min-w-0 truncate font-semibold">{item.title}</span>
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
