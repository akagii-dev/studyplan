import { type CSSProperties, useEffect, useRef, useState } from 'react';
import { ChevronRight, RotateCcw } from 'lucide-react';
import { Props } from '../components/common';
import { LanSharing } from '../components/LanSharing';
import { desktopLanAvailable } from '../desktopLan';
import {
  AppState,
  DEFAULT_GLASS_OPACITY,
  DEFAULT_UI_CONTRAST,
  clampGlassOpacity,
  clampUiContrast,
  mealKeys,
  mealNames,
} from '../domain/model';
import { applyFreshDisplayVariables } from './displayTuning';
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
import { Page } from '../app/navigation';
import type { AvailabilityTarget } from '../app/SettingsHub';
import { useUiSwitch } from '../app/uiStyle';

const rowClass = (error = false) =>
  `grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 py-3.5 max-[640px]:grid-cols-[minmax(0,1fr)] max-[640px]:gap-2 ${
    error ? 'border-s-2 border-s-error ps-3 -ms-3' : ''
  }`;

export function SettingsWorkspace({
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
  const savedContrast = clampUiContrast(state.uiContrast);
  const savedGlass = clampGlassOpacity(state.glassOpacity);
  const [contrastDraft, setContrastDraft] = useState(savedContrast);
  const [glassDraft, setGlassDraft] = useState(savedGlass);
  const draggingSlider = useRef(false);

  useEffect(() => {
    setContrastDraft(savedContrast);
  }, [savedContrast]);

  useEffect(() => {
    setGlassDraft(savedGlass);
  }, [savedGlass]);

  const commitContrast = (next: number) => {
    const clamped = clampUiContrast(next);
    setContrastDraft(clamped);
    applyFreshDisplayVariables(clamped, glassDraft);
    if (clamped !== savedContrast) {
      void update((current) => ({ ...current, uiContrast: clamped }));
    }
  };

  const commitGlass = (next: number) => {
    const clamped = clampGlassOpacity(next);
    setGlassDraft(clamped);
    applyFreshDisplayVariables(contrastDraft, clamped);
    if (clamped !== savedGlass) {
      void update((current) => ({ ...current, glassOpacity: clamped }));
    }
  };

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
    validationErrors.some((message) => message.startsWith(`${exam.name || '試験'}：`)),
  );
  const invalidMaterial = state.settings.materials.find((material) =>
    validationErrors.some((message) => message.startsWith(`${material.name || '教材'}：`)),
  );
  const invalidStudy = state.settings.windows.find(
    (window) =>
      window.kind === 'study' &&
      validationErrors.some((message) => message.startsWith(`${window.name}：`)),
  );
  const readyCount =
    Number(!!state.settings.exams.length && !invalidExam) +
    Number(!!state.settings.materials.length && !invalidMaterial) +
    Number(!!studyCount && !invalidStudy);
  const attentionCount =
    Number(!!missingMeals.length) +
    scheduleKinds.filter((kind) => ['unknown', 'deferred'].includes(scheduleStatus(state.settings, kind)))
      .length +
    gaps.length;

  const fixValidation = (message: string) => {
    const exam = state.settings.exams.find((item) => message.startsWith(`${item.name || '試験'}：`));
    if (exam) return editItem('exam', exam.id);
    const material = state.settings.materials.find((item) =>
      message.startsWith(`${item.name || '教材'}：`),
    );
    if (material) return state.settings.exams.length ? editItem('material', material.id) : addExam();
    const window = state.settings.windows.find((item) => message.startsWith(`${item.name}：`));
    if (window)
      return openAvailability(
        window.kind === 'class' ? 'class' : window.kind === 'study' ? 'study' : 'busy',
        window.id,
      );
    const exception = state.settings.exceptions.find((item) =>
      message.startsWith(`${item.name}：`),
    );
    if (exception) return openAvailability('exception', exception.id);
    if (message.includes('食事')) return openAvailability('meals');
    if (message.includes('授業前後') || message.includes('休講')) return openAvailability('class');
    navigate(message.includes('通学') ? 'commute' : 'focus');
  };

  const quickLinks: { page: Page; label: string; meta?: string; highlight?: boolean }[] = [
    { page: 'today', label: '今日のスケジュール' },
    {
      page: 'replan',
      label: '計画案の確認',
      meta: state.proposal ? '確認待ち' : undefined,
      highlight: !!state.proposal,
    },
    ...(state.settings.exams.length > 0 && state.settings.materials.length > 0
      ? [{ page: 'organize' as Page, label: '配分・組み替え' }]
      : []),
    { page: 'focus', label: '連続時間・余裕率', meta: `${state.settings.block}分` },
    {
      page: 'commute',
      label: '通学時間',
      meta: state.settings.commute?.enabled ? '有効' : undefined,
    },
    { page: 'setup', label: '初期設定' },
    ...(!demoMode ? [{ page: 'backup' as Page, label: 'バックアップ' }] : []),
  ];

  return (
    <div className="settings-workspace">
      <div className="mb-7 flex flex-wrap items-baseline justify-between gap-4">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h1 tabIndex={-1} className="mb-0">
            設定
          </h1>
          <span
            className={`text-[13px] font-semibold tabular-nums ${
              readyCount === 3 ? 'text-accent' : 'text-warning'
            }`}
          >
            基本設定 {readyCount}/3
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button type="button" className="primary" onClick={checkAndGenerate}>
            計画案を作成
          </button>
        </div>
      </div>

      {/* Dusk signature two-pane composition: ruled index list beside one smoked/elevated workspace pane */}
      <div className="grid items-start gap-10 min-[880px]:grid-cols-[240px_minmax(0,1fr)]">
        <aside aria-label="設定メニュー" className="min-w-0 min-[880px]:sticky min-[880px]:top-[80px]">
          <ul className="m-0 list-none divide-y divide-line border-t border-b border-line p-0">
            {quickLinks.map((item) => (
              <li key={item.page}>
                <button
                  type="button"
                  onClick={() => navigate(item.page)}
                  className="flex min-h-11 w-full items-center justify-between gap-2 rounded-none border-0 bg-transparent px-1 py-2.5 text-left text-[14px] font-medium text-ink hover:enabled:bg-soft/50"
                >
                  <span className="inline-flex min-w-0 items-center gap-2">
                    {item.highlight && (
                      <span
                        aria-hidden="true"
                        className="inline-block size-1.5 shrink-0 rounded-full bg-warning"
                      />
                    )}
                    <span className="truncate">{item.label}</span>
                  </span>
                  <span className="inline-flex shrink-0 items-center gap-1.5 text-[12px] text-muted tabular-nums">
                    {item.meta && (
                      <span className={item.highlight ? 'font-semibold text-warning' : undefined}>
                        {item.meta}
                      </span>
                    )}
                    <ChevronRight size={14} strokeWidth={1.75} aria-hidden="true" />
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </aside>

        <div className="dusk-pane min-w-0 rounded-[18px] bg-surface p-7 [box-shadow:var(--dusk-pane-shadow)] max-[520px]:p-5">
          <section aria-label="基本設定">
            <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="mb-0 text-[18px]">基本設定</h2>
              <span
                className={`text-[13px] font-semibold tabular-nums ${
                  readyCount === 3 ? 'text-accent' : 'text-warning'
                }`}
              >
                {readyCount}/3
              </span>
            </div>

            <div className="divide-y divide-line border-t border-b border-line">
              <div
                className={rowClass(
                  !!invalidExam || (attempted && missing.some((issue) => issue.id === 'exams')),
                )}
              >
                <div className="grid min-w-0 gap-0.5">
                  <b className="text-[14px] font-medium text-ink">試験・目標</b>
                  <span className={`text-[12px] ${invalidExam ? 'text-error' : 'text-muted'}`}>
                    {invalidExam
                      ? '修正が必要'
                      : state.settings.exams.length
                        ? `${state.settings.exams.length}件設定済み`
                        : '未登録'}
                  </span>
                  {invalidExam && (
                    <small className="text-error">
                      {validationErrors.find((message) =>
                        message.startsWith(`${invalidExam.name || '試験'}：`),
                      )}
                    </small>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={invalidExam ? () => editItem('exam', invalidExam.id) : addExam}
                  >
                    {invalidExam ? '試験を修正' : '試験を追加'}
                  </button>
                  {!!state.settings.exams.length && (
                    <button
                      type="button"
                      aria-label="試験・目標の一覧・編集"
                      onClick={() => navigate('exams')}
                    >
                      一覧・編集
                    </button>
                  )}
                </div>
              </div>

              <div
                className={rowClass(
                  !!invalidMaterial ||
                    (attempted && missing.some((issue) => issue.id === 'materials')),
                )}
              >
                <div className="grid min-w-0 gap-0.5">
                  <b className="text-[14px] font-medium text-ink">教材</b>
                  <span className={`text-[12px] ${invalidMaterial ? 'text-error' : 'text-muted'}`}>
                    {invalidMaterial
                      ? '修正が必要'
                      : state.settings.materials.length
                        ? `${state.settings.materials.length}件設定済み`
                        : '未登録'}
                  </span>
                  {invalidMaterial && (
                    <small className="text-error">
                      {validationErrors.find((message) =>
                        message.startsWith(`${invalidMaterial.name || '教材'}：`),
                      )}
                    </small>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={
                      !state.settings.exams.length
                        ? addExam
                        : invalidMaterial
                          ? () => editItem('material', invalidMaterial.id)
                          : addMaterial
                    }
                  >
                    {!state.settings.exams.length
                      ? '先に試験を追加'
                      : invalidMaterial
                        ? '教材を修正'
                        : '教材を追加'}
                  </button>
                  {!!state.settings.materials.length && (
                    <button
                      type="button"
                      aria-label="教材の一覧・編集"
                      onClick={() => navigate('materials')}
                    >
                      一覧・編集
                    </button>
                  )}
                </div>
              </div>

              <div
                className={rowClass(
                  !!invalidStudy || (attempted && missing.some((issue) => issue.id === 'study')),
                )}
              >
                <div className="grid min-w-0 gap-0.5">
                  <b className="text-[14px] font-medium text-ink">勉強できる時間</b>
                  <span className={`text-[12px] ${invalidStudy ? 'text-error' : 'text-muted'}`}>
                    {invalidStudy
                      ? '修正が必要'
                      : studyCount
                        ? `${studyCount}枠設定済み`
                        : '未登録'}
                  </span>
                  {invalidStudy && (
                    <small className="text-error">
                      {validationErrors.find((message) => message.startsWith(`${invalidStudy.name}：`))}
                    </small>
                  )}
                </div>
                <button type="button" onClick={() => openAvailability('study', invalidStudy?.id)}>
                  {invalidStudy ? '時間枠を修正' : '時間枠を設定'}
                </button>
              </div>
            </div>

            <div
              id="settings-plan-check"
              className="scroll-mt-24 pt-3 [&_.error]:mb-2 [&_li]:mt-2 [&_li_button]:ms-2 [&_ul]:mx-0 [&_ul]:mt-2 [&_ul]:mb-0 [&_ul]:ps-5"
            >
              {attempted && missing.length > 0 && (
                <p className="error" role="alert">
                  未登録の項目を入力してください。
                </p>
              )}
              {attempted && !missing.length && validationErrors.length > 0 && (
                <div className="error" role="alert">
                  <b>設定値を確認してください</b>
                  <ul>
                    {validationErrors.map((message, index) => (
                      <li key={`${message}-${index}`}>
                        <span>{message}</span>
                        <button type="button" onClick={() => fixValidation(message)}>
                          修正する
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          </section>

          <details className="settings-extra mt-6 border-t border-line pt-4 [&_summary]:cursor-pointer [&_summary]:text-[15px] [&_summary]:font-medium [&_summary]:text-ink open:[&_summary]:mb-3">
            <summary>追加の条件{attentionCount ? `（要確認 ${attentionCount}件）` : ''}</summary>
            <div className="divide-y divide-line border-t border-line">
              <div className={rowClass()}>
                <div className="grid min-w-0 gap-0.5">
                  <b className="text-[14px] font-medium text-ink">食事時間</b>
                  <span className="text-[12px] text-muted">
                    {missingMeals.length
                      ? `${missingMeals.map((key) => mealNames[key]).join('・')}が未設定`
                      : '設定済み'}
                  </span>
                  {warningFor('meals') && <small>{warningFor('meals')?.impact}</small>}
                </div>
                <button type="button" onClick={() => openAvailability('meals')}>
                  設定・確認
                </button>
              </div>
              {scheduleKinds.map((kind) => {
                const status = scheduleStatus(state.settings, kind);
                const count = scheduleCount(state.settings, kind);
                return (
                  <div className={rowClass()} key={kind}>
                    <div className="grid min-w-0 gap-0.5">
                      <b className="text-[14px] font-medium text-ink">{scheduleInfo[kind].label}</b>
                      <span className="text-[12px] text-muted">
                        {status === 'registered'
                          ? `${count}件設定済み`
                          : status === 'none'
                            ? '予定なし'
                            : status === 'deferred'
                              ? 'あとで設定'
                              : '未確認'}
                      </span>
                      {warningFor(kind) && <small>{warningFor(kind)?.impact}</small>}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button type="button" onClick={() => openAvailability(kind)}>
                        設定・確認
                      </button>
                      {!count && (status === 'unknown' || status === 'deferred') && (
                        <button type="button" onClick={() => setScheduleNone(kind)}>
                          予定なし
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
              <div className={rowClass()}>
                <div className="grid min-w-0 gap-0.5">
                  <b className="text-[14px] font-medium text-ink">学習枠の期間</b>
                  <span className="text-[12px] text-muted">
                    {!state.settings.exams.length
                      ? '試験の設定後に確認'
                      : !studyCount
                        ? '学習枠の設定後に確認'
                        : gaps.length
                          ? `未登録 ${gaps.length}期間`
                          : '設定済み'}
                  </span>
                  {!!gaps.length && (
                    <ul className="m-0 mt-1 ps-[18px] text-[12px] text-muted">
                      {gaps.map((gap) => (
                        <li key={gap.id}>
                          {gap.studyGap?.examName}：{gap.studyGap?.from}〜{gap.studyGap?.to}。{gap.impact}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                <button type="button" onClick={() => openAvailability('study')}>
                  設定・確認
                </button>
              </div>
            </div>
          </details>

          <section className="mt-7 border-t border-line pt-6" aria-label="表示">
            <h2 className="mb-4 text-[18px]">表示</h2>
            <div className="grid grid-cols-3 gap-4 max-[680px]:grid-cols-1 [&_label]:grid [&_label]:gap-1.5 [&_label]:text-[13px] [&_label]:font-medium [&_label]:text-muted">
              <label>
                画面のスタイル
                <select
                  data-ui-style-select="true"
                  value={ui.game ? 'game' : 'fresh'}
                  onChange={(event) =>
                    void ui.switchUi(event.target.value as 'fresh' | 'game').catch(() => {})
                  }
                >
                  <option value="fresh">Fresh-UI（Dusk）</option>
                  <option value="game">ゲームUI</option>
                </select>
              </label>
              <label>
                表示モード
                <select
                  value={state.appearance ?? 'dark'}
                  onChange={(event) =>
                    void update((current) => ({
                      ...current,
                      appearance: event.target.value as AppState['appearance'],
                    }))
                  }
                >
                  <option value="dark">ダーク（Dusk 標準）</option>
                  <option value="light">ライト（Bone）</option>
                  <option value="system">システム</option>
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

            <div className="mt-5 divide-y divide-line border-t border-b border-line">
              <div className="grid grid-cols-[minmax(0,1fr)_minmax(210px,280px)] items-center gap-4 py-4 max-[680px]:grid-cols-[minmax(0,1fr)] max-[680px]:gap-2.5">
                <div className="grid min-w-0 gap-0.5">
                  <div className="flex items-center gap-1.5">
                    <label htmlFor="dusk-contrast-slider" className="text-[14px] font-medium text-ink">
                      コントラスト
                    </label>
                    {contrastDraft !== DEFAULT_UI_CONTRAST && (
                      <button
                        type="button"
                        aria-label="コントラストを既定に戻す"
                        onClick={() => commitContrast(DEFAULT_UI_CONTRAST)}
                        className="min-h-7 min-w-7 rounded-control border-0 bg-transparent p-1 text-muted hover:enabled:bg-soft hover:enabled:text-ink"
                      >
                        <RotateCcw size={14} strokeWidth={1.75} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                  <span className="text-[12px] text-muted">
                    インターフェイス全体の色と境界線のコントラストを調整します。
                  </span>
                </div>
                <div className="flex items-center gap-3">
                  <span className="min-w-[54px] shrink-0 rounded-[8px] bg-soft px-2.5 py-1 text-center text-[13px] font-semibold text-ink tabular-nums">
                    {contrastDraft}%
                  </span>
                  <input
                    id="dusk-contrast-slider"
                    type="range"
                    className="dusk-slider"
                    min={60}
                    max={140}
                    step={5}
                    value={contrastDraft}
                    style={
                      {
                        '--slider-fill': `${((contrastDraft - 60) / (140 - 60)) * 100}%`,
                      } as CSSProperties
                    }
                    onPointerDown={() => {
                      draggingSlider.current = true;
                    }}
                    onChange={(event) => {
                      const next = Number(event.target.value);
                      if (draggingSlider.current) {
                        setContrastDraft(next);
                        applyFreshDisplayVariables(next, glassDraft);
                      } else {
                        commitContrast(next);
                      }
                    }}
                    onPointerUp={(event) => {
                      draggingSlider.current = false;
                      commitContrast(Number(event.currentTarget.value));
                    }}
                    onBlur={(event) => {
                      draggingSlider.current = false;
                      commitContrast(Number(event.currentTarget.value));
                    }}
                  />
                </div>
              </div>

              <div className="grid grid-cols-[minmax(0,1fr)_minmax(210px,280px)] items-center gap-4 py-4 max-[680px]:grid-cols-[minmax(0,1fr)] max-[680px]:gap-2.5">
                <div className="grid min-w-0 gap-0.5">
                  <div className="flex items-center gap-1.5">
                    <label htmlFor="dusk-glass-slider" className="text-[14px] font-medium text-ink">
                      ガラスの不透明度
                    </label>
                    {glassDraft !== DEFAULT_GLASS_OPACITY && (
                      <button
                        type="button"
                        aria-label="ガラスの不透明度を既定に戻す"
                        onClick={() => commitGlass(DEFAULT_GLASS_OPACITY)}
                        className="min-h-7 min-w-7 rounded-control border-0 bg-transparent p-1 text-muted hover:enabled:bg-soft hover:enabled:text-ink"
                      >
                        <RotateCcw size={14} strokeWidth={1.75} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                  <span className="text-[12px] text-muted">
                    値を小さくするとパネルや入力欄が透けます。既定（80%）より下げると、デスクトップ版ではウィンドウの背景も透けます。
                  </span>
                </div>
                <div className="flex items-center gap-3">
                  <span className="min-w-[54px] shrink-0 rounded-[8px] bg-soft px-2.5 py-1 text-center text-[13px] font-semibold text-ink tabular-nums">
                    {glassDraft}%
                  </span>
                  <input
                    id="dusk-glass-slider"
                    type="range"
                    className="dusk-slider"
                    min={30}
                    max={100}
                    step={5}
                    value={glassDraft}
                    style={
                      {
                        '--slider-fill': `${((glassDraft - 30) / (100 - 30)) * 100}%`,
                      } as CSSProperties
                    }
                    onPointerDown={() => {
                      draggingSlider.current = true;
                    }}
                    onChange={(event) => {
                      const next = Number(event.target.value);
                      if (draggingSlider.current) {
                        setGlassDraft(next);
                        applyFreshDisplayVariables(contrastDraft, next);
                      } else {
                        commitGlass(next);
                      }
                    }}
                    onPointerUp={(event) => {
                      draggingSlider.current = false;
                      commitGlass(Number(event.currentTarget.value));
                    }}
                    onBlur={(event) => {
                      draggingSlider.current = false;
                      commitGlass(Number(event.currentTarget.value));
                    }}
                  />
                </div>
              </div>
            </div>

            <div
              aria-hidden="true"
              className="mt-5 grid gap-3 rounded-[12px] bg-soft p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2.5">
                <span className="flex items-center gap-2 text-[14px] font-medium text-ink">
                  <span className="inline-block size-2.5 rounded-full bg-accent" />
                  民法短答
                  <span className="text-[12px] text-muted">1周目</span>
                </span>
                <span className="text-[13px] font-semibold text-accent tabular-nums">
                  完了 / あと6問
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-[12px]">
                <span className="inline-flex min-h-9 items-center rounded-pill bg-action px-4 py-1 font-semibold text-on-action [box-shadow:var(--btn-primary-hi)]">
                  主操作
                </span>
                <span className="inline-flex min-h-9 items-center rounded-pill border border-control bg-transparent px-4 py-1 font-medium text-ink">
                  補助操作
                </span>
              </div>
            </div>
          </section>

          {desktopLanAvailable() && (
            <div className="mt-7 border-t border-line pt-6">
              <LanSharing />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
