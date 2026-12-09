import { useState } from 'react';
import { sessionPolicy } from '../../domain/sessionPolicy';
import { Field, Props } from '../common';
import { choices } from '../ui';
import { BufferSelector } from './fields';

const focusPresets = [
  { label: '短め集中', block: 25, rest: 5 },
  { label: '標準', block: 50, rest: 10 },
  { label: '長め集中', block: 90, rest: 15 },
] as const;

export function Focus({ state, update }: Props) {
  const s = state.settings;
  const patch = (key: string, value: number) =>
    void update((x) => ({ ...x, settings: { ...x.settings, [key]: value }, proposal: null }));
  return (
    <section className="card max-w-[780px]">
      <h2>最長でどのくらい続けて勉強できますか？</h2>
      <div className="mb-4 grid gap-1.5">
        <span className="text-[calc(12px*var(--text-scale,1))] font-semibold text-muted">
          よく使う組み合わせ
        </span>
        <div className={choices} role="group" aria-label="連続時間と休憩の組み合わせ">
          {focusPresets.map((preset) => {
            const active = s.block === preset.block && s.rest === preset.rest;
            return (
              <button
                key={preset.label}
                type="button"
                className={`min-h-11 ${active ? 'selected' : ''}`}
                aria-pressed={active}
                onClick={() =>
                  void update((x) => ({
                    ...x,
                    settings: { ...x.settings, block: preset.block, rest: preset.rest },
                    proposal: null,
                  }))
                }
              >
                <span>
                  {preset.label}（{preset.block}分／休憩{preset.rest}分）
                </span>
              </button>
            );
          })}
        </div>
      </div>
      <Field label="連続で勉強できる最長時間（分）">
        <input
          type="number"
          min="1"
          max={1440}
          value={s.block}
          onChange={(e) => patch('block', +e.target.value)}
        />
      </Field>
      <p className="note">
        {s.block}分まで勉強 → {s.rest}分休憩 → {s.block}分まで勉強
      </p>
      <Field label="ブロック間の休憩（分）">
        <input
          type="number"
          min="1"
          max="1440"
          value={s.rest}
          onChange={(e) => patch('rest', +e.target.value)}
        />
      </Field>
      <Field label="授業前後の移動・準備（各・分）" hint="各授業の前後に空ける時間です。">
        <input
          type="number"
          min="0"
          max="180"
          value={s.classTransition ?? 0}
          onChange={(e) => patch('classTransition', +e.target.value)}
        />
      </Field>
      <details>
        <summary>予定のまとまりを調整する</summary>
        <Field
          label="予定の下限（分）"
          hint="教材の完了時や期限上必要な場合だけ、短い予定を許可します。"
        >
          <input
            type="number"
            min="1"
            max={sessionPolicy(s).preferred}
            value={sessionPolicy(s).minimum}
            onChange={(e) => patch('minimumSessionMinutes', +e.target.value)}
          />
        </Field>
        <Field
          label="まとまりの目安（分）"
          hint="空き枠と連続学習の上限の中で、この長さを目指します。"
        >
          <input
            type="number"
            min={sessionPolicy(s).minimum}
            max="1440"
            value={sessionPolicy(s).preferred}
            onChange={(e) => patch('preferredSessionMinutes', +e.target.value)}
          />
        </Field>
      </details>
    </section>
  );
}

export function Buffer({ state, update }: Props) {
  const s = state.settings;
  const [other, setOther] = useState(![0.1, 0.2, 0.3].includes(s.buffer));
  return (
    <section className="card max-w-[780px]">
      <h2>どのくらい余裕を残しますか？</h2>
      <p>
        週全体（月〜日）の学習可能時間から、計画に割り当てずに残す割合です。曜日ごとの余裕時間は予約しません。
      </p>
      <BufferSelector
        buffer={s.buffer}
        other={other}
        onOther={setOther}
        onBuffer={(buffer) =>
          void update((x) => ({ ...x, settings: { ...x.settings, buffer }, proposal: null }))
        }
      />
      <div className="note">20%は初期値です。自由に変更できます。</div>
    </section>
  );
}
