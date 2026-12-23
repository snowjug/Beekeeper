/**
 * Search everything in the built app (TO-19): with the places switched on, one search lists the note, the reminder, the earlier requests and, on Windows, a file of a Documents folder of
 * the test's own (outside AppData, as the file search takes it). What it found is not copied by "copy that", and the history keeps none of it.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { expect, launchApp, openAssistant, test, type Launched } from './fixtures';

const windows = process.platform === 'win32';

test('[TO-19] search everything lists the note, the reminder, the earlier requests and the file', async () => {
  const documents = mkdtempSync(join(homedir(), 'beekeeper-e2e-documents-'));
  writeFileSync(join(documents, 'quokka plan.xlsx'), 'x');
  let launched: Launched | undefined;
  try {
    launched = await launchApp({
      settings: {
        tools: {
          files: true,
          searchFiles: true,
          searchNotes: true,
          searchReminders: true,
          searchHistory: true,
        },
      },
    });
    const used = await launched.app.evaluate(({ app }, folder) => {
      app.setPath('documents', folder);
      return app.getPath('documents');
    }, documents);
    expect(used).toBe(documents);
    const bar = await openAssistant(launched.app);
    const field = bar.getByRole('textbox', { name: 'Ask Beekeeper' });
    const say = async (text: string): Promise<void> => {
      await field.fill(text);
      await field.press('Enter');
    };

    await say('take a note quokka review on friday');
    await expect(bar.getByText('quokka review on friday').first()).toBeVisible();
    await say('remind me tomorrow at 9am to send the quokka figures');
    await expect(bar.getByText('send the quokka figures').first()).toBeVisible();

    await say('search everything for quokka');
    // The note, the reminder and the two requests before it; and the file on Windows.
    await expect(bar.getByText(`${windows ? 5 : 4} results for “quokka”`)).toBeVisible();
    for (const heading of ['Notes', 'Reminders and timers', 'You asked before']) {
      await expect(bar.getByText(heading, { exact: true })).toBeVisible();
    }
    if (windows) {
      await expect(bar.getByText('Files', { exact: true })).toBeVisible();
      await expect(bar.getByText('quokka plan.xlsx').first()).toBeVisible();
    }

    // "copy that" takes none of the results, and the history keeps the words and what was done, not what was found.
    await say('copy that');
    await expect(bar.getByText('Nothing to copy yet').first()).toBeVisible();
    const searched = (): unknown => {
      const file = join(launched!.userData, 'history.json');
      if (!existsSync(file)) return undefined;
      const { entries } = JSON.parse(readFileSync(file, 'utf8')) as { entries: { text: string }[] };
      return entries.find((entry) => entry.text === 'search everything for quokka');
    };
    await expect.poll(searched).toMatchObject({ summary: 'Searched your things' });
    expect(JSON.stringify(searched())).not.toContain('review');
  } finally {
    await launched?.close();
    rmSync(documents, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
});
