import { Check, GraduationCap, Pencil, Plus } from 'lucide-react';
import { useState } from 'react';
import { Exam, addDays, today, uid, examColors, contrastTextOn } from '../../domain/model';
import { validateSettings } from '../../domain/planning';
import { Empty, Field, Props, useDraft } from '../common';
import { badge, choices, iconButton, split } from '../ui';
const colors = examColors.map((color) => color.value);
export function Exams({
  state,
  update,
  onAdd,
  onAddMaterial,
}: Props & { onAdd: () => void; onAddMaterial: (examId: string) => void }) {
  const blank: Exam = {
    id: '',
    name: '',
    start: today(),
    target: addDays(today(), 90),
    priority: 2,
    color: colors[0],
    reviewDays: 0,
  };
  const [form, set] = useDraft(state, update, 'exam', blank);
  const [error, err] = useState('');
  async function save() {
    const e = { ...form, id: form.id || uid() };
    const errors = validateSettings({ ...state.settings, exams: [e], materials: [] });
    if (errors.length) {
      err(errors.join(' '));
      return;
    }
    await update((s) => ({
      ...s,
      settings: {
        ...s.settings,
        exams: s.settings.exams.some((item) => item.id === e.id)
          ? s.settings.exams.map((item) => (item.id === e.id ? e : item))
          : [...s.settings.exams, e],
      },
      draft: { ...s.draft, exam: blank },
      proposal: null,
    }));
    err('');
  }
  return (
    <div className={form.id ? split : ''}>
      {form.id && (
        <section className="card">
          <h2>試験・目標を設定してください</h2>
          <Field label="試験名">
            <input
              data-settings-edit="exam"
              value={form.name}
              onChange={(e) => set({ ...form, name: e.target.value })}
              placeholder="例：基本情報技術者試験"
            />
          </Field>
          <div className="two">
            <Field label="計画開始日">
              <input
                type="date"
                value={form.start}
                onChange={(e) => set({ ...form, start: e.target.value })}
              />
            </Field>
            <Field label="目標日" hint="目標日を過ぎた試験は、教材・記録・予定とともに自動で削除されます。">
              <input
                type="date"
                value={form.target}
                onChange={(e) => set({ ...form, target: e.target.value })}
              />
            </Field>
          </div>
          <Field
            label="復習期間（日）"
            hint="通常教材の締切を前倒しし、目標日前に復習枠を確保します。"
          >
            <input
              type="number"
              min="0"
              value={form.reviewDays}
              onChange={(e) => set({ ...form, reviewDays: +e.target.value })}
            />
          </Field>
          <Field label="カレンダーの表示色">
            <div className={`${choices} max-w-[288px]`}>
              {colors.map((c) => (
                <button
                  key={c}
                  aria-label={`表示色 ${c}`}
                  title={examColors.find((color) => color.value === c)?.name}
                  aria-pressed={form.color === c}
                  className={`swatch size-10 shrink-0 rounded-[50%] border-[3px] border-surface p-0 hover:enabled:border-ink ${form.color === c ? 'selected outline-2 outline-accent' : ''}`}
                  style={{ background: c, color: contrastTextOn(c) }}
                  onClick={() => set({ ...form, color: c })}
                >
                  {form.color === c && <Check size={16} />}
                </button>
              ))}
              <input
                aria-label="その他の表示色"
                type="color"
                value={form.color}
                onChange={(e) => set({ ...form, color: e.target.value })}
              />
            </div>
          </Field>
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          <div className="actions">
            <button data-submit className="primary" onClick={save}>
              <Plus size={17} />
              {form.id ? '試験を更新する' : '試験を追加する'}
            </button>
            {form.id && <button onClick={() => set(blank)}>編集を終了</button>}
          </div>
        </section>
      )}
      <section>
        <div className="row mb-[1.25rem] flex-wrap">
          <h3>
            登録した試験 <span className={badge}>{state.settings.exams.length}</span>
          </h3>
          <button className="primary" onClick={onAdd}>
            <Plus size={17} />
            {state.draft.addExam &&
            (state.draft.addExam as { step: string }).step !== 'addition.saved'
              ? '試験の追加を再開'
              : '試験を追加'}
          </button>
        </div>
        {!state.settings.exams.length ? (
          <Empty>
            <GraduationCap />
            <p>目標が登録されていません。</p>
          </Empty>
        ) : (
          state.settings.exams.map((e) => (
            <div className="card compact" key={e.id}>
              <div className="row">
                <div className="flex min-w-0 items-center gap-2">
                  <i
                    className="block size-2.5 shrink-0 rounded-full"
                    style={{ background: e.color }}
                    aria-hidden="true"
                  />
                  <h3>{e.name}</h3>
                </div>
                <button className={iconButton} aria-label={`${e.name}を編集`} onClick={() => set(e)}>
                  <Pencil size={16} />
                </button>
              </div>
              <p>
                {e.start} → {e.target}
              </p>
              {e.reviewDays > 0 && (
                <div className="flex gap-[9px] [&>span]:rounded-card [&>span]:bg-soft [&>span]:px-[7px] [&>span]:py-[3px] [&>span]:text-[12px] [&>span]:text-muted">
                  <span>復習 {e.reviewDays}日</span>
                </div>
              )}
              {!state.plan?.settingsSnapshot?.exams.some((x) => x.id === e.id) && (
                <p className="hint">計画に未反映</p>
              )}
              <button onClick={() => onAddMaterial(e.id)}>
                {state.draft.addMaterial &&
                (state.draft.addMaterial as { step: string }).step !== 'addition.saved'
                  ? '入力途中の教材の追加を再開'
                  : 'この試験の教材を追加'}
              </button>
            </div>
          ))
        )}
      </section>
    </div>
  );
}
