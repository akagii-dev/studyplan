import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { contractDay, progressContractFixture } from '../fixtures/progressContract';
import type { AppState } from '../../src/domain/model';

function scheduleFixture(): AppState {
  const state = progressContractFixture();
  state.settings.exams[0].color = '#0b8043';
  state.settings.windows.push({
    id: 'class-thu',
    kind: 'class',
    name: '刑法特講II',
    from: contractDay,
    to: contractDay,
    weekdays: [4],
    start: 780,
    end: 880,
  });
  state.settings.meals = {
    lunch: { start: 720, duration: 40 },
  };
  state.plan!.settingsSnapshot = structuredClone(state.settings);
  return state;
}

async function seed(page: Page, state: AppState, time = `${contractDay}T10:00:00+09:00`) {
  await page.clock.install({ time: new Date(time) });
  await page.addInitScript((data) => {
    if (!localStorage.getItem('studyplan-demo-state-v1')) {
      localStorage.setItem('studyplan-demo-state-v1', JSON.stringify({ revision: 1, data }));
    }
  }, state);
  await page.goto('./');
  await expect(page.locator('.daily-record-row')).toHaveCount(6);
}

async function settleVisuals(page: Page) {
  await page.clock.runFor(300);
  await page.evaluate(() => {
    document.getAnimations().forEach((animation) => animation.finish());
  });
}

test('今日画面と今日のスケジュールにDuskタイムラインと現在時刻の赤線を表示し、時刻進行・ブロッククリック記録・不要テキスト撤去を守る', async ({
  page,
}) => {
  await seed(page, scheduleFixture(), `${contractDay}T10:00:00+09:00`);

  // Dusk Fresh UI defaults to dark slate with no verbose schedule banners or row timing badges.
  await expect(page.locator('html')).toHaveAttribute('data-ui', 'fresh');
  await expect(page.locator('html')).toHaveAttribute('data-appearance', 'dark');
  await expect(page.locator('.now-schedule-banner')).toHaveCount(0);
  await expect(page.locator('.now-row-badge')).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText('いま · 残り');

  const dashTimeline = page.locator('.dashboard-timeline .today-timeline');
  await expect(dashTimeline).toBeVisible();
  const nowLine = dashTimeline.locator('.today-now-line');
  await expect(nowLine).toBeVisible();
  await expect(nowLine).toHaveAttribute('aria-label', '現在時刻 10:00');
  await expect(nowLine).toHaveText('');
  await expect(dashTimeline).toContainText('刑法特講II');

  const beforeTop = await nowLine.evaluate((el) => parseFloat(getComputedStyle(el).top));
  await page.clock.fastForward(20 * 60 * 1000);
  await expect(nowLine).toHaveAttribute('aria-label', '現在時刻 10:20');
  const afterTop = await nowLine.evaluate((el) => parseFloat(getComputedStyle(el).top));
  expect(afterTop - beforeTop).toBeCloseTo(16, 0);

  // Clicking a study block in the timeline focuses its recorder input without saving.
  const beforeRecords = await page.evaluate(
    () => JSON.parse(localStorage.getItem('studyplan-demo-state-v1')!).data.records.length,
  );
  await dashTimeline.getByRole('button', { name: /一部の教材/ }).click();
  const targetInput = page
    .locator('.daily-record-row')
    .filter({ hasText: '一部の教材' })
    .getByRole('textbox');
  await expect(targetInput).toBeFocused();
  expect(
    await page.evaluate(
      () => JSON.parse(localStorage.getItem('studyplan-demo-state-v1')!).data.records.length,
    ),
  ).toBe(beforeRecords);

  // Today's full schedule shows full TodayTimeline + red line without banners.
  await page.getByRole('button', { name: '今日のスケジュール', exact: true }).click();
  await expect(page.locator('.today-schedule .today-timeline')).toBeVisible();
  await expect(page.locator('.today-schedule .today-now-line')).toHaveAttribute(
    'aria-label',
    '現在時刻 10:20',
  );
  await expect(page.locator('.now-schedule-banner')).toHaveCount(0);
});

test('Dusk（ダーク／ライト）とゲームUIでタイムラインおよび24色試験パレットがアクセシビリティとレイアウトを保つ', async ({
  page,
}) => {
  await seed(page, scheduleFixture(), `${contractDay}T10:30:00+09:00`);

  for (const mode of [
    { ui: 'fresh', appearance: 'dark' },
    { ui: 'fresh', appearance: 'light' },
    { ui: 'game', appearance: 'light' },
    { ui: 'game', appearance: 'dark' },
  ]) {
    await page.evaluate(({ ui, appearance }) => {
      document.documentElement.dataset.ui = ui;
      document.documentElement.dataset.appearance = appearance;
    }, mode);
    await settleVisuals(page);
    expect(
      (
        await new AxeBuilder({ page })
          .include('main')
          .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
          .analyze()
      ).violations,
    ).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
      true,
    );
  }

  // Verify Google Calendar 24-color exam palette and simplified display settings (no color theme select).
  await page.evaluate(() => {
    document.documentElement.dataset.ui = 'fresh';
    document.documentElement.dataset.appearance = 'dark';
  });
  await page.locator('nav').getByRole('button', { name: '設定', exact: true }).click();
  await expect(page.getByLabel('カラーテーマ')).toHaveCount(0);
  // Verify contrast (default 90%) & glass opacity (default 80%) sliders adjust CSS vars, persist, and reset.
  const contrastSlider = page.getByLabel('コントラスト', { exact: true });
  const glassSlider = page.getByLabel('ガラスの不透明度', { exact: true });
  await expect(contrastSlider).toHaveValue('90');
  await expect(glassSlider).toHaveValue('80');
  await contrastSlider.fill('115');
  await glassSlider.fill('65');
  await expect
    .poll(() =>
      page.evaluate(() => ({
        boost: document.documentElement.style.getPropertyValue('--contrast-boost').trim(),
        glass: document.documentElement.style.getPropertyValue('--glass-alpha').trim(),
        blur: document.documentElement.style.getPropertyValue('--glass-blur').trim(),
        rim: document.documentElement.style.getPropertyValue('--glass-rim-opacity').trim(),
      })),
    )
    .toEqual({ boost: '8.25%', glass: '65%', blur: '27px', rim: '0.81' });
  await page.getByRole('button', { name: 'コントラストを既定に戻す', exact: true }).click();
  await page.getByRole('button', { name: 'ガラスの不透明度を既定に戻す', exact: true }).click();
  await expect(contrastSlider).toHaveValue('90');
  await expect(glassSlider).toHaveValue('80');
  await expect
    .poll(() =>
      page.evaluate(() => ({
        boost: document.documentElement.style.getPropertyValue('--contrast-boost').trim(),
        glass: document.documentElement.style.getPropertyValue('--glass-alpha').trim(),
        blur: document.documentElement.style.getPropertyValue('--glass-blur').trim(),
        rim: document.documentElement.style.getPropertyValue('--glass-rim-opacity').trim(),
      })),
    )
    .toEqual({ boost: '0.00%', glass: '80%', blur: '25px', rim: '0.73' });
  await page.getByRole('button', { name: '試験・目標の一覧・編集', exact: true }).click();
  await page.getByRole('button', { name: /を編集$/ }).first().click();
  await expect(page.locator('.swatch')).toHaveCount(24);
  await settleVisuals(page);
  expect(
    (
      await new AxeBuilder({ page })
        .include('main')
        .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
        .analyze()
    ).violations,
  ).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
    true,
  );

  // Verify Game UI multi-select buttons use high-contrast accent fill and pass Axe checks.
  await page.locator('nav').getByRole('button', { name: '設定', exact: true }).click();
  await page.getByLabel('画面のスタイル').selectOption('game');
  await expect(page.locator('html')).toHaveAttribute('data-ui', 'game');
  await expect(page.getByLabel('カラーテーマ')).toHaveCount(0);
  await page.getByRole('button', { name: '時間枠を設定', exact: true }).click();
  const selectedDay = page.locator('.choices button.selected').first();
  await expect(selectedDay).toBeVisible();
  const gameChoiceColors = await selectedDay.evaluate((el) => {
    const style = getComputedStyle(el);
    return { bg: style.backgroundColor, color: style.color };
  });
  expect(gameChoiceColors.bg).not.toBe(gameChoiceColors.color);
  await settleVisuals(page);
  expect(
    (
      await new AxeBuilder({ page })
        .include('main')
        .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
        .analyze()
    ).violations,
  ).toEqual([]);
});

test('明暗を切り替えた直後でも、操作部品の背景と文字が旧テーマの色のまま残らない', async ({ page }) => {
  await page.goto('./');
  // Read a filled button right after a direct theme change and again once any transition would have ended.
  const colorsAcrossSwitch = () =>
    page.evaluate(async () => {
      const button = [...document.querySelectorAll('button')].find(
        (element) => getComputedStyle(element).backgroundColor !== 'rgba(0, 0, 0, 0)',
      )!;
      const read = () => `${getComputedStyle(button).backgroundColor}|${getComputedStyle(button).color}`;
      const root = document.documentElement;
      root.dataset.appearance = root.dataset.appearance === 'dark' ? 'light' : 'dark';
      await Promise.resolve();
      const immediately = read();
      await new Promise((resolve) => setTimeout(resolve, 400));
      return { immediately, settled: read() };
    });
  for (let round = 0; round < 2; round += 1) {
    const { immediately, settled } = await colorsAcrossSwitch();
    expect(immediately).toBe(settled);
  }
});

test('Issue #15の簡潔な警告・右下トーストの段階的フェード・今日フォームとカレンダー枠のすりガラスを守る', async ({
  page,
}) => {
  const state = scheduleFixture();
  state.settings.buffer += 0.05;
  state.plan!.shortfalls = [
    {
      materialId: 'missing',
      round: 0,
      count: 2,
      minutes: 30,
      reason: '空き枠が不足しています',
    },
  ];
  await seed(page, state, `${contractDay}T10:00:00+09:00`);

  // Problem-input island and timeline island share Liquid Glass styling.
  await expect(page.locator('.dashboard-today')).toHaveClass(/liquid-glass/);
  await expect(page.locator('.dashboard-timeline')).toHaveClass(/liquid-glass/);

  // Calm inline stale-plan prompt shows action without vague incident headings or prose paragraphs.
  const warning = page.locator('.stale-plan-notice', {
    hasText: '変更が計画に未反映です',
  });
  await expect(warning).toBeVisible();
  await expect(warning.getByRole('button', { name: '計画を作り直す', exact: true })).toBeVisible();
  await expect(warning.locator('p')).toHaveCount(0);

  // Bottom-right compact toast starts visible, transitions smoothly to fading, pauses on hover, then closes.
  const toast = page.locator('[data-toast="true"]');
  await expect(toast).toBeVisible();
  await expect(toast).toHaveAttribute('data-toast-phase', 'visible');
  await expect(toast).toContainText('未配置 1件・30分。学習枠を増やすか、余裕率・教材量を見直してください。');
  const box = await toast.boundingBox();
  expect(box).not.toBeNull();
  const viewport = page.viewportSize()!;
  expect(box!.x + box!.width).toBeGreaterThan(viewport.width - 40);
  const minBottom = viewport.width <= 700 ? viewport.height - 100 : viewport.height - 40;
  expect(box!.y + box!.height).toBeGreaterThan(minBottom);
  expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height);

  await page.clock.fastForward(4600);
  await expect(toast).toHaveAttribute('data-toast-phase', 'fading');

  await toast.hover();
  await expect(toast).toHaveAttribute('data-toast-phase', 'visible');
  await page.mouse.move(0, 0);

  await page.clock.fastForward(4600);
  await expect(toast).toHaveAttribute('data-toast-phase', 'fading');
  await page.clock.fastForward(2600);
  await expect(toast).toHaveCount(0);

  // Calendar grid frame also uses Liquid Glass with transparent in-month day cells.
  await page.locator('nav').getByRole('button', { name: '今後の予定', exact: true }).click();
  const grid = page.locator('.calendar-grid');
  await expect(grid).toBeVisible();
  await expect(grid).toHaveClass(/liquid-glass/);
  const dayBg = await grid
    .locator('.day:not(.muted-day)')
    .first()
    .evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(dayBg).toBe('rgba(0, 0, 0, 0)');
});
