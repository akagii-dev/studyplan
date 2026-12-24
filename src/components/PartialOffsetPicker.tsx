import type { PartialOffsetEvaluation } from '../domain/todayScheduleEdit';

/** Shared partial-offset selector shown in both unplanned-study entry points. */
export function PartialOffsetPicker({
  evaluation,
  busy,
  onChange,
  title = '今日の予定を一部相殺（任意）',
}: {
  evaluation: PartialOffsetEvaluation;
  busy: boolean;
  onChange: (key: string, value: string) => void;
  title?: string;
}) {
  return (
    <div className="grid gap-2 rounded-[12px] bg-soft/65 p-3 text-[12px]">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="font-medium text-ink">{title}</span>
        <span className="text-muted tabular-nums">
          相殺枠 残り {evaluation.remainingTenths / 10}分 / {evaluation.budgetTenths / 10}分
        </span>
      </div>
      <ul className="m-0 grid list-none gap-2 p-0">
        {evaluation.entries.map(({ target, key, raw, count, maxForRow }) => (
          <li key={key} className="grid gap-1 rounded-[10px] bg-surface/75 px-2.5 py-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="min-w-0 truncate font-medium text-ink">
                {target.name}（{target.round + 1}周目）
              </span>
              <span className="shrink-0 text-muted tabular-nums">
                今日あと{target.remainingToday}
                {target.unit}（1{target.unit}
                {target.minutesPerUnit}分）
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                inputMode="numeric"
                aria-label={`${target.name} ${target.round + 1}周目の相殺数（${target.unit}）`}
                placeholder="0"
                value={raw}
                disabled={busy}
                onChange={(event) => onChange(key, event.target.value)}
                className="min-h-9 w-[68px] px-2 py-1 text-right tabular-nums"
              />
              <span className="text-muted">{target.unit}</span>
              <button
                type="button"
                disabled={busy || maxForRow <= 0}
                onClick={() => onChange(key, String(maxForRow))}
                className="ms-auto min-h-9 px-2.5 py-1 text-[12px]"
              >
                上限（{maxForRow}
                {target.unit}）
              </button>
            </div>
            {count > 0 && count <= target.remainingToday && (
              <span className="text-accent tabular-nums">
                今日 {target.plannedToday}→{target.plannedToday - count}
                {target.unit}（{count}
                {target.unit}を明日以降へ繰越）
              </span>
            )}
          </li>
        ))}
      </ul>
      {evaluation.error && (
        <p className="m-0 text-error" role="alert">
          {evaluation.error}
        </p>
      )}
    </div>
  );
}
