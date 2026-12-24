import initialData from './initialState.json' with { type: 'json' };
export type DateKey = string;
export interface Exam {
  id: string;
  name: string;
  start: DateKey;
  target: DateKey;
  /** Legacy priority fallback (1..3); new plans prioritize per Material and default Exam.priority to 2. */
  priority: number;
  color: string;
  reviewDays: number;
}
export interface Round {
  completed: number;
  /** Estimated minutes per question, independently configured for each round. */
  minutes: number;
}
/** Resizes the rounds to `count`; new rounds start uncompleted at `defaultMinutes` per question. */
export const resizeRounds = (rounds: Round[], count: number, defaultMinutes: number): Round[] =>
  Array.from({ length: count }, (_, i) => rounds[i] ?? { completed: 0, minutes: defaultMinutes });
export interface Material {
  id: string;
  examId: string;
  name: string;
  /** Existing materials are questions; preserve distinct units when present in imported data. */
  unit?: string;
  total: number;
  order: number;
  /** Optional scheduling priority (1=low, 2=normal, 3=high); falls back to exam.priority or 2. */
  priority?: number;
  rounds: Round[];
  /** With terms enabled, studied every day in parallel instead of joining a term. */
  outsideTerms?: boolean;
}
export interface WindowRule {
  id: string;
  name: string;
  from: DateKey;
  to: DateKey;
  weekdays: number[];
  start: number;
  end: number;
  kind: 'study' | 'class' | 'busy';
}
export interface Exception {
  id: string;
  name: string;
  date: DateKey;
  start: number;
  end: number;
}
export interface ClassCancellation {
  id: string;
  from: DateKey;
  to: DateKey;
  /** Omitted means every class; selected IDs remain inert if their class is later deleted. */
  classIds?: string[];
}
export type ScheduleKind = 'class' | 'busy' | 'exception';
export type ScheduleAnswer = 'none' | 'deferred' | 'registered';
export type MealKey = 'breakfast' | 'lunch' | 'dinner';
export interface Meal {
  start: number;
  duration: number;
}
export const mealKeys: MealKey[] = ['breakfast', 'lunch', 'dinner'];
export const mealNames: Record<MealKey, string> = {
  breakfast: '朝食',
  lunch: '昼食',
  dinner: '夕食',
};
const priorityNames = ['', '低い', 'ふつう', '高い'] as const;
export const priorityName = (priority: number) => priorityNames[priority] ?? String(priority);
export const materialPriority = (
  material: Pick<Material, 'priority'>,
  exam?: Pick<Exam, 'priority'>,
): number => material.priority ?? exam?.priority ?? 2;
export const defaultMeals: Record<MealKey, Meal> = {
  breakfast: { start: 480, duration: 45 },
  lunch: { start: 720, duration: 45 },
  dinner: { start: 1140, duration: 45 },
};
export interface Settings {
  commute?: Commute;
  meals?: Partial<Record<MealKey, Meal>>;
  classTransition?: number;
  scheduleAnswers?: Partial<Record<ScheduleKind, ScheduleAnswer>>;
  exams: Exam[];
  materials: Material[];
  windows: WindowRule[];
  exceptions: Exception[];
  classCancellations?: ClassCancellation[];
  /** Legacy daily limit, retained only for reading older saved data. Not used in new plans. */
  focus?: number;
  block: number;
  minimumSessionMinutes?: number;
  preferredSessionMinutes?: number;
  rest: number;
  buffer: number;
  /** Materials studied together in one term. Omitted means no term limit. */
  parallelMaterials?: number;
  periods: number[];
}
export interface Commute {
  enabled: boolean;
  from: DateKey;
  to: DateKey;
  mode: 'classDays' | 'weekdays';
  weekdays: number[];
  outboundMinutes: number;
  returnMinutes: number;
  departureTimesConfirmed?: boolean;
  outboundStart: number;
  returnStart: number;
}
export interface Progress {
  id: string;
  date: DateKey;
  materialId: string;
  round: number;
  count: number;
  cancelled: boolean;
  createdAt: string;
  updatedAt: string;
}
export interface Session {
  allocationReason?: 'final-remainder' | 'deadline';
  id: string;
  date: DateKey;
  start: number;
  end: number;
  examId: string;
  materialId: string;
  round: number;
  count: number;
  fixed: boolean;
  kind: 'study' | 'review';
}
export interface Capacity {
  blocks?: Interval[];
  date: DateKey;
  free: number;
  focus: number;
  /** Daily physical capacity after breaks. Weekly buffer ceilings are calculated separately. */
  allocatable: number;
  slots: Interval[];
}
export interface Shortfall {
  materialId: string;
  round: number;
  count: number;
  minutes: number;
  reason: string;
}
export interface Plan {
  /** Materials explicitly approved for daily balancing on later progress edits. */
  dailyBalanceMaterialIds?: string[];
  /** Preserved comparison slots explicitly released from future work and capacity. */
  comparisonSessionIds?: string[];
  /** Explicit restart boundary; ordinary adjustment must not allocate before it. */
  allocationStart?: DateKey;
  /** A restart from today that kept today's passed slots as today's work (not a boundary day). */
  keepsTodayBeforeStart?: true;
  approvedAt?: string;
  calculationVersion?: number;
  notBefore?: number;
  settingsSnapshot?: Settings;
  settingsUpdatedAt?: string;
  id: string;
  createdAt: string;
  sessions: Session[];
  capacities: Capacity[];
  shortfalls: Shortfall[];
  conflicts: string[];
  from: DateKey;
  /** Immutable basis used to recompute progress reflection after correction/cancellation. */
  progressBaseline?: PlanProgressBaseline;
  /** Reversible allocation basis for ordinary progress edits; manual replanning replaces it. */
  adjustmentBasis?: {
    date: DateKey;
    records: Record<string, number>;
    sessions: Session[];
  };
  /** Tenth-minutes of today's recorded surplus already spent on partial offsets on `date`. */
  todayOffsetUsed?: {
    date: DateKey;
    tenths: number;
  };
  /** A history plan reduced to the days still needed; it cannot be restored. */
  compacted?: true;
}
export interface PlanProgressBaseline {
  records: Record<string, number>;
  sessions: Record<string, { count: number; end: number }>;
  shortfalls: Record<string, { count: number; minutes: number; reason: string }>;
}
export interface Proposal {
  /** Preconditions captured for an explicit allocation operation. */
  basis?:
    | { date: DateKey; sourceFingerprint: string; kind: 'restart' }
    | {
        kind: 'remaining-adjustment';
        purpose?: 'past-only' | 'balance-future';
        balanceMaterialIds?: string[];
        allowLowerPriorityReduction?: boolean;
        date: DateKey;
        sourceFingerprint: string;
        from: DateKey;
        targets: RemainingAdjustmentTarget[];
        summary: {
          materialId: string;
          round: number;
          count: number;
          sessionIds: string[];
          includeUnplaced: boolean;
        }[];
        affectedSessionIds: string[];
      };
  settingsBase?: Settings;
  plan: Plan;
  basedOn: string | null;
  reason: string;
  unreported: string[];
}
export type RemainingAdjustmentTarget =
  { kind: 'session'; sessionId: string } | { kind: 'shortfall'; materialId: string; round: number };
export type CalendarView = 'month' | 'week' | 'list';
export type CalendarDensity = 'compact' | 'standard' | 'detailed';
/** Daily display annotations only; never subtract these from study capacity. */
export type OutsideTime = Partial<Record<'sleep' | 'bath', { start: number; duration: number }>>;
export interface OutsideLabel {
  start: number;
  end: number;
  title: string;
}
export interface WindowSize {
  width: number;
  height: number;
}
export const DEFAULT_UI_CONTRAST = 90;
export const DEFAULT_GLASS_OPACITY = 80;
export const clampUiContrast = (value?: number) =>
  Math.min(140, Math.max(60, Math.round((value ?? DEFAULT_UI_CONTRAST) / 5) * 5));
export const clampGlassOpacity = (value?: number) =>
  Math.min(100, Math.max(30, Math.round((value ?? DEFAULT_GLASS_OPACITY) / 5) * 5));

export interface AppState {
  /** Login bonus and study points; absent until the first record after the feature arrived. */
  rewards?: import('./rewards').Rewards;
  /** Screen Time passcode kept hidden until an unlocked Sunday (game UI only, opt-in). */
  screenTime?: import('./screenTime').ScreenTimeLock;
  /** Per day, the planned rows the user chose to cover with that day's extra work (counts for the day's clear only). */
  dayOffsets?: Record<string, import('./todayProgress').DayOffset[]>;
  studyNote?: { nextTerm: string; memo: string };
  studyDayBaselines?: Record<string, StudyDayBaseline>;
  outsideLabels?: Record<string, OutsideLabel[]>;
  outsideTime?: OutsideTime;
  resetBackup?: AppState;
  settingsUpdatedAt?: string;
  theme?: 'mint' | 'sky' | 'lime';
  appearance?: 'light' | 'dark' | 'system';
  /** Legacy display field kept for reading/backup compatibility with retired Game UI saves. */
  uiStyle?: 'fresh' | 'game';
  /** Base text size: standard (14px) or large (16px). Display only. */
  textScale?: 'standard' | 'large';
  /** Fresh-UI contrast percentage (60–140, default 90). Display only. */
  uiContrast?: number;
  /** Fresh-UI glass surface opacity percentage (30–100, default 80). Display only. */
  glassOpacity?: number;
  sidebarCollapsed?: boolean;
  windowSize?: WindowSize;
  calendarDensity?: Partial<Record<CalendarView, CalendarDensity>>;
  ignoredWarnings?: Record<string, { title: string; version: string; ignoredAt: string }>;
  warningExpanded?: Record<string, boolean>;
  settings: Settings;
  draft: Record<string, unknown>;
  step: number;
  records: Progress[];
  plan: Plan | null;
  history: Plan[];
  proposal: Proposal | null;
}
export interface Envelope {
  revision: number;
  data: AppState;
}
export interface StudyDayBaseline {
  planId: string;
  rows: {
    materialId: string;
    round: number;
    examId: string;
    name: string;
    unit: string;
    count: number;
  }[];
}
export type Interval = [number, number];
export const uid = () => {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  // LAN HTTP does not expose randomUUID; getRandomValues still supplies secure bytes.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};
/** The local calendar date of a moment, as YYYY-MM-DD. */
export const localDateKey = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const today = () => localDateKey(new Date());
export const addDays = (date: string, days: number) => {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
/** A real calendar date written as YYYY-MM-DD. */
export const isDateKey = (value: unknown): value is string => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T12:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
};
export const weekday = (date: string) => new Date(`${date}T12:00:00Z`).getUTCDay();
export const clock = (minutes: number) =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(Math.floor(minutes % 60)).padStart(2, '0')}`;
export const minutes = (time: string) => {
  const [h, m] = time.split(':').map(Number);
  return h * 60 + m;
};
export const initialState = (): AppState => structuredClone(initialData);
export function completed(state: AppState, materialId: string, round: number) {
  const m = state.settings.materials.find((m) => m.id === materialId);
  return (
    (m?.rounds[round]?.completed ?? 0) +
    state.records
      .filter((r) => !r.cancelled && r.materialId === materialId && r.round === round)
      .reduce((n, r) => n + r.count, 0)
  );
}
export function remaining(state: AppState, materialId: string, round: number) {
  return (
    (state.settings.materials.find((m) => m.id === materialId)?.total ?? 0) -
    completed(state, materialId, round)
  );
}
export function reported(state: AppState, date: string, materialId: string, round: number) {
  return state.records.some(
    (r) => !r.cancelled && r.date === date && r.materialId === materialId && r.round === round,
  );
}
export function actual(state: AppState, date: string, materialId: string, round: number) {
  return state.records
    .filter(
      (r) => !r.cancelled && r.date === date && r.materialId === materialId && r.round === round,
    )
    .reduce((n, r) => n + r.count, 0);
}

export function resetSetup(state: AppState, all = false): AppState {
  if (!all)
    return {
      ...state,
      draft: {
        ...state.draft,
        guided: undefined,
        numberEdits: Object.fromEntries(
          Object.entries((state.draft.numberEdits ?? {}) as Record<string, unknown>).filter(
            ([key]) => !key.startsWith('setup/') && !key.startsWith('meals/'),
          ),
        ),
        'outside-sleep': undefined,
        'outside-bath': undefined,
        mealStep: 0,
        mealClock: undefined,
      },
      step: 0,
    };
  const backup = structuredClone(state);
  delete backup.resetBackup;
  return {
    ...initialState(),
    theme: state.theme,
    appearance: state.appearance,
    uiStyle: state.uiStyle,
    textScale: state.textScale,
    uiContrast: state.uiContrast,
    glassOpacity: state.glassOpacity,
    // The phone keeps its passcode across a reset, so the app must keep it too.
    screenTime: state.screenTime,
    sidebarCollapsed: state.sidebarCollapsed,
    windowSize: state.windowSize,
    calendarDensity: state.calendarDensity,
    settingsUpdatedAt: new Date().toISOString(),
    resetBackup: backup,
  };
}
export function restoreReset(state: AppState): AppState {
  if (!state.resetBackup) throw new Error('復元できる初期化前のデータがありません。');
  return structuredClone(state.resetBackup);
}

export const examColors = [
  { value: '#ad1457', name: 'ラディッキオ' },
  { value: '#f4511e', name: 'ミカン' },
  { value: '#e4c441', name: 'シトロン' },
  { value: '#0b8043', name: 'バジル' },
  { value: '#3f51b5', name: 'ブルーベリー' },
  { value: '#8e24aa', name: 'ブドウ' },
  { value: '#d81b60', name: 'サクラ' },
  { value: '#ef6c00', name: 'カボチャ' },
  { value: '#c0ca33', name: 'アボカド' },
  { value: '#009688', name: 'ユーカリ' },
  { value: '#7986cb', name: 'ラベンダー' },
  { value: '#795548', name: 'ココア' },
  { value: '#d50000', name: 'トマト' },
  { value: '#f09300', name: 'マンゴー' },
  { value: '#7cb342', name: 'ピスタチオ' },
  { value: '#039be5', name: 'ピーコック' },
  { value: '#b39ddb', name: 'フジ' },
  { value: '#616161', name: 'グラファイト' },
  { value: '#e67c73', name: 'フラミンゴ' },
  { value: '#f6bf26', name: 'バナナ' },
  { value: '#33b679', name: 'セージ' },
  { value: '#4285f4', name: 'コバルト' },
  { value: '#9e69af', name: 'アメジスト' },
  { value: '#a79b8e', name: 'バーチ' },
] as const;

function hexChannelLuminance(byte: number): number {
  const srgb = byte / 255;
  return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
}

export function hexLuminance(hex: string): number {
  const clean = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return 0;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return 0.2126 * hexChannelLuminance(r) + 0.7152 * hexChannelLuminance(g) + 0.0722 * hexChannelLuminance(b);
}

const DARK_INK_LUMINANCE = hexLuminance('#141311');

export function contrastTextOn(hex: string): '#ffffff' | '#141311' {
  const bg = hexLuminance(hex);
  const onWhite = 1.05 / (bg + 0.05);
  const onDark = (bg + 0.05) / (DARK_INK_LUMINANCE + 0.05);
  return onWhite >= onDark ? '#ffffff' : '#141311';
}

export function parseNumberInput(
  text: string,
  min?: number | string,
  max?: number | string,
  step: number | string = 1,
): number {
  const raw = text.trim();
  if (!raw) throw new Error('数値を入力してください。空欄のまま確定できません。');
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(raw) || !Number.isFinite(Number(raw)))
    throw new Error('数値を入力してください。');
  const value = Number(raw);
  if (step !== 'any') {
    const size = Number(step);
    const offset = min === undefined ? 0 : Number(min);
    if (size > 0 && Math.abs((value - offset) / size - Math.round((value - offset) / size)) > 1e-7)
      throw new Error(size === 1 ? '整数で入力してください。' : `${size}単位で入力してください。`);
  }
  if (min !== undefined && value < Number(min)) throw new Error(`${min}以上で入力してください。`);
  if (max !== undefined && value > Number(max)) throw new Error(`${max}以下で入力してください。`);
  return value;
}
