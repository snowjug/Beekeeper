/**
 * The PC doctor in the real app: Settings > Doctor is off at a fresh install, and once on it shows the figures of this PC and checks it on request (UX-14, DO-01, DO-06), with the helpers
 * of the PC, and its switches for remembering (DO-16) and for the notices (DO-17) are kept in the settings.
 */
import type { ElectronApplication } from '@playwright/test';
import { expect, launchApp, pageFor, test } from './fixtures';

interface Hooks {
  __beekeeper: {
    ctx: {
      openers: { openSettings: (section?: string) => void };
      settings: {
        get: () => {
          doctor: { enabled: boolean; remember: boolean; monitor: boolean; notify: boolean };
        };
      };
    };
  };
}

async function openDoctor(app: ElectronApplication) {
  await app.evaluate(() => {
    (globalThis as unknown as Hooks).__beekeeper.ctx.openers.openSettings('doctor');
  });
  return pageFor(app, 'settings');
}

const doctorSettings = (app: ElectronApplication) =>
  app.evaluate(() => (globalThis as unknown as Hooks).__beekeeper.ctx.settings.get().doctor);

test.describe('the PC doctor page', () => {
  test('is off at a fresh install, and once on shows the figures of this PC and checks it on request', async () => {
    const launched = await launchApp();
    try {
      const page = await openDoctor(launched.app);
      const tasks = page.getByRole('switch', { name: 'Let tasks check this PC' });
      await expect(tasks).not.toBeChecked();
      const health = page.getByRole('heading', { name: 'Health now' });
      await expect(health).toHaveCount(0);

      await tasks.click();
      await expect(health).toBeVisible();
      await expect(page.getByText(/^\d{1,3}% \(.+ of .+\)$/)).toBeVisible({ timeout: 15_000 });
      await expect(page.getByText(/ free of /)).toBeVisible();

      // The check starts Windows PowerShell three times, which takes a while the first time.
      await page.getByRole('button', { name: 'Check now' }).click();
      await expect(page.getByText(/Checked at /)).toBeVisible({ timeout: 120_000 });
      await expect(page.getByText('Memory in use', { exact: true })).toBeVisible();
      // A virtual PC has no counters of a graphics processor, which is said (DO-02); nothing else may be unread.
      await expect(
        page.getByText(
          /Could not read: (?!the graphics processor \(it is not available on this PC\)\.$)/,
        ),
      ).toHaveCount(0);
    } finally {
      await launched.close();
    }
  });

  test('keeps the switches for remembering and for the notices, which are off until turned on', async () => {
    const launched = await launchApp({ settings: { doctor: { enabled: true } } });
    try {
      const page = await openDoctor(launched.app);
      const remember = page.getByRole('switch', { name: 'Remember what the doctor finds' });
      const notices = page.getByRole('switch', { name: 'Tell me when something needs attention' });
      await expect(remember).not.toBeChecked();
      await expect(notices).not.toBeChecked();

      await remember.click();
      await notices.click();
      await expect
        .poll(() => doctorSettings(launched.app))
        .toMatchObject({ remember: true, monitor: true, notify: true });
      await expect(page.getByRole('heading', { name: 'What the doctor remembers' })).toBeVisible();
      await expect(page.getByText('Nothing yet')).toBeVisible();
    } finally {
      await launched.close();
    }
  });
});
