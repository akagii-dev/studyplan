import { invoke } from '@tauri-apps/api/core';
import { clampGlassOpacity, clampUiContrast } from '../domain/model';
import { demoMode, lanMode } from '../runtime';

export const isTauriDesktop = () =>
  !demoMode && !lanMode && typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

/** Apply Fresh-UI dynamic contrast & iOS Liquid Glass optical variables immediately on `:root`. */
export function applyFreshDisplayVariables(contrast?: number, glassOpacity?: number) {
  const root = document.documentElement;
  const c = clampUiContrast(contrast);
  const g = clampGlassOpacity(glassOpacity);
  const soften = Math.max(0, 100 - c) * 0.45;
  const boost = Math.max(0, c - 100) * 0.55;
  const desktop = isTauriDesktop();

  // Slider scale: 30% (crystal-clear Liquid Glass) .. 100% (completely opaque), 80% default.
  const t = Math.min(1, Math.max(0, (g - 30) / (100 - 30)));
  const paneAlpha = g >= 100 ? 100 : Math.round(20 + 38 * t);
  const softAlpha = g >= 100 ? 100 : Math.round(16 + 34 * t);
  const glassBlur = g >= 100 ? 0 : Math.round(32 - 10 * t);
  const glassSaturate = g >= 100 ? 100 : Math.round(215 - 30 * t);
  const rimOpacity = g >= 100 ? 0 : Number((1 - 0.38 * t).toFixed(2));

  // Prevent double-layer opacity stacking between the desktop DWM backdrop and Liquid Glass islands.
  const windowAlphaLight = desktop ? (g >= 100 ? 100 : Math.round(4 + 44 * (t ** 1.6))) : 100;
  const windowAlphaDark = desktop ? (g >= 100 ? 100 : Math.round(14 + 54 * (t ** 1.45))) : 100;

  const canvasFieldOpacity =
    g >= 100
      ? 0
      : desktop
        ? Number((0.18 * (0.35 + 0.65 * t)).toFixed(2))
        : Number((1 - 0.25 * t).toFixed(2));

  if (desktop) root.dataset.desktop = 'true';
  else delete root.dataset.desktop;

  root.style.setProperty('--contrast-soften', `${soften.toFixed(2)}%`);
  root.style.setProperty('--contrast-boost', `${boost.toFixed(2)}%`);
  root.style.setProperty('--glass-alpha', `${g}%`);
  root.style.setProperty('--pane-alpha', `${paneAlpha}%`);
  root.style.setProperty('--soft-alpha', `${softAlpha}%`);
  root.style.setProperty('--glass-blur', `${glassBlur}px`);
  root.style.setProperty('--glass-saturate', `${glassSaturate}%`);
  root.style.setProperty('--glass-brightness', g >= 100 ? '1' : '1.03');
  root.style.setProperty('--glass-rim-opacity', String(rimOpacity));
  if (g >= 100) root.style.setProperty('--glass-sheen', 'none');
  else root.style.removeProperty('--glass-sheen');
  root.style.setProperty('--window-alpha', `${windowAlphaDark}%`);
  root.style.setProperty('--window-alpha-light', `${windowAlphaLight}%`);
  root.style.setProperty('--canvas-field-opacity', String(canvasFieldOpacity));
}

/** Sync native Windows titlebar & Acrylic backdrop tint with the selected appearance. */
export function syncDesktopWindowAppearance(appearance: 'dark' | 'light' | 'system') {
  if (!isTauriDesktop()) return;
  void invoke('set_window_appearance', { appearance }).catch(() => {});
}
