import { clock, WindowRule } from '../domain/model';
import { Field, Props, weekdays } from './common';
const sortedWeekdays = (days: number[]) =>
  [...days].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
function sortedClasses(windows: WindowRule[], from?: string, to?: string) {
  return windows
    .filter((w) => w.kind === 'class' && (!from || w.from === from) && (!to || w.to === to))
    .map((w) => ({ ...w, weekdays: sortedWeekdays(w.weekdays) }))
    .sort(
      (a, b) =>
        (((a.weekdays[0] ?? 1) + 6) % 7) - (((b.weekdays[0] ?? 1) + 6) % 7) ||
        a.start - b.start ||
        a.end - b.end ||
        a.from.localeCompare(b.from) ||
        a.to.localeCompare(b.to) ||
        a.id.localeCompare(b.id),
    );
}
export function ClassNames({ state, update, from, to }: Props & { from?: string; to?: string }) {
  const classes = sortedClasses(state.settings.windows, from, to);
  if (!classes.length) return null;
  return (
    <div className="class-names mx-0 my-5 rounded-[12px] border border-line bg-surface p-[18px]">
      <h3>授業名を付けますか？（任意）</h3>
      {classes.map((w) => (
        <Field
          key={w.id}
          label={`${w.weekdays.map((d) => weekdays[d]).join('・')} ${clock(w.start)}〜${clock(w.end)}の授業名（任意）`}
        >
          <input
            value={w.name === '大学の授業' ? '' : w.name}
            placeholder="例：経済学"
            onChange={(e) =>
              void update((s) => ({
                ...s,
                settings: {
                  ...s.settings,
                  windows: s.settings.windows.map((x) =>
                    x.id === w.id ? { ...x, name: e.target.value } : x,
                  ),
                },
              }))
            }
          />
        </Field>
      ))}
    </div>
  );
}
