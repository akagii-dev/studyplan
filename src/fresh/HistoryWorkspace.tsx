import { useState } from 'react';
import { Empty, Props, errorMessage } from '../components/common';
import { NumberInput } from '../components/NumberInput';
import {
  ProgressReceiptView,
  receiptDetailLabel,
  receiptOutcome,
} from '../components/ProgressReceiptView';
import { materialUnit } from '../domain/calendarQuantity';
import { Progress as ProgressRecord } from '../domain/model';
import { correctAndAdjust } from '../domain/planning';
import { currentProgressAdjustment } from '../domain/progressAdjustment';
import { latestReceipt, progressReceipts } from '../domain/progressReceipt';

export function HistoryWorkspace({
  state,
  update,
  onReplan,
  onRecordPast,
}: Props & { onReplan?: () => void; onRecordPast?: () => void }) {
  const [editing, setEditing] = useState<string | null>(null);
  const [count, setCount] = useState('');
  const [error, setError] = useState('');
  const [cancelId, setCancelId] = useState<string | null>(null);
  const [resultMessage, setResultMessage] = useState('');
  const [savedReceiptId, setSavedReceiptId] = useState<string | null>(null);

  const activeRecords = state.records.filter((record) => !record.cancelled);
  const receipts = progressReceipts(state);

  const materialExamColor = (materialId: string) => {
    const material = state.settings.materials.find((item) => item.id === materialId);
    return state.settings.exams.find((exam) => exam.id === material?.examId)?.color ?? 'var(--accent)';
  };

  async function change(record: ProgressRecord, cancelled: boolean) {
    setResultMessage('');
    setSavedReceiptId(null);
    setError('');
    try {
      let receiptId: string | null = null;
      await update((current) => {
        const next = correctAndAdjust(
          current,
          record.id,
          cancelled ? record.count : Number(count),
          cancelled,
        );
        receiptId = latestReceipt(next, record.id)?.id ?? null;
        return next;
      });
      setEditing(null);
      setCancelId(null);
      setSavedReceiptId(receiptId);
      setResultMessage(cancelled ? '記録を取り消しました。' : '記録を訂正しました。');
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <div className="history-workspace">
      <div className="mb-6 flex flex-wrap items-baseline justify-between gap-4">
        <div className="flex flex-wrap items-baseline gap-x-3">
          <h1 tabIndex={-1} className="mb-0">
            記録履歴
          </h1>
          <span className="text-[13px] text-muted tabular-nums">{activeRecords.length}件</span>
        </div>
        <button type="button" onClick={onRecordPast}>
          過去日の学習を記録
        </button>
      </div>

      {resultMessage && (() => {
        const savedReceipt = receipts.find((receipt) => receipt.id === savedReceiptId);
        const savedNeedsAttention =
          !!savedReceipt && ['unplaced', 'review', 'failed'].includes(savedReceipt.status);
        return (
          <div className="history-result mb-5 rounded-control bg-soft px-4 py-3 text-[13px] text-ink" role="status">
            <p className="m-0 text-ink">
              {resultMessage}{' '}
              {savedReceipt && receiptOutcome(savedReceipt)}
            </p>
            {savedReceipt && savedNeedsAttention && (
              <details className="mt-1">
                <summary>{receiptDetailLabel(savedReceipt)}</summary>
                <ProgressReceiptView state={state} receipt={savedReceipt} />
              </details>
            )}
          </div>
        );
      })()}

      {error && (
        <p className="error mb-5" role="alert">
          {error}
        </p>
      )}

      {(() => {
        const adjustment = currentProgressAdjustment(state);
        if (!['review', 'failed'].includes(adjustment?.status ?? '')) return null;
        return (
          <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-control border border-warning-line bg-warning-bg px-4 py-3 text-[13px] text-warning">
            <span>
              {adjustment?.status === 'failed'
                ? `記録は保存済みです。${adjustment.detail || '予定調整に失敗しました。'}`
                : `記録は保存済みです。${adjustment?.detail || '予定の確認が必要です。'}`}
            </span>
            <button type="button" onClick={onReplan}>
              {adjustment?.status === 'failed' ? '今後の予定を確認' : '計画全体を見直す'}
            </button>
          </div>
        );
      })()}

      {!activeRecords.length ? (
        <Empty>まだ記録はありません。0問の報告も記録するとここに残ります。</Empty>
      ) : (
        <div className="overflow-x-auto">
          <table className="m-0 w-full border-collapse">
            <thead>
              <tr>
                <th>記録日</th>
                <th>教材</th>
                <th>記録した量</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {[...activeRecords].reverse().map((record) => {
                const material = state.settings.materials.find((m) => m.id === record.materialId);
                return (
                  <tr key={record.id} className="transition-colors hover:bg-soft/45">
                    <td className="whitespace-nowrap tabular-nums text-muted">
                      <span className="text-ink">{record.date}</span>
                      {record.updatedAt !== record.createdAt && (
                        <small className="block text-[11px] text-muted">訂正あり</small>
                      )}
                    </td>
                    <td>
                      <div className="flex items-center gap-2.5">
                        <span
                          aria-hidden="true"
                          className="inline-block size-2 shrink-0 rounded-full"
                          style={{ background: materialExamColor(record.materialId) }}
                        />
                        <div className="min-w-0">
                          <span className="font-medium text-ink">{material?.name ?? record.materialId}</span>
                          <small className="block text-[12px] text-muted">{record.round + 1}周目</small>
                        </div>
                      </div>
                    </td>
                    <td className="whitespace-nowrap tabular-nums">
                      {editing === record.id ? (
                        <NumberInput
                          fieldKey={`correction-${record.id}`}
                          aria-label="訂正後の問題数"
                          type="number"
                          min="0"
                          step="1"
                          value={count}
                          onChange={(event) => setCount(event.target.value)}
                        />
                      ) : (
                        <strong className="font-semibold text-ink">
                          ＋{record.count}
                          {materialUnit(material?.unit)}
                        </strong>
                      )}
                    </td>
                    <td>
                      {editing === record.id ? (
                        <div className="actions">
                          <button
                            type="button"
                            data-submit
                            className="primary small"
                            disabled={count === ''}
                            onClick={() => void change(record, false)}
                          >
                            訂正を保存
                          </button>
                          <button type="button" onClick={() => setEditing(null)}>
                            やめる
                          </button>
                        </div>
                      ) : cancelId === record.id ? (
                        <div className="actions">
                          <span className="text-muted">取り消しますか？</span>
                          <button
                            type="button"
                            className="text-danger"
                            onClick={() => void change(record, true)}
                          >
                            取消を確定
                          </button>
                          <button type="button" onClick={() => setCancelId(null)}>
                            やめる
                          </button>
                        </div>
                      ) : (
                        <div className="actions">
                          <button
                            type="button"
                            onClick={() => {
                              setEditing(record.id);
                              setCount(String(record.count));
                            }}
                          >
                            訂正
                          </button>
                          <button
                            type="button"
                            onClick={() => setCancelId(record.id)}
                          >
                            取消
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
