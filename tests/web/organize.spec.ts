import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import type { AppState } from '../../src/domain/model';
import { contractDay, progressContractFixture } from '../fixtures/progressContract';

const readRevision = (page: Page) =>
  page.evaluate(() => JSON.parse(localStorage.getItem('studyplan-demo-state-v1')!).revision as number);

const readState = (page: Page) =>
  page.evaluate(() => JSON.parse(localStorage.getItem('studyplan-demo-state-v1')!).data as AppState);

const nav = (page: Page, name: string) =>
  (name === '今日' ? page.locator('nav') : page).getByRole('button', { name, exact: true }).click();

async function settleAnimations(page: Page) {
  await page.evaluate(() =>
    Promise.allSettled(
      [...document.querySelectorAll('.page-transition')].flatMap((el) =>
        el.getAnimations().map((animation) => animation.finished),
      ),
    ),
  );
}

test('配分・組み替えで同時並行数・ドラッグ並び替え・常に並行を試算中は保存せずプレビューし、反映と元戻し・WCAG確認ができる', async ({
  page,
}) => {
  await page.clock.install({ time: new Date(`${contractDay}T12:00:00+09:00`) });
  await page.addInitScript((data) => {
    if (!localStorage.getItem('studyplan-demo-state-v1'))
      localStorage.setItem('studyplan-demo-state-v1', JSON.stringify({ revision: 1, data }));
  }, progressContractFixture());
  await page.goto('./');
  await expect(page.locator('.daily-record-row')).toHaveCount(6);

  await nav(page, '設定');
  await page.getByRole('button', { name: '配分・組み替え', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: '配分・組み替え' })).toBeVisible();

  const initialRevision = await readRevision(page);
  const preview = page.getByRole('region', { name: '明日からの配分' });
  await expect(preview).toBeVisible();
  await expect(preview).not.toContainText('（試算）');

  // Wide viewport top & first-row alignment check between left list card and right preview card
  const align = await page.evaluate(() => {
    const split = document.querySelector('.split');
    const isWide = !!split && split.clientWidth > 680;
    const [listSec, previewSec] = document.querySelectorAll('.split > section');
    const firstListRow = listSec?.querySelector('ol > li');
    const firstPreviewRow = previewSec?.querySelector('ul > li');
    return {
      isWide,
      listSecTop: listSec?.getBoundingClientRect().top ?? -1,
      previewSecTop: previewSec?.getBoundingClientRect().top ?? -1,
      firstListRowTop: firstListRow?.getBoundingClientRect().top ?? -1,
      firstPreviewRowTop: firstPreviewRow?.getBoundingClientRect().top ?? -1,
    };
  });
  if (align.isWide) {
    expect(Math.abs(align.listSecTop - align.previewSecTop)).toBeLessThanOrEqual(1);
    expect(Math.abs(align.firstListRowTop - align.firstPreviewRowTop)).toBeLessThanOrEqual(2);
  }

  // Renders a single flat list for single-target settings without group buttons, arrow buttons, or inline selects
  const listSection = page.getByRole('region', { name: '教材の優先順位' });
  await expect(listSection).toBeVisible();
  await expect(page.getByRole('button', { name: 'グループを追加', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /分ける$/ })).toHaveCount(0);
  await expect(listSection.getByRole('button', { name: /1つ(上|下)へ/ })).toHaveCount(0);
  await expect(listSection.locator('ol select')).toHaveCount(0);

  // Material rows keep plain hairline dividers with no tinted background or left accent stripe
  const cardPaint = await listSection
    .locator('li[data-material-id]')
    .first()
    .evaluate((el) => ({
      borderLeftWidth: getComputedStyle(el).borderLeftWidth,
      bg: getComputedStyle(el).backgroundColor,
    }));
  expect(cardPaint.borderLeftWidth).toBe('0px');
  expect(cardPaint.bg).toBe('rgba(0, 0, 0, 0)');

  // Open gear popover to switch parallel setting to 2, drag lower item to top, keyboard reorder, toggle always-parallel
  const gear = page.getByRole('button', { name: '配分の設定', exact: true });
  await gear.click();
  await page.getByLabel('進め方', { exact: true }).selectOption('2');
  const settingsDialog = page.getByRole('dialog', { name: '配分の設定' });
  await expect(settingsDialog).toContainText('上から2科目ずつ同時に進めます（ターム1完了後にターム2へ）。');
  await expect(settingsDialog).toContainText('行の「常に並行」をオンにした教材は');
  await page.keyboard.press('Escape');
  await expect(gear).toBeFocused();

  await expect(listSection).toContainText('上から2科目ずつ同時に進めます');
  await expect(listSection.locator('li[data-material-id="missing"]')).toContainText('ターム1');
  await expect(listSection.locator('li[data-material-id="partial"]')).toContainText('ターム2');

  // Pointer drag 'partial' (visible in both wide and narrow viewports) upward onto top edge of first item
  await listSection
    .locator('li[data-material-id="partial"]')
    .dragTo(listSection.locator('li[data-material-id]').first(), {
      sourcePosition: { x: 24, y: 20 },
      targetPosition: { x: 24, y: 6 },
    });
  await expect
    .poll(() =>
      listSection
        .locator('li[data-material-id]')
        .evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.materialId)[0]),
    )
    .toBe('partial');
  await expect(listSection.locator('li[data-material-id="partial"]')).toContainText('ターム1');

  // Pointer drag 'partial' downward past 'zero', then drag it back to top
  await listSection
    .locator('li[data-material-id="partial"]')
    .dragTo(listSection.locator('li[data-material-id="complete"]'), {
      sourcePosition: { x: 24, y: 20 },
      targetPosition: { x: 24, y: 6 },
    });
  await expect
    .poll(() =>
      listSection
        .locator('li[data-material-id]')
        .evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.materialId).slice(0, 3)),
    )
    .toEqual(['missing', 'zero', 'partial']);
  await listSection
    .locator('li[data-material-id="partial"]')
    .dragTo(listSection.locator('li[data-material-id]').first(), {
      sourcePosition: { x: 80, y: 20 },
      targetPosition: { x: 80, y: 6 },
    });
  await expect
    .poll(() =>
      listSection
        .locator('li[data-material-id]')
        .evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.materialId)[0]),
    )
    .toBe('partial');

  // Move 'zero' (ゼロの教材) up via keyboard on its grip handle and enable '常に並行'
  const zeroHandle = listSection.locator('li[data-material-id="zero"] [role="button"]');
  await zeroHandle.focus();
  await page.keyboard.press('ArrowUp');
  await expect
    .poll(() =>
      listSection
        .locator('li[data-material-id]')
        .evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.materialId)[1]),
    )
    .toBe('zero');
  await listSection
    .locator('li[data-material-id="zero"]')
    .getByLabel('常に並行', { exact: true })
    .check();
  await expect(listSection.locator('li[data-material-id="zero"]')).toContainText('毎日並行');
  await expect(listSection.locator('li[data-material-id="missing"]')).toContainText('ターム1');
  await expect(listSection.locator('li[data-material-id="complete"]')).toContainText('ターム2');
  await expect(preview).toContainText('ゼロの教材');
  await expect(preview).toContainText('毎日並行');
  await expect(preview).toContainText('ターム1');
  await expect(preview).toContainText('一部の教材');
  await expect(preview).toContainText('平均 ');
  await expect(preview).toContainText('全体の1日平均');
  await expect(preview).toContainText('開始');
  await expect(preview).toContainText('終了予定');

  // Trial edits and live simulation never persist to storage
  expect(await readRevision(page)).toBe(initialRevision);

  // Fresh UI: axe WCAG 2.2 AA and no horizontal overflow
  await settleAnimations(page);
  expect(
    (
      await new AxeBuilder({ page })
        .include('main')
        .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
        .analyze()
    ).violations,
  ).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);

  // Acknowledge unreported past sessions and apply atomically
  await page.getByLabel('未報告は記録を保留したまま、現在の残数を今後の枠へ再配置する', { exact: true }).check();
  await page.getByRole('button', { name: 'この配分で更新', exact: true }).click();
  await expect(page.getByText('計画を更新しました。', { exact: true })).toBeVisible();

  await expect.poll(async () => (await readState(page)).settings.parallelMaterials).toBe(2);
  const appliedState = await readState(page);
  expect(appliedState.proposal).toBeNull();
  expect(appliedState.settings.materials.find((m) => m.id === 'partial')!.order).toBe(1);
  expect(appliedState.settings.materials.find((m) => m.id === 'zero')!.outsideTerms).toBe(true);

  // Test undo right from confirmation notice, then confirm via detailed Replan screen
  await page.getByRole('button', { name: '前の計画へ戻す', exact: true }).click();
  await expect(page.getByText(/前の計画へ戻しました/)).toBeVisible();
  await expect.poll(async () => (await readState(page)).plan!.id).toBe('contract-plan');

  await page.getByRole('button', { name: '詳しく確認', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: '計画案の確認' })).toBeVisible();
  await page.getByLabel('未報告は記録を保留したまま、現在の残数を今後の枠へ再配置する', { exact: true }).check();
  await page.getByRole('button', { name: 'この内容で更新', exact: true }).click();
  await expect(page.getByText('計画を更新し、カレンダーに反映しました', { exact: true })).toBeVisible();

  // Future screen (calendar) retains its simplified structure without organizer entry button
  await nav(page, '今後の予定');
  await expect(page.locator('.calendar-grid')).toBeVisible();
  await expect(page.getByRole('button', { name: '配分・組み替え', exact: true })).toHaveCount(0);
});
