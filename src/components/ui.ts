/**
 * Utility lists for patterns that several screens share. The plain class names
 * (`choices`, `wizard-options`, `question-card`, …) stay as hooks for screen context and tests.
 */

/** A row of option buttons. */
export const choices = 'choices flex flex-wrap gap-2 [&_button]:min-w-10';

/** Large option buttons, such as the buffer percentages. */
export const choicesLarge =
  'choices large my-[22px] flex flex-wrap gap-2 [&_button]:min-h-20 [&_button]:min-w-[95px] [&_button]:flex-col [&_button]:rounded-control [&_button]:text-[20px] [&_small]:text-[12px]';

/** A vertical list of answer buttons in the guided questions. */
export const wizardOptions =
  'wizard-options flex flex-col gap-3 [&>button]:min-h-[54px] [&>button]:justify-start [&>button]:rounded-control [&>button]:px-5 [&>button]:py-4 [&>button]:text-[14px] [&>button.primary]:justify-center [&>button.primary]:rounded-pill';

/** The box that repeats the answers before they are saved (borderless recessed well in Dusk). */
export const answerSummary =
  'mb-[22px] rounded-control bg-soft px-6 py-[21px] game:rounded-none game:border game:border-line [&_.row]:px-0 [&_.row]:py-[9px] [&_.row]:text-[13px] [&_h3]:text-[17px] [&_input]:max-w-[155px] [&_input]:p-[7px] [&_p]:mx-0 [&_p]:my-2 [&_p]:text-[13px]';

/** One guided question: title, answer and footer stacked to fill the card. */
export const questionCard =
  'question-card flex min-h-[385px] flex-col [&_h2]:mx-0 [&_h2]:mt-[13px] [&_h2]:mb-2.5 [&_h2]:text-[25px] [&_h2]:leading-[1.55] max-[1000px]:[&_h2]:text-[22px]';

/** Back and next buttons under a question; the back button is a quiet text button. */
export const questionFooter =
  'question-footer mt-auto flex justify-between border-t border-t-line pt-[22px] [&>button:first-child]:ps-0 [&>button:first-child:enabled]:border-transparent [&>button:first-child:enabled]:bg-transparent [&>button:first-child:enabled]:text-muted';

/** Two columns, the second narrower; one column in a narrow container. */
export const split =
  'split grid grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)] gap-6 [align-items:start] max-[1150px]:gap-[18px] @max-[680px]:grid-cols-[minmax(0,1fr)]';

/** A quiet inline meta label (unboxed in Dusk to avoid pill clutter). */
export const badge = 'badge rounded-control bg-soft px-2 py-0.5 text-[12px] text-muted';

/** A checkbox with its label on one line. */
export const check = 'check flex items-center gap-2.5 text-[13px]';

/** Inline confirmation before deleting: question and buttons. */
export const deleteConfirm = 'flex flex-wrap items-center gap-1.5 [&_span]:text-[12px]';

/** A borderless icon-only edit button that still shows the hover state. */
export const iconButton = 'p-1.5 rounded-control enabled:border-transparent enabled:bg-transparent hover:enabled:border-line hover:enabled:bg-soft';

/** A borderless button in the period navigation (previous, next, today, settings). */
export const periodButton =
  'min-h-11 min-w-11 rounded-control border-0 bg-transparent text-ink hover:enabled:bg-soft active:enabled:bg-accent-soft active:enabled:text-ink';

/** A checkbox that confirms a replacing action, with its statement on one line. */
export const confirmCheck = 'my-4 flex items-center gap-2.5 [&_input]:w-auto';

/** Registration status text; `statusBox` adds the frame when it is not inside a card. */
export const statusText = 'mb-[1.4rem] [&_h3]:mt-0 [&_p]:mx-0 [&_p]:mt-[0.65rem] [&_p]:mb-[1rem]';
export const statusBox = `rounded-card border border-line bg-surface p-[1.2rem] ${statusText}`;

/** The weekly class timetable: heading row, period labels and day buttons. */
export const timetableGrid =
  'timetable mx-0 mt-[15px] mb-[25px] grid items-center text-center @max-[680px]:overflow-x-auto [&>b]:text-[12px] [&>b]:font-medium [&>b]:text-muted [&>div:first-child]:text-[12px] [&>div:first-child]:text-muted';
export const timetableRow =
  'timetable-row contents [&>button]:h-[45px] [&>button]:rounded-control [&>button]:bg-surface [&>button]:text-muted [&>button.class-selected]:border-2 [&>button.class-selected]:border-[var(--busy-border)] [&>button.class-selected]:bg-[var(--busy-bg)] [&>button.class-selected]:text-[var(--busy-ink)] [&>button.class-selected_small]:block [&>button.class-selected_small]:text-[12px] [&>button.class-selected_small]:text-[var(--busy-muted)] [&>button:hover:enabled]:border-ink [&>button:hover:enabled]:bg-soft game:[&>button.class-selected]:border-ink game:[&>button.class-selected]:bg-accent game:[&>button.class-selected]:text-on-accent game:[&>button.class-selected]:shadow-[2px_2px_0_var(--ink)] game:[&>button.class-selected_small]:text-on-accent/90 game:[&>button.class-selected:hover:enabled]:bg-accent-hover game:[&>button.class-selected:hover:enabled]:text-on-accent [&>label]:flex [&>label]:items-center [&>label]:gap-2 [&>label]:text-[12px] [&>label]:whitespace-nowrap [&>label_input]:px-1.5 [&>label_input]:py-[7px]';

/** Tinted exam background surfaces for calendar items using `--exam-color` while preserving strong contrast. */
export const examSurface =
  'bg-[color-mix(in_srgb,var(--exam-color,var(--accent))_18%,var(--surface))]';
export const examSurfaceHover =
  'hover:enabled:bg-[color-mix(in_srgb,var(--exam-color,var(--accent))_28%,var(--surface))]';

/** A calm Dusk notice: pane surface, small status dot, ink title and the fixing action at the end. */
export const notice =
  'flex flex-wrap items-center gap-x-4 gap-y-2 rounded-[14px] bg-surface px-4 py-3 text-[13px] text-ink wrap-anywhere [box-shadow:var(--dusk-pane-shadow)] backdrop-blur-[18px] game:rounded-none game:border-2 game:border-warning-line game:bg-warning-bg game:text-warning game:shadow-[6px_6px_0_var(--accent)] game:backdrop-blur-none';

/** The notice title with its status dot; pair with `noticeDot` and a tone color such as `bg-warning`. */
export const noticeTitle =
  'm-0 flex min-w-0 flex-1 basis-[16rem] items-center gap-2.5 text-[14px] font-semibold text-ink game:[color:inherit]';
export const noticeDot = 'inline-block size-2 shrink-0 rounded-full game:hidden';

/** Detail under a notice title: full width when it holds text, otherwise the actions sit at the end. */
export const noticeBody =
  'flex min-w-0 flex-wrap items-center gap-2 text-muted has-[:is(p,ul,ol,b,small,div)]:basis-full [&_li]:text-[13px] [&_p]:m-0 [&_p]:text-[13px] [&_p]:[color:inherit] game:[color:inherit]';
