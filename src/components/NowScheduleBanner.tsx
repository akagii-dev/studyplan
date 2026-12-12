import { clock } from '../domain/model';
import { NowScheduleSnapshot } from '../domain/nowSchedule';
import { duration } from './common';
import { useGameUi } from '../app/uiStyle';

/** Quiet hairline strip showing what is happening right now, next, or finished for today. */
export function NowScheduleBanner({
  snapshot,
  placement = 'top',
  onJumpToNow,
}: {
  snapshot: NowScheduleSnapshot;
  placement?: 'top' | 'inline';
  onJumpToNow?: () => void;
}) {
  const game = useGameUi();
  if (snapshot.status === 'empty') return null;

  const primary = snapshot.active[0] ?? null;
  const next = snapshot.next;
  const showJump = !!onJumpToNow && snapshot.items.length >= 4;
  const activeAccent =
    snapshot.status === 'active'
      ? game
        ? 'border-s-4 border-s-accent ps-3'
        : '-mx-7 border-s-[3px] border-s-accent px-7 @max-[520px]:-mx-4 @max-[520px]:px-4'
      : '';
  const spacing =
    placement === 'inline' ? 'my-4 border-y border-line py-3.5' : 'mb-4 border-b border-line pb-4';

  const jumpButton = showJump && (
    <button
      type="button"
      className="min-h-11 px-3 py-1 text-[calc(12px*var(--text-scale,1))]"
      onClick={onJumpToNow}
    >
      現在位置へ
    </button>
  );

  return (
    <section
      aria-label="現在時刻の予定"
      data-now-status={snapshot.status}
      className={`now-schedule ${spacing} ${activeAccent}`.trim()}
    >
      {snapshot.status === 'active' && primary ? (
        <>
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
              <span className="font-semibold text-accent tabular-nums">
                {clock(primary.start)}–{clock(primary.end)}
              </span>
              <strong className="text-[calc(16px*var(--text-scale,1))] text-ink wrap-anywhere">
                {primary.title}
              </strong>
              {primary.subtitle && (
                <span className="text-[calc(13px*var(--text-scale,1))] text-muted">
                  {primary.subtitle}
                </span>
              )}
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <span
                className={
                  game
                    ? 'font-display text-[calc(13px*var(--text-scale,1))] font-black italic text-accent tabular-nums'
                    : 'text-[calc(13px*var(--text-scale,1))] font-semibold text-accent tabular-nums'
                }
              >
                いま · 残り {duration(snapshot.remainingMinutes)}
              </span>
              {jumpButton}
            </div>
          </div>
          {snapshot.active.length > 1 && (
            <p className="mt-1 mb-0 text-[calc(12px*var(--text-scale,1))] text-muted">
              重複：
              {snapshot.active
                .slice(1)
                .map((item) => `${item.title}（${clock(item.start)}–${clock(item.end)}）`)
                .join('・')}
            </p>
          )}
          {next && (
            <p className="mt-1 mb-0 text-[calc(12px*var(--text-scale,1))] text-muted tabular-nums">
              次 {clock(next.start)}–{clock(next.end)} {next.title}
              {next.subtitle ? `（${next.subtitle}）` : ''}
            </p>
          )}
        </>
      ) : snapshot.status === 'upcoming' && next ? (
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
            <span className="font-semibold text-ink tabular-nums">
              次 {clock(next.start)}–{clock(next.end)}
            </span>
            <strong className="text-[calc(15px*var(--text-scale,1))] text-ink wrap-anywhere">
              {next.title}
            </strong>
            {next.subtitle && (
              <span className="text-[calc(13px*var(--text-scale,1))] text-muted">{next.subtitle}</span>
            )}
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <span className="text-[calc(13px*var(--text-scale,1))] font-medium text-muted tabular-nums">
              あと {duration(snapshot.untilNextMinutes!)}
            </span>
            {jumpButton}
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <p className="m-0 text-[calc(13px*var(--text-scale,1))] text-muted tabular-nums">
            今日の予定は終了しました
            {snapshot.lastEndMinute !== null ? `（最終 ${clock(snapshot.lastEndMinute)}）` : ''}
          </p>
          {jumpButton}
        </div>
      )}
    </section>
  );
}
