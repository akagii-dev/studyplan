export type Page =
  | 'dashboard'
  | 'future'
  | 'history'
  | 'settings'
  | 'commute'
  | 'today'
  | 'setup'
  | 'addExam'
  | 'addMaterial'
  | 'exams'
  | 'materials'
  | 'organize'
  | 'availability'
  | 'focus'
  | 'calendar'
  | 'progress'
  | 'backup'
  | 'replan';

/** Primary screen navigation items (`name` is shown in DuskShell and serves as the accessible name). */
export const navigation = [
  { id: 'dashboard', name: '今日' },
  { id: 'future', name: '今後の予定' },
  { id: 'history', name: '記録履歴' },
  { id: 'settings', name: '設定' },
] as const;

export const pageNames: Record<Page, string> = {
  dashboard: '今日',
  future: '今後の予定',
  history: '記録履歴',
  settings: '設定',
  commute: '通学時間',
  today: '今日のスケジュール',
  setup: '初期設定',
  addExam: '試験を追加',
  addMaterial: '教材を追加',
  exams: '試験・目標',
  materials: '教材・進捗',
  organize: '配分・組み替え',
  availability: '時間枠・時間割',
  focus: '連続時間・余裕率',
  calendar: '詳細カレンダー',
  progress: '予定外・過去日の記録',
  backup: 'バックアップ',
  replan: '計画案の確認',
};
