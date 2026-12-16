import { useState } from 'react';
import { currentProgressAdjustment } from '../domain/progressAdjustment';
import { latestReceipt } from '../domain/progressReceipt';
import {
  ProgressReceiptView,
  receiptDetailLabel,
  receiptLabel,
} from './ProgressReceiptView';
import { StudyRecordForm, type StudyRecordFields } from './StudyRecordForm';
import { useRecordInput, useStudyRecord } from '../hooks/useStudyRecord';
import { usePlanningClock } from '../hooks/usePlanningClock';
import { Props } from './common';
import { split } from './ui';
export function Progress({ state, update, onHistory, onReplan }: Props & { onHistory?: () => void; onReplan?: () => void }) {
  const { date: reference } = usePlanningClock();
  const initial = { date: reference, materialId: state.settings.materials[0]?.id ?? '', round: 0, choice: '', custom: '' };
  const form = (state.draft.progress as typeof initial | undefined) ?? initial;
  const [local, setLocal, completeLocal] = useRecordInput<StudyRecordFields | null>('progress/input', null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [savedRecordId, setSavedRecordId] = useState<string | null>(null);
  const { busy, save: record } = useStudyRecord(update, 'progress');
  const value = local ?? { date: form.date, materialId: form.materialId, round: form.round, text: form.custom };
  const change = (next: StudyRecordFields) => {
    setLocal(next); setError(''); setMessage(''); setSavedRecordId(null);
    void update((current) => ({ ...current, draft: { ...current.draft, progress: {
      date: next.date, materialId: next.materialId, round: next.round, choice: 'other', custom: next.text,
    } } })).catch(() => {});
  };
  async function save() {
    setError(''); setMessage(''); setSavedRecordId(null);
    try {
      const result = await record(value, (next) => ({ ...next, draft: { ...next.draft, progress: {
        date: value.date, materialId: value.materialId, round: value.round, choice: '', custom: '',
      } } }));
      if (!result) return;
      completeLocal({ ...value, text: '' });
      setMessage('＋' + result.count + result.unit + 'を記録しました。');
      setSavedRecordId(result.id);
    } catch (failure) {
      completeLocal(value);
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  }
  return <div className={split}><section className="card">
    <h2>進捗の記録</h2>
    <StudyRecordForm state={state} value={value} onChange={change} onSubmit={() => void save()} reference={reference} busy={busy} error={error} />
    {message && (() => {
      const savedReceipt = savedRecordId ? latestReceipt(state, savedRecordId) : undefined;
      const savedNeedsAttention =
        !!savedReceipt && ['unplaced', 'review', 'failed'].includes(savedReceipt.status);
      return <div role="status" className="note progress-result [&_p:first-child]:mt-0">
        <p>{message}</p>
        {savedReceipt && savedNeedsAttention && <details>
          <summary>{receiptLabel(savedReceipt)} · {receiptDetailLabel(savedReceipt)}</summary>
          <ProgressReceiptView state={state} receipt={savedReceipt} />
        </details>}
        <div className="actions">
          <button onClick={onHistory}>記録を訂正</button>
          <button onClick={onReplan}>{currentProgressAdjustment(state)?.status === 'failed' ? '今後の予定を確認' : '計画全体を見直す'}</button>
        </div>
      </div>;
    })()}
  </section></div>;
}
