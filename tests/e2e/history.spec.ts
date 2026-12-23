/**
 * The History of the bar in the built app (ME-03, ME-09) over a `history.json` that the test writes: the days and the
 * conversations, the search and the filter by how a request was made, and a delete that the file holds.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, launchApp, openAssistant, test } from './fixtures';

/** Noon `daysAgo` days ago, less `minutes`: always on the same day, whenever the test runs. */
function at(daysAgo: number, minutes = 0): number {
  const moment = new Date();
  moment.setDate(moment.getDate() - daysAgo);
  moment.setHours(12, -minutes, 0, 0);
  return moment.getTime();
}

const entry = (id: string, when: number, text: string, source: 'text' | 'voice') => ({
  id,
  at: when,
  text,
  source,
  commandId: null,
  summary: `Answered: ${text}`,
});

test('the History groups the saved requests, searches them and deletes a conversation from the file', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'beekeeper-e2e-history-'));
  writeFileSync(
    join(userData, 'settings.json'),
    JSON.stringify({ onboarding: { completed: true }, voice: { ttsEnabled: false } }),
  );
  const file = join(userData, 'history.json');
  writeFileSync(
    file,
    JSON.stringify({
      version: 1,
      entries: [
        entry('c', at(1), 'open notepad', 'voice'),
        entry('b', at(1, 10), 'what time is it', 'text'),
        entry('a', at(5), 'calculate 2 + 2', 'text'),
      ],
    }),
  );
  const launched = await launchApp({ userData });
  try {
    const page = await openAssistant(launched.app);
    await page.getByRole('button', { name: 'More' }).click();
    await page.getByRole('button', { name: 'History' }).click();
    const history = page.getByRole('region', { name: 'History' });
    const saved = history.getByRole('group', { name: 'Saved requests' });
    await expect(saved.getByRole('heading', { name: 'Yesterday' })).toBeVisible();
    await expect(history.getByRole('status')).toHaveText('3 requests in 2 conversations.');

    await history.getByPlaceholder('Search history').fill('NOTE');
    await expect(saved).toContainText('open notepad');
    await expect(saved).not.toContainText('calculate');
    await history.getByPlaceholder('Search history').fill('');

    await history.getByRole('button', { name: 'Voice', exact: true }).click();
    await expect(saved).toContainText('1 of 2 requests');
    await expect(saved).not.toContainText('what time is it');
    await history.getByRole('button', { name: 'All', exact: true }).click();

    await history.getByRole('button', { name: 'Delete these 2 requests' }).click();
    await expect(saved).toContainText('Delete the 2 requests of this conversation?');
    await expect(history.getByRole('button', { name: 'Keep', exact: true })).toBeFocused();
    await history.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(history.getByRole('status')).toContainText('Deleted 2 requests.');
    await expect.poll(() => readFileSync(file, 'utf8')).not.toContain('notepad');
    expect(readFileSync(file, 'utf8')).not.toContain('what time is it');
    expect(readFileSync(file, 'utf8')).toContain('calculate');
  } finally {
    await launched.close();
    rmSync(userData, { recursive: true, force: true });
  }
});
