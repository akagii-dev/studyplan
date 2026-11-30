import { ArrowRight, Plus } from 'lucide-react';
import { ReactNode } from 'react';
import { clock, minutes, today, uid } from '../../domain/model';
import { scheduleCount } from '../../domain/setupIssues';
import { Field, weekdays } from '../common';
import { SkipImpact } from '../SetupImpact';
import { newWindow } from './model';
import { DateRangeFields, TimeRangeFields, TimetableEditor, WeekdayPicker, toggleClassWindow, updatePeriodStart, validPeriodStart } from '../setup/fields';
import { QuestionView, StepContext } from './model';
import { answerSummary, choices, wizardOptions } from '../ui';

export function AvailabilitySteps(ctx: StepContext): QuestionView | undefined {
  const {
    w,
    state,
    update,
    win,
    patch,
    go,
    choice,
    saveAndGo,
    answerAndGo,
    editTimes,
    setEditTimes,
  } = ctx;
  let title: string,
    content: ReactNode,
    valid = true;
  switch (w.step) {
    case 'window.period':
    case 'busy.period':
      title =
        w.step === 'window.period'
          ? 'この時間の設定を、いつまで使いますか？'
          : 'この定期予定の期間は？';
      content = (
        <DateRangeFields
          from={w.window.from}
          to={w.window.to}
          onFrom={(from) => win({ from })}
          onTo={(to) => win({ to })}
          minEnd
        />
      );
      valid = !!w.window.from && w.window.from <= w.window.to;
      break;
    case 'window.days':
    case 'busy.days':
      title = w.step === 'window.days' ? 'どの曜日に勉強できますか？' : '何曜日の予定ですか？';
      content = (
        <WeekdayPicker
          days={w.window.weekdays}
          onChange={(days) => win({ weekdays: days })}
          choice={choice}
          className={`${choices} weekday-choices grid! grid-cols-[repeat(7,1fr)] [&_.wizard-choice]:px-0 [&_.wizard-choice]:py-[15px] [&_.wizard-choice>span]:pr-0 [&_.wizard-choice>svg]:hidden`}
        />
      );
      valid = w.window.weekdays.length > 0;
      break;
    case 'window.time':
    case 'busy.time':
      title =
        w.step === 'window.time'
          ? '何時から何時まで勉強できますか？'
          : '予定は何時から何時までですか？';
      content = (
        <TimeRangeFields
          start={w.window.start}
          end={w.window.end}
          onStart={(start) => win({ start })}
          onEnd={(end) => win({ end })}
          startLabel={w.step === 'window.time' ? '勉強できる開始時刻' : '予定の開始時刻'}
          endLabel={w.step === 'window.time' ? '勉強できる終了時刻' : '予定の終了時刻'}
          startHint={
            w.step === 'window.time'
              ? 'これより前には学習を入れません。'
              : 'ここから学習不可です。'
          }
          endHint={
            w.step === 'window.time'
              ? 'これより後には学習を入れません。'
              : 'ここまで学習不可です。'
          }
        />
      );
      valid = w.window.start >= 0 && w.window.end > w.window.start && w.window.end <= 1440;
      break;
    case 'window.done':
    case 'busy.done':
      title = w.editScope ? 'この時間帯で保存しますか？' : 'ほかの時間帯も追加しますか？';
      content = (
        <>
          <div className={answerSummary}>
            <h3>{w.window.name}</h3>
            <p>
              {w.window.weekdays.map((d) => weekdays[d]).join('・')}　{clock(w.window.start)}〜
              {clock(w.window.end)}
            </p>
            <p>
              {w.window.from}〜{w.window.to}
            </p>
          </div>
          <div className={wizardOptions}>
            <button
              data-submit
              className="primary"
              onClick={() =>
                saveAndGo('window', w.step === 'window.done' ? 'class.ask' : 'exception.ask')
              }
            >
              {w.editScope ? '保存して修正を終了' : '保存して次へ'}
              <ArrowRight size={17} />
            </button>
            {!w.editScope && (
              <button
                onClick={() =>
                  saveAndGo('window', w.step === 'window.done' ? 'window.period' : 'busy.name', {
                    window: newWindow(w.window.kind),
                  })
                }
              >
                <Plus size={17} />
                もう一つ追加する
              </button>
            )}
          </div>
        </>
      );
      break;
    case 'class.ask':
      title = '大学の授業を登録しますか？';
      content = (
        <div className={wizardOptions}>
          <button data-submit className="primary" onClick={() => go('class.period')}>
            時間割を登録する
          </button>
          <button
            onClick={() =>
              answerAndGo(
                'class',
                scheduleCount(state.settings, 'class') ? 'registered' : 'none',
                'busy.ask',
              )
            }
          >
            {scheduleCount(state.settings, 'class') ? '登録済みの授業で進める' : '授業はない'}
          </button>
          <SkipImpact kind="class" />
          <button onClick={() => answerAndGo('class', 'deferred', 'busy.ask')}>
            あとで設定する
          </button>
        </div>
      );
      break;
    case 'class.period':
      title = 'この時間割は、いつの期間ですか？';
      content = (
        <DateRangeFields
          from={w.classFrom}
          to={w.classTo}
          onFrom={(classFrom) => patch({ classFrom })}
          onTo={(classTo) => patch({ classTo })}
          fromLabel="時間割の適用開始"
          toLabel="時間割の適用終了"
          minEnd
        />
      );
      valid = !!w.classFrom && w.classFrom <= w.classTo;
      break;
    case 'class.times':
      title = '授業の開始時刻は合っていますか？';
      content = (
        <>
          <div className={answerSummary}>
            {state.settings.periods.map((t, i) => (
              <div className="row" key={i}>
                <span>{i + 1}限</span>
                {editTimes ? (
                  <input
                    aria-label={`${i + 1}限の開始`}
                    type="time"
                    value={clock(t)}
                    onChange={(e) => {
                      const v = minutes(e.target.value);
                      if (validPeriodStart(v))
                        void update((s) => ({
                          ...s,
                          settings: updatePeriodStart(s.settings, i, v, w.classFrom, w.classTo),
                          proposal: null,
                        }));
                    }}
                  />
                ) : (
                  <b>
                    {clock(t)}〜{clock(t + 100)}
                  </b>
                )}
              </div>
            ))}
          </div>
          <button onClick={() => setEditTimes(!editTimes)}>
            {editTimes ? '時刻の編集を終了' : '開始時刻を変更する'}
          </button>
        </>
      );
      break;
    case 'class.grid':
      title = '授業があるコマを押してください。';
      content = (
        <>
          <TimetableEditor
            state={state}
            update={update}
            from={w.classFrom}
            to={w.classTo}
            className="grid-cols-[85px_repeat(5,1fr)] gap-2 [&_.timetable-row>span]:text-[12px] [&_small]:block"
            empty={<Plus size={14} />}
            onToggle={(day, start) =>
              void update((s) => ({
                ...s,
                settings: toggleClassWindow(s.settings, day, start, w.classFrom, w.classTo),
                proposal: null,
              }))
            }
          />
        </>
      );
      break;
    case 'busy.ask':
      title = '授業以外に、毎週の予定はありますか？';
      content = (
        <div className={wizardOptions}>
          <button onClick={() => go('busy.name', { window: newWindow('busy') })}>
            定期予定を登録する
          </button>
          <button
            data-submit
            className="primary"
            onClick={() =>
              answerAndGo(
                'busy',
                scheduleCount(state.settings, 'busy') ? 'registered' : 'none',
                'exception.ask',
              )
            }
          >
            {scheduleCount(state.settings, 'busy')
              ? '登録済みの定期予定で進める'
              : '定期予定はない'}
            <ArrowRight size={17} />
          </button>
          <SkipImpact kind="busy" />
          <button onClick={() => answerAndGo('busy', 'deferred', 'exception.ask')}>
            あとで設定する
          </button>
        </div>
      );
      break;
    case 'busy.name':
      title = 'どんな定期予定ですか？';
      content = (
        <Field label="予定の名前">
          <input
            value={w.window.name}
            onChange={(e) => win({ name: e.target.value })}
            placeholder="例：アルバイト"
          />
        </Field>
      );
      valid = !!w.window.name.trim();
      break;
    case 'exception.ask':
      title = '勉強できない特定の日はありますか？';
      content = (
        <div className={wizardOptions}>
          <button
            onClick={() =>
              go('exception.date', {
                exception: {
                  id: uid(),
                  name: '勉強できない予定',
                  date: today(),
                  start: 0,
                  end: 1440,
                },
              })
            }
          >
            勉強できない予定を追加
          </button>
          <button
            data-submit
            className="primary"
            onClick={() =>
              answerAndGo(
                'exception',
                scheduleCount(state.settings, 'exception') ? 'registered' : 'none',
                'meals',
              )
            }
          >
            {scheduleCount(state.settings, 'exception')
              ? '登録済みの単発予定で進める'
              : '勉強できない日はない'}
            <ArrowRight size={17} />
          </button>
          <SkipImpact kind="exception" />
          <button onClick={() => answerAndGo('exception', 'deferred', 'meals')}>
            あとで設定する
          </button>
        </div>
      );
      break;
    case 'exception.date':
      title = '勉強できないのは、いつですか？';
      content = (
        <Field label="予定日">
          <input
            type="date"
            value={w.exception.date}
            onChange={(e) => patch({ exception: { ...w.exception, date: e.target.value } })}
          />
        </Field>
      );
      valid = !!w.exception.date;
      break;
    case 'exception.kind':
      title = '一日中、それとも一部の時間ですか？';
      content = (
        <div className={wizardOptions}>
          <button
            onClick={() =>
              go('exception.done', { exception: { ...w.exception, start: 0, end: 1440 } })
            }
          >
            終日、勉強できない
          </button>
          <button
            onClick={() =>
              go('exception.time', { exception: { ...w.exception, start: 600, end: 720 } })
            }
          >
            時間帯だけ指定する
          </button>
        </div>
      );
      break;
    case 'exception.time':
      title = '何時から何時まで予定がありますか？';
      content = (
        <TimeRangeFields
          start={w.exception.start}
          end={w.exception.end}
          onStart={(start) => patch({ exception: { ...w.exception, start } })}
          onEnd={(end) => patch({ exception: { ...w.exception, end } })}
          startLabel="予定の開始時刻"
          endLabel="予定の終了時刻"
        />
      );
      valid = w.exception.start >= 0 && w.exception.end > w.exception.start;
      break;
    case 'exception.done':
      title = 'この予定を登録します。';
      content = (
        <>
          <div className={answerSummary}>
            <b>{w.exception.date}</b>
            <p>
              {w.exception.end === 1440 && w.exception.start === 0
                ? '終日'
                : `${clock(w.exception.start)}〜${clock(w.exception.end)}`}
            </p>
          </div>
          <div className={wizardOptions}>
            <button data-submit className="primary" onClick={() => saveAndGo('exception', 'meals')}>
              {w.editScope ? '保存して修正を終了' : '保存して次へ'}
            </button>
            {!w.editScope && (
              <button onClick={() => saveAndGo('exception', 'exception.ask')}>
                ほかの予定も追加する
              </button>
            )}
          </div>
        </>
      );
      break;

    default:
      return undefined;
  }
  return { title, content, valid };
}
