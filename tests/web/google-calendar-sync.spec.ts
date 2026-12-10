import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { contractDay, progressContractFixture } from '../fixtures/progressContract';
import type { AppState } from '../../src/domain/model';

async function seedDesktopCalendarMock(
  page: Page,
  state: AppState,
  initialGcal = { hasClientSecret: false, hasToken: false },
) {
  await page.clock.install({ time: new Date(`${contractDay}T12:00:00+09:00`) });
  await page.addInitScript(
    ({ initialState, initialGcal }) => {
      if (!localStorage.getItem('studyplan-demo-state-v1')) {
        localStorage.setItem(
          'studyplan-demo-state-v1',
          JSON.stringify({ revision: 1, data: initialState }),
        );
      }

      const gcal = {
        hasClientSecret: initialGcal.hasClientSecret,
        hasToken: initialGcal.hasToken,
        clientIdHint: initialGcal.hasClientSecret ? 'client-123456...' : null,
        tokenExpiresAt: initialGcal.hasToken ? Date.now() + 3_600_000 : null,
        calendarId: null as string | null,
        calendarSummary: null as string | null,
        lastSyncedAt: null as string | null,
        trackedCount: 0,
        days: 3 as number | null,
        syncOnClose: false,
      };
      let eventsState: Record<string, { eventId: string; date: string }> = {};
      const remoteEvents: Array<Record<string, unknown>> = [];

      const snapshotStatus = () => ({ ...gcal, trackedCount: Object.keys(eventsState).length });

      const readEnv = () => {
        const raw = localStorage.getItem('studyplan-demo-state-v1');
        return raw ? JSON.parse(raw) : { revision: 1, data: initialState };
      };

      const w = window as unknown as {
        isTauri?: boolean;
        __TAURI_INTERNALS__?: Record<string, unknown>;
      };
      w.isTauri = true;
      w.__TAURI_INTERNALS__ = {
        metadata: { currentWindow: { label: 'main' } },
        transformCallback: () => Math.floor(Math.random() * 1_000_000),
        invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
          if (cmd === 'load_state') return readEnv();
          if (cmd === 'revision') return readEnv().revision;
          if (cmd === 'commit_state') {
            const env = readEnv();
            const nextData = { ...env.data, ...(args.changes as object) };
            for (const key of (args.removed as string[]) ?? []) {
              delete nextData[key];
            }
            const nextEnv = { revision: env.revision + 1, data: nextData };
            localStorage.setItem('studyplan-demo-state-v1', JSON.stringify(nextEnv));
            return nextEnv.revision;
          }
          if (cmd === 'plugin:event|listen') return 1;
          if (
            cmd === 'plugin:event|unlisten' ||
            cmd === 'save_window_state' ||
            cmd.startsWith('plugin:window|')
          ) {
            return null;
          }
          if (cmd === 'plugin:dialog|open') {
            return 'C:\\mock\\client_secret.json';
          }
          if (cmd === 'google_calendar_status') return snapshotStatus();
          if (cmd === 'google_calendar_import_secret') {
            gcal.hasClientSecret = true;
            gcal.clientIdHint = 'client-123456...';
            return snapshotStatus();
          }
          if (cmd === 'google_calendar_auth') {
            await new Promise((r) => setTimeout(r, 80));
            gcal.hasToken = true;
            gcal.tokenExpiresAt = Date.now() + 3_600_000;
            return snapshotStatus();
          }
          if (cmd === 'google_calendar_sign_out') {
            gcal.hasToken = false;
            gcal.tokenExpiresAt = null;
            return snapshotStatus();
          }
          if (cmd === 'google_calendar_update_settings') {
            gcal.syncOnClose = Boolean(args.syncOnClose);
            gcal.days = Number(args.days);
            gcal.calendarSummary = String(args.calendarSummary || 'StudyPlan');
            return snapshotStatus();
          }
          if (cmd === 'google_calendar_reset_state') {
            eventsState = {};
            gcal.lastSyncedAt = null;
            return snapshotStatus();
          }
          if (cmd === 'google_calendar_fetch_snapshot') {
            if (!gcal.calendarId && args.createIfMissing) {
              gcal.calendarId = 'cal-studyplan';
              gcal.calendarSummary = String(args.calendarSummary || 'StudyPlan');
            }
            return {
              calendarId: gcal.calendarId,
              calendarSummary: gcal.calendarSummary ?? String(args.calendarSummary || 'StudyPlan'),
              events: remoteEvents.map((ev) => ({ ...ev })),
              syncState: {
                schemaVersion: 1,
                calendarId: gcal.calendarId,
                calendarSummary: gcal.calendarSummary,
                lastSyncedAt: gcal.lastSyncedAt,
                days: gcal.days,
                syncOnClose: gcal.syncOnClose,
                events: { ...eventsState },
              },
            };
          }
          if (cmd === 'google_calendar_apply_mutations') {
            const ops = (args.operations as Array<Record<string, unknown>>) ?? [];
            const nextSync = args.nextSyncState as typeof eventsState extends never
              ? never
              : {
                  calendarSummary?: string | null;
                  lastSyncedAt?: string | null;
                  days?: number | null;
                  syncOnClose?: boolean;
                  events?: Record<string, { eventId: string; date: string }>;
                };
            const createdIds: Record<string, string> = {};
            let seq = remoteEvents.length + 1;
            for (const op of ops) {
              if (op.kind === 'insert') {
                const id = `ev-${seq++}`;
                createdIds[String(op.key)] = id;
                remoteEvents.push({
                  id,
                  summary: op.summary,
                  description: op.description,
                  start: op.start,
                  end: op.end,
                  studyplanKey: op.key,
                });
              } else if (op.kind === 'patch') {
                const target = remoteEvents.find((ev) => ev.id === op.eventId);
                if (target) {
                  target.summary = op.summary;
                  target.description = op.description;
                  target.start = op.start;
                  target.end = op.end;
                }
              } else if (op.kind === 'delete') {
                const idx = remoteEvents.findIndex((ev) => ev.id === op.eventId);
                if (idx >= 0) remoteEvents.splice(idx, 1);
              }
            }
            eventsState = { ...(nextSync.events ?? {}) };
            for (const [k, id] of Object.entries(createdIds)) {
              if (eventsState[k]) eventsState[k].eventId = id;
            }
            gcal.calendarSummary = nextSync.calendarSummary ?? gcal.calendarSummary ?? 'StudyPlan';
            gcal.lastSyncedAt = nextSync.lastSyncedAt ?? new Date().toISOString();
            gcal.days = nextSync.days ?? gcal.days;
            gcal.syncOnClose = Boolean(nextSync.syncOnClose);
            return { createdIds, status: snapshotStatus() };
          }
          return null;
        },
      };
    },
    { initialState: state, initialGcal },
  );
  await page.goto('./');
  await page.getByRole('button', { name: '今後の予定', exact: true }).click();
  await page.getByRole('button', { name: 'カレンダー表示', exact: true }).click();
}

test('Googleカレンダー同期ダイアログは設定→同期→確認を迷わず完了でき、不要な情報・中黒・二重プライマリを持たない', async ({
  page,
}) => {
  await seedDesktopCalendarMock(page, progressContractFixture(), {
    hasClientSecret: false,
    hasToken: false,
  });

  const trigger = page.getByRole('button', { name: 'Googleカレンダー', exact: true });
  await expect(trigger).toBeVisible();
  await trigger.click();

  const dialog = page.getByRole('dialog', { name: 'Googleカレンダー同期' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('未接続');

  const selectJson = dialog.getByRole('button', { name: 'JSONを選択', exact: true });
  const loginButton = dialog.getByRole('button', { name: 'Googleにログイン', exact: true });
  await expect(selectJson).toHaveClass(/\bprimary\b/);
  await expect(loginButton).toBeDisabled();
  await expect(dialog).toContainText('先に認証ファイル（JSON）を選択するとログインできるようになります');

  await selectJson.click();
  await expect(loginButton).toBeEnabled();
  await expect(loginButton).toHaveClass(/\bprimary\b/);
  await expect(dialog.getByText('Google Cloud Console の設定手順')).toBeVisible();

  await loginButton.click();
  const syncButton = dialog.getByRole('button', { name: '今すぐ同期', exact: true });
  await expect(syncButton).toBeVisible();
  await expect(syncButton).toHaveClass(/\bprimary\b/);
  await expect(dialog).not.toContainText('4日目以降の残量');
  await expect(dialog).not.toContainText('一覧をコピー');
  await expect(dialog).not.toContainText('変更内容を確認');
  expect((await dialog.innerText()).includes('·')).toBe(false);

  const day3 = dialog.getByRole('button', { name: '3日', exact: true });
  const day7 = dialog.getByRole('button', { name: '7日', exact: true });
  await expect(day3).toHaveAttribute('aria-pressed', 'true');
  await day7.click();
  await expect(day7).toHaveAttribute('aria-pressed', 'true');
  await day3.click();
  await expect(day3).toHaveAttribute('aria-pressed', 'true');

  await syncButton.click();
  const statusRegion = dialog.getByRole('status');
  await expect(statusRegion).toContainText('同期しました');
  await expect(statusRegion).toContainText('新規');
  await expect(statusRegion).toContainText('12件');
  expect((await dialog.innerText()).includes('·')).toBe(false);

  const previewSummary = dialog.locator('summary', { hasText: '同期する予定を確認' });
  await expect(previewSummary).toContainText('12枠');
  await previewSummary.click();
  await expect(dialog).toContainText('未報告の教材 10問');
  expect((await dialog.innerText()).includes('·')).toBe(false);

  const settingsSummary = dialog.locator('summary', { hasText: '詳細設定・アカウント' });
  await settingsSummary.click();
  await dialog.getByRole('checkbox', { name: 'アプリ終了時に自動で同期する' }).check();
  await dialog.getByRole('button', { name: '同期履歴をリセット', exact: true }).click();
  await expect(dialog.locator('.confirmation-panel')).toBeVisible();
  await expect(dialog.locator('button.primary')).toHaveCount(1);

  for (const appearance of ['light', 'dark']) {
    await page.evaluate((mode) => {
      document.documentElement.dataset.appearance = mode;
    }, appearance);
    await page.waitForTimeout(100);
    expect(
      (
        await new AxeBuilder({ page })
          .include('dialog')
          .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
          .analyze()
      ).violations,
    ).toEqual([]);
  }

  await page.evaluate(() => {
    document.documentElement.dataset.appearance = 'light';
    const sizes = [...document.querySelectorAll<HTMLElement>('body, body *')].map(
      (el) => [el, parseFloat(getComputedStyle(el).fontSize)] as const,
    );
    for (const [el, size] of sizes) el.style.setProperty('font-size', `${size * 2}px`, 'important');
  });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
    true,
  );

  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
});

test('ゲームUI（ライト／ダーク）でもGoogleカレンダー同期ダイアログがコントラストと操作性を保つ', async ({
  page,
}) => {
  const state = progressContractFixture();
  state.uiStyle = 'game';
  await seedDesktopCalendarMock(page, state, { hasClientSecret: true, hasToken: true });

  await page.getByRole('button', { name: 'Googleカレンダー', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Googleカレンダー同期' });
  await expect(dialog).toBeVisible();

  await dialog.getByRole('button', { name: '今すぐ同期', exact: true }).click();
  await expect(dialog.getByRole('status')).toContainText('同期しました');
  await dialog.locator('summary', { hasText: '同期する予定を確認' }).click();
  await dialog.locator('summary', { hasText: '詳細設定・アカウント' }).click();
  await expect(dialog.locator('button.primary')).toHaveCount(1);

  for (const appearance of ['light', 'dark']) {
    await page.evaluate((mode) => {
      document.documentElement.dataset.appearance = mode;
    }, appearance);
    await page.waitForTimeout(100);
    expect(
      (
        await new AxeBuilder({ page })
          .include('dialog')
          .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
          .analyze()
      ).violations,
    ).toEqual([]);
  }
});
