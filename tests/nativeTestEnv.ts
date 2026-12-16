/**
 * Env for the debug app under native E2E. By default the window runs off-screen, unfocused and
 * off the taskbar so a run neither covers the screen nor reacts to the user's input.
 * Set STUDYPLAN_TEST_FOREGROUND=1 to watch the window instead.
 */
export function nativeTestEnv(debugPort: number) {
  const background = process.env.STUDYPLAN_TEST_FOREGROUND !== '1';
  const args = [`--remote-debugging-port=${debugPort}`];
  // An off-screen window counts as occluded; keep its rendering and timers running.
  if (background)
    args.push(
      '--disable-features=CalculateNativeWinOcclusion',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--disable-background-timer-throttling',
    );
  return {
    ...(background ? { STUDYPLAN_TEST_BACKGROUND: '1' } : {}),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: args.join(' '),
  };
}
