import { useMemo } from 'react';
import { Empty, duration } from '../components/common';
import { materialUnit } from '../domain/calendarQuantity';
import { AppState, Session, weekday } from '../domain/model';
import { todayScheduleItems } from '../domain/nowSchedule';
import { blockingEvents } from '../domain/planAudit';
import { displayPlanSessions } from '../domain/planDisplay';
import { usePlanningClock } from '../hooks/usePlanningClock';
import { DuskTimeline } from './DuskTimeline';

const weekdays = ['日', '月', '火', '水', '木', '金', '土'];

export function TodaySchedulePage({
  state,
  onRecord,
}: {
  state: AppState;
  onRecord: (session: Session) => void;
}) {
  const { date, minute } = usePlanningClock();
  const study = useMemo(
    () => displayPlanSessions(state, date).filter((session) => session.date === date),
    [state, date],
  );
  const items = useMemo(() => todayScheduleItems(state, date), [state, date]);
  const classCount = useMemo(
    () => blockingEvents(state.settings, date).filter((event) => event.kind === 'class').length,
    [state.settings, date],
  );
  const todayRecords = useMemo(
    () => state.records.filter((record) => !record.cancelled && record.date === date),
    [state.records, date],
  );

  return (
    <div className="today-schedule">
      <div className="mb-6 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h1 tabIndex={-1} className="mb-0">
            今日のスケジュール
          </h1>
          <span className="text-[14px] font-medium text-muted tabular-nums">
            {Number(date.slice(5, 7))}月{Number(date.slice(8))}日（{weekdays[weekday(date)]}）
          </span>
        </div>

        <div className="flex flex-wrap gap-x-5 gap-y-1 text-[13px] text-muted tabular-nums">
          <span>
            勉強 <strong className="font-semibold text-ink">{study.reduce((n, x) => n + x.count, 0)}問</strong>
          </span>
          <span>{duration(study.reduce((n, x) => n + x.end - x.start, 0))}</span>
          <span>大学の授業 {classCount}件</span>
        </div>
      </div>

      <div className="grid items-start gap-8 min-[960px]:grid-cols-[minmax(0,1.4fr)_minmax(260px,0.75fr)]">
        <section
          className="liquid-glass rounded-[22px] bg-surface p-5 [box-shadow:var(--dusk-pane-shadow)] max-[520px]:p-3.5"
          aria-label="今日の予定一覧"
        >
          {items.length > 0 ? (
            <DuskTimeline state={state} date={date} minute={minute} onRecord={onRecord} />
          ) : (
            <Empty>今日の勉強・大学の予定はありません。</Empty>
          )}
        </section>

        <section
          className="min-w-0 border-t border-line pt-4 min-[960px]:sticky min-[960px]:top-[80px] min-[960px]:border-t-0 min-[960px]:pt-0"
          aria-label="今日の学習実績"
        >
          <h2 className="mb-3 text-[16px]">今日の学習実績</h2>
          {todayRecords.length > 0 ? (
            <ul className="m-0 list-none divide-y divide-line border-t border-line p-0">
              {todayRecords.map((record) => {
                const material = state.settings.materials.find((m) => m.id === record.materialId);
                return (
                  <li key={record.id} className="flex items-baseline justify-between gap-3 py-2.5 text-[14px]">
                    <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                      <span className="font-medium text-ink">{material?.name ?? record.materialId}</span>
                      <span className="text-[12px] text-muted">{record.round + 1}周目</span>
                    </span>
                    <strong className="shrink-0 font-semibold text-accent tabular-nums">
                      ＋{record.count}
                      {materialUnit(material?.unit)}
                    </strong>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="mb-0 text-[13px] text-muted">まだ報告はありません。</p>
          )}
        </section>
      </div>
    </div>
  );
}
