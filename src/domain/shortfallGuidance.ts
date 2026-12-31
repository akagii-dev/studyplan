import type { Shortfall } from './model';

type CauseKind =
  | 'no-window'
  | 'deadline'
  | 'block'
  | 'buffer'
  | 'fixed'
  | 'capacity'
  | 'general'
  | 'chain';

const GUIDANCE: Record<CauseKind, string> = {
  'no-window': '勉強できる時間枠を追加してください。',
  deadline: '目標日か開始日を見直してください。',
  block: '連続学習時間か1問あたりの時間を見直してください。',
  buffer: '余裕率を下げるか、学習枠を増やしてください。',
  fixed: '固定予定を見直すか、計画を仕切り直してください。',
  capacity: '学習枠を増やすか、余裕率・教材量を見直してください。',
  general: '学習枠・余裕率・教材量を見直してください。',
  chain: '先行教材の順や学習枠を見直してください。',
};

const CAUSE_PRIORITY: readonly CauseKind[] = [
  'no-window',
  'deadline',
  'block',
  'buffer',
  'fixed',
  'capacity',
  'general',
  'chain',
];

function classifyReason(reason: string): CauseKind {
  if (/学習可能枠がありません/.test(reason)) return 'no-window';
  if (/学習できる日がありません|期限.*過ぎ|期限後/.test(reason)) return 'deadline';
  if (/連続学習枠|連続枠/.test(reason)) return 'block';
  if (/週の割当上限/.test(reason)) return 'buffer';
  if (/後続の/.test(reason)) return 'fixed';
  if (/空き枠|未配置です|足りません/.test(reason)) return 'capacity';
  if (/先行する|前の周回/.test(reason)) return 'chain';
  return 'general';
}

/** Distill multiple unplaced shortfall reasons into one concise next action for UI notices. */
export function summarizeShortfalls(shortfalls: readonly Pick<Shortfall, 'reason'>[]): string {
  if (!shortfalls.length) return '';
  const causes = shortfalls.map((item) => classifyReason(item.reason));
  const primary = causes.filter((cause) => cause !== 'chain');
  const pool = primary.length ? primary : causes;
  const top = CAUSE_PRIORITY.find((kind) => pool.includes(kind)) ?? 'general';
  return GUIDANCE[top];
}
