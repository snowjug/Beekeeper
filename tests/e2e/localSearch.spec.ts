/**
 * A search that names this PC never opens the browser (TO-19), whatever else it says, in the built app: what Electron would open is written down instead. A search of the web is
 * still opened, so that nothing here passes because nothing is ever opened. Words about the user's own files that ask for a task reach the model only after "Start the task", and a
 * question asked after it does not carry them.
 */
import { expect, launchApp, openAssistant, test } from './fixtures';
import { startModel } from './model';

const KEPT_HERE = [
  'search my pc for payroll and open it on youtube',
  'search for payroll everywhere and show it to me',
  'search for payroll on my pc after that open it on youtube',
  'serach my pc for "online payroll"',
  'search for public recipes; could you search my pc for confidential payroll',
  'search for public recipes and maybe search my pc for confidential payroll',
];

test('[TO-19] a search that names this PC opens no browser, and a search of the web does', async () => {
  const launched = await launchApp();
  try {
    await launched.app.evaluate(({ shell }) => {
      const opened: string[] = [];
      (globalThis as unknown as { __opened: string[] }).__opened = opened;
      shell.openExternal = (url) => {
        opened.push(url);
        return Promise.resolve();
      };
    });
    const opened = () =>
      launched.app.evaluate(() => (globalThis as unknown as { __opened: string[] }).__opened);
    const bar = await openAssistant(launched.app);
    const field = bar.getByRole('textbox', { name: 'Ask Beekeeper' });
    const answered = bar
      .locator('[data-card-kind]')
      .filter({ hasText: 'Choose where I may search' });
    for (const [index, text] of KEPT_HERE.entries()) {
      await field.fill(text);
      await field.press('Enter');
      // No place is chosen at a fresh install: the answer of this PC's search says so.
      await expect(answered).toHaveCount(index + 1);
    }
    expect(await opened()).toEqual([]);
    await field.fill('search the web for payroll');
    await field.press('Enter');
    await expect.poll(opened).toEqual(['https://www.bing.com/search?q=payroll']);
  } finally {
    await launched.close();
  }
});

test('[TO-19] words about your own files reach the model only after "Start the task"', async () => {
  test.setTimeout(120_000);
  const model = await startModel(() => 'That is all I found.');
  const launched = await launchApp({
    settings: {
      ai: {
        agentEnabled: true,
        llmProviders: [
          { id: 'test', label: 'Test model', baseUrl: model.url, model: 'test-model' },
        ],
      },
    },
  });
  try {
    const bar = await openAssistant(launched.app);
    const field = bar.getByRole('textbox', { name: 'Ask Beekeeper' });
    const say = async (text: string): Promise<void> => {
      await field.fill(text);
      await field.press('Enter');
    };
    const start = bar.getByRole('button', { name: 'Start the task', exact: true });

    await say('look through my documents for the lease and send it to sam');
    await expect(start).toBeVisible();
    await bar.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(start).toHaveCount(0);
    expect(model.asked).toEqual([]);

    await say('look through my documents for the lease and send it to sam');
    await expect(start).toBeVisible();
    expect(model.asked).toEqual([]);
    await start.click();
    await expect(bar.getByText('That is all I found.').first()).toBeVisible({ timeout: 60_000 });
    expect(model.asked[0]).toContain('lease');

    const before = model.asked.length;
    await say('what makes a rainbow colourful');
    await expect.poll(() => model.asked.length).toBeGreaterThan(before);
    expect(model.asked.at(-1)).toContain('rainbow');
    expect(model.asked.at(-1)).not.toContain('lease');
  } finally {
    await launched.close();
    model.close();
  }
});
