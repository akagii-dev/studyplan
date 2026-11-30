import { ReactNode } from 'react';
import { Settings, WindowRule, clock, minutes, uid } from '../../domain/model';
import { Field, Props, weekdays } from '../common';
import { TimetablePreview } from '../TimetablePreview';
import { ClassNames } from '../ClassNames';
import { choices, choicesLarge, timetableGrid, timetableRow } from '../ui';

/**
 * Setting inputs shared by the settings screens, the guided setup and the guided revision.
 * The guided setup passes its own `choice` renderer (the checked option button); the settings
 * screens fall back to the plain toggle button.
 */
export type ChoiceRenderer = (label: string, selected: boolean, action: () => void) => ReactNode;

/** One class period lasts 100 minutes. */
const CLASS_MINUTES = 100;

/** Seven weekday toggles; `onChange` receives the new selection. */
export function WeekdayPicker({
  days,
  onChange,
  choice,
  className = choices,
}: {
  days: number[];
  onChange: (days: number[]) => void;
  choice?: ChoiceRenderer;
  className?: string;
}) {
  return (
    <div className={className}>
      {weekdays.map((label, i) => {
        const selected = days.includes(i);
        const toggle = () => onChange(selected ? days.filter((d) => d !== i) : [...days, i]);
        return (
          choice?.(label, selected, toggle) ?? (
            <button
              key={i}
              aria-pressed={selected}
              className={selected ? 'selected' : ''}
              onClick={toggle}
            >
              {label}
            </button>
          )
        );
      })}
    </div>
  );
}

/** Start and end dates side by side. */
export function DateRangeFields({
  from,
  to,
  onFrom,
  onTo,
  fromLabel = '適用開始日',
  toLabel = '適用終了日',
  minEnd = false,
  fromTarget,
}: {
  from: string;
  to: string;
  onFrom: (value: string) => void;
  onTo: (value: string) => void;
  fromLabel?: string;
  toLabel?: string;
  /** Do not let the end date precede the start date. */
  minEnd?: boolean;
  /** `data-settings-target` of the start date. */
  fromTarget?: string;
}) {
  return (
    <div className="two">
      <Field label={fromLabel}>
        <input
          data-settings-target={fromTarget}
          type="date"
          value={from}
          onChange={(e) => onFrom(e.target.value)}
        />
      </Field>
      <Field label={toLabel}>
        <input
          type="date"
          min={minEnd ? from : undefined}
          value={to}
          onChange={(e) => onTo(e.target.value)}
        />
      </Field>
    </div>
  );
}

/** Start and end times (minutes of the day) side by side. */
export function TimeRangeFields({
  start,
  end,
  onStart,
  onEnd,
  startLabel,
  endLabel,
  startHint,
  endHint,
}: {
  start: number;
  end: number;
  onStart: (value: number) => void;
  onEnd: (value: number) => void;
  startLabel: string;
  endLabel: string;
  startHint?: string;
  endHint?: string;
}) {
  return (
    <div className="two">
      <Field label={startLabel} hint={startHint}>
        <input type="time" value={clock(start)} onChange={(e) => onStart(minutes(e.target.value))} />
      </Field>
      <Field label={endLabel} hint={endHint}>
        <input type="time" value={clock(end)} onChange={(e) => onEnd(minutes(e.target.value))} />
      </Field>
    </div>
  );
}

const sameClass = (w: WindowRule, start: number, from: string, to: string) =>
  w.kind === 'class' && w.start === start && w.from === from && w.to === to;

/** Adds the class cell (weekday × period start) of the timetable, or removes it when present. */
export function toggleClassWindow(
  settings: Settings,
  day: number,
  start: number,
  from: string,
  to: string,
): Settings {
  const existing = settings.windows.find((w) => w.weekdays[0] === day && sameClass(w, start, from, to));
  return {
    ...settings,
    windows: existing
      ? settings.windows.filter((w) => w.id !== existing.id)
      : [
          ...settings.windows,
          {
            id: uid(),
            kind: 'class',
            name: '大学の授業',
            from,
            to,
            weekdays: [day],
            start,
            end: Math.min(1440, start + CLASS_MINUTES),
          },
        ],
  };
}

/** A period start must leave room for the whole class before midnight. */
export const validPeriodStart = (value: number) =>
  Number.isFinite(value) && value >= 0 && value + CLASS_MINUTES <= 1440;

/** Moves a period's start time, carrying the classes of the shown timetable period along. */
export function updatePeriodStart(
  settings: Settings,
  index: number,
  value: number,
  from: string,
  to: string,
): Settings {
  const old = settings.periods[index];
  return {
    ...settings,
    periods: settings.periods.map((p, j) => (j === index ? value : p)),
    windows: settings.windows.map((w) =>
      sameClass(w, old, from, to) ? { ...w, start: value, end: value + CLASS_MINUTES } : w,
    ),
  };
}

/**
 * The weekday × period grid for picking class cells. With `onPeriodStart` each period's start is
 * editable; without it the start is shown as text.
 */
export function TimetableGrid({
  settings,
  from,
  to,
  className,
  empty,
  disabled = false,
  onToggle,
  onPeriodStart,
}: {
  settings: Settings;
  from: string;
  to: string;
  /** Column widths and gaps of the screen. */
  className: string;
  /** Content of a cell without a class. */
  empty: ReactNode;
  disabled?: boolean;
  onToggle: (day: number, start: number) => void;
  onPeriodStart?: (index: number, value: number) => void;
}) {
  return (
    <div className={`${timetableGrid} ${className}`}>
      <div>{onPeriodStart ? '時限 / 開始' : '時限'}</div>
      {[1, 2, 3, 4, 5].map((d) => (
        <b key={d}>{weekdays[d]}</b>
      ))}
      {settings.periods.map((start, i) => (
        <div className={timetableRow} key={i}>
          {onPeriodStart ? (
            <label>
              {i + 1}限
              <input
                aria-label={`${i + 1}限の開始`}
                type="time"
                value={clock(start)}
                onChange={(e) => {
                  const value = minutes(e.target.value);
                  if (validPeriodStart(value)) onPeriodStart(i, value);
                }}
              />
            </label>
          ) : (
            <span>
              {i + 1}限 <small>{clock(start)}</small>
            </span>
          )}
          {[1, 2, 3, 4, 5].map((day) => {
            const selected = settings.windows.some(
              (w) => w.weekdays[0] === day && sameClass(w, start, from, to),
            );
            return (
              <button
                key={day}
                disabled={disabled}
                aria-label={`${weekdays[day]}曜${i + 1}限`}
                aria-pressed={selected}
                className={selected ? 'class-selected' : ''}
                onClick={() => onToggle(day, start)}
              >
                {selected ? (
                  <span>
                    授業<small>学習不可</small>
                  </span>
                ) : (
                  empty
                )}
              </button>
            );
          })}
        </div>
      ))}
    </div>
  );
}

/** The timetable grid with its class names and preview, as shown on both screens. */
export function TimetableEditor({
  state,
  update,
  ...grid
}: Props & {
  from: string;
  to: string;
  className: string;
  empty: ReactNode;
  disabled?: boolean;
  onToggle: (day: number, start: number) => void;
  onPeriodStart?: (index: number, value: number) => void;
}) {
  return (
    <>
      <TimetableGrid settings={state.settings} {...grid} />
      <ClassNames state={state} update={update} from={grid.from} to={grid.to} />
      <TimetablePreview settings={state.settings} from={grid.from} to={grid.to} />
    </>
  );
}

const BUFFERS = [0.1, 0.2, 0.3];

/** 10% / 20% / 30% / other with the free percentage input. */
export function BufferSelector({
  buffer,
  other,
  onOther,
  onBuffer,
  choice,
}: {
  buffer: number;
  other: boolean;
  onOther: (other: boolean) => void;
  onBuffer: (buffer: number) => void;
  choice?: ChoiceRenderer;
}) {
  const pick = (b: number) => () => {
    onOther(false);
    onBuffer(b);
  };
  return (
    <>
      <div className={choicesLarge}>
        {BUFFERS.map((b) =>
          choice ? (
            choice(`${b * 100}%${b === 0.2 ? '（初期値）' : ''}`, !other && buffer === b, pick(b))
          ) : (
            <button key={b} className={!other && buffer === b ? 'selected' : ''} onClick={pick(b)}>
              {Math.round(b * 100)}%{b === 0.2 && <small>初期値</small>}
            </button>
          ),
        )}
        {choice ? (
          choice('その他', other, () => onOther(true))
        ) : (
          <button className={other ? 'selected' : ''} onClick={() => onOther(true)}>
            その他
          </button>
        )}
      </div>
      {other && (
        <Field label="余裕率（%）">
          <input
            type="number"
            min="0"
            max="99"
            value={Math.round(buffer * 100)}
            onChange={(e) => onBuffer(+e.target.value / 100)}
          />
        </Field>
      )}
    </>
  );
}

/** Preset buttons plus a number input for the same value (guided setup questions). */
export function PresetNumberField({
  presets,
  suffix,
  value,
  onChange,
  choice,
  label,
  min,
  max,
}: {
  presets: number[];
  suffix: string;
  value: number;
  onChange: (value: number) => void;
  choice: ChoiceRenderer;
  label: string;
  min: number;
  max?: number;
}) {
  return (
    <>
      <div className={choices}>
        {presets.map((n) => choice(`${n}${suffix}`, value === n, () => onChange(n)))}
      </div>
      <Field label={label}>
        <input
          type="number"
          min={min}
          max={max}
          value={value}
          onChange={(e) => onChange(+e.target.value)}
        />
      </Field>
    </>
  );
}
