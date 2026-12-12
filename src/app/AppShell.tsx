import { ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, CalendarRange, CheckCircle2, Clock, SlidersHorizontal } from 'lucide-react';
import { version } from '../../package.json';
import { Props } from '../components/common';
import { clock, weekday } from '../domain/model';
import { usePlanningClock } from '../hooks/usePlanningClock';
import { demoMode, lanMode } from '../runtime';
import { Page, navigation, pageNames, pageTitles } from './navigation';

function CurrentDateTime({ game }: { game: boolean }) {
  const { date, minute } = usePlanningClock();
  return (
    <time
      dateTime={date}
      className={
        game
          ? '-skew-x-[12deg] bg-band px-3 py-1 font-display text-[13px] font-black italic text-on-band tabular-nums'
          : 'text-[13px] font-medium text-muted tabular-nums'
      }
    >
      {date.replaceAll('-', '/')}（{['日', '月', '火', '水', '木', '金', '土'][weekday(date)]}） {clock(minute)}
    </time>
  );
}

const navIcons = {
  dashboard: CheckCircle2,
  future: CalendarRange,
  history: Clock,
  settings: SlidersHorizontal,
} as const;

/** Dusk Fresh UI: unboxed quiet tabs with a crisp bottom indicator on desktop; clean bottom dock on phones. */
const navButton = (active: boolean) =>
  `relative min-h-10 rounded-pill border-0 bg-transparent px-3.5 py-2 text-[14px] whitespace-nowrap max-[700px]:min-h-14 max-[700px]:w-full max-[700px]:min-w-0 max-[700px]:flex-col max-[700px]:gap-0.5 max-[700px]:rounded-none max-[700px]:px-1 max-[700px]:py-1.5 max-[700px]:text-[12px] max-[700px]:focus-visible:outline-offset-[-3px] ${
    active
      ? 'active font-semibold text-ink after:absolute after:right-3.5 after:bottom-0 after:left-3.5 after:h-[2px] after:rounded-pill after:bg-accent hover:enabled:bg-transparent max-[700px]:text-accent max-[700px]:after:top-0 max-[700px]:after:bottom-auto max-[700px]:after:right-4 max-[700px]:after:left-4'
      : 'font-medium text-muted hover:enabled:bg-soft/60 hover:enabled:text-ink'}`;

/**
 * Game UI: a tab on the black band. The current page sits on a slanted signal-color plate drawn
 * behind the label, so the label and its focus ring stay upright.
 */
const tilts = ['-rotate-[4deg]', 'rotate-[3deg]', '-rotate-[2deg]', 'rotate-[5deg]'];
const gameNavButton = (active: boolean, index: number) =>
  `relative isolate min-h-11 rounded-none bg-transparent px-4 text-[17px] whitespace-nowrap [border:0] ${tilts[index % tilts.length]} before:absolute before:inset-y-1 before:inset-x-0 before:-z-1 before:-skew-x-[16deg] before:transition-[background-color] before:duration-150 hover:enabled:bg-transparent max-[700px]:min-h-14 max-[700px]:w-full max-[700px]:min-w-0 max-[700px]:px-px max-[700px]:text-[13px] max-[700px]:before:inset-x-1 max-[700px]:focus-visible:outline-offset-[-3px] ${
    active
      ? 'active scale-115 font-display font-black italic text-band before:bg-surface before:shadow-[4px_4px_0_var(--accent)] hover:enabled:text-band'
      : 'font-display font-black italic text-on-band hover:enabled:before:bg-accent'}`;

const errorBanner = (game: boolean) => game
  ? 'border-s-8 border-error-line bg-error-bg p-3 text-[13px] font-bold whitespace-pre-line text-on-error-bg'
  : 'rounded-control border border-error-line bg-error-bg px-4 py-3 text-[13px] whitespace-pre-line text-error';

/** Game UI ransom-note title: each character cut out on its own plate, as in the game's menus. */
const cutouts = [
  'bg-ink text-surface -rotate-[5deg] text-[1.1em]',
  'border-[3px] border-ink bg-surface text-ink rotate-[4deg]',
  'bg-accent text-on-accent -rotate-[2deg] text-[1.2em]',
  'bg-ink text-surface rotate-[6deg] text-[0.95em]',
  'border-[3px] border-ink bg-surface text-ink -rotate-[6deg] text-[1.05em]',
];

export function AppShell({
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
  const pageHeading = useRef<HTMLHeadingElement>(null);
  const keyboardInput = useRef(false);
  const themeInitialized = useRef(false);
  const [keyboardNavigation, setKeyboardNavigation] = useState(false);
  const navigationPage = page === 'calendar' ? 'future' : page;
  const active = { name: pageNames[page] };
  const game = state?.uiStyle === 'game';
  const freshContainer = page === 'calendar' ? 'max-w-[1280px]' : 'max-w-[1080px]';

  useLayoutEffect(() => {
    const suppressTransitions = (applyChange: () => void) => {
      const style = document.createElement('style');
      style.textContent = '*, *::before, *::after { transition: none !important; }';
      document.head.appendChild(style);
      applyChange();
      void document.documentElement.offsetHeight;
      requestAnimationFrame(() => style.remove());
    };
    const preference = state?.appearance ?? (game ? 'light' : 'dark');
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      document.documentElement.dataset.theme = 'mint';
      document.documentElement.dataset.ui = game ? 'game' : 'fresh';
      document.documentElement.dataset.textScale = state?.textScale ?? 'standard';
      document.documentElement.dataset.appearance =
        preference === 'system' ? (media.matches ? 'dark' : 'light') : preference;
      document
        .querySelector('meta[name="theme-color"]')
        ?.setAttribute(
          'content',
          getComputedStyle(document.documentElement).getPropertyValue('--page').trim(),
        );
    };
    if (themeInitialized.current) {
      suppressTransitions(apply);
    } else {
      apply();
      themeInitialized.current = true;
    }
    const onSystemChange = () => suppressTransitions(apply);
    media.addEventListener('change', onSystemChange);
    return () => media.removeEventListener('change', onSystemChange);
  }, [state?.theme, state?.appearance, state?.textScale, game]);

  useLayoutEffect(() => {
    // Pointer navigation keeps focus in place; keyboard navigation restores its destination.
    const focusNavigation = keyboardInput.current;
    const frame = requestAnimationFrame(() => {
      const retained = restorePosition?.focus;
      const target = retained?.isConnected && retained.getClientRects().length
        ? retained
        : restorePosition?.focusKey
          ? [...document.querySelectorAll<HTMLElement>('[data-return-focus]')]
              .find((element) => element.dataset.returnFocus === restorePosition.focusKey)
          : null;
      if (restorePosition && target) {
        window.scrollTo({ top: restorePosition.top, left: 0, behavior: 'instant' });
        if (focusNavigation) target.focus({ preventScroll: true });
      } else {
        window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
        if (focusNavigation) pageHeading.current?.focus({ preventScroll: true });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [page, restorePosition?.key]);

  return (
    <div
      className="app-shell min-h-[100dvh]"
      data-input-mode={keyboardNavigation ? 'keyboard' : 'pointer'}
      onPointerDownCapture={() => { keyboardInput.current = false; setKeyboardNavigation(false); }}
      onKeyDownCapture={() => { keyboardInput.current = true; setKeyboardNavigation(true); }}
      inert={blocked || undefined}
    >
      <header className={`app-header ${game ? 'flex h-16 items-center gap-10 border-b-4 border-b-accent bg-band px-16 text-on-band max-[1150px]:gap-6 max-[1150px]:px-8 max-[700px]:h-auto max-[700px]:min-h-14 max-[700px]:gap-3 max-[700px]:px-4' : 'sticky top-0 z-30 border-b border-b-line bg-glass backdrop-blur-md'}`}>
        <div className={game ? 'contents' : `mx-auto flex h-16 ${freshContainer} items-center gap-8 px-8 max-[1150px]:gap-5 max-[1150px]:px-6 max-[700px]:h-auto max-[700px]:min-h-14 max-[700px]:gap-3 max-[700px]:px-4`}>
        <a
          className={game ? 'text-[17px] font-display font-black italic tracking-[0.02em] text-on-band no-underline' : 'font-dusk-display text-[16px] font-semibold tracking-[-0.022em] text-ink no-underline'}
          aria-label="StudyPlan ホーム"
          href="#"
          onClick={(e) => {
            e.preventDefault();
            setPage('dashboard');
          }}
        >
          {game ? <>Study<span className="text-accent">/</span>Plan</> : 'StudyPlan'}
        </a>
        <nav id="app-sidebar" aria-label="主な画面" className={`flex ${game ? 'gap-7' : 'items-center gap-1'} max-[700px]:fixed max-[700px]:right-0 max-[700px]:bottom-0 max-[700px]:left-0 max-[700px]:z-40 max-[700px]:grid max-[700px]:grid-cols-[repeat(4,minmax(0,1fr))] max-[700px]:gap-0 max-[700px]:rounded-none max-[700px]:border-0 max-[700px]:p-0 ${game ? 'max-[700px]:overflow-x-clip max-[700px]:border-t-4 max-[700px]:border-t-accent max-[700px]:bg-band' : 'max-[700px]:border-t max-[700px]:border-t-line max-[700px]:bg-glass max-[700px]:backdrop-blur-md'} max-[700px]:pb-[env(safe-area-inset-bottom,0px)]`}>
          {navigation.map((n, index) => {
            const Icon = navIcons[n.id];
            return (
              <button
                key={n.id}
                type="button"
                className={game ? gameNavButton(navigationPage === n.id, index) : navButton(navigationPage === n.id)}
                aria-current={navigationPage === n.id ? 'page' : undefined}
                aria-label={game ? n.name : undefined}
                onClick={() => setPage(n.id)}
              >
                {game ? (
                  <span lang="en">{n.label}</span>
                ) : (
                  <>
                    <Icon size={16} strokeWidth={1.75} aria-hidden="true" className="hidden shrink-0 max-[700px]:block" />
                    <span>{n.name}</span>
                  </>
                )}
              </button>
            );
          })}
        </nav>
        <span className={`save-status ms-auto text-[12px] ${game ? (saving ? 'pending font-bold text-on-band' : 'text-band-muted') : `font-medium ${saving ? 'pending text-warning' : 'text-muted'}`}`} role="status">
          {recovering
            ? '保存未確認'
            : connectionError
              ? 'Windowsへの接続を確認できません'
            : saving
              ? '保存中…'
              : saved
                ? lanMode ? 'Windowsに保存済み' : '保存済み'
                : '未保存'}
        </span>
        </div>
      </header>
      <main className="min-w-0 max-[700px]:pb-[calc(64px+env(safe-area-inset-bottom,0px))]">
        {/* Game UI: content sits on a white paper panel with a hard ink shadow over the signal-color page. */}
        <div className={`@container ${game ? 'mx-auto mt-10 mb-12 max-w-[1280px] border-4 border-band bg-surface px-16 pt-12 pb-12 shadow-[12px_12px_0_var(--band)] max-[1359px]:mx-8 max-[1150px]:px-8 max-[1150px]:pt-8 max-[700px]:mx-2 max-[700px]:mt-4 max-[700px]:px-4 max-[700px]:pt-5 max-[700px]:pb-8 max-[700px]:shadow-[6px_6px_0_var(--band)]' : `mx-auto ${freshContainer} px-8 pt-8 pb-14 max-[1150px]:px-6 max-[1150px]:pt-6 max-[700px]:px-4 max-[700px]:pt-5 max-[700px]:pb-8`}`}>
          {demoMode && (
            <p className={`mx-0 mt-0 mb-5 text-[13px] text-muted ${game ? 'border-b border-b-line pb-3 text-[14px]' : 'rounded-control bg-soft px-4 py-2.5'}`} role="status">
              公開デモです。入力内容はこのブラウザー内だけに保存され、デスクトップ版とは共有されません。
            </p>
          )}
          <div className={`flex items-baseline justify-between ${(page === 'future' || page === 'calendar') ? `future-heading mb-5 ${game ? 'max-w-[960px]' : ''} flex-nowrap gap-3 [&>div]:min-w-0` : `mb-6 ${game ? 'max-w-[960px]' : ''} max-[700px]:mb-4 max-[700px]:flex-wrap max-[700px]:gap-2`}`}>
            <div>
              {onBack && (
                <button
                  type="button"
                  className={`detail-back mb-3 ${game ? '' : 'min-h-9 rounded-pill border-line bg-transparent px-3.5 py-1.5 text-[13px] font-medium text-muted hover:enabled:bg-soft hover:enabled:text-ink'}`}
                  onClick={onBack}
                >
                  {game ? `← ${backLabel}へ戻る` : <><ArrowLeft size={15} strokeWidth={1.75} aria-hidden="true" />{backLabel}へ戻る</>}
                </button>
              )}
              {game ? (
                <h1 className="mt-2 mb-2 text-[42px] font-display font-black italic max-[700px]:text-[28px]" aria-label={active.name} ref={pageHeading} tabIndex={-1}>
                  {[...pageTitles[page]].map((char, index) => (
                    <span key={index} className={`inline-block px-1.5 leading-[1.3] ${index ? '-ms-0.5' : ''} ${cutouts[index % cutouts.length]}`}>{char}</span>
                  ))}
                </h1>
              ) : (
                <h1 className="mb-0 max-[700px]:text-[22px]" ref={pageHeading} tabIndex={-1}>
                  {active.name}
                </h1>
              )}
            </div>
            {['dashboard', 'today'].includes(page) && <CurrentDateTime game={game} />}
          </div>
          {error && (
            <div className={`error-banner mb-5 flex justify-between ${errorBanner(game)} flex-col items-start gap-2`} role="alert">
              <span className="max-w-full wrap-anywhere">{error}</span>
              <button type="button" className="min-h-11 shrink-0 whitespace-nowrap" onClick={dismissError}>閉じる</button>
            </div>
          )}
          {externalUpdate && (
            <div className="note" role="status">
              別の端末で更新されました。 <button type="button" onClick={reloadExternal}>最新を読み込む</button>
            </div>
          )}
          {connectionError && (
            <div className={`error-banner mb-5 flex justify-between ${errorBanner(game)} items-center`} role="status">
              <span>Windowsに接続できません。配信PCとWi-Fiを確認してください。</span>
              <button type="button" onClick={checkConnection}>再接続</button>
            </div>
          )}
          {children}
          <footer className="mt-14 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line pt-4 text-[12px] text-muted">
            <span>{demoMode ? 'デモ（このブラウザーに保存）' : lanMode ? 'Windowsに保存' : 'この端末に保存'}</span>
            <span className="tabular-nums">StudyPlan v{version}</span>
          </footer>
        </div>
      </main>
    </div>
  );
}
