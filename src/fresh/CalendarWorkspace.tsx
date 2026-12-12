import { Calendar } from '../components/Calendar';
import { Props } from '../components/common';
import { CalendarView, Session } from '../domain/model';

export function CalendarWorkspace({
  state,
  update,
  onRecord,
  onReplan,
  onRestart,
  adjustmentNotice,
  onProposal,
  initialDate,
  onDateChange,
  revealDay,
  onDetailChange,
  initialView,
  onViewChange,
  initialFilter,
  onFilterChange,
}: Props & {
  onRecord: (session: Session) => void;
  onReplan: () => void;
  onFuture?: () => void;
  onRestart?: (from: string) => Promise<void>;
  adjustmentNotice?: boolean;
  onProposal?: () => void;
  initialDate: string;
  onDateChange: (date: string) => void;
  revealDay: boolean;
  onDetailChange: (open: boolean) => void;
  initialView: CalendarView;
  onViewChange: (view: CalendarView) => void;
  initialFilter: string;
  onFilterChange: (filter: string) => void;
}) {
  return (
    <div className="calendar-workspace">
      <div className="mb-5 flex flex-wrap items-baseline justify-between gap-4">
        <h1 tabIndex={-1} className="mb-0">
          今後の予定
        </h1>
      </div>
      <Calendar
        state={state}
        update={update}
        onRecord={onRecord}
        onReplan={onReplan}
        onRestart={onRestart}
        adjustmentNotice={adjustmentNotice}
        onProposal={onProposal}
        initialDate={initialDate}
        onDateChange={onDateChange}
        revealDay={revealDay}
        onDetailChange={onDetailChange}
        initialView={initialView}
        onViewChange={onViewChange}
        initialFilter={initialFilter}
        onFilterChange={onFilterChange}
      />
    </div>
  );
}
