import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { contractDay, progressContractFixture } from '../fixtures/progressContract';

test.beforeEach(async ({ page }) => {
  await page.clock.install({ time: new Date(`${contractDay}T12:00:00+09:00`) });
});

test('ゲームUI廃止後はFresh-UI固定で表示し、文字サイズ設定を保持してWCAGを満たす', async ({ page }) => {
  await page.addInitScript((state) => {
    if (!localStorage.getItem('studyplan-demo-state-v1'))
      localStorage.setItem('studyplan-demo-state-v1', JSON.stringify({ revision: 1, data: state }));
  }, progressContractFixture());
  await page.goto('./');

  const nav = page.getByRole('navigation', { name: '主な画面' });
  await expect(page.locator('html')).toHaveAttribute('data-ui', 'fresh');
  await expect(nav.getByRole('button', { name: '今日' })).toHaveText('今日');
  await expect(page.getByRole('heading', { name: 'ログインボーナス' })).toHaveCount(0);
  await expect(page.getByRole('region', { name: '今日のミッション' })).toHaveCount(0);
  expect((await new AxeBuilder({ page }).include('main').withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze()).violations).toEqual([]);

  await nav.getByRole('button', { name: '設定' }).click();
  await expect(page.getByLabel('画面のスタイル')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'スクリーンタイム' })).toHaveCount(0);

  const textScaleSelect = page.getByLabel('文字サイズ');
  await textScaleSelect.selectOption('large');
  await expect(page.locator('html')).toHaveAttribute('data-text-scale', 'large');
  expect((await new AxeBuilder({ page }).include('main').withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze()).violations).toEqual([]);

  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-ui', 'fresh');
  await expect(page.locator('html')).toHaveAttribute('data-text-scale', 'large');
  await nav.getByRole('button', { name: '設定' }).click();
  await expect(page.getByLabel('文字サイズ')).toHaveValue('large');
  await nav.getByRole('button', { name: '今日' }).click();
  await expect(page.getByRole('heading', { name: 'ログインボーナス' })).toHaveCount(0);
});

test('旧データのuiStyleがgameでもFresh-UIとして安全に起動しWCAGを満たす', async ({ page }) => {
  const legacyState = { ...progressContractFixture(), uiStyle: 'game' as const };
  await page.addInitScript((state) => {
    if (!localStorage.getItem('studyplan-demo-state-v1'))
      localStorage.setItem('studyplan-demo-state-v1', JSON.stringify({ revision: 1, data: state }));
  }, legacyState);
  await page.goto('./');

  const nav = page.getByRole('navigation', { name: '主な画面' });
  await expect(page.locator('html')).toHaveAttribute('data-ui', 'fresh');
  await expect(nav.getByRole('button', { name: '今日' })).toHaveText('今日');
  await expect(page.getByText('TODAY', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'ログインボーナス' })).toHaveCount(0);
  expect((await new AxeBuilder({ page }).include('main').withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze()).violations).toEqual([]);
});
