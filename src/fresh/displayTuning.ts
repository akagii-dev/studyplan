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
  const paneAlpha = g >= 100 ? 100 : Math.min(98, Math.round(g * 0.88 + 6));
  const softAlpha = g >= 100 ? 100 : Math.min(95, Math.round(g * 0.72 + 4));
  const desktop = isTauriDesktop();
  // The window background stays opaque at the default and above: text contrast must not depend on the
  // wallpaper behind the window. Only a value the user lowers below the default lets the desktop show through.
  const windowAlpha = desktop && g < DEFAULT_GLASS_OPACITY ? Math.round(100 - (DEFAULT_GLASS_OPACITY - g) * 0.9) : 100;

  if (desktop) root.dataset.desktop = 'true';
  else delete root.dataset.desktop;

  root.style.setProperty('--contrast-soften', `${soften.toFixed(2)}%`);
  root.style.setProperty('--contrast-boost', `${boost.toFixed(2)}%`);
  root.style.setProperty('--glass-alpha', `${g}%`);
  root.style.setProperty('--pane-alpha', `${paneAlpha}%`);
  root.style.setProperty('--soft-alpha', `${softAlpha}%`);
  root.style.setProperty('--window-alpha', `${windowAlpha}%`);
}

/** Sync native Windows titlebar & Acrylic backdrop tint with the selected appearance. */
export function syncDesktopWindowAppearance(appearance: 'dark' | 'light' | 'system') {
  if (!isTauriDesktop()) return;
  void invoke('set_window_appearance', { appearance }).catch(() => {});
}
