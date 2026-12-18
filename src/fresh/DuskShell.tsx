import { ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, CalendarRange, CheckCircle2, Clock, SlidersHorizontal } from 'lucide-react';
import { version as packageVersion } from '../../package.json';
const version = import.meta.env.VITE_APP_VERSION || packageVersion;
import { Props } from '../components/common';
import { clock, weekday } from '../domain/model';
import { usePlanningClock } from '../hooks/usePlanningClock';
import { demoMode, lanMode } from '../runtime';
import { Page, navigation } from '../app/navigation';
import { applyFreshDisplayVariables, syncDesktopWindowAppearance } from './displayTuning';
import { suppressThemeTransitions } from '../app/themeTransitionGuard';
import { Toast } from '../components/Toast';
import { notice, noticeDot } from '../components/ui';

const navIcons = {
  dashboard: CheckCircle2,
  future: CalendarRange,
  history: Clock,
  settings: SlidersHorizontal,
} as const;

const weekdays = ['日', '月', '火', '水', '木', '金', '土'];

function LiveClock() {
  const { date, minute } = usePlanningClock();
  return (
    <time
      dateTime={date}
      className="hidden text-[13px] font-medium text-muted tabular-nums min-[520px]:inline"
    >
      {Number(date.slice(5, 7))}/{Number(date.slice(8))}（{weekdays[weekday(date)]}） {clock(minute)}
    </time>
  );
}

export function DuskShell({
  state,
  page,
  setPage,
  onBack,
  backLabel,
  restorePosition,
  blocked,
  recovering,
  saving,
  saved,
  error,
  dismissError,
  externalUpdate,
  reloadExternal,
  connectionError,
  checkConnection,
  children,
}: Props & {
  page: Page;
  setPage: (page: Page) => void;
  onBack?: () => void;
  backLabel?: string;
  restorePosition?: { top: number; key: number; focus: HTMLElement | null; focusKey?: string } | null;
  blocked: boolean;
  recovering: boolean;
  saving: number;
  saved: boolean;
  error: string;
  dismissError: () => void;
  externalUpdate: boolean;
  reloadExternal: () => void;
  connectionError: string;
  checkConnection: () => void;
  children: ReactNode;
}) {
  const mainRef = useRef<HTMLDivElement>(null);
  const keyboardInput = useRef(false);
  const themeInitialized = useRef(false);
  const [keyboardNavigation, setKeyboardNavigation] = useState(false);

  const navigationPage: Page =
    page === 'calendar' || page === 'future'
      ? 'future'
      : page === 'dashboard' || page === 'today'
        ? 'dashboard'
        : page === 'history' || page === 'progress'
          ? 'history'
          : 'settings';

  useLayoutEffect(() => {
    const preference = state?.appearance ?? 'dark';
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      document.documentElement.dataset.theme = 'mint';
      document.documentElement.dataset.ui = 'fresh';
      document.documentElement.dataset.textScale = state?.textScale ?? 'standard';
      document.documentElement.dataset.appearance =
        preference === 'system' ? (media.matches ? 'dark' : 'light') : preference;
      applyFreshDisplayVariables(state?.uiContrast, state?.glassOpacity);
      syncDesktopWindowAppearance(preference);
      document
        .querySelector('meta[name="theme-color"]')
        ?.setAttribute(
          'content',
          getComputedStyle(document.documentElement).getPropertyValue('--page-solid').trim() ||
            getComputedStyle(document.documentElement).getPropertyValue('--page').trim(),
        );
    };
    if (themeInitialized.current) {
      suppressThemeTransitions(apply);
    } else {
      apply();
      themeInitialized.current = true;
    }
    const onSystemChange = () => suppressThemeTransitions(apply);
    media.addEventListener('change', onSystemChange);
    return () => media.removeEventListener('change', onSystemChange);
  }, [state?.theme, state?.appearance, state?.textScale, state?.uiContrast, state?.glassOpacity]);

  useLayoutEffect(() => {
    const focusNavigation = keyboardInput.current;
    const frame = requestAnimationFrame(() => {
      const retained = restorePosition?.focus;
      const target =
        retained?.isConnected && retained.getClientRects().length
          ? retained
          : restorePosition?.focusKey
            ? [...document.querySelectorAll<HTMLElement>('[data-return-focus]')].find(
                (element) => element.dataset.returnFocus === restorePosition.focusKey,
              )
            : null;
      if (restorePosition && target) {
        window.scrollTo({ top: restorePosition.top, left: 0, behavior: 'instant' });
        if (focusNavigation) target.focus({ preventScroll: true });
      } else {
        window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
        if (focusNavigation) {
          mainRef.current?.querySelector<HTMLElement>('h1')?.focus({ preventScroll: true });
        }
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [page, restorePosition?.key]);

  return (
      <div
        className="app-shell min-h-[100dvh]"
        data-input-mode={keyboardNavigation ? 'keyboard' : 'pointer'}
        onPointerDownCapture={() => {
          keyboardInput.current = false;
          setKeyboardNavigation(false);
        }}
        onKeyDownCapture={() => {
          keyboardInput.current = true;
          setKeyboardNavigation(true);
        }}
        inert={blocked || undefined}
      >
        <header className="app-header sticky top-0 z-30 border-b border-line">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 -z-10 bg-glass [backdrop-filter:blur(var(--glass-blur,23px))_saturate(var(--glass-saturate,185%))] [-webkit-backdrop-filter:blur(var(--glass-blur,23px))_saturate(var(--glass-saturate,185%))]"
          />
          <div className="mx-auto flex h-16 max-w-[1200px] items-center gap-8 px-8 max-[900px]:gap-5 max-[900px]:px-5 max-[700px]:h-14 max-[700px]:gap-3 max-[700px]:px-4">
            <a
              className="shrink-0 font-dusk-display text-[16px] font-semibold tracking-[-0.022em] text-ink no-underline"
              aria-label="StudyPlan ホーム"
              href="#"
              onClick={(event) => {
                event.preventDefault();
                setPage('dashboard');
              }}
            >
              StudyPlan
            </a>

            <nav
              id="app-sidebar"
              aria-label="主な画面"
              className="flex items-center gap-1 max-[700px]:fixed max-[700px]:right-0 max-[700px]:bottom-0 max-[700px]:left-0 max-[700px]:z-40 max-[700px]:grid max-[700px]:grid-cols-4 max-[700px]:gap-0 max-[700px]:border-t max-[700px]:border-line max-[700px]:bg-glass max-[700px]:pb-[env(safe-area-inset-bottom,0px)] max-[700px]:backdrop-blur-xl"
            >
              {navigation.map((item) => {
                const Icon = navIcons[item.id];
                const isActive = navigationPage === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-current={isActive ? 'page' : undefined}
                    onClick={() => setPage(item.id)}
                    className={`relative min-h-10 rounded-pill border-0 bg-transparent px-3.5 py-2 text-[14px] whitespace-nowrap max-[700px]:min-h-14 max-[700px]:w-full max-[700px]:min-w-0 max-[700px]:flex-col max-[700px]:gap-1 max-[700px]:rounded-none max-[700px]:px-1 max-[700px]:py-1.5 max-[700px]:text-[11px] max-[700px]:focus-visible:outline-offset-[-3px] ${
                      isActive
                        ? 'active bg-glass font-semibold text-ink [box-shadow:var(--shadow-card),inset_0_1px_0_oklch(100%_0_0/0.35),0_0_0_1px_var(--border)] hover:enabled:bg-glass max-[700px]:bg-transparent max-[700px]:[box-shadow:none] max-[700px]:text-accent max-[700px]:hover:enabled:bg-transparent'
                        : 'font-medium text-muted hover:enabled:bg-soft/60 hover:enabled:text-ink'
                    }`}
                  >
                    <Icon
                      size={16}
                      strokeWidth={1.75}
                      aria-hidden="true"
                      className="hidden shrink-0 max-[700px]:block"
                    />
                    <span className="inline-flex items-center gap-2">
                      {isActive && (
                        <span
                          aria-hidden="true"
                          className="inline-block size-1.5 shrink-0 rounded-full bg-accent max-[700px]:hidden"
                        />
                      )}
                      <span>{item.name}</span>
                    </span>
                  </button>
                );
              })}
            </nav>

            <div className="ms-auto flex items-center gap-5 max-[700px]:gap-3">
              <LiveClock />
              <span
                className={`save-status text-[12px] font-medium tabular-nums ${
                  saving ? 'pending text-warning' : 'text-muted'
                }`}
                role="status"
              >
                {recovering
                  ? '保存未確認'
                  : connectionError
                    ? 'Windowsへ未接続'
                    : saving
                      ? '保存中…'
                      : saved
                        ? lanMode
                          ? 'Windowsに保存済み'
                          : '保存済み'
                        : '未保存'}
              </span>
            </div>
          </div>
        </header>

        <main className="min-w-0 max-[700px]:pb-[calc(68px+env(safe-area-inset-bottom,0px))]">
          <div
            ref={mainRef}
            className="@container mx-auto max-w-[1200px] px-8 pt-8 pb-16 max-[900px]:px-5 max-[900px]:pt-6 max-[700px]:px-4 max-[700px]:pt-5 max-[700px]:pb-10"
          >
            {onBack && (
              <div className="mb-4">
                <button
                  type="button"
                  onClick={onBack}
                  className="detail-back min-h-9 rounded-pill border-0 bg-transparent px-0 py-1 text-[13px] font-medium text-muted hover:enabled:bg-transparent hover:enabled:text-ink"
                >
                  <ArrowLeft size={15} strokeWidth={1.75} aria-hidden="true" />
                  <span>{backLabel}へ戻る</span>
                </button>
              </div>
            )}

            {error && (
              <Toast tone="error" className="error-banner" onDismiss={dismissError}>
                {error}
              </Toast>
            )}

            {externalUpdate && (
              <div className="note mt-0 mb-6 flex flex-wrap items-center justify-between gap-3" role="status">
                <span>別の端末で更新されました。</span>
                <button type="button" onClick={reloadExternal}>
                  最新を読み込む
                </button>
              </div>
            )}

            {connectionError && (
              <div
                className={`error-banner mb-6 justify-between ${notice}`}
                role="status"
              >
                <span className="flex min-w-0 items-center gap-2.5 font-medium">
                  <span aria-hidden="true" className={`${noticeDot} bg-error`} />
                  Windowsに接続できません。配信PCとWi-Fiを確認してください。
                </span>
                <button type="button" onClick={checkConnection}>
                  再接続
                </button>
              </div>
            )}

            {children}

            <footer className="mt-16 flex flex-wrap items-center justify-between gap-x-6 gap-y-1 border-t border-line pt-4 text-[12px] text-muted">
              <span>
                {demoMode
                  ? '公開デモ（このブラウザー内に保存）'
                  : lanMode
                    ? 'Windowsに保存'
                    : 'この端末に保存'}
              </span>
              <span className="tabular-nums">StudyPlan v{version}</span>
            </footer>
          </div>
        </main>
      </div>
  );
}
