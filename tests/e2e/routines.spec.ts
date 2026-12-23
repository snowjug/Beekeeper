/**
 * Meetings and the routine of a day (TO-17) in the real app: with the switch on, a meeting is started from the bar, a note and an action item are taken, and the end gives a summary with them; the
 * button of the action item sets its reminder; "wrap up my day" shows what was noted.
 */
import { expect, launchApp, openAssistant, test } from './fixtures';

test.describe('meetings and the routine of a day', () => {
  test('[TO-17] takes a meeting from the bar to its summary, a reminder and the end of the day', async () => {
    const launched = await launchApp({ settings: { tools: { routines: true } } });
    try {
      const page = await openAssistant(launched.app);
      const input = page.getByRole('textbox', { name: 'Ask Beekeeper' });
      const say = async (words: string) => {
        await input.fill(words);
        await input.press('Enter');
      };

      await say('start a meeting');
      await expect(page.getByText('Meeting started').first()).toBeVisible();
      await say('meeting note: we ship on Friday');
      await expect(page.getByText('Meeting note noted').first()).toBeVisible();
      await say('action item: send the report');
      await expect(page.getByText('Action item noted').first()).toBeVisible();
      // Wide letters: this item's button is wider than a narrow card.
      await say('action item: メール全部を今週中にチーム全員へ転送してもらうことにしました');
      await expect(page.getByText(/メール全部を/).first()).toBeVisible();

      await say('end the meeting');
      await expect(page.getByText('Meeting summary').first()).toBeVisible();
      await expect(page.getByText('we ship on Friday').first()).toBeVisible();

      // In a narrow layout (a zoomed page, or a very small screen) a long reminder button takes more lines and stays within its card.
      const zoom = (factor: number) =>
        launched.app.evaluate(({ BrowserWindow }, value) => {
          BrowserWindow.getAllWindows()
            .find((win) => win.webContents.getURL().includes('/assistant/'))
            ?.webContents.setZoomFactor(value);
        }, factor);
      await zoom(1.25);
      await expect.poll(() => page.evaluate(() => window.innerWidth)).toBeLessThanOrEqual(640);
      const summary = page.getByRole('region', { name: 'Meeting summary' });
      const long = summary.getByRole('button', { name: /\(item 2\): メール/ });
      await expect
        .poll(async () => {
          const [card, button] = await Promise.all([summary.boundingBox(), long.boundingBox()]);
          const cardEnd = card === null ? Number.NaN : card.x + card.width;
          return cardEnd - (button === null ? Number.NaN : button.x + button.width);
        })
        .toBeGreaterThanOrEqual(0);
      await zoom(1);

      await page
        .getByRole('button', { name: 'Remind me tomorrow (item 1): send the report' })
        .click();
      await expect(page.getByText(/I'll remind you tomorrow at 9:00/).first()).toBeVisible();

      await say('wrap up my day');
      await expect(page.getByText('Your day, wrapped up').first()).toBeVisible();
      await expect(page.getByText('send the report').first()).toBeVisible();
    } finally {
      await launched.close();
    }
  });
});
