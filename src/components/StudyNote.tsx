import { useContext, useState, type FormEvent } from 'react';
import { Field, type Props } from './common';
import { deleteRecordInput, StudyRecordMemory, useRecordInput } from '../hooks/useStudyRecord';
import { useGameUi } from '../app/uiStyle';
import { currentTerms, parallelMaterialLimit, termItemLabel } from '../domain/terms';

const key = 'study-memo';
export function StudyNote({ state, update }: Props) {
  const game = useGameUi();
  // Reuse session input memory so a failed save/reload cannot discard typed text.
  const memory = useContext(StudyRecordMemory);
  const saved = state.studyNote ?? { nextTerm: '', memo: '' };
  const [memo, setMemo] = useRecordInput(key, saved.memo);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const changed = memo !== saved.memo;
  // Terms follow the approved plan; unapproved settings must not change today's view.
  const settings = state.plan?.settingsSnapshot ?? state.settings;
  const limit = parallelMaterialLimit(settings);
  const { current, next, parallel } = currentTerms({ ...state, settings });

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const revision = memory?.revisions.get(key);
    setBusy(true);
    setError('');
    try {
      // The legacy free-text term is kept as saved data only; it is no longer edited here.
      await update((currentState) => ({
        ...currentState,
        studyNote: { nextTerm: currentState.studyNote?.nextTerm ?? '', memo },
      }));
      if (memory && memory.revisions.get(key) === revision) deleteRecordInput(memory, key);
    } catch {
      setError('保存できませんでした。入力を保持しています。');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="card study-note grid gap-3 [&_.field]:m-0"
      onSubmit={(event) => void save(event)}
      aria-label="ターム・メモ"
    >
      {game && <h2 className="mb-1">次のターム</h2>}
      {limit && (
        <div
          className="study-term grid gap-1.5 border-b border-line pb-3.5 text-[13px] [&_p]:m-0 [&_p]:wrap-anywhere"
          role="group"
          aria-label="ターム"
        >
          {current && (
            <p className="flex flex-wrap items-baseline gap-x-2">
              <span className={game ? 'text-muted' : 'font-medium text-accent'}>現在のターム：</span>
              <b className="font-semibold text-ink">{current.items.map(termItemLabel).join('、')}</b>
            </p>
          )}
          <p className="flex flex-wrap items-baseline gap-x-2">
            <span className="font-medium text-muted">次のターム：</span>
            <b className="font-medium text-ink">
              {next ? next.items.map(termItemLabel).join('、') : current ? 'なし（最後のターム）' : 'なし'}
            </b>
          </p>
          {parallel.length > 0 && (
            <p className="flex flex-wrap items-baseline gap-x-2">
              <span className="font-medium text-muted">並行：</span>
              <b className="font-medium text-ink">{parallel.map(termItemLabel).join('、')}</b>
            </p>
          )}
        </div>
      )}
      {game ? (
        <textarea
          name="studyMemo"
          aria-label="メモ"
          placeholder="メモ"
          rows={2}
          maxLength={4000}
          className="resize-y"
          value={memo}
          onChange={(event) => setMemo(event.target.value)}
        />
      ) : (
        <Field label="メモ">
          <textarea
            name="studyMemo"
            rows={2}
            maxLength={4000}
            className="resize-y"
            value={memo}
            onChange={(event) => setMemo(event.target.value)}
          />
        </Field>
      )}
      <div className="actions mt-1">
        <button type="submit" disabled={busy}>
          {busy ? '保存中…' : '保存'}
        </button>
        {changed && <span className="hint m-0 text-warning">未保存</span>}
      </div>
      {error && (
        <p role="alert" className="error m-0">
          {error}
        </p>
      )}
    </form>
  );
}
