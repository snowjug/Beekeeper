/**
 * Sorting a folder, renaming its files and removing a copy in the built app (TO-06, TO-07, TO-08): Downloads is a folder of the test's own (outside AppData, which Guardian keeps from every
 * change), the bar shows what would be done, the files change only after the yes, undo puts back what was moved or renamed, and a copy goes to the Recycle Bin.
 */
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { expect, launchApp, openAssistant, test, type Launched } from './fixtures';
import { removedFrom } from './recycleRecord';

test.skip(process.platform !== 'win32', 'The engine that changes files works on Windows paths');

interface Bar {
  downloads: string;
  listed: () => string[];
  say: (words: string) => Promise<void>;
  yes: (label: string) => Promise<void>;
  shown: (text: string | RegExp) => Promise<void>;
}

/** The app with these files in the folder that it takes for Downloads, and the bar open. */
async function withDownloads(
  files: Record<string, string>,
  tools: Record<string, boolean>,
  run: (bar: Bar) => Promise<void>,
): Promise<void> {
  const downloads = mkdtempSync(join(homedir(), 'beekeeper-e2e-downloads-'));
  // The files are older than a minute: what changed just now may still be being written, and is left.
  const past = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(downloads, name), content);
    utimesSync(join(downloads, name), past, past);
  }
  let launched: Launched | undefined;
  try {
    launched = await launchApp({ settings: { tools } });
    const used = await launched.app.evaluate(({ app }, folder) => {
      app.setPath('downloads', folder);
      return app.getPath('downloads');
    }, downloads);
    // Nothing is said before the app looks at the test's folder, so that no one's own Downloads is changed.
    expect(used).toBe(downloads);
    const bar = await openAssistant(launched.app);
    const input = bar.getByRole('textbox', { name: 'Ask Beekeeper' });
    await run({
      downloads,
      listed: () => readdirSync(downloads).sort(),
      say: async (words) => {
        await input.fill(words);
        await input.press('Enter');
      },
      yes: (label) => bar.getByRole('button', { name: label }).click(),
      shown: (text) => expect(bar.getByText(text).first()).toBeVisible(),
    });
  } finally {
    await launched?.close();
    rmSync(downloads, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
}

test('[TO-06] [TO-07] sorts Downloads after a yes, renames its files, and undoes both', async () => {
  await withDownloads(
    { 'Report.pdf': 'report', 'photo.jpg': 'photo' },
    { fileChanges: true },
    async ({ downloads, listed, say, yes, shown }) => {
      await say('organize my downloads by type');
      await shown(/^Move 2 files into 2 folders in /);
      expect(listed()).toEqual(['Report.pdf', 'photo.jpg']);
      await yes('Move the files');
      await shown('Moved 2 files');
      expect(existsSync(join(downloads, 'Documents', 'Report.pdf'))).toBe(true);
      expect(existsSync(join(downloads, 'Images', 'photo.jpg'))).toBe(true);

      await say('undo the sorting');
      await yes('Put them back');
      await shown('Put back 2 files');
      await expect.poll(listed).toEqual(['Report.pdf', 'photo.jpg']);

      await say('rename my files in downloads to lowercase');
      await yes('Rename the files');
      await expect.poll(listed).toEqual(['photo.jpg', 'report.pdf']);
      await say('undo the renaming');
      await yes('Put the names back');
      await expect.poll(listed).toEqual(['Report.pdf', 'photo.jpg']);
    },
  );
});

/**
 * What the Recycle Bin holds of a file that was removed from this place, or null. Windows keeps its bytes in `$R…` and where it was in `$I…` (`removedFrom`), in a folder of the user's own on the
 * drive.
 */
function inRecycleBin(original: string): { data: string; record: string } | null {
  // By its whole path: on a machine with Git's tools first on the PATH, "whoami" is another program, which knows no "/user".
  const whoami = join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'whoami.exe');
  const sid = /S-1-[\d-]+/.exec(execFileSync(whoami, ['/user'], { encoding: 'utf8' }))?.[0];
  if (sid === undefined) throw new Error('No user id from whoami.');
  const bin = join(`${original.slice(0, 2)}\\$Recycle.Bin`, sid);
  for (const name of readdirSync(bin)) {
    if (!name.startsWith('$I')) continue;
    if (removedFrom(readFileSync(join(bin, name)))?.toLowerCase() === original.toLowerCase()) {
      return { record: join(bin, name), data: join(bin, `$R${name.slice(2)}`) };
    }
  }
  return null;
}

test('[TO-08] moves a copy to the Recycle Bin after a yes, and leaves the file that stays', async () => {
  const words = 'the same words\n'.repeat(100);
  await withDownloads(
    { 'notes.txt': words, 'notes - Copy.txt': words, 'other.txt': 'different' },
    { duplicates: true },
    async ({ downloads, listed, say, yes, shown }) => {
      await say('find duplicate files in downloads');
      await shown(/^Move 1 copy in .* to the Recycle Bin\?/);
      expect(listed()).toEqual(['notes - Copy.txt', 'notes.txt', 'other.txt']);
      await yes('Move to Recycle Bin');
      await shown('Moved 1 file to the Recycle Bin');
      expect(listed()).toEqual(['notes.txt', 'other.txt']);

      // It is in the Recycle Bin, not deleted: it is put back from there, and only it is cleared away.
      const copy = join(downloads, 'notes - Copy.txt');
      const binned = inRecycleBin(copy);
      if (binned === null) throw new Error('The copy is not in the Recycle Bin.');
      expect(readFileSync(binned.data, 'utf8')).toBe(words);
      renameSync(binned.data, copy);
      rmSync(binned.record);
      expect(readFileSync(copy, 'utf8')).toBe(words);
    },
  );
});
