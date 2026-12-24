/**
 * The saved requests (`%APPDATA%\Beekeeper\history.json`, a plain JSON document that `JsonStore` writes by a rename over the old file) kept on the real file system of Windows, which the unit tests can only make a
 * fake say: what a delete takes out is not in the file after it is written, what was not deleted is read again, no temporary file is left, and the day of a request is the day on the calendar of the PC. Every check works in
 * a folder of its own in the temporary folder of the PC, which it removes. The History of the bar in the packaged app (the groups, the search, the keyboard and the screen reader) is a manual check below. Switched on by
 * `npm run verify:windows`.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { dayKeyOf } from '@shared/hive/extras/timeline';
import { createHistoryService, openHistoryStore } from '@main/services/history';
import { manualCheck } from '../support/manual';

const enabled = process.platform === 'win32' && process.env['BEEKEEPER_WINDOWS_VERIFY'] === '1';

describe.skipIf(!enabled)('the saved requests, on the real file system of Windows', () => {
  const roots: string[] = [];

  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  /** A folder of its own in the temporary folder of the PC, removed after the check whatever came of it. */
  function scratch(): string {
    const root = mkdtempSync(join(tmpdir(), 'beekeeper-verify-history-'));
    roots.push(root);
    return root;
  }

  it('[ME-03] a delete of requests is written over history.json, what was deleted is not in the file, the rest is read again, and no temporary file is left', async () => {
    const dir = scratch();
    const filePath = join(dir, 'history.json');
    const store = openHistoryStore(filePath);
    let counter = 0;
    const history = createHistoryService({ store, newId: () => `verify-${(counter += 1)}` });
    for (const text of ['open the secret plans', 'what time is it', 'open notepad']) {
      history.add({
        at: 1_800_000_000_000 + counter,
        text,
        source: 'text',
        commandId: null,
        summary: '',
      });
    }
    expect(await history.flush(), 'the three requests are written').toBe(true);
    expect(readFileSync(filePath, 'utf8')).toContain('secret plans');

    expect(history.remove(['verify-1'])).toBe(1);
    expect(await history.flush(), 'the delete is written').toBe(true);

    expect(readFileSync(filePath, 'utf8')).not.toContain('secret plans');
    expect(readdirSync(dir), 'no temporary file or copy is left').toEqual(['history.json']);
    const again = createHistoryService({ store: openHistoryStore(filePath) });
    expect(again.list().map((entry) => entry.text)).toEqual(['open notepad', 'what time is it']);

    expect(again.clear()).toBe(2);
    expect(await again.flush()).toBe(true);
    expect(readFileSync(filePath, 'utf8')).not.toContain('notepad');
    expect(readdirSync(dir)).toEqual(['history.json']);
  });

  it('[ME-09] the day of a request is the day on the calendar of the PC, at any hour, and the day before it is another day', () => {
    for (const hour of [0, 1, 6, 12, 18, 23]) {
      const at = new Date(2026, 5, 15, hour, 30).getTime();
      expect(dayKeyOf(at), `${hour}:30`).toBe('2026-06-15');
    }
    expect(dayKeyOf(new Date(2026, 5, 15, 0, 0).getTime())).not.toBe(
      dayKeyOf(new Date(2026, 5, 14, 23, 59).getTime()),
    );
  });

  manualCheck(
    '[ME-03] the History of the bar groups the requests into conversations, and deleting a request or a conversation takes it out of the file and of what Beekeeper remembers of the talk',
    {
      steps: [
        'In Settings > Privacy switch **Save conversation history** on. Open the bar and ask three things one after the other within a few minutes (`what time is it`, `open notepad`, `calculate 2 + 2`), and ask `what is the weather` after waiting more than half an hour (or ask it the next day).',
        'Open the History of the bar. Read it with Narrator: there is a heading for the day, and the first three requests are under one line with their times and "3 requests"; the later one is alone.',
        'Press the trash button at the right of that line (its name is "Delete these 3 requests"). The question says "Delete the 3 requests of this conversation?" and the focus is on **Keep**. Press **Keep**: the focus is back on the trash button. Press it again and press **Delete**.',
        'Narrator says "Deleted 3 requests." with how many are left, and the focus is on the list of requests. Open `%APPDATA%\\Beekeeper\\history.json` in Notepad: the words of the three requests are not in it.',
        'Ask `repeat that` or `copy that` right after deleting the last request that you asked, and ask a follow-up that needs the earlier one (`and in Paris?` after a weather request).',
        'Press **Clear**, then **Clear** again to confirm: Narrator says that the history was cleared, and `history.json` holds an empty list.',
        'Ask two things, pin the bar (the pin button, under More) on its History, open Settings > Privacy and press **Clear history**: look at the bar.',
      ],
      expected:
        'The three close requests are one conversation and the later one is not; the question about the conversation names 3 requests; after the delete the file does not hold the words of the three requests, there is no `history.json.tmp` or `history.json.exit.tmp` beside it, and Beekeeper no longer knows what was said in them (the follow-up is not understood from them and "copy that" has nothing to copy). A delete while another program holds the file so that it cannot be replaced takes the requests from the list and says that the file on this PC has not been updated yet, and the file is written when that program lets go; a delete while the file cannot be read at all says that nothing was deleted. A request that you made before pressing **Clear** and that was still being answered is not in the history afterwards. A History that is open in the bar is empty at once when Settings clears the history.',
    },
  );

  manualCheck(
    '[ME-09] the search of the History marks the words that matched, the filter keeps the conversations as they are, and the page can be used by keyboard and read by a screen reader',
    {
      steps: [
        'Open the History of the bar with a few requests that you typed and some that you said (the microphone) or made with the circle. The row **All**, **Typed**, **Voice** and **Circle** is there only when more than one way was used.',
        'Press Tab to the search box (**Search history**) and type `note`: the words of the requests and of their first line that contain it are marked, and the line under the filter says how many requests there are. Type a word that is nowhere: "Nothing matches your search." and "No requests."',
        'Clear the box and press **Voice**: only the requests that were said are listed, a conversation that held other requests says "2 of 4 requests" in its line, and the status line is read out once. Press **All**.',
        'Put `<b>bold</b>` or `<img src=x onerror=alert(1)>` in a request (type it in the bar) and look for it in the History: it is shown as the letters that were typed, and nothing is made bold or loaded.',
        'Press Tab through a row: the buttons that run the request again, copy it and delete it appear when the row has the focus, in that order, and Enter on the delete button deletes only that request.',
      ],
      expected:
        'The marks are the letters that matched in the words as they were typed (also in capitals), the filter never makes a new conversation of requests that were in one, a screen reader says the count when the search or the filter changes, and the words of a request are only ever text.',
    },
  );
});
