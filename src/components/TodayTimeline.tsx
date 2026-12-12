import { useEffect, useMemo, useRef } from 'react';
import { AppState, DateKey, Session, clock, contrastTextOn } from '../domain/model';
import {
  ScheduleItemKind,
  TodayScheduleItem,
  layoutTimelineItems,
  splitAllDayItems,
  timelineHourRange,
  todayScheduleItems,
} from '../domain/nowSchedule';
import { TimelineAllDay } from './TimelineAllDay';
import { todayStudyRows } from '../domain/todayProgress';

const HOUR_HEIGHT = 48;
const PX_PER_MIN = HOUR_HEIGHT / 60;
const MIN_BLOCK_HEIGHT = 26;
const MIN_VISUAL_MINUTES = Math.ceil((MIN_BLOCK_HEIGHT + 2) / PX_PER_MIN);
const TOP_PAD = 10;
const BOTTOM_PAD = 14;

const kindColors: Record<Exclude<ScheduleItemKind, 'study' | 'review'>, string> = {
  class: '#b39ddb',
  busy: '#616161',
  exception: '#616161',
  meal: '#a79b8e',
  commute: '#78909c',
};

function itemColor(item: TodayScheduleItem): string {
  if (item.kind === 'study' || item.kind === 'review') {
    return item.examColor ?? '#0b8043';
  }
  return kindColors[item.kind];
}

export function TodayTimeline({
  state,
  date,
  minute,
  maxHeight,
  onRecord,
}: {
  state: AppState;
  date: DateKey;
  minute: number;
  maxHeight?: number;
  onRecord?: (session: Session) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const didInitialScroll = useRef(false);
  const clampedMinute = Math.min(1440, Math.max(0, Math.floor(minute)));
  const { allDay, timed: items } = useMemo(
    () => splitAllDayItems(todayScheduleItems(state, date)),
    [state, date],
  );
  const laidOut = useMemo(() => layoutTimelineItems(items, MIN_VISUAL_MINUTES), [items]);
  const { startHour, endHour } = useMemo(
    () => timelineHourRange(items, clampedMinute),
    [items, clampedMinute],
  );

  const completedStudy = useMemo(() => {
    const done = new Set<string>();
    for (const row of todayStudyRows(state, date, false)) {
      if (row.progress.complete) {
        done.add(JSON.stringify([row.materialId, row.round]));
      }
    }
    return done;
  }, [state, date]);

  const hours = useMemo(
    () => Array.from({ length: endHour - startHour + 1 }, (_, index) => startHour + index),
    [startHour, endHour],
  );
  const totalHeight = TOP_PAD + (endHour - startHour) * HOUR_HEIGHT + BOTTOM_PAD;
  const nowTop = TOP_PAD + (clampedMinute - startHour * 60) * PX_PER_MIN;

  useEffect(() => {
    if (!maxHeight || didInitialScroll.current || !containerRef.current) return;
    containerRef.current.scrollTop = Math.max(0, nowTop - maxHeight * 0.35);
    didInitialScroll.current = true;
  }, [maxHeight, nowTop]);

  return (
    <>
      <TimelineAllDay items={allDay} />
      <div
        ref={containerRef}
        tabIndex={maxHeight ? 0 : undefined}
        role={maxHeight ? 'region' : undefined}
        aria-label={maxHeight ? '今日のタイムライン' : undefined}
        className={
          maxHeight
            ? 'today-timeline overflow-y-auto overscroll-contain focus-visible:outline-2 focus-visible:outline-accent'
            : 'today-timeline'
        }
        style={maxHeight ? { maxHeight } : undefined}
      >
        <div className="relative w-full select-none" style={{ height: totalHeight }}>
          <div
            className="pointer-events-none absolute top-0 bottom-0 left-[52px] w-px bg-line"
            aria-hidden="true"
          />
          {hours.map((hour) => {
            const top = TOP_PAD + (hour - startHour) * HOUR_HEIGHT;
            return (
              <div key={hour} aria-hidden="true">
                <span
                  className="pointer-events-none absolute left-0 w-[44px] -translate-y-1/2 text-right text-[11px] font-medium text-muted tabular-nums"
                  style={{ top }}
                >
                  {clock(hour * 60)}
                </span>
                <div
                  className="pointer-events-none absolute right-0 left-[47px] border-t border-line"
                  style={{ top }}
                />
              </div>
            );
          })}

          <div className="absolute inset-y-0 right-1 left-[56px]">
            {laidOut.map(({ item, column, columns }) => {
              const bg = itemColor(item);
              const fg = contrastTextOn(bg);
              const isComplete =
                item.kind === 'study' && item.session
                  ? completedStudy.has(
                      JSON.stringify([item.session.materialId, item.session.round]),
                    )
                  : false;
              const top = TOP_PAD + (item.start - startHour * 60) * PX_PER_MIN;
              const height = Math.max(MIN_BLOCK_HEIGHT, (item.end - item.start) * PX_PER_MIN - 2);
              const compact = height < 36;
              const tall = height >= 56;
              const timeRange = `${clock(item.start)}–${clock(item.end)}`;
              const displayTitle = isComplete ? `✓ ${item.title}` : item.title;
              const style = {
                top,
                height,
                left: `${(column / columns) * 100}%`,
                width: `calc(${100 / columns}% - 3px)`,
                backgroundColor: bg,
                color: fg,
              };

              const inner = compact ? (
                <div className="flex h-full min-w-0 items-center justify-between gap-1.5 overflow-hidden px-2">
                  <span
                    className={`min-w-0 truncate text-[12px] leading-none font-semibold${isComplete ? ' line-through' : ''}`}
                  >
                    {displayTitle}
                  </span>
                  <span className="shrink-0 text-[11px] leading-none tabular-nums">
                    {item.subtitle ?? timeRange}
                  </span>
                </div>
              ) : tall ? (
                <div className="flex h-full min-w-0 flex-col justify-start overflow-hidden px-2.5 py-1 leading-tight">
                  <span
                    className={`truncate text-[12px] font-semibold${isComplete ? ' line-through' : ''}`}
                  >
                    {displayTitle}
                  </span>
                  <span className="truncate text-[11px] tabular-nums">{timeRange}</span>
                  {item.subtitle && <span className="truncate text-[11px]">{item.subtitle}</span>}
                </div>
              ) : (
                <div className="flex h-full min-w-0 flex-col justify-start overflow-hidden px-2.5 py-1 leading-tight">
                  <span
                    className={`truncate text-[12px] font-semibold${isComplete ? ' line-through' : ''}`}
                  >
                    {displayTitle}
                  </span>
                  <span className="truncate text-[11px] tabular-nums">
                    {timeRange}
                    {item.subtitle ? ` ${item.subtitle}` : ''}
                  </span>
                </div>
              );

              if (item.session && onRecord) {
                const session = item.session;
                return (
                  <button
                    key={item.id}
                    type="button"
                    style={style}
                    aria-label={`${displayTitle} ${timeRange}${item.subtitle ? ` ${item.subtitle}` : ''} を記録`}
                    className="today-timeline-item absolute block min-h-0 cursor-pointer overflow-hidden rounded-[8px] border-0 p-0 text-left transition-[filter] hover:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent dark:hover:brightness-110 game:rounded-none game:border-2 game:border-ink"
                    onClick={() => onRecord(session)}
                  >
                    {inner}
                  </button>
                );
              }

              return (
                <div
                  key={item.id}
                  style={style}
                  className="today-timeline-item absolute block overflow-hidden rounded-[8px] p-0 text-left game:rounded-none game:border-2 game:border-ink"
                >
                  {inner}
                </div>
              );
            })}
          </div>

          <div
            className="today-now-line pointer-events-none absolute right-0 left-[47px] z-20 flex h-2.5 -translate-y-1/2 items-center"
            style={{ top: nowTop }}
            role="img"
            aria-label={`現在時刻 ${clock(Math.min(1439, clampedMinute))}`}
          >
            <span className="size-2.5 shrink-0 rounded-full bg-now-line" />
            <span className="h-[2px] flex-1 bg-now-line" />
          </div>
        </div>
      </div>
    </>
  );
}
