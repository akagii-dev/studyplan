import { useMemo } from 'react';
import { CalendarClock, ChevronRight } from 'lucide-react';
import { Props, duration, ShortfallDetails } from '../components/common';
import { StudyNote } from '../components/StudyNote';
import { LoginBonus, RewardProgress } from '../components/Rewards';
import { ScreenTimePanel } from '../components/ScreenTimePanel';
import { TodayRecorder, RecordTarget } from '../components/TodayRecorder';
import { TodayTimeline } from '../components/TodayTimeline';
import { Session, today } from '../domain/model';
import { todayScheduleItems } from '../domain/nowSchedule';
import { currentPlanReconciliation, currentProgressAdjustment } from '../domain/progressAdjustment';
import { usePlanningClock } from '../hooks/usePlanningClock';
import { Page } from './navigation';
import { useGameUi } from './uiStyle';

/** Apricot signal strip for plan adjustment or reconciliation alerts (Dusk open/attention voice). */
const adjustmentNote =
  'daily-adjustment mb-4 rounded-control border border-warning-line bg-warning-bg px-4 py-3.5 text-warning game:rounded-none game:border-0 game:bg-soft game:px-3.5 game:py-2.5 game:text-ink';

export function Dashboard({
  state,
  update,
  navigate,
  onReview,
  recordTarget,
  onRecord,
}: Props & {
  navigate: (page: Page) => void;
  onReview: () => void;
  recordTarget?: RecordTarget | null;
  onRecord?: (session: Session) => void;
}) {
  const game = useGameUi();
  const { date: clockDate, minute } = usePlanningClock();
  const todayItems = useMemo(() => todayScheduleItems(state, clockDate), [state, clockDate]);

  if (!state.plan) {
    return (
      <div className="daily-page game:max-w-[960px]">
        <section className="card">
          <h2>学習計画をつくる</h2>
          <p className="mb-4">試験日・教材・学習できる時間を入れると、毎日の予定を自動で組み立てます。</p>
          <button type="button" className="primary" onClick={() => navigate('setup')}>
            設定を始める <ChevronRight size={17} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </section>
        <StudyNote state={state} update={update} />
      </div>
    );
  }

  const reconciliation = currentPlanReconciliation(state);
  const result = currentProgressAdjustment(state);
  const reviews = state.plan.sessions.filter((session) => session.date === clockDate && session.kind === 'review');

  const ledger = (
    <div className="min-w-0">
      {reconciliation?.status === 'blocked' ? (
        <div className={adjustmentNote} role="status">
          <strong>調整未反映・要確認。現在の計画を保持しています。</strong>
          {reconciliation.detail && <p className="mt-1 mb-2 [color:inherit]">{reconciliation.detail}</p>}
          <button type="button" onClick={() => navigate('future')}>今後の予定を確認</button>
        </div>
      ) : (result?.status === 'review' || result?.status === 'failed') && (
        <div className={adjustmentNote} role="status">
          <p className="mb-2 [color:inherit]">
            {result.status === 'failed' ? '実績は保存されました。予定調整に失敗しました。' : '予定の確認が必要です。'}
          </p>
          {result.status === 'failed' ? (
            <span className="actions mt-0">
              <button type="button" onClick={() => navigate('future')}>今後の予定を確認</button>
              <button type="button" onClick={() => navigate('settings')}>設定を確認</button>
            </span>
          ) : <button type="button" onClick={onReview}>計画案を確認</button>}
          {result.detail && <small className="mt-2 block [color:inherit]">{result.detail}</small>}
        </div>
      )}
      <section className="card dashboard-today @container game:max-w-[960px] game:pt-3">
        <TodayRecorder state={state} update={update} target={recordTarget} />
        {reviews.length > 0 && (
          <div className="daily-reviews mt-3.5 border-t border-line">
            {reviews.map((session) => (
              <div key={session.id} className="flex justify-between gap-3 py-3 text-[14px]">
                <strong className="font-medium text-ink">
                  {state.settings.exams.find((exam) => exam.id === session.examId)?.name ?? '試験'} 復習
                </strong>
                <span className="tabular-nums text-muted">{duration(session.end - session.start)}</span>
              </div>
            ))}
          </div>
        )}
        <div className="dashboard-today-actions mt-4 flex justify-end border-t border-line pt-4 game:border-t-0 game:pt-0">
          <button type="button" onClick={() => navigate('today')}>
            {!game && <CalendarClock size={15} strokeWidth={1.75} aria-hidden="true" />}
            今日のスケジュール
          </button>
        </div>
      </section>
      {game && todayItems.length > 0 && (
        <section className="card compact dashboard-timeline game:max-w-[960px]">
          <TodayTimeline state={state} date={clockDate} minute={minute} maxHeight={340} onRecord={onRecord} />
        </section>
      )}
      {game && <>
        <LoginBonus state={state} date={today()} />
        <RewardProgress state={state} date={today()} />
        <ScreenTimePanel state={state} update={update} date={today()} />
      </>}
      <ShortfallDetails state={state} onReview={onReview} />
      <StudyNote state={state} update={update} />
    </div>
  );

  if (game || todayItems.length === 0) {
    return <div className="daily-page game:max-w-[960px]">{ledger}</div>;
  }

  return (
    <div className="daily-page grid items-start gap-6 min-[920px]:grid-cols-[minmax(0,1.3fr)_minmax(310px,0.9fr)]">
      {ledger}
      <section className="card compact dashboard-timeline mb-0 min-[920px]:sticky min-[920px]:top-[84px]">
        <TodayTimeline state={state} date={clockDate} minute={minute} maxHeight={440} onRecord={onRecord} />
      </section>
    </div>
  );
}
