import { ReactNode, ReactElement, cloneElement, isValidElement, useId } from 'react';
import { useGameUi } from '../app/uiStyle';
import { AppState } from '../domain/model';
import { materialUnit } from '../domain/calendarQuantity';
import { progressView } from '../domain/progressView';
import { NumberInput } from './NumberInput';
import type { InputHTMLAttributes } from 'react';
export type Update = (fn: (s: AppState) => AppState) => Promise<void>;
export interface Props {
  state: AppState;
  update: Update;
}
export function Field({
  label,
  children,
  hint,
  draftKey,
}: {
  label: string;
  children: ReactNode;
  hint?: string;
  draftKey?: string;
}) {
  const id = useId();
  const control =
    isValidElement(children) &&
    typeof children.type === 'string' &&
    ['input', 'select', 'textarea'].includes(children.type);
  return (
    <div className="field">
      {control ? <label htmlFor={id}>{label}</label> : <span>{label}</span>}
      {control ? (
        (children as ReactElement<InputHTMLAttributes<HTMLInputElement>>).props.type ===
        'number' ? (
          <NumberInput
            {...(children as ReactElement<InputHTMLAttributes<HTMLInputElement>>).props}
            id={id}
            fieldKey={draftKey ?? label}
          />
        ) : (
          cloneElement(children as ReactElement<{ id: string; 'aria-describedby'?: string }>, {
            id,
            'aria-describedby': hint ? `${id}-hint` : undefined,
          })
        )
      ) : (
        <div role="group" aria-label={label}>
          {children}
        </div>
      )}
      {hint && <small id={`${id}-hint`}>{hint}</small>}
    </div>
  );
}
export function Empty({ children }: { children: ReactNode }) {
  return <div className="rounded-card border border-dashed border-line bg-surface px-[22px] py-10 text-center text-muted [.card_&]:my-5 [&_h3]:mx-0 [&_h3]:mt-3.5 [&_h3]:mb-1 [&_h3]:text-muted [&_h3+p]:mt-0 [&_p]:mx-0 [&_p]:mt-3 [&_p]:mb-0 [&_p]:text-[12px] [&_p]:text-muted [&_svg]:text-muted">{children}</div>;
}
export function duration(n: number) {
  return n >= 60
    ? `${Math.floor(n / 60)}時間${Math.round((n % 60) * 10) / 10 ? ` ${Math.round((n % 60) * 10) / 10}分` : ''}`
    : `${Math.round(n * 10) / 10}分`;
}
export const weekdays = ['日', '月', '火', '水', '木', '金', '土'];
export function useDraft<T>(
  state: AppState,
  update: Update,
  key: string,
  initial: T,
): [T, (value: T) => void] {
  const value = (state.draft[key] as T) ?? initial;
  return [
    value,
    (value: T) => {
      void update((s) => ({ ...s, draft: { ...s.draft, [key]: value } }));
    },
  ];
}
/** A warning panel. It is always shown while its condition holds (hiding and folding were removed). */
export function Warning({
  title,
  children,
  className = '',
  label,
}: {
  id: string;
  title: string;
  /** Kept for callers; warnings are no longer hidden per version. */
  version?: unknown;
  children: ReactNode;
  className?: string;
  label?: string;
}) {
  return (
    <section className={`warning my-5 rounded-card border border-warning-line bg-warning-bg game:border-2 game:shadow-[6px_6px_0_var(--accent)] px-6 py-5 text-warning wrap-anywhere [&_h3]:[color:inherit] [&_li]:text-[12px] [&_p]:text-[12px] [&_p]:[color:inherit] [&_small]:[color:inherit] ${className}`} aria-label={label ?? title}>
      <h3 className="m-0 font-semibold">{title}</h3>
      <div className="warning-content mt-3">{children}</div>
    </section>
  );
}

const quantityWarning = 'quantity-warning font-bold text-error';

export function ProgressValue({ value, layout = 'inline-flex flex-wrap items-baseline gap-x-2.5 gap-y-1', className = '', strongClassName = '', tone = '' }: {
  value: ReturnType<typeof progressView> & { complete?: boolean };
  /** Display of the value; a calendar card shows it as one truncated line. */
  layout?: string;
  /** Layout from the screen that shows the value. */
  className?: string;
  /** Size and layout of the main quantity on that screen. */
  strongClassName?: string;
  /** Text color of the main quantity; a warning color takes priority. */
  tone?: string;
}) {
  const alert = value.warning && !value.hasReport;
  return (
    <span className={`progress-value ${layout} tabular-nums ${className}`}>
      {/* Completion is the accent color of the number itself, not an extra mark. */}
      <strong className={`${strongClassName} ${alert ? quantityWarning : value.complete ? 'text-accent' : tone}`.trim() || undefined}>
        {value.text}
      </strong>
      {value.supplement && <span className={value.warning ? quantityWarning : undefined}>{value.supplement}</span>}
    </span>
  );
}

/** One option of the segmented switch; constant weight, elevated surface active state in both light and dark. */
const switchOption = (active: boolean) =>
  `min-h-11 min-w-11 max-w-full rounded-[6px] [border:0] px-3.5 py-2 text-[.9375rem] font-semibold whitespace-normal wrap-anywhere ${
    active ? 'active bg-surface text-ink [box-shadow:var(--shadow-card)] hover:enabled:bg-surface' : 'bg-transparent text-muted hover:enabled:bg-surface/65 hover:enabled:text-ink'}`;

/** Game UI: the current view is a slanted ink plate with a signal-color shadow. */
const switchGameOption = (active: boolean) =>
  `min-h-11 min-w-11 max-w-full -skew-x-[10deg] rounded-none [border:0] px-3.5 py-[9px] text-[1rem] font-black whitespace-normal wrap-anywhere ${
    active ? 'active bg-ink text-surface shadow-[3px_3px_0_var(--accent)]' : 'bg-transparent text-ink'}`;

export function ScheduleViewSwitch({ calendar, onSwitch }: { calendar: boolean; onSwitch: () => void }) {
  const game = useGameUi();
  const button = game ? switchGameOption : switchOption;
  return <div className={`ms-auto flex max-w-full flex-wrap whitespace-nowrap max-[600px]:ms-0 ${game ? 'gap-1 p-1' : 'gap-1 rounded-[10px] border border-line bg-page p-1'}`} role="group" aria-label="予定の表示切替">
    <button className={button(!calendar)} data-return-focus="schedule-week" aria-pressed={!calendar} onClick={() => { if (calendar) onSwitch(); }}>週間予定</button>
    <button className={button(calendar)} data-return-focus="schedule-calendar" aria-pressed={calendar} onClick={() => { if (!calendar) onSwitch(); }}>カレンダー表示</button>
  </div>;
}

/** Unplaced study; the week view shows it as a plain list above the days. */
export function ShortfallDetails({ state, onReview, inWeek = false }: { state: AppState; onReview?: () => void; inWeek?: boolean }) {
  const shortfalls = state.plan?.shortfalls ?? [];
  if (!shortfalls.length) return null;
  const minutes = shortfalls.reduce((sum, item) => sum + item.minutes, 0);
  return (
    <section className={`shortfall-summary mx-0 ${inWeek ? 'mt-3 mb-4 rounded-card border border-warning-line bg-warning-bg px-5 py-4 text-warning game:mb-1 game:rounded-none game:border-0 game:bg-transparent game:p-0 game:text-ink' : 'mt-5 mb-5 rounded-card border border-warning-line bg-warning-bg px-6 py-5 text-warning game:mb-0 game:rounded-none game:border-0 game:border-t game:border-t-line game:bg-transparent game:px-0 game:pt-3.5 game:pb-0 game:text-ink'}`} aria-label="未配置の学習">
      <h2 className={`mx-0 mt-0 mb-2 font-semibold ${inWeek ? 'text-[1rem]' : 'text-[14px]'}`}>
        未配置 {shortfalls.length}件・{duration(minutes).replace(' ', '')}
      </h2>
      <ul className={`mx-0 mt-0 list-none p-0 ${inWeek ? 'mb-0' : 'mb-3.5'}`}>
        {shortfalls.map((item) => (
          <li className={inWeek ? 'py-1' : 'border-b border-warning-line/40 py-2 last:border-b-0 game:border-b-line'} key={`${item.materialId}/${item.round}`}>
            <div className="flex items-baseline justify-between gap-2.5">
              <span className={`wrap-anywhere ${inWeek ? 'min-w-0' : ''}`}>
                {state.settings.materials.find((material) => material.id === item.materialId)
                  ?.name ?? item.materialId}{' '}
                · {item.round + 1}周目
              </span>
              <strong className="whitespace-nowrap tabular-nums">{item.count}{materialUnit(state.settings.materials.find((material) => material.id === item.materialId)?.unit)}</strong>
            </div>
            <p className="mx-0 mt-1 mb-0 text-[.875rem] [color:inherit] game:text-muted">{item.reason}</p>
          </li>
        ))}
      </ul>
      {onReview && <button onClick={onReview}>予定を確認</button>}
    </section>
  );
}
