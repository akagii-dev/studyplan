import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { contractDay, progressContractFixture } from '../fixtures/progressContract';

function scheduleTestState() {
  const state = progressContractFixture();
  state.settings.meals = {
    lunch: { start: 720, duration: 45 }, // 12:00-12:45
  };
  if (state.plan) {
    state.plan.settingsSnapshot = structuredClone(state.settings);
  }
  return state;
}

test('現在時刻に応じて今日画面・今日のスケジュール・ヘッダーが自動更新され、余計な装飾なく進行中・次・終了を表示する', async ({ page }) => {
  await page.clock.install({ time: new Date(`${contractDay}T09:10:00+09:00`) });
  await page.addInitScript((state) => {
    if (!localStorage.getItem('studyplan-demo-state-v1')) {
      localStorage.setItem('studyplan-demo-state-v1', JSON.stringify({ revision: 1, data: state }));
    }
  }, scheduleTestState());
  await page.goto('./');

  // Integrated inside the dashboard-today card with no extra card inception, icons, or progressbar slop.
  const todayCard = page.locator('.dashboard-today');
  const banner = todayCard.locator('.now-schedule');
  await expect(banner).toBeVisible();
  await expect(banner).toHaveAttribute('data-now-status', 'active');
  await expect(banner.locator('svg')).toHaveCount(0);
  await expect(banner).toContainText('09:00–09:20');
  await expect(banner).toContainText('未報告の教材');
  await expect(banner).toContainText('いま · 残り 10分');
  await expect(banner).toContainText('次 09:30–09:50 ゼロの教材');

  // Header shows current date and clock time even on narrow viewports.
  await expect(page.getByText('2026 / 09 / 24（木） 09:10')).toBeVisible();

  // TodayRecorder shows an inline active label on the currently running row.
  const activeRow = page.locator('.daily-record-row').filter({ hasText: '未報告の教材' });
  await expect(activeRow.locator('.now-row-badge')).toHaveText('いま 09:00–09:20');
  await expect(page.getByRole('progressbar')).toHaveCount(0);

  // Fast-forward to 09:22 (gap between sessions) without reloading.
  await page.clock.fastForward(12 * 60 * 1000);
  await expect(banner).toHaveAttribute('data-now-status', 'upcoming');
  await expect(banner).toContainText('次 09:30–09:50');
  await expect(banner).toContainText('あと 8分');
  await expect(banner).toContainText('ゼロの教材');
  await expect(activeRow.locator('.now-row-badge')).toHaveCount(0);

  // Open 今日のスケジュール and verify timeline marker & meals/study ordering.
  await page.getByRole('button', { name: '今日のスケジュール', exact: true }).click();
  const schedule = page.locator('.today-schedule');
  await expect(schedule).toBeVisible();
  await expect(schedule.locator('.now-schedule')).toHaveAttribute('data-now-status', 'upcoming');
  await expect(schedule.locator('.now-time-marker')).toHaveText('現在 09:22');
  await expect(schedule.locator('.busy-event').filter({ hasText: '昼食' })).toContainText('12:00');

  // Advance into lunch (12:15): active busy-event is highlighted with .is-now.
  await page.clock.fastForward(173 * 60 * 1000);
  await expect(schedule.locator('.now-schedule')).toHaveAttribute('data-now-status', 'active');
  await expect(schedule.locator('.now-schedule')).toContainText('昼食');
  await expect(schedule.locator('.busy-event.is-now')).toContainText('いま · 残り 30分');

  // Advance past the last item (13:00): finished state with end-of-day time marker.
  await page.clock.fastForward(45 * 60 * 1000);
  await expect(schedule.locator('.now-schedule')).toHaveAttribute('data-now-status', 'finished');
  await expect(schedule.locator('.now-schedule')).toContainText('今日の予定は終了しました（最終 12:45）');
  await expect(schedule.locator('.now-time-marker')).toHaveText('現在 13:00');
});

test('ハイコントラスト配色と現在時刻スケジュール表示が Fresh-UI・ゲームUI の明暗で崩れず WCAG 検査を通過する', async ({ page }) => {
  await page.clock.install({ time: new Date(`${contractDay}T09:10:00+09:00`) });
  await page.addInitScript((state) => {
    if (!localStorage.getItem('studyplan-demo-state-v1')) {
      localStorage.setItem('studyplan-demo-state-v1', JSON.stringify({ revision: 1, data: state }));
    }
  }, scheduleTestState());
  await page.goto('./');

  // Verify the raised high-contrast tokens on Fresh-UI light.
  const freshTokens = await page.evaluate(() => {
    const cs = getComputedStyle(document.documentElement);
    return {
      ink: cs.getPropertyValue('--ink').trim(),
      muted: cs.getPropertyValue('--muted').trim(),
      border: cs.getPropertyValue('--border').trim(),
      control: cs.getPropertyValue('--control-border').trim(),
    };
  });
  expect(freshTokens).toEqual({
    ink: '#171614',
    muted: '#4c4a45',
    border: '#c7c2b6',
    control: '#6d6a62',
  });

  for (const ui of ['fresh', 'game'] as const) {
    for (const appearance of ['light', 'dark'] as const) {
      await page.evaluate(
        ({ style, mode }) => {
          document.documentElement.dataset.ui = style;
          document.documentElement.dataset.appearance = mode;
        },
        { style: ui, mode: appearance },
      );
      // Settle CSS color/background transitions when switching tokens under an installed test clock.
      await page.clock.runFor(250);
      await page.evaluate(() =>
        document.getAnimations().forEach((animation) => {
          animation.finish();
        }),
      );
      await expect(page.locator('.now-schedule')).toBeVisible();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
      expect(overflow, `${ui}/${appearance} overflow`).toBe(true);
      const axe = await new AxeBuilder({ page })
        .include('main')
        .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
        .analyze();
      expect(axe.violations, `${ui}/${appearance} axe`).toEqual([]);
    }
  }
});
