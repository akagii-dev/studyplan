import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { contractDay, contractFuture, progressContractFixture } from '../fixtures/progressContract';
import { initialState, type AppState } from '../../src/domain/model';
import { PLAN_CALCULATION_VERSION } from '../../src/domain/sessionPolicy';
import { createProgressBaseline } from '../../src/domain/progressReflection';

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

  // Today's full schedule shows full TodayTimeline + red line without banners, using an edit icon on the entry button.
  const scheduleNavButton = page.getByRole('button', { name: '今日のスケジュール', exact: true });
  await expect(scheduleNavButton.locator('svg.lucide-pencil')).toHaveCount(1);
  await scheduleNavButton.click();
  await expect(page.locator('.today-schedule .today-timeline')).toBeVisible();
  await expect(page.locator('.today-schedule .today-now-line')).toHaveAttribute(
    'aria-label',
    '現在時刻 10:20',
  );
  await expect(page.locator('.now-schedule-banner')).toHaveCount(0);
});

test('今日のスケジュールで勉強できない時間の追加・削除・ドラッグ移動と玉突きシフト・元に戻す・アクセシビリティを守る', async ({
  page,
}) => {
  await seed(page, scheduleFixture(), `${contractDay}T08:30:00+09:00`);

  await page.getByRole('button', { name: '今日のスケジュール', exact: true }).click();
  const timeline = page.locator('.today-schedule .today-timeline');
  await expect(timeline).toBeVisible();

  // (a) Add an unavailable time slot (09:00-10:00) via the inline editor and verify cascading shift + persistence.
  await page.getByRole('button', { name: '勉強できない時間を追加', exact: true }).click();
  await page.getByLabel('予定名', { exact: true }).fill('病院');
  await page.getByLabel('開始時刻', { exact: true }).fill('09:00');
  await page.getByLabel('終了時刻', { exact: true }).fill('10:00');
  await expect(page.locator('.today-schedule')).toContainText('件の予定がずれます');
  await page.getByRole('button', { name: '追加する', exact: true }).click();

  await expect(timeline).toContainText('病院');
  await expect(
    timeline.locator('[data-item-id="2026-09-24-missing"] button'),
  ).toHaveAttribute('aria-label', /10:00–10:20/);
  await expect(
    timeline.locator('[data-item-id="2026-09-24-zero"] button'),
  ).toHaveAttribute('aria-label', /10:20–10:40/);
  await expect(page.locator('.save-status')).toHaveText('保存済み');

  await page.reload();
  await expect(timeline).toBeVisible();
  await expect(timeline).toContainText('病院');
  await expect(
    timeline.locator('[data-item-id="2026-09-24-missing"] button'),
  ).toHaveAttribute('aria-label', /10:00–10:20/);

  // (b) Drag a study session downward by 30 min (24px at 48px/h) onto the next block so colliding blocks shift forward and persist.
  const firstItem = timeline.locator('[data-item-id="2026-09-24-missing"] button');
  const secondItem = timeline.locator('[data-item-id="2026-09-24-zero"] button');
  await firstItem.scrollIntoViewIfNeeded();
  const firstBox = (await firstItem.boundingBox())!;
  const startX = firstBox.x + firstBox.width / 2;
  const startY = firstBox.y + firstBox.height / 2;
  const endY = startY + 24;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX, endY, { steps: 10 });
  await page.mouse.up();

  await expect(firstItem).toHaveAttribute('aria-label', /10:30–10:50/);
  await expect(secondItem).toHaveAttribute('aria-label', /10:50–11:10/);
  await expect(page.locator('.save-status')).toHaveText('保存済み');

  await page.reload();
  await expect(timeline).toBeVisible();
  await expect(
    timeline.locator('[data-item-id="2026-09-24-missing"] button'),
  ).toHaveAttribute('aria-label', /10:30–10:50/);
  await expect(
    timeline.locator('[data-item-id="2026-09-24-zero"] button'),
  ).toHaveAttribute('aria-label', /10:50–11:10/);

  // (c) Edit the exception, verify Undo restores it, then delete with one-step confirmation.
  await page
    .getByRole('region', { name: 'スケジュールの編集' })
    .getByRole('button', { name: /病院 09:00–10:00/ })
    .click();
  await page.getByLabel('予定名', { exact: true }).fill('歯医者');
  await page.getByRole('button', { name: '更新する', exact: true }).click();
  await expect(timeline).toContainText('歯医者');

  await page.getByRole('button', { name: '元に戻す', exact: true }).click();
  await expect(timeline).toContainText('病院');
  await expect(timeline).not.toContainText('歯医者');

  await page.getByRole('button', { name: '病院を削除', exact: true }).click();
  await page.getByRole('button', { name: '削除する', exact: true }).click();
  await expect(timeline).not.toContainText('病院');

  // (d) Check WCAG 2.2 AA and horizontal overflow in both dark and light appearances.
  for (const appearance of ['dark', 'light'] as const) {
    await page.evaluate((mode) => {
      document.documentElement.dataset.appearance = mode;
    }, appearance);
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

function parallelSwapFixture(): AppState {
  const state = initialState();
  state.settings.block = 50;
  state.settings.rest = 10;
  state.settings.parallelMaterials = 3;
  state.settings.exams = [
    {
      id: 'exam',
      name: '並列試験',
      start: contractDay,
      target: '2026-09-30',
      priority: 2,
      color: '#0b8043',
      reviewDays: 0,
    },
  ];
  state.settings.materials = [
    { id: 'ma', examId: 'exam', name: '教材A', total: 20, order: 1, rounds: [{ completed: 0, minutes: 5 }] },
    { id: 'mb', examId: 'exam', name: '教材B', total: 20, order: 2, rounds: [{ completed: 0, minutes: 5 }] },
    { id: 'mc', examId: 'exam', name: '教材C', total: 20, order: 3, rounds: [{ completed: 0, minutes: 5 }] },
  ];
  state.settings.windows = [
    {
      id: 'study',
      name: '学習枠',
      kind: 'study',
      from: contractDay,
      to: '2026-09-30',
      weekdays: [0, 1, 2, 3, 4, 5, 6],
      start: 540,
      end: 1200,
    },
  ];
  state.settings.meals = { lunch: { start: 720, duration: 45 } };
  const sessions = [
    { id: 'sa', date: contractDay, materialId: 'ma', examId: 'exam', round: 0, count: 10, kind: 'study' as const, fixed: false, start: 540, end: 590 },
    { id: 'sb', date: contractDay, materialId: 'mb', examId: 'exam', round: 0, count: 10, kind: 'study' as const, fixed: false, start: 600, end: 650 },
    { id: 'sc', date: contractDay, materialId: 'mc', examId: 'exam', round: 0, count: 10, kind: 'study' as const, fixed: false, start: 660, end: 710 },
  ];
  state.plan = {
    id: 'swap-plan',
    from: contractDay,
    createdAt: `${contractDay}T00:00:00+09:00`,
    approvedAt: `${contractDay}T00:00:00+09:00`,
    calculationVersion: PLAN_CALCULATION_VERSION,
    settingsSnapshot: structuredClone(state.settings),
    capacities: [],
    conflicts: [],
    shortfalls: [],
    sessions,
  };
  state.plan.progressBaseline = createProgressBaseline(state.plan, [], contractDay, 0);
  state.plan.adjustmentBasis = { date: contractDay, records: {}, sessions: structuredClone(sessions) };
  return state;
}

function unplannedOffsetE2EFixture(): AppState {
  const state = initialState();
  state.settings.block = 50;
  state.settings.rest = 10;
  state.settings.parallelMaterials = 3;
  state.settings.exams = [
    {
      id: 'exam',
      name: '総合試験',
      start: contractDay,
      target: '2026-09-30',
      priority: 2,
      color: '#0b8043',
      reviewDays: 0,
    },
  ];
  state.settings.materials = [
    { id: 'planned', examId: 'exam', name: '民法', total: 30, order: 1, rounds: [{ completed: 0, minutes: 3 }] },
    { id: 'outside', examId: 'exam', name: '判例百選', total: 20, order: 2, outsideTerms: true, rounds: [{ completed: 0, minutes: 5 }] },
  ];
  state.settings.windows = [
    {
      id: 'study',
      name: '学習枠',
      kind: 'study',
      from: contractDay,
      to: '2026-09-30',
      weekdays: [0, 1, 2, 3, 4, 5, 6],
      start: 540,
      end: 1200,
    },
  ];
  const sessions = [
    { id: 'today-planned', date: contractDay, materialId: 'planned', examId: 'exam', round: 0, count: 10, kind: 'study' as const, fixed: false, start: 540, end: 570 },
    { id: 'next-planned-1', date: contractFuture, materialId: 'planned', examId: 'exam', round: 0, count: 10, kind: 'study' as const, fixed: false, start: 540, end: 570 },
    { id: 'next-planned-2', date: contractFuture, materialId: 'planned', examId: 'exam', round: 0, count: 10, kind: 'study' as const, fixed: false, start: 600, end: 630 },
    { id: 'next-outside-1', date: contractFuture, materialId: 'outside', examId: 'exam', round: 0, count: 10, kind: 'study' as const, fixed: false, start: 660, end: 710 },
    { id: 'next-outside-2', date: contractFuture, materialId: 'outside', examId: 'exam', round: 0, count: 10, kind: 'study' as const, fixed: false, start: 720, end: 770 },
  ];
  state.plan = {
    id: 'unplanned-offset-plan',
    from: contractDay,
    createdAt: `${contractDay}T00:00:00+09:00`,
    approvedAt: `${contractDay}T00:00:00+09:00`,
    calculationVersion: PLAN_CALCULATION_VERSION,
    settingsSnapshot: structuredClone(state.settings),
    capacities: [],
    conflicts: [],
    shortfalls: [],
    sessions,
  };
  state.plan.progressBaseline = createProgressBaseline(state.plan, [], contractDay, 0);
  state.plan.adjustmentBasis = { date: contractDay, records: {}, sessions: structuredClone(sessions) };
  return state;
}

async function seedCustom(page: Page, state: AppState, expectedRows: number) {
  await page.clock.install({ time: new Date(`${contractDay}T08:30:00+09:00`) });
  await page.addInitScript((data) => {
    if (!localStorage.getItem('studyplan-demo-state-v1')) {
      localStorage.setItem('studyplan-demo-state-v1', JSON.stringify({ revision: 1, data }));
    }
  }, state);
  await page.goto('./');
  await expect(page.locator('.daily-record-row')).toHaveCount(expectedRows);
}

test('今日のスケジュールで上から下への順次スワップ・アニメーション遅延・Ctrl複数選択一括シフトを守る', async ({
  page,
}) => {
  await seedCustom(page, parallelSwapFixture(), 3);
  await page.getByRole('button', { name: '今日のスケジュール', exact: true }).click();
  const timeline = page.locator('.today-schedule .today-timeline');
  await expect(timeline).toBeVisible();

  const blockA = timeline.locator('[data-item-id="sa"] button');
  const blockBWrap = timeline.locator('[data-item-id="sb"]');
  const blockB = blockBWrap.locator('button');
  const blockC = timeline.locator('[data-item-id="sc"] button');

  // (a) 1段下スワップ (A 09:00 -> B 10:00 = +60m = 48px) で全体が押し下がらず [B, A, C] になり、相手要素へ遅延付きアニメーションが設定される
  await blockA.scrollIntoViewIfNeeded();
  const boxA1 = (await blockA.boundingBox())!;
  await page.mouse.move(boxA1.x + boxA1.width / 2, boxA1.y + boxA1.height / 2);
  await page.mouse.down();
  await page.mouse.move(boxA1.x + boxA1.width / 2, boxA1.y + boxA1.height / 2 + 48, { steps: 10 });
  await page.mouse.up();

  await expect(blockB).toHaveAttribute('aria-label', /09:00–09:50/);
  await expect(blockA).toHaveAttribute('aria-label', /10:00–10:50/);
  await expect(blockC).toHaveAttribute('aria-label', /11:00–11:50/);
  const timing = await blockBWrap.evaluate((el) => {
    const cs = getComputedStyle(el);
    return {
      maxDuration: Math.max(...cs.transitionDuration.split(',').map((s) => parseFloat(s))),
      maxDelay: Math.max(...cs.transitionDelay.split(',').map((s) => parseFloat(s))),
    };
  });
  expect(timing.maxDuration).toBeGreaterThan(0);
  expect(timing.maxDelay).toBeGreaterThan(0);

  // (b) 2段下スワップ (B 09:00 -> C 11:00 = +120m = 96px) で [A, C, B] となりリロード後も保持される
  await settleVisuals(page);
  const boxB2 = (await blockB.boundingBox())!;
  await page.mouse.move(boxB2.x + boxB2.width / 2, boxB2.y + boxB2.height / 2);
  await page.mouse.down();
  await page.mouse.move(boxB2.x + boxB2.width / 2, boxB2.y + boxB2.height / 2 + 96, { steps: 10 });
  await page.mouse.up();

  await expect(blockA).toHaveAttribute('aria-label', /09:00–09:50/);
  await expect(blockC).toHaveAttribute('aria-label', /10:00–10:50/);
  await expect(blockB).toHaveAttribute('aria-label', /11:00–11:50/);

  await page.reload();
  await expect(timeline).toBeVisible();
  await expect(blockA).toHaveAttribute('aria-label', /09:00–09:50/);
  await expect(blockC).toHaveAttribute('aria-label', /10:00–10:50/);
  await expect(blockB).toHaveAttribute('aria-label', /11:00–11:50/);

  // (c) Ctrl+クリックで A と C を複数選択 -> 2件まとめて +60分 ドラッグで未選択 B が昼食(12:00-12:45)後に玉突きされる
  await blockA.click({ modifiers: ['Control'] });
  await blockC.click({ modifiers: ['Control'] });
  await expect(blockA).toHaveAttribute('aria-pressed', 'true');
  await expect(blockC).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('heading', { name: '2件の予定を選択中' })).toBeVisible();

  await settleVisuals(page);
  const boxA3 = (await blockA.boundingBox())!;
  await page.mouse.move(boxA3.x + boxA3.width / 2, boxA3.y + boxA3.height / 2);
  await page.mouse.down();
  await page.mouse.move(boxA3.x + boxA3.width / 2, boxA3.y + boxA3.height / 2 + 48, { steps: 10 });
  await page.mouse.up();

  await expect(blockA).toHaveAttribute('aria-label', /10:00–10:50/);
  await expect(blockC).toHaveAttribute('aria-label', /11:00–11:50/);
  await expect(blockB).toHaveAttribute('aria-label', /12:45–13:35/);

  // インスペクタの +15分 ボタンで2件まとめてさらに +15分シフト -> 元に戻す -> Escape で選択解除
  await page.getByRole('button', { name: '+15分', exact: true }).click();
  await expect(blockA).toHaveAttribute('aria-label', /10:15–11:05/);
  await expect(blockC).toHaveAttribute('aria-label', /12:45–13:35/);
  await expect(blockB).toHaveAttribute('aria-label', /13:45–14:35/);
  await page.getByRole('button', { name: '元に戻す', exact: true }).click();
  await expect(blockA).toHaveAttribute('aria-label', /10:00–10:50/);

  // 複数選択状態を再構築して dark/light WCAG 2.2 AA と横スクロールなしを確認し、Escape で解除
  await blockA.click({ modifiers: ['Control'] });
  await blockC.click({ modifiers: ['Control'] });
  await expect(page.getByRole('heading', { name: '2件の予定を選択中' })).toBeVisible();
  for (const appearance of ['dark', 'light'] as const) {
    await page.evaluate((mode) => {
      document.documentElement.dataset.appearance = mode;
    }, appearance);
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
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { name: '2件の予定を選択中' })).toHaveCount(0);
});

test('予定外の学習の記録と予定追加の双方で他教材を一部相殺し、タイムライン短縮と翌日以降繰越が連動する', async ({
  page,
}) => {
  await seedCustom(page, unplannedOffsetE2EFixture(), 1);

  // (a) 今日画面の「予定外の学習を記録」で 判例百選 3問(15分) を記録しつつ 民法を 3問(9分) 一部相殺
  await page.locator('.outside-record > summary').click();
  const form = page.locator('.outside-record .study-record-form');
  await form.getByLabel('教材', { exact: true }).selectOption('outside');
  await form.getByRole('textbox', { name: '今回解いた問題数' }).fill('3');
  await expect(form).toContainText('今日の予定を一部相殺（任意）');
  await form.getByRole('textbox', { name: '民法 1周目の相殺数（問）' }).fill('3');
  await expect(form).toContainText('今日 10→7問（3問を明日以降へ繰越）');
  await form.getByRole('button', { name: '記録する', exact: true }).click();

  await expect(page.locator('.daily-record-saved')).toContainText('3問を記録しました（民法 3問を一部相殺し明日以降へ繰越）');
  await expect(page.locator('.daily-record-saved details')).toHaveCount(0);
  await expect(page.locator('.daily-record-row').filter({ hasText: '民法' })).toContainText('あと7問');
  await expect(
    page.locator('.dashboard-timeline').getByRole('button', { name: /民法 09:00–09:21/ }),
  ).toBeVisible();

  await page.reload();
  await expect(page.locator('.daily-record-row').filter({ hasText: '民法' })).toContainText('あと7問');
  const futureCountAfterRecord = await page.evaluate(() => {
    const raw = JSON.parse(localStorage.getItem('studyplan-demo-state-v1')!).data;
    return raw.plan.sessions
      .filter((s: { date: string; materialId: string }) => s.date > '2026-09-24' && s.materialId === 'planned')
      .reduce((n: number, s: { count: number }) => n + s.count, 0);
  });
  expect(futureCountAfterRecord).toBe(23);

  // (b) 今日のスケジュールで「予定外の学習を追加」（時間指定 10分 = 2問）+ 上限クリックで民法を3問(9分)相殺 -> タイムライン反映＆元に戻す
  await page.getByRole('button', { name: '今日のスケジュール', exact: true }).click();
  await page.getByRole('button', { name: '予定外の学習を追加', exact: true }).click();
  await page.getByLabel('教材', { exact: true }).selectOption('outside');
  await page.getByRole('button', { name: '時間で指定', exact: true }).click();
  await page.getByLabel('学習時間（分）', { exact: true }).fill('10');
  await page.getByLabel('開始時刻', { exact: true }).fill('10:00');
  await page.getByRole('button', { name: '上限（3問）', exact: true }).click();

  for (const appearance of ['dark', 'light'] as const) {
    await page.evaluate((mode) => {
      document.documentElement.dataset.appearance = mode;
    }, appearance);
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

  await page.getByRole('button', { name: '追加して調整', exact: true }).click();
  const scheduleTimeline = page.locator('.today-schedule .today-timeline');
  await expect(scheduleTimeline.locator('[data-item-id="today-planned"] button')).toHaveAttribute(
    'aria-label',
    /09:00–09:12/,
  );
  await expect(scheduleTimeline.getByRole('button', { name: /判例百選 10:00–10:10/ })).toBeVisible();
  await expect(page.locator('.today-schedule')).toContainText(
    '予定外の学習を追加しました（民法 3問を相殺し明日以降へ繰越）',
  );

  await page.getByRole('button', { name: '元に戻す', exact: true }).click();
  await expect(scheduleTimeline.locator('[data-item-id="today-planned"] button')).toHaveAttribute(
    'aria-label',
    /09:00–09:21/,
  );
  await expect(scheduleTimeline.getByRole('button', { name: /判例百選/ })).toHaveCount(0);
});

test('今日画面の通常行で予定を超えて記録する同時相殺と、記録済み追加分からの後付け相殺が連動する', async ({
  page,
}) => {
  const state = unplannedOffsetE2EFixture();
  // 商法（5分/問）の当日予定2問を追加（残数10問のうち2問が今日、8問が翌日以降）
  state.settings.materials.push({
    id: 'planned-b',
    examId: 'exam',
    name: '商法',
    total: 10,
    order: 3,
    rounds: [{ completed: 0, minutes: 5 }],
  });
  state.plan!.settingsSnapshot = structuredClone(state.settings);
  state.plan!.sessions.push(
    { id: 'today-b', date: contractDay, materialId: 'planned-b', examId: 'exam', round: 0, count: 2, kind: 'study', fixed: false, start: 600, end: 610 },
    { id: 'next-b', date: contractFuture, materialId: 'planned-b', examId: 'exam', round: 0, count: 8, kind: 'study', fixed: false, start: 800, end: 840 },
  );
  state.plan!.progressBaseline = createProgressBaseline(state.plan!, [], contractDay, 0);
  state.plan!.adjustmentBasis = { date: contractDay, records: {}, sessions: structuredClone(state.plan!.sessions) };

  await seedCustom(page, state, 2);

  // (a) 通常行（商法: あと2問）に 5問 を入力すると、超過3問(15分)ぶんの一部相殺ピッカーがその行に出る
  const shohoItem = page.locator('.daily-record-list [role="listitem"]').filter({ hasText: '商法' });
  const shohoRow = shohoItem.locator('.daily-record-row');
  await shohoRow.getByRole('textbox', { name: '商法 1周目の今回解いた問題数（問）' }).fill('5');
  const rowPicker = shohoItem.locator('.daily-row-offset');
  await expect(rowPicker).toContainText('相殺枠 残り 15分 / 15分');
  await rowPicker.getByRole('textbox', { name: '民法 1周目の相殺数（問）' }).fill('2');
  await expect(rowPicker).toContainText('今日 10→8問（2問を明日以降へ繰越）');
  await shohoRow.getByRole('button', { name: '記録', exact: true }).click();

  await expect(page.locator('.daily-record-saved')).toContainText('5問を記録しました（民法 2問を一部相殺し明日以降へ繰越）');
  await expect(page.locator('.daily-record-row').filter({ hasText: '民法' })).toContainText('あと8問');
  await expect(
    page.locator('.dashboard-timeline').getByRole('button', { name: /民法 09:00–09:24/ }),
  ).toBeVisible();

  // (b) 15分のうち6分使用済みなので、残り9分の後付け相殺パネルが自動で出る
  const recordedOffset = page.locator('.recorded-offset');
  await expect(recordedOffset.locator('> summary')).toContainText('今日の追加分（9分）で残りの予定を相殺');
  await recordedOffset.locator('> summary').click();
  await expect(recordedOffset).toContainText('商法 +3問（15分）／相殺済み 6分');
  await recordedOffset.getByRole('button', { name: '上限（3問）', exact: true }).click();

  for (const appearance of ['dark', 'light'] as const) {
    await page.evaluate((mode) => {
      document.documentElement.dataset.appearance = mode;
    }, appearance);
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

  await recordedOffset.getByRole('button', { name: '選択した分を相殺して繰越', exact: true }).click();
  await expect(page.locator('.daily-record-saved')).toContainText('民法 3問を一部相殺し、明日以降へ繰り越しました。');
  await expect(page.locator('.daily-record-row').filter({ hasText: '民法' })).toContainText('あと5問');
  await expect(
    page.locator('.dashboard-timeline').getByRole('button', { name: /民法 09:00–09:15/ }),
  ).toBeVisible();
  // 相殺枠を使い切ったので後付け相殺パネルは消える
  await expect(recordedOffset).toHaveCount(0);
});
