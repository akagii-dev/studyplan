import { BookOpen, Pencil, Plus } from 'lucide-react';
import { CSSProperties, useEffect, useRef, useState } from 'react';
import { Material, completed, resizeRounds, uid } from '../../domain/model';
import { validateSettings } from '../../domain/planning';
import { MAX_ROUNDS, minimumRetainedRounds, setRoundCounts } from '../../domain/revision';
import { MAX_MINUTES_PER_UNIT } from '../../domain/materialConstraints';
import { inTerms, materialTermGroups } from '../../domain/terms';
import { Empty, Field, Props, useDraft } from '../common';
import { badge, check, iconButton, split } from '../ui';
function useVisibleProgress<T extends Element>(animate = true) {
  const ref = useRef<T>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!animate) return;
    const element = ref.current;
    if (!element) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        setVisible(true);
        observer.disconnect();
      }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [animate]);
  return { ref, visible };
}
function AnimatedProgress({
  value,
  max,
  label,
  color,
  animate = true,
}: {
  value: number;
  max: number;
  label: string;
  color?: string;
  animate?: boolean;
}) {
  const { ref, visible } = useVisibleProgress<HTMLDivElement>(animate);
  const percent = max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;
  return (
    <div
      ref={ref}
      className="mx-0 my-3 h-2 w-full overflow-hidden rounded-card bg-soft"
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
    >
      <span
        className="block h-full w-full origin-left bg-accent [transform:scaleX(var(--progress,0))] [transition:transform_700ms_cubic-bezier(0.2,0.7,0.25,1)] motion-reduce:[transition:none]"
        style={{ '--progress': visible || !animate ? percent / 100 : 0, background: color } as CSSProperties}
      />
    </div>
  );
}
export function Materials({ state, update, onAdd }: Props & { onAdd: () => void }) {
  const blank: Material = {
    id: '',
    examId: state.settings.exams[0]?.id ?? '',
    name: '',
    total: 100,
    order: 1,
    rounds: [{ completed: 0, minutes: 2 }],
  };
  const [form, set] = useDraft(state, update, 'material', blank);
  const [error, err] = useState('');
  async function save() {
    const m = { ...form, id: form.id || uid() };
    const errors = validateSettings({ ...state.settings, materials: [m] });
    if (errors.length) {
      err(errors.join(' '));
      return;
    }
    if (
      m.rounds.some(
        (r, i) =>
          r.completed +
            state.records
              .filter((x) => !x.cancelled && x.materialId === m.id && x.round === i)
              .reduce((n, x) => n + x.count, 0) >
          m.total,
      )
    ) {
      err('初期完了数と記録の合計が総問題数を超えています。');
      return;
    }
    await update((s) => ({
      ...s,
      settings: {
        ...s.settings,
        materials: s.settings.materials.some((item) => item.id === m.id)
          ? s.settings.materials.map((item) => (item.id === m.id ? m : item))
          : [...s.settings.materials, m],
      },
      draft: { ...s.draft, material: blank },
      proposal: null,
    }));
    err('');
  }
  return (
    <div className={form.id ? split : ''}>
      {form.id && (
        <section className="card">
          <h2>何を、どのくらい学びますか？</h2>
          <p>周回ごとに残りの学習量を計算します。</p>
          <Field label="対象の試験">
            <select value={form.examId} onChange={(e) => set({ ...form, examId: e.target.value })}>
              <option value="" disabled>
                試験を選択
              </option>
              {state.settings.exams.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="教材名">
            <input
              data-settings-edit="material"
              value={form.name}
              placeholder="例：過去問題集"
              onChange={(e) => set({ ...form, name: e.target.value })}
            />
          </Field>
          <div className="two">
            <Field label="総問題数">
              <input
                type="number"
                min="1"
                max="1000000000"
                value={form.total}
                onChange={(e) => set({ ...form, total: +e.target.value })}
              />
            </Field>
            <Field
              label="取り組む順序"
              hint="同じ試験の中では小さい番号から先に学習します。タームを使う場合は試験をまたいで区切ります。"
            >
              <input
                type="number"
                min="1"
                value={form.order}
                onChange={(e) => set({ ...form, order: +e.target.value })}
              />
            </Field>
          </div>
          <Field label="周回数">
            <input
              type="number"
              min={form.id ? minimumRetainedRounds(state, form.id) : 1}
              max="20"
              value={form.rounds.length}
              onChange={(e) => {
                const n = Math.max(1, Math.min(20, +e.target.value));
                if (form.id && n < minimumRetainedRounds(state, form.id)) {
                  err('初期完了・記録・開始済み予定・固定予定のある周回は減らせません。');
                  return;
                }
                set({ ...form, rounds: resizeRounds(form.rounds, n, form.rounds[0].minutes) });
                err('');
              }}
            />
          </Field>
          {form.rounds.map((r, i) => (
            <div className="grid grid-cols-[45px_1fr_1fr] gap-3 border-t border-t-line pt-4 [align-items:start] [&>b]:pt-[29px] [&>b]:text-[12px]" key={i}>
              <b>{i + 1}周目</b>
              <Field
                draftKey={`completed-${form.id}-${i}`}
                label="初期完了数"
                hint={i === 0 ? '記録画面から追加した数は含めません。' : undefined}
              >
                <input
                  type="number"
                  min="0"
                  max={form.total}
                  value={r.completed}
                  onChange={(e) =>
                    set({
                      ...form,
                      rounds: form.rounds.map((x, j) =>
                        i === j ? { ...x, completed: +e.target.value } : x,
                      ),
                    })
                  }
                />
              </Field>
              <Field draftKey={`minutes-${form.id}-${i}`} label="1問あたり（分）">
                <input
                  type="number"
                  min="0.1"
                  max={MAX_MINUTES_PER_UNIT}
                  step="0.1"
                  value={r.minutes}
                  onChange={(e) =>
                    set({
                      ...form,
                      rounds: form.rounds.map((x, j) =>
                        i === j ? { ...x, minutes: +e.target.value } : x,
                      ),
                    })
                  }
                />
              </Field>
            </div>
          ))}
          <p className="hint">
            新しい周回は1周目と同じ推定時間で追加します。必要に応じて変更してください。
          </p>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <div className="actions">
            <button data-submit className="primary" onClick={save}>
              <Plus size={16} />
              {form.id ? '教材を更新する' : '教材を追加する'}
            </button>
            {form.id && <button onClick={() => set(blank)}>編集を終了</button>}
          </div>
        </section>
      )}
      <section>
        <div className="row mb-[1.25rem] flex-wrap">
          <h3>
            教材と進捗 <span className={badge}>{state.settings.materials.length}</span>
          </h3>
          <button className="primary" onClick={onAdd}>
            <Plus size={17} />
            {state.draft.addMaterial &&
            (state.draft.addMaterial as { step: string }).step !== 'addition.saved'
              ? '教材の追加を再開'
              : '教材を追加'}
          </button>
        </div>
        {state.settings.materials.length > 1 && <ParallelMaterials state={state} update={update} />}
        {state.settings.materials.length > 1 && <BulkRounds state={state} update={update} />}
        {!state.settings.materials.length ? (
          <Empty>
            <BookOpen />
            <p>使う教材を登録してください。</p>
          </Empty>
        ) : (
          state.settings.materials.map((m) => {
            const done = m.rounds.reduce((n, _, i) => n + completed(state, m.id, i), 0);
            return (
              <div className="card compact" key={m.id}>
                <div className="row">
                  <span className="eyebrow">
                    {state.settings.exams.find((e) => e.id === m.examId)?.name}
                  </span>
                  <button className={iconButton} aria-label={`${m.name}を編集`} onClick={() => set(m)}>
                    <Pencil size={16} />
                  </button>
                </div>
                <h3>{m.name}</h3>
                {!state.plan?.settingsSnapshot?.materials.some((x) => x.id === m.id) && (
                  <p className="hint">計画に未反映</p>
                )}
                <AnimatedProgress
                  label={`${m.name}の進捗`}
                  max={m.total * m.rounds.length}
                  value={done}
                />
                <div className="row">
                  <span>
                    {done} / {m.total * m.rounds.length}問
                  </span>
                  <b>{Math.round((done / (m.total * m.rounds.length)) * 100)}%</b>
                </div>
                {m.rounds.map((r, i) => (
                  <p className="hint" key={i}>
                    {i + 1}周目：完了 {completed(state, m.id, i)}問 · 残り{' '}
                    {m.total - completed(state, m.id, i)}問 · 1問 {r.minutes}分
                  </p>
                ))}
              </div>
            );
          })
        )}
      </section>
    </div>
  );
}

/** Changes the number of rounds of the chosen materials together. */
function BulkRounds({ state, update }: Props) {
  const [selected, select] = useState<string[]>([]);
  const [count, setCount] = useState(2);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
  const materials = state.settings.materials;
  const chosen = materials.filter((m) => selected.includes(m.id));
  const toggle = (id: string, on: boolean) => {
    setMessage(null);
    select((ids) => (on ? [...ids, id] : ids.filter((x) => x !== id)));
  };
  async function apply() {
    try {
      const settings = setRoundCounts(state, selected, count);
      await update((s) => ({ ...s, settings, proposal: null }));
      setMessage({ error: false, text: `${chosen.map((m) => m.name).join('、')}を${count}周にしました。` });
      select([]);
    } catch (e) {
      setMessage({ error: true, text: e instanceof Error ? e.message : String(e) });
    }
  }
  return (
    <div className="card compact grid gap-3">
      <h3>周回数をまとめて変更</h3>
      <fieldset className="m-0 grid min-w-0 gap-1 p-0 [border:0]">
        <legend className="mb-1 p-0 text-[12px] font-semibold text-ink">変更する教材</legend>
        {materials.map((m) => (
          <label key={m.id} className={`${check} min-h-8 wrap-anywhere`}>
            <input
              type="checkbox"
              checked={selected.includes(m.id)}
              onChange={(e) => toggle(m.id, e.target.checked)}
            />
            {m.name}（{state.settings.exams.find((e) => e.id === m.examId)?.name}・{m.rounds.length}周）
          </label>
        ))}
      </fieldset>
      <div className="flex flex-wrap items-end gap-2 [&>.field]:w-28">
        <Field label="周回数" draftKey="bulk-rounds">
          <input
            type="number"
            min="1"
            max={MAX_ROUNDS}
            value={count}
            onChange={(e) => {
              setMessage(null);
              setCount(Math.max(1, Math.min(MAX_ROUNDS, Math.round(+e.target.value) || 1)));
            }}
          />
        </Field>
        <button data-submit disabled={!chosen.length} onClick={() => void apply()}>
          {chosen.length ? `選んだ${chosen.length}教材の周回数を変更` : '教材を選んでください'}
        </button>
      </div>
      {message && (
        <p className={message.error ? 'error' : 'hint'} role={message.error ? 'alert' : 'status'}>
          {message.text}
        </p>
      )}
    </div>
  );
}

/** Terms: N materials are studied together; the next N start after all of them finish. */
function ParallelMaterials({ state, update }: Props) {
  const s = state.settings;
  const limit = s.parallelMaterials;
  const termMaterials = s.materials.filter(inTerms);
  const options = Array.from(
    { length: Math.max(termMaterials.length - 1, limit ?? 0, 1) },
    (_, i) => i + 1,
  );
  const groups = materialTermGroups(s);
  const rounds = Math.max(...termMaterials.map((m) => m.rounds.length));
  const setOutside = (id: string, outside: boolean) =>
    void update((x) => ({
      ...x,
      settings: {
        ...x.settings,
        materials: x.settings.materials.map((m) => {
          if (m.id !== id) return m;
          const { outsideTerms: _old, ...material } = m;
          return outside ? { ...material, outsideTerms: true } : material;
        }),
      },
      proposal: null,
    }));
  return (
    <div className="card compact grid gap-2 [&_li]:wrap-anywhere [&_ol]:m-0 [&_ol]:grid [&_ol]:list-none [&_ol]:gap-1 [&_ol]:p-0">
      <Field
        label="同時に進める教材数"
        hint="取り組む順序（同じ番号は一覧の順）で区切ってタームにします。前のタームがすべて終わってから次へ進みます。"
      >
        <select
          value={limit ?? ''}
          onChange={(e) => {
            const value = e.target.value ? Number(e.target.value) : undefined;
            void update((x) => {
              const { parallelMaterials: _old, ...settings } = x.settings;
              return {
                ...x,
                settings: value ? { ...settings, parallelMaterials: value } : settings,
                proposal: null,
              };
            });
          }}
        >
          <option value="">制限なし（試験ごとの順序のみ）</option>
          {options.map((n) => (
            <option key={n} value={n}>
              {n}教材
            </option>
          ))}
        </select>
      </Field>
      {limit !== undefined && s.materials.length > 0 && (
        <fieldset className="outside-terms m-0 grid min-w-0 gap-1 p-0 text-[12px] [border:0] [&_label]:flex [&_label]:min-h-8 [&_label]:items-center [&_label]:gap-2 [&_label]:wrap-anywhere">
          <legend className="mb-1 p-0 font-semibold text-ink">タームに含めず常に並行する教材</legend>
          {s.materials.map((m) => (
            <label key={m.id}>
              <input
                type="checkbox"
                checked={!!m.outsideTerms}
                onChange={(e) => setOutside(m.id, e.target.checked)}
              />
              {m.name}
            </label>
          ))}
        </fieldset>
      )}
      {groups.length > 0 && (
        <>
          <ol aria-label="タームの順序">
            {groups.map((group, i) => (
              <li key={i}>
                ターム{i + 1}：{group.map((m) => m.name).join('、')}
              </li>
            ))}
          </ol>
          {rounds > 1 && (
            <p className="hint">周回ごとに1周目のターム1から同じ順で繰り返します。</p>
          )}
        </>
      )}
    </div>
  );
}
