import { useMemo } from 'react';
import { CalendarClock, ChevronRight } from 'lucide-react';
import { Props, duration, ShortfallDetails } from '../components/common';
import { NowScheduleBanner } from '../components/NowScheduleBanner';
import { StudyNote } from '../components/StudyNote';
import { LoginBonus, RewardProgress } from '../components/Rewards';
import { ScreenTimePanel } from '../components/ScreenTimePanel';
import { TodayRecorder, RecordTarget } from '../components/TodayRecorder';
import { today } from '../domain/model';
import { nowScheduleSnapshot } from '../domain/nowSchedule';
import { currentPlanReconciliation, currentProgressAdjustment } from '../domain/progressAdjustment';
import { usePlanningClock } from '../hooks/usePlanningClock';
import { Page } from './navigation';
import { useGameUi } from './uiStyle';
/** Status of the adjustment after a record. */
const adjustmentNote =
  'daily-adjustment mb-4 rounded-card border border-warning-line bg-warning-bg px-5 py-4 text-warning game:border-0 game:bg-soft game:px-3.5 game:py-2.5 game:text-ink';

export function Dashboard({
  state,
  update,
  navigate,
  onReview,
  recordTarget,
}: Props & { navigate: (page: Page) => void; onReview: () => void; recordTarget?: RecordTarget | null }) {
  const game = useGameUi();
  const { date: clockDate, minute } = usePlanningClock();
  const nowSchedule = useMemo(
    () => nowScheduleSnapshot(state, clockDate, minute),
    [state, clockDate, minute],
  );
  if (!state.plan)
    return (
      <div className="daily-page game:max-w-[960px]"><section className="card">
        <h2>学習計画をつくる</h2>
        <button className="primary" onClick={() => navigate('setup')}>
          設定を始める <ChevronRight size={17} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </section><StudyNote state={state} update={update} /></div>
    );

  const reconciliation = currentPlanReconciliation(state);
  const result = currentProgressAdjustment(state);
  const reviews = state.plan.sessions.filter((session) => session.date === clockDate && session.kind === 'review');
  return (
    <div className="daily-page game:max-w-[960px]">
      {reconciliation?.status === 'blocked' ? (
        <div className={adjustmentNote} role="status">
          <strong>調整未反映・要確認。現在の計画を保持しています。</strong>
          {reconciliation.detail && <p>{reconciliation.detail}</p>}
          <button onClick={() => navigate('future')}>今後の予定を確認</button>
        </div>
      ) : (result?.status === 'review' || result?.status === 'failed') && (
        <div className={adjustmentNote} role="status">
          {result.status === 'failed' ? '実績は保存されました。予定調整に失敗しました。' : '予定の確認が必要です。'}
          {result.status === 'failed' ? (
            <span className="actions">
              <button onClick={() => navigate('future')}>今後の予定を確認</button>
              <button onClick={() => navigate('settings')}>設定を確認</button>
            </span>
          ) : <button onClick={onReview}>計画案を確認</button>}
          {result.detail && <small className="mt-[5px] block">{result.detail}</small>}
        </div>
      )}
      <section className="card dashboard-today game:max-w-[960px] game:pt-3">
        <NowScheduleBanner snapshot={nowSchedule} placement="top" />
        <TodayRecorder state={state} update={update} target={recordTarget} />
        {reviews.length > 0 && (
          <div className="daily-reviews mt-3.5 border-t border-line">
            {reviews.map((session) => (
              <div key={session.id} className="flex justify-between gap-3 py-3">
                <strong>{state.settings.exams.find((exam) => exam.id === session.examId)?.name ?? '試験'} · 復習</strong>
                <span className="tabular-nums text-muted">{duration(session.end - session.start)}</span>
              </div>
            ))}
          </div>
        )}
        <div className="dashboard-today-actions mt-4 flex justify-end border-t border-line pt-4 game:border-t-0 game:pt-0">
          <button type="button" onClick={() => navigate('today')}>
            {!game && <CalendarClock size={16} strokeWidth={1.75} aria-hidden="true" />}
            今日のスケジュール
          </button>
        </div>
      </section>
      {game && <>
        <LoginBonus state={state} date={today()} />
        <RewardProgress state={state} date={today()} />
        <ScreenTimePanel state={state} update={update} date={today()} />
      </>}
      <ShortfallDetails state={state} onReview={onReview} />
      <StudyNote state={state} update={update} />
    </div>
  );
}
