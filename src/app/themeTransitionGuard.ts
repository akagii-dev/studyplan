/**
 * Switching light/dark, the text size or the display dials must not animate: a 120ms colour
 * transition leaves controls in the old theme for a moment (text and background of different
 * themes, contrast near 1:1). Watching the root attributes also covers changes made outside the
 * shells' own theme effect, and the observer runs before the next style recalculation.
 */
export function installThemeTransitionGuard(root: HTMLElement = document.documentElement) {
  let style: HTMLStyleElement | null = null;
  const release = () => {
    style?.remove();
    style = null;
  };
  const observer = new MutationObserver(() => {
    if (style) return;
    style = document.createElement('style');
    style.textContent = '*, *::before, *::after { transition: none !important; }';
    document.head.appendChild(style);
    requestAnimationFrame(() => requestAnimationFrame(release));
  });
  observer.observe(root, {
    attributes: true,
    attributeFilter: ['data-appearance', 'data-text-scale', 'data-ui', 'data-theme', 'style'],
  });
  return () => {
    observer.disconnect();
    release();
  };
}
