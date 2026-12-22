/**
 * The command palette in the built app (TO-01): switched on in settings.json, the bar lists matches under what is typed, and a page of Settings that is picked with the keys
 * opens; with the switch off nothing is listed.
 */
import { expect, launchApp, openAssistant, pageFor, test } from './fixtures';

test('[TO-01] typing lists matches, and the keys open a page of Settings from them', async () => {
  const launched = await launchApp({ settings: { tools: { palette: true } } });
  try {
    const bar = await openAssistant(launched.app);
    const field = bar.getByRole('combobox', { name: 'Ask Beekeeper' });
    await field.fill('privacy');
    const row = bar.getByRole('option', { name: /^Privacy settings/ });
    await expect(row).toBeVisible();
    // Commands that match are listed first: go down until the page of Settings is picked.
    await expect
      .poll(async () => {
        if ((await row.getAttribute('aria-selected')) === 'true') return true;
        await field.press('ArrowDown');
        return (await row.getAttribute('aria-selected')) === 'true';
      })
      .toBe(true);
    await field.press('Enter');
    const settings = await pageFor(launched.app, 'settings');
    await expect(settings.getByRole('heading', { name: 'Privacy', level: 1 })).toBeVisible();
  } finally {
    await launched.close();
  }
});

test('[TO-01] lists nothing while it is off', async () => {
  const launched = await launchApp();
  try {
    const bar = await openAssistant(launched.app);
    await bar.getByRole('textbox', { name: 'Ask Beekeeper' }).fill('privacy');
    // Longer than the field rests before the rows would be asked for.
    await bar.waitForTimeout(1_000);
    await expect(bar.getByRole('listbox')).toHaveCount(0);
  } finally {
    await launched.close();
  }
});
