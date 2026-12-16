import { useConfirmedRecordRetry } from '../hooks/useStudyRecord';
import { useEffect, useRef, type ComponentPropsWithRef, type ReactNode } from 'react';
import { completed, remaining, type AppState, parseNumberInput } from '../domain/model';
import { materialUnit } from '../domain/calendarQuantity';
import { studyInputLabel } from '../domain/studyProgress';
import { Field } from './common';

/** One Enter submits one record; composition and held keys never submit. */
export function StudyCountInput(props: ComponentPropsWithRef<'input'>) {
  return <input {...props} type="text" inputMode="numeric" onKeyDown={(event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    event.currentTarget.form?.requestSubmit();
  }} />;
}

export interface StudyRecordFields {
  date: string;
  materialId: string;
  round: number;
  text: string;
}

export function StudyRecordForm({
  state,
  value,
  onChange,
  onSubmit,
  reference,
  fixedDate = false,
  busy = false,
  error = '',
  submitDisabled = false,
  footer,
}: {
  state: AppState;
  value: StudyRecordFields;
  onChange: (value: StudyRecordFields) => void;
  onSubmit: () => void;
  reference: string;
  fixedDate?: boolean;
  busy?: boolean;
  error?: string;
  submitDisabled?: boolean;
  footer?: ReactNode;
}) {
  const material = state.settings.materials.find((item) => item.id === value.materialId);
  const unit = materialUnit(material?.unit);
  const left = material?.rounds[value.round] ? remaining(state, material.id, value.round) : 0;
  const confirmedRetry = useConfirmedRecordRetry(state, value);
  const countRef = useRef<HTMLInputElement>(null);
  const restoreFocus = useRef(false);
  // Disabling the controls while saving drops focus to the body; give it back once saving ends.
  useEffect(() => {
    if (busy || !restoreFocus.current) return;
    restoreFocus.current = false;
    const active = document.activeElement;
    if (!active || active === document.body) countRef.current?.focus({ preventScroll: true });
  }, [busy]);
  let valid = !!material?.rounds[value.round] && !!value.date && value.date <= reference;
  try { parseNumberInput(value.text, 0, left, 1); } catch { valid = valid && confirmedRetry; }
  return <form className="study-record-form grid min-w-0 gap-3 [&_label]:min-w-0 [&_input]:max-w-full [&_select]:max-w-full [&_input[type='date']]:box-border [&_input[type='date']]:min-h-11 [&_input[type='date']]:appearance-none" noValidate onSubmit={(event) => {
    event.preventDefault();
    if (busy) return;
    restoreFocus.current = event.currentTarget.contains(document.activeElement);
    onSubmit();
  }}>
    <Field label="記録対象日">
      <input type="date" max={reference} value={value.date} readOnly={fixedDate} disabled={busy}
        onChange={(event) => onChange({ ...value, date: event.target.value })} />
    </Field>
    <div className="two">
      <Field label="教材">
        <select value={value.materialId} disabled={busy} onChange={(event) => onChange({ ...value, materialId: event.target.value, round: 0, text: '' })}>
          <option value="" disabled>教材を選択</option>
          {state.settings.materials.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </Field>
      <Field label="周回">
        <select value={value.round} disabled={busy} onChange={(event) => onChange({ ...value, round: Number(event.target.value), text: '' })}>
          {material?.rounds.map((_, round) => <option key={round} value={round}>{round + 1}周目</option>)}
        </select>
      </Field>
    </div>
    {material?.rounds[value.round] && <div className="progress-summary mx-0 mt-1.5 mb-6 flex justify-between rounded-control bg-soft px-5 py-3.5 text-[12px] text-muted @max-[430px]:flex-wrap @max-[430px]:gap-[7px] @max-[430px]:p-3 [&_b]:mx-[3px] [&_b]:my-0 [&_b]:text-[19px] [&_b]:font-semibold [&_b]:text-ink [&_b]:tabular-nums">
      <span>完了 <b>{completed(state, material.id, value.round)}</b>{unit}</span>
      <span>残り <b>{left}</b>{unit}</span>
    </div>}
    <label className="field">
      {studyInputLabel(unit)}
      <StudyCountInput ref={countRef} value={value.text} disabled={busy} aria-invalid={!!error || undefined}
        onChange={(event) => onChange({ ...value, text: event.target.value })} />
    </label>
    <p>今回の追加分を記録します。0{unit}も報告済みになります。</p>
    {footer}
    {error && <p className="error" role="alert">{error}</p>}
    <button data-submit className="primary" type="submit" disabled={!valid || busy || submitDisabled}>{busy ? '保存中…' : '記録する'}</button>
  </form>;
}
