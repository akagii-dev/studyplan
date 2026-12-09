import { useState } from 'react';
import { Props } from '../components/common';
import { AppState, mealKeys, mealNames } from '../domain/model';
import { validateSettings } from '../domain/planning';
import {
  answerSchedule,
  scheduleCount,
  scheduleInfo,
  scheduleKinds,
  scheduleStatus,
  setupIssues,
} from '../domain/setupIssues';
import { demoMode } from '../runtime';
import { desktopLanAvailable } from '../desktopLan';
import { LanSharing } from '../components/LanSharing';
import { Page } from './navigation';
import { useUiSwitch } from './uiStyle';

export type AvailabilityTarget = 'study' | 'busy' | 'class' | 'exception' | 'meals';

const sections: { title: string; pages: { page: Page; label: string }[] }[] = [
  {
    title: 'その他の設定',
    pages: [
      { page: 'setup', label: '初期設定' },
      { page: 'focus', label: '連続時間・余裕率' },
      { page: 'commute', label: '通学時間' },
    ],
  },
  {
    title: '確認・管理',
    pages: [
      { page: 'today', label: '今日のスケジュール' },
      { page: 'replan', label: '計画案の確認' },
      { page: 'backup', label: 'バックアップ' },
    ],
  },
];

/** One row of the settings list; a row that needs fixing is marked in the error color. */
const settingsRow = (error = false) =>
  `grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 border-b border-b-line py-2.5 max-[700px]:grid-cols-[minmax(0,1fr)] max-[700px]:gap-1.5 [&_b]:text-[14px] [&_span]:text-[12px] [&_small]:text-[12px] [&_button]:min-h-11 [&_button:enabled]:border-control [&_button:enabled]:text-ink max-[700px]:[&>button]:[justify-self:start] [&_details]:text-[12px] [&_details]:text-muted [&_details_summary]:w-fit [&_details_summary]:cursor-pointer [&_details_p]:my-1 [&_details_ul]:my-1 [&_details_ul]:ps-[18px] ${
    error ? 'border-s-[3px] border-s-error ps-2.5 [&_span]:text-error [&_small]:text-error' : '[&_span]:text-muted [&_small]:text-muted'}`;
const rowLabel = 'grid min-w-0 gap-0.5';
const rowActions = 'flex gap-1.5 max-[700px]:flex-wrap max-[700px]:[justify-self:start]';

export function SettingsHub({
  state,
  update,
  navigate,
  addExam,
  addMaterial,
  editItem,
  openAvailability,
  generate,
}: Props & {
  navigate: (page: Page) => void;
  addExam: () => void;
  addMaterial: () => void;
  editItem: (kind: 'exam' | 'material', id: string) => void;
  openAvailability: (target: AvailabilityTarget, windowId?: string) => void;
  generate: () => void;
}) {
  const ui = useUiSwitch();
  const [attempted, setAttempted] = useState(false);
  const issues = setupIssues(state.settings);
  const missing = issues.filter((issue) => issue.severity === 'error');
  const validationErrors = validateSettings(state.settings);
  const missingMeals = mealKeys.filter((key) => !state.settings.meals?.[key]);
  const gaps = issues.filter((issue) => issue.studyGap);
  const warningFor = (id: string) => issues.find((entry) => entry.id === id);
  const checkAndGenerate = () => {
    setAttempted(true);
    if (missing.length || validationErrors.length) {
      document.getElementById('settings-plan-check')?.scrollIntoView({ block: 'start' });
      return;
    }
    generate();
  };
  const setScheduleNone = (kind: (typeof scheduleKinds)[number]) =>
    void update((current) => answerSchedule(current, kind, 'none')).catch(() => {});
  const studyCount = state.settings.windows.filter((window) => window.kind === 'study').length;
  const invalidExam = state.settings.exams.find((exam) =>
    validationErrors.some((message) => message.startsWith(`${exam.name || '試験'}：`)));
  const invalidMaterial = state.settings.materials.find((material) =>
    validationErrors.some((message) => message.startsWith(`${material.name || '教材'}：`)));
  const invalidStudy = state.settings.windows.find((window) => window.kind === 'study' &&
    validationErrors.some((message) => message.startsWith(`${window.name}：`)));
  const readyCount = Number(!!state.settings.exams.length && !invalidExam) +
    Number(!!state.settings.materials.length && !invalidMaterial) +
    Number(!!studyCount && !invalidStudy);
  const attentionCount = Number(!!missingMeals.length) +
    scheduleKinds.filter((kind) => ['unknown', 'deferred'].includes(scheduleStatus(state.settings, kind))).length +
    gaps.length;
  const fixValidation = (message: string) => {
    const exam = state.settings.exams.find((item) => message.startsWith(`${item.name || '試験'}：`));
    if (exam) return editItem('exam', exam.id);
    const material = state.settings.materials.find((item) => message.startsWith(`${item.name || '教材'}：`));
    if (material) return state.settings.exams.length ? editItem('material', material.id) : addExam();
    const window = state.settings.windows.find((item) => message.startsWith(`${item.name}：`));
    if (window) return openAvailability(window.kind === 'class' ? 'class' : window.kind === 'study' ? 'study' : 'busy', window.id);
    const exception = state.settings.exceptions.find((item) => message.startsWith(`${item.name}：`));
    if (exception) return openAvailability('exception', exception.id);
    if (message.includes('食事')) return openAvailability('meals');
    if (message.includes('授業前後') || message.includes('休講')) return openAvailability('class');
    navigate(message.includes('通学') ? 'commute' : 'focus');
  };

  const highPriorityPages = new Set(['today', ...(state.proposal ? ['replan'] : [])]);
  const lowPriorityPages = new Set(['setup', 'backup']);
  return (
    <div className="game:max-w-[960px]">
      <section className="card" aria-label="基本設定">
        <h2 className="mb-2 flex flex-wrap items-center gap-2">
          基本設定
          <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[12px] font-semibold tabular-nums game:rounded-none game:bg-transparent game:px-0 ${readyCount === 3 ? 'bg-accent-soft text-accent' : 'bg-soft text-muted'}`}>
            {readyCount}/3
          </span>
        </h2>
        <div>
          <div className={settingsRow(!!invalidExam || (attempted && missing.some((issue) => issue.id === 'exams')))}>
            <div className={rowLabel}>
              <b>試験・目標</b>
              <span>{invalidExam ? '修正が必要' : state.settings.exams.length ? `${state.settings.exams.length}件設定済み` : '未登録'}</span>
              {invalidExam && <small>{validationErrors.find((message) => message.startsWith(`${invalidExam.name || '試験'}：`))}</small>}
            </div>
            <div className={rowActions}>
              <button onClick={invalidExam ? () => editItem('exam', invalidExam.id) : addExam}>
                {invalidExam ? '試験を修正' : '試験を追加'}
              </button>
              {!!state.settings.exams.length && <button aria-label="試験・目標の一覧・編集" onClick={() => navigate('exams')}>一覧・編集</button>}
            </div>
          </div>
          <div className={settingsRow(!!invalidMaterial || (attempted && missing.some((issue) => issue.id === 'materials')))}>
            <div className={rowLabel}>
              <b>教材</b>
              <span>{invalidMaterial ? '修正が必要' : state.settings.materials.length ? `${state.settings.materials.length}件設定済み` : '未登録'}</span>
              {invalidMaterial && <small>{validationErrors.find((message) => message.startsWith(`${invalidMaterial.name || '教材'}：`))}</small>}
            </div>
            <div className={rowActions}>
              <button onClick={!state.settings.exams.length ? addExam : invalidMaterial ? () => editItem('material', invalidMaterial.id) : addMaterial}>
                {!state.settings.exams.length ? '先に試験を追加' : invalidMaterial ? '教材を修正' : '教材を追加'}
              </button>
              {!!state.settings.materials.length && <button aria-label="教材の一覧・編集" onClick={() => navigate('materials')}>一覧・編集</button>}
            </div>
          </div>
          <div className={settingsRow(!!invalidStudy || (attempted && missing.some((issue) => issue.id === 'study')))}>
            <div className={rowLabel}>
              <b>勉強できる時間</b>
              <span>{invalidStudy ? '修正が必要' : studyCount ? `${studyCount}枠設定済み` : '未登録'}</span>
              {invalidStudy && <small>{validationErrors.find((message) => message.startsWith(`${invalidStudy.name}：`))}</small>}
            </div>
            <button onClick={() => openAvailability('study', invalidStudy?.id)}>
              {invalidStudy ? '時間枠を修正' : '時間枠を設定'}
            </button>
          </div>
        </div>
        <div id="settings-plan-check" className="scroll-mt-5 pt-4 [&_.error]:mb-3 [&_li]:mt-2 [&_li_button]:ms-2 [&_ul]:mx-0 [&_ul]:mt-2 [&_ul]:mb-0 [&_ul]:ps-5">
          {attempted && missing.length > 0 && (
            <p className="error" role="alert">未登録の項目を入力してください。</p>
          )}
          {attempted && !missing.length && validationErrors.length > 0 && (
            <div className="error" role="alert">
              <b>設定値を確認してください</b>
              <ul>
                {validationErrors.map((message, index) => (
                  <li key={`${message}-${index}`}>
                    <span>{message}</span>
                    <button onClick={() => fixValidation(message)}>修正する</button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <button className="primary min-h-11 px-5" onClick={checkAndGenerate}>計画案を作成</button>
            {state.settings.exams.length > 0 && state.settings.materials.length > 0 && (
              <button className="min-h-11 font-semibold" onClick={() => navigate('organize')}>配分・組み替え</button>
            )}
          </div>
        </div>
      </section>

      <details className="card settings-extra [&_summary]:cursor-pointer [&_summary]:text-[16px] [&_summary]:font-semibold open:[&_summary]:mb-3">
        <summary>追加の条件{attentionCount ? ` · 要確認 ${attentionCount}件` : ''}</summary>
        <div className="border-t border-t-line">
          <div className={settingsRow()}>
            <div className={rowLabel}>
              <b>食事時間</b>
              <span>{missingMeals.length ? `${missingMeals.map((key) => mealNames[key]).join('・')}が未設定` : '設定済み'}</span>
              {warningFor('meals') && <small>{warningFor('meals')?.impact}</small>}
            </div>
            <button onClick={() => openAvailability('meals')}>設定・確認</button>
          </div>
          {scheduleKinds.map((kind) => {
            const status = scheduleStatus(state.settings, kind);
            const count = scheduleCount(state.settings, kind);
            return (
              <div className={settingsRow()} key={kind}>
                <div className={rowLabel}>
                  <b>{scheduleInfo[kind].label}</b>
                  <span>{status === 'registered' ? `${count}件設定済み` : status === 'none' ? '予定なし' : status === 'deferred' ? 'あとで設定' : '未確認'}</span>
                  {warningFor(kind) && <small>{warningFor(kind)?.impact}</small>}
                </div>
                <div className={rowActions}>
                  <button onClick={() => openAvailability(kind)}>設定・確認</button>
                  {!count && (status === 'unknown' || status === 'deferred') &&
                    <button onClick={() => setScheduleNone(kind)}>予定なし</button>}
                </div>
              </div>
            );
          })}
          <div className={settingsRow()}>
            <div className={rowLabel}>
              <b>学習枠の期間</b>
              <span>{!state.settings.exams.length ? '試験の設定後に確認' : !studyCount ? '学習枠の設定後に確認' : gaps.length ? `未登録 ${gaps.length}期間` : '設定済み'}</span>
              {!!gaps.length && (
                <ul className="m-0 ps-[18px] text-[12px] text-muted">{gaps.map((gap) => <li key={gap.id}>{gap.studyGap?.examName}：{gap.studyGap?.from}〜{gap.studyGap?.to}。{gap.impact}</li>)}</ul>
              )}
            </div>
            <button onClick={() => openAvailability('study')}>設定・確認</button>
          </div>
        </div>
      </details>

      <div className={ui.game ? '' : 'mb-5 grid gap-5 sm:grid-cols-2 [&>.card]:mb-0'}>
      {sections.map((section) => (
        <section className="card" key={section.title}>
          <h2>{section.title}</h2>
          {section.title === '確認・管理' && state.proposal && (
            <p className="mt-0 mb-3 text-[13px] font-semibold text-accent">
              確認待ちの計画案があります
            </p>
          )}
          <div className="flex flex-wrap gap-2 [&_button:not(.primary):enabled]:border-control">
            {section.pages
              .filter(({ page }) => !demoMode || page !== 'backup')
              .map(({ page, label }) => {
                const buttonClass =
                  page === 'replan' && state.proposal
                    ? 'primary min-h-11'
                    : highPriorityPages.has(page)
                      ? 'min-h-11 font-semibold text-ink'
                      : lowPriorityPages.has(page)
                        ? 'min-h-11 text-muted hover:enabled:text-ink'
                        : 'min-h-11 text-ink';
                return (
                  <button key={page} className={buttonClass} onClick={() => navigate(page)}>
                    {label}
                  </button>
                );
              })}
          </div>
        </section>
      ))}
      </div>
      {desktopLanAvailable() && <LanSharing />}
      <section className="card">
        <h2>表示</h2>
        <div className="flex flex-wrap gap-4 [&_label]:grid [&_label]:gap-[5px]">
          <label>
            画面のスタイル
            <select
              value={ui.game ? 'game' : 'fresh'}
              onChange={(event) => void ui.switchUi(event.target.value as 'fresh' | 'game').catch(() => {})}
            >
              <option value="fresh">Fresh-UI</option>
              <option value="game">ゲームUI</option>
            </select>
          </label>
          <label>
            表示モード
            <select
              value={state.appearance ?? 'light'}
              onChange={(event) =>
                void update((current) => ({
                  ...current,
                  appearance: event.target.value as AppState['appearance'],
                }))
              }
            >
              <option value="light">ライト</option>
              <option value="dark">ダーク</option>
              <option value="system">システム</option>
            </select>
          </label>
          <label>
            カラーテーマ
            <select
              value={state.theme ?? 'mint'}
              onChange={(event) =>
                void update((current) => ({
                  ...current,
                  theme: event.target.value as AppState['theme'],
                }))
              }
            >
              <option value="mint">朱</option>
              <option value="sky">藍</option>
              <option value="lime">若草</option>
            </select>
          </label>
          <label>
            文字サイズ
            <select
              value={state.textScale ?? 'standard'}
              onChange={(event) =>
                void update((current) => ({
                  ...current,
                  textScale: event.target.value as AppState['textScale'],
                }))
              }
            >
              <option value="standard">標準（14px）</option>
              <option value="large">大きめ（16px）</option>
            </select>
          </label>
        </div>
        <div
          aria-hidden="true"
          className="mt-4 grid gap-3 rounded-control border border-line bg-page p-4 game:border-2 game:border-ink game:bg-surface game:shadow-[4px_4px_0_var(--ink)]"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="flex items-center gap-2 font-semibold text-ink game:font-display game:font-black game:italic">
              民法短答
              <span className="rounded-control bg-soft px-2 py-0.5 text-[12px] font-medium text-muted game:bg-transparent game:px-0">1周目</span>
            </span>
            <span className="rounded-full bg-accent-soft px-2.5 py-0.5 text-[13px] font-semibold text-accent tabular-nums game:rounded-none game:bg-transparent game:px-0">完了 / あと6問</span>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-[calc(12px*var(--text-scale,1))]">
            <span className="inline-flex min-h-9 items-center rounded-control bg-action px-3.5 py-1 font-semibold text-on-action game:-skew-x-[10deg] game:font-display game:font-black game:italic game:shadow-[3px_3px_0_var(--accent)]">
              主操作
            </span>
            <span className="inline-flex min-h-9 items-center rounded-control border border-control bg-surface px-3.5 py-1 font-semibold text-ink game:border-2 game:border-ink">
              補助操作
            </span>
          </div>
        </div>
      </section>
      {ui.game && (
        <section className="card">
          <h2>スクリーンタイム</h2>
          <label className="flex! items-center gap-2.5 [&_input]:w-auto">
            <input
              type="checkbox"
              checked={!!state.screenTime?.enabled}
              onChange={(event) =>
                void update((current) => ({
                  ...current,
                  screenTime: { ...current.screenTime, enabled: event.target.checked },
                }))
              }
            />
            スマホのスクリーンタイムのパスコードをこのアプリで預かる
          </label>
        </section>
      )}
    </div>
  );
}
