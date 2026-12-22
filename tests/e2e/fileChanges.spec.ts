/**
 * Sorting a folder and renaming its files in the built app (TO-06, TO-07): Downloads is a folder of the test's own (outside AppData, which Guardian keeps from every change), the bar shows what
 * would be done, the files change only after the yes, and undo puts them back.
 */
import { existsSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { expect, launchApp, openAssistant, test } from './fixtures';

test.skip(process.platform !== 'win32', 'The engine that changes files works on Windows paths');

test('[TO-06] [TO-07] sorts Downloads after a yes, renames its files, and undoes both', async () => {
  const downloads = mkdtempSync(join(homedir(), 'beekeeper-e2e-downloads-'));
  // The files are older than a minute: what changed just now may still be being written, and is left.
  const past = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
  for (const name of ['Report.pdf', 'photo.jpg']) {
    writeFileSync(join(downloads, name), name);
    utimesSync(join(downloads, name), past, past);
  }
  const listed = () => readdirSync(downloads).sort();
  const launched = await launchApp({ settings: { tools: { fileChanges: true } } });
  try {
    const used = await launched.app.evaluate(({ app }, folder) => {
      app.setPath('downloads', folder);
      return app.getPath('downloads');
    }, downloads);
    // Nothing is said before the app looks at the test's folder, so that no one's own Downloads is sorted.
    expect(used).toBe(downloads);
    const bar = await openAssistant(launched.app);
    const input = bar.getByRole('textbox', { name: 'Ask Beekeeper' });
    const say = async (words: string) => {
      await input.fill(words);
      await input.press('Enter');
    };
    const yes = (label: string) => bar.getByRole('button', { name: label }).click();

    await say('organize my downloads by type');
    await expect(bar.getByText(/^Move 2 files into 2 folders in /).first()).toBeVisible();
    expect(listed()).toEqual(['Report.pdf', 'photo.jpg']);
    await yes('Move the files');
    await expect(bar.getByText('Moved 2 files').first()).toBeVisible();
    expect(existsSync(join(downloads, 'Documents', 'Report.pdf'))).toBe(true);
    expect(existsSync(join(downloads, 'Images', 'photo.jpg'))).toBe(true);

    await say('undo the sorting');
    await yes('Put them back');
    await expect.poll(listed).toEqual(['Report.pdf', 'photo.jpg']);

    await say('rename my files in downloads to lowercase');
    await yes('Rename the files');
    await expect.poll(listed).toEqual(['photo.jpg', 'report.pdf']);
    await say('undo the renaming');
    await yes('Put the names back');
    await expect.poll(listed).toEqual(['Report.pdf', 'photo.jpg']);
  } finally {
    await launched.close();
    rmSync(downloads, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
});
