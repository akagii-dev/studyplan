import { invoke } from '@tauri-apps/api/core';
import { DEFAULT_GLASS_OPACITY, clampGlassOpacity, clampUiContrast } from '../domain/model';
import { demoMode, lanMode } from '../runtime';

export const isTauriDesktop = () =>
  !demoMode && !lanMode && typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

/** Apply Fresh-UI dynamic contrast & glass opacity variables immediately on `:root`. */
export function applyFreshDisplayVariables(contrast?: number, glassOpacity?: number) {
  const root = document.documentElement;
  const c = clampUiContrast(contrast);
  const g = clampGlassOpacity(glassOpacity);
  const soften = Math.max(0, 100 - c) * 0.45;
  const boost = Math.max(0, c - 100) * 0.55;
  const desktop = isTauriDesktop();
  // The window background stays opaque at the default and above: text contrast must not depend on the
  // wallpaper behind the window. Below the default the desktop ground fades out quickly (fully at 30%) and the
  // Windows Acrylic backdrop shows through, so the panes float on it as frosted glass. Light mode lets the bright
  // acrylic show as is (dark text stays readable on it); dark mode keeps a 30% tint of the window color so the
  // light, small text placed directly on the ground (date, counts, footer) keeps its contrast.
  const clear = desktop ? Math.min(1, Math.max(0, (DEFAULT_GLASS_OPACITY - g) / (DEFAULT_GLASS_OPACITY - 30))) : 0;
  const fade = (1 - clear) ** 2;
  const windowAlpha = Math.round(30 + 70 * fade);
  const windowAlphaLight = Math.round(100 * fade);
  // Over a see-through window the panes, wells and top bar keep a floor so the text on them stays readable.
  const floor = (alpha: number, min: number) => (clear > 0 ? Math.max(alpha, min) : alpha);
  const paneAlpha = g >= 100 ? 100 : floor(Math.min(98, Math.round(g * 0.88 + 6)), 46);
  const softAlpha = g >= 100 ? 100 : floor(Math.min(95, Math.round(g * 0.72 + 4)), 38);
  const glassAlpha = floor(g, 70);

  if (desktop) root.dataset.desktop = 'true';
  else delete root.dataset.desktop;

  root.style.setProperty('--contrast-soften', `${soften.toFixed(2)}%`);
  root.style.setProperty('--contrast-boost', `${boost.toFixed(2)}%`);
  root.style.setProperty('--glass-alpha', `${glassAlpha}%`);
  root.style.setProperty('--pane-alpha', `${paneAlpha}%`);
  root.style.setProperty('--soft-alpha', `${softAlpha}%`);
  root.style.setProperty('--window-alpha', `${windowAlpha}%`);
  root.style.setProperty('--window-alpha-light', `${windowAlphaLight}%`);
}

/** Sync native Windows titlebar & Acrylic backdrop tint with the selected appearance. */
export function syncDesktopWindowAppearance(appearance: 'dark' | 'light' | 'system') {
  if (!isTauriDesktop()) return;
  void invoke('set_window_appearance', { appearance }).catch(() => {});
}
