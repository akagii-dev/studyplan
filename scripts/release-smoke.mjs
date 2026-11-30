import { chromium, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Release builds ignore STUDYPLAN_TEST_DATA_DIR. Run only in a separate Windows test account.
if (process.env.STUDYPLAN_ISOLATED_WINDOWS_PROFILE !== '1')
  throw new Error('配布版は通常のSQLite保存先を使います。隔離したWindowsテストアカウントでのみSTUDYPLAN_ISOLATED_WINDOWS_PROFILE=1を指定してください。');
// release/ holds only the setup.exe installer. Install it in the isolated account, then pass the
// installed studyplan.exe as the first argument or STUDYPLAN_EXE (src-tauri/target/release/studyplan.exe also works).
const exe = process.argv[2] ?? process.env.STUDYPLAN_EXE;
if (!exe)
  throw new Error('起動する実行ファイルを指定してください。インストーラー（release/StudyPlan-X.Y.Z-setup.exe）を隔離アカウントへ導入し、そのstudyplan.exeを引数かSTUDYPLAN_EXEで渡します。');
const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
mkdirSync('.test-data', { recursive: true });
const child = spawn(resolve(exe), [], {
  env: {
    ...process.env,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=9224',
    WEBVIEW2_USER_DATA_FOLDER: mkdtempSync(resolve('.test-data/release-webview-')),
  },
  windowsHide: true,
  stdio: 'ignore',
});
let browser;
try {
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      browser = await chromium.connectOverCDP('http://127.0.0.1:9224');
      break;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  if (!browser) throw new Error('Release WebView2 did not start.');
  let page;
  for (let attempt = 0; attempt < 60; attempt++) {
    page = browser.contexts().flatMap((c) => c.pages())[0];
    if (page && page.url() !== 'about:blank') break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  await expect(page.getByRole('heading', { name: '今日', level: 1 })).toBeVisible();
  await expect(page).toHaveTitle('StudyPlan');
  await expect(page.getByRole('link', { name: 'StudyPlan', exact: true })).toBeVisible();
  await expect(page.getByRole('navigation', { name: '主な画面' }).getByRole('button', { name: '今日', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByText('この端末に保存')).toContainText(`StudyPlan v${version}`);
  const windowTitle = await page.evaluate(() =>
    window.__TAURI_INTERNALS__.invoke('plugin:window|title', { label: 'main' }),
  );
  expect(windowTitle).toBe('StudyPlan');
  if (page.url().includes(':1420')) throw new Error('Release is using the development server.');
  await page.getByRole('navigation', { name: '主な画面' }).getByRole('button', { name: '設定', exact: true }).click();
  await expect(page.getByRole('region', { name: '基本設定' })).toContainText('0/3');
  await expect(page.getByRole('button', { name: '試験を追加', exact: true })).toBeVisible();
  mkdirSync('test-results', { recursive: true });
  await page.screenshot({ path: 'test-results/release-settings.png', fullPage: true });
  await expect(page.getByLabel('表示モード').locator('option')).toHaveText([
    'ライト',
    'ダーク',
    'システム',
  ]);
  const url = page.url();
  await page.evaluate(() =>
    window.__TAURI_INTERNALS__.invoke('plugin:window|close', { label: 'main' }),
  );
  await expect.poll(() => child.exitCode, { timeout: 15000 }).not.toBeNull();
  console.log(
    `Release smoke passed: ${url} (bundled frontend + native SQLite load + normal window close)`,
  );
} finally {
  if (browser) await browser.close();
  if (child.exitCode === null) child.kill();
}
