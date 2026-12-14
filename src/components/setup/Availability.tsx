import { Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { WindowRule, addDays, clock, today, uid } from '../../domain/model';

export type AvailabilityTarget = 'study' | 'busy' | 'class' | 'exception' | 'meals';
import { validateSettings } from '../../domain/planning';
import { Empty, Field, Props, useDraft, weekdays } from '../common';
import { ScheduleReview } from '../SetupImpact';
import { ClassCancellations } from './ClassCancellations';
import { DateRangeFields, TimeRangeFields, TimetableEditor, WeekdayPicker, toggleClassWindow, updatePeriodStart } from './fields';
import { badge, choices, deleteConfirm, split } from '../ui';

function DeleteAction({ label, onDelete }: { label: string; onDelete: () => Promise<void> }) {
  const [confirming, setConfirming] = useState(false);
  if (!confirming)
    return (
      <button className="text-danger" aria-label={`${label}を削除`} onClick={() => setConfirming(true)}>
        削除
      </button>
    );
  return (
    <div className={deleteConfirm} role="group" aria-label={`${label}の削除確認`}>
      <span>{label}を削除しますか？</span>
      <button className="text-danger" onClick={() => void onDelete().catch(() => {})}>削除する</button>
      <button onClick={() => setConfirming(false)}>やめる</button>
    </div>
  );
}
/** A registered entry in the list. */
const historyRow =
  'row border-t border-t-line py-3 text-[12px]';

export function Availability({ state, update, focusTarget }: Props & { focusTarget?: AvailabilityTarget | null }) {
  const blank: WindowRule = {
    id: '',
    kind: 'study',
    name: '学習可能枠',
    from: today(),
    to: addDays(today(), 180),
    weekdays: [1, 2, 3, 4, 5],
    start: 1080,
    end: 1260,
  };
  const [form, set] = useDraft(state, update, 'window', blank);
  const [error, err] = useState('');
  const exBlank = { id: '', name: '予定', date: today(), start: 0, end: 1440 };
  const [exception, setException] = useDraft(state, update, 'exception', exBlank);
  const [period, setPeriod] = useDraft(state, update, 'classPeriod', {
    from: today(),
    to: addDays(today(), 90),
  });
  useEffect(() => {
    if (!focusTarget) return;
    const target = document.querySelector<HTMLElement>(`[data-settings-target~="${focusTarget}"]`);
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: 'center' });
  }, [focusTarget]);
  async function saveRule() {
    const errors = validateSettings({ ...state.settings, windows: [form] });
    if (errors.length) {
      err(errors.join(' '));
      return;
    }
    await update((s) => ({
      ...s,
      settings: {
        ...s.settings,
        windows: [
          ...s.settings.windows.filter((w) => w.id !== form.id),
          { ...form, id: form.id || uid() },
        ],
      },
      draft: { ...s.draft, window: blank },
      proposal: null,
    }));
    err('');
  }
  const toggleClass = (day: number, start: number) =>
    void update((s) => ({
      ...s,
      settings: toggleClassWindow(s.settings, day, start, period.from, period.to),
      proposal: null,
    }));
  return (
    <>
      <div className={split}>
        <section className="card">
          <h2>いつ、勉強できそうですか？</h2>
          <p>
            「勉強できる時間」は学習予定を置いてよい範囲です。開始から終了までずっと勉強する指定ではありません。授業・予定を除き、連続学習の長さと休憩・余裕率を適用して予定を作ります。
          </p>
          <Field label="枠の種類">
            <select
              data-settings-target="busy"
              value={form.kind}
              onChange={(e) =>
                set({
                  ...form,
                  kind: e.target.value as WindowRule['kind'],
                  name: e.target.value === 'study' ? '学習可能枠' : '定期予定',
                })
              }
            >
              <option value="study">勉強できる時間</option>
              <option value="busy">授業以外の定期予定</option>
              <option value="class">授業（時間を直接指定）</option>
            </select>
          </Field>
          <Field label="枠の名前">
            <input
              data-settings-target="study"
              value={form.name}
              onChange={(e) => set({ ...form, name: e.target.value })}
            />
          </Field>
          <DateRangeFields
            from={form.from}
            to={form.to}
            onFrom={(from) => set({ ...form, from })}
            onTo={(to) => set({ ...form, to })}
          />
          <Field label="曜日">
            <WeekdayPicker days={form.weekdays} onChange={(days) => set({ ...form, weekdays: days })} />
          </Field>
          <TimeRangeFields
            start={form.start}
            end={form.end}
            onStart={(start) => set({ ...form, start })}
            onEnd={(end) => set({ ...form, end })}
            startLabel={form.kind === 'study' ? '勉強できる開始時刻' : '授業・予定の開始時刻'}
            endLabel={form.kind === 'study' ? '勉強できる終了時刻' : '授業・予定の終了時刻'}
            startHint={
              form.kind === 'study'
                ? 'この時刻より前には学習を入れません。'
                : 'この時刻から学習不可です。'
            }
            endHint={
              form.kind === 'study'
                ? 'この時刻より後には学習を入れません。'
                : 'この時刻まで学習不可です。'
            }
          />
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <button data-submit className="primary" onClick={saveRule}>
            <Plus size={16} />
            {form.id ? '時間枠を更新する' : '時間枠を追加する'}
          </button>
        </section>
        <section>
          <h3>登録した時間枠</h3>
          {state.settings.windows.filter((w) => w.kind !== 'class').length === 0 && (
            <Empty>平日・休日・休暇など、期間を分けて登録できます。</Empty>
          )}
          {state.settings.windows
            .filter((w) => w.kind !== 'class')
            .map((w) => (
              <div className="card compact" key={w.id}>
                <div className="row">
                  <b>{w.name}</b>
                  <span className={badge}>{w.kind === 'study' ? '学習可' : '予定'}</span>
                </div>
                <p>
                  {w.weekdays.map((d) => weekdays[d]).join('・')}　{clock(w.start)}–{clock(w.end)}
                </p>
                <small>
                  {w.from}〜{w.to}
                </small>
                <div className="row actions">
                  <button onClick={() => set(w)}>編集</button>
                  <DeleteAction
                    label={`${w.name}（${w.from}〜${w.to} ${w.weekdays.map((day) => weekdays[day]).join('・')} ${clock(w.start)}–${clock(w.end)}）`}
                    onDelete={() =>
                      update((s) => ({
                        ...s,
                        settings: {
                          ...s.settings,
                          windows: s.settings.windows.filter((x) => x.id !== w.id),
                        },
                        proposal: null,
                      }))
                    }
                  />
                </div>
              </div>
            ))}
        </section>
      </div>
      <section className="card">
        <h2>大学の授業を選んでください</h2>
        <p>
          1コマ100分。開始時刻は各行で設定できます。時間割の適用期間を切り替えて、授業期間と休暇を区別します。
        </p>
        <DateRangeFields
          from={period.from}
          to={period.to}
          onFrom={(from) => setPeriod({ ...period, from })}
          onTo={(to) => setPeriod({ ...period, to })}
          fromLabel="時間割の適用開始"
          toLabel="時間割の適用終了"
          fromTarget="class"
          minEnd
        />
        <TimetableEditor
          state={state}
          update={update}
          from={period.from}
          to={period.to}
          className="grid-cols-[160px_repeat(5,1fr)] gap-[9px]"
          empty="＋"
          disabled={!period.from || period.to < period.from}
          onToggle={toggleClass}
          onPeriodStart={(index, value) =>
            void update((s) => ({
              ...s,
              settings: updatePeriodStart(s.settings, index, value, period.from, period.to),
              proposal: null,
            }))
          }
        />
        <details>
          <summary>
            登録済みの授業（全期間）{' '}
            {state.settings.windows.filter((w) => w.kind === 'class').length}コマ
          </summary>
          {state.settings.windows
            .filter((w) => w.kind === 'class')
            .map((w) => (
              <div className={historyRow} key={w.id}>
                <span>
                  {w.weekdays.map((d) => weekdays[d])} {clock(w.start)}–{clock(w.end)}　{w.from}〜
                  {w.to}
                </span>
                <DeleteAction
                  label={`授業（${w.from}〜${w.to} ${w.weekdays.map((day) => weekdays[day]).join('・')} ${clock(w.start)}–${clock(w.end)}）`}
                  onDelete={() =>
                    update((s) => ({
                      ...s,
                      settings: {
                        ...s.settings,
                        windows: s.settings.windows.filter((x) => x.id !== w.id),
                      },
                      proposal: null,
                    }))
                  }
                />
              </div>
            ))}
        </details>
      </section>
      <ClassCancellations state={state} update={update} />
      <section className="card">
        <h2>勉強できない日・時間はありますか？</h2>
        <div className="two">
          <Field label="予定名">
            <input
              data-settings-target="exception"
              value={exception.name}
              onChange={(e) => setException({ ...exception, name: e.target.value })}
            />
          </Field>
          <Field label="予定日">
            <input
              type="date"
              value={exception.date}
              onChange={(e) => setException({ ...exception, date: e.target.value })}
            />
          </Field>
        </div>
        <div className={choices}>
          <button
            className={exception.start === 0 && exception.end === 1440 ? 'selected' : ''}
            onClick={() => setException({ ...exception, start: 0, end: 1440 })}
          >
            終日
          </button>
          <button
            className={exception.end !== 1440 ? 'selected' : ''}
            onClick={() => setException({ ...exception, start: 600, end: 720 })}
          >
            時間帯を指定
          </button>
        </div>
        {exception.end !== 1440 && (
          <TimeRangeFields
            start={exception.start}
            end={exception.end}
            onStart={(start) => setException({ ...exception, start })}
            onEnd={(end) => setException({ ...exception, end })}
            startLabel="予定の開始時刻"
            endLabel="予定の終了時刻"
          />
        )}
        <button
          data-submit
          className="primary"
          disabled={!exception.date || exception.start >= exception.end}
          onClick={() =>
            void update((s) => ({
              ...s,
              settings: {
                ...s.settings,
                exceptions: s.settings.exceptions.some((item) => item.id === exception.id)
                  ? s.settings.exceptions.map((item) => item.id === exception.id ? exception : item)
                  : [...s.settings.exceptions, { ...exception, id: uid() }],
              },
              draft: { ...s.draft, exception: exBlank },
              proposal: null,
            }))
          }
        >
          {state.settings.exceptions.some((item) => item.id === exception.id) ? '予定を更新する' : '予定を追加する'}
        </button>
        {state.settings.exceptions.map((x) => (
          <div className={historyRow} key={x.id}>
            <span>
              {x.date}　{x.name}　
              {x.start === 0 && x.end === 1440 ? '終日' : `${clock(x.start)}–${clock(x.end)}`}
            </span>
            <DeleteAction
              label={`${x.name}（${x.date} ${x.start === 0 && x.end === 1440 ? '終日' : `${clock(x.start)}–${clock(x.end)}`}）`}
              onDelete={() =>
                update((s) => ({
                  ...s,
                  settings: {
                    ...s.settings,
                    exceptions: s.settings.exceptions.filter((e) => e.id !== x.id),
                  },
                  proposal: null,
                }))
              }
            />
          </div>
        ))}
      </section>
      <ScheduleReview state={state} update={update} />
    </>
  );
}
