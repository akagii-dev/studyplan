import { AppState, clock } from '../domain/model';
import { materialUnit } from '../domain/calendarQuantity';
import { ProgressReceipt, summarizePlanChanges } from '../domain/progressReceipt';
import { summarizeShortfalls } from '../domain/shortfallGuidance';
import { duration } from './common';
import { shortDate } from '../domain/calendar';
import type { PlanChange } from '../domain/progressReceipt';

/** One line per material round (or exam review), so a long reflow stays short. */
function groupChanges(changes: PlanChange[]) {
  const groups = new Map<string, { key: string; kind: PlanChange['kind']; materialId: string; round: number; from: string; to: string; items: PlanChange[] }>();
  for (const item of changes) {
    const key = JSON.stringify([item.kind, item.materialId, item.kind === 'review' ? 0 : item.round]);
    const date = item.afterDate ?? item.date;
    const group = groups.get(key);
    if (!group) groups.set(key, { key, kind: item.kind, materialId: item.materialId, round: item.round, from: date, to: date, items: [item] });
    else {
      group.items.push(item);
      if (date < group.from) group.from = date;
      if (date > group.to) group.to = date;
    }
  }
  return [...groups.values()];
}

const actionNames = { record: '記録', correct: '訂正', cancel: '取消' } as const;
const statusNames = {
  applied: '明日以降を調整',
  unchanged: '予定の変更なし',
  unplaced: '未配置あり',
  review: '計画案の確認が必要',
  failed: '予定調整に失敗',
  recorded: '予定は未作成',
} as const;

export function receiptLabel(receipt: ProgressReceipt) {
  return `${actionNames[receipt.action]}：${statusNames[receipt.status]}`;
}
export function receiptOutcome(receipt: ProgressReceipt) {
  if (receipt.status === 'unplaced') {
    const minutes = receipt.shortfalls.reduce((sum, item) => sum + item.minutes, 0);
    const quantity =
      receipt.shortfalls.length === 1
        ? `${receipt.shortfalls[0].count}問`
        : `${receipt.shortfalls.length}項目`;
    return `未配置 ${quantity}・${duration(minutes)}`;
  }
  if (receipt.status === 'applied') {
    const summary = summarizePlanChanges(receipt.changes);
    return `明日以降を調整 · ${[
      summary.quantity ? `数量 ${summary.quantity}件` : '',
      summary.placement ? `配置のみ ${summary.placement}件` : '',
    ]
      .filter(Boolean)
      .join('・')}`;
  }
  return statusNames[receipt.status];
}
export function receiptDetailLabel(receipt: ProgressReceipt) {
  if (receipt.status === 'failed') return '失敗の理由を見る';
  if (receipt.status === 'review') return '確認内容を見る';
  if (receipt.status === 'unplaced') return '未配置の内訳を見る';
  return '結果を見る';
}

export function ProgressReceiptView({
  state,
  receipt,
}: {
  state: AppState;
  receipt: ProgressReceipt;
}) {
  const materialName = (id: string) =>
    state.settings.materials.find((item) => item.id === id)?.name ?? id;
  const unitFor = (id: string) =>
    materialUnit(state.settings.materials.find((item) => item.id === id)?.unit);
  const shortfallGuidance =
    receipt.status === 'unplaced' ? summarizeShortfalls(receipt.shortfalls) : '';
  const slots = (values: string[]) =>
    values.length
      ? values
          .map((value) => {
            const [start, end] = value.split('-').map(Number);
            return `${clock(start)}–${clock(end)}`;
          })
          .join('、')
      : 'なし';
  return (
    <div className="progress-receipt">
      <strong>{receiptLabel(receipt)}</strong>
      {receipt.changes.length > 0 && (
        <ul>
          {groupChanges(receipt.changes).map((group) => {
            const label = group.kind === 'review' ? '復習' : `${materialName(group.materialId)} · ${group.round + 1}周目`;
            if (group.items.length === 1) {
              const item = group.items[0];
              return <li key={group.key}>
                {item.beforeDate && item.afterDate ? `${item.beforeDate} → ${item.afterDate}` : item.date} · {label}{' '}
                {item.kind === 'review'
                  ? `${duration(item.beforeMinutes)} → ${duration(item.afterMinutes)}`
                  : item.beforeCount !== item.afterCount
                    ? `${item.beforeCount} → ${item.afterCount}問`
                    : `${item.afterCount}問 · 配置変更`}
                {item.fixed ? ' · 固定' : ''}
                {item.timeChanged && item.beforeCount === item.afterCount && (
                  <small className="block">時間 {slots(item.beforeSlots)} → {slots(item.afterSlots)}</small>
                )}
              </li>;
            }
            const before = group.items.reduce((n, item) => n + (group.kind === 'review' ? item.beforeMinutes : item.beforeCount), 0);
            const after = group.items.reduce((n, item) => n + (group.kind === 'review' ? item.afterMinutes : item.afterCount), 0);
            return <li key={group.key}>
              {label} {shortDate(group.from)}〜{shortDate(group.to)}（{group.items.length}日）{' '}
              {group.kind === 'review'
                ? `計 ${duration(before)} → ${duration(after)}`
                : before !== after ? `計 ${before} → ${after}問` : '配置変更'}
              {group.items.some((item) => item.fixed) ? ' · 固定を含む' : ''}
            </li>;
          })}
        </ul>
      )}
      {receipt.status === 'unplaced' && (
        <>
          {shortfallGuidance && <p className="m-0 mt-1 text-[12px] font-medium text-warning">{shortfallGuidance}</p>}
          <ul>
            {receipt.shortfalls.map((item, index) => (
              <li key={`${item.materialId}/${item.round}/${index}`}>
                未配置 {materialName(item.materialId)}（{item.round + 1}周目） {item.count}
                {unitFor(item.materialId)}・{duration(item.minutes)}
                {item.reason && <small className="block">{item.reason}</small>}
              </li>
            ))}
          </ul>
        </>
      )}
      {receipt.detail && (
        <small className={receipt.status === 'failed' ? 'error' : ''}>{receipt.detail}</small>
      )}
    </div>
  );
}
