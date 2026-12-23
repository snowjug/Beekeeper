/**
 * What Beekeeper learned (`src/main/hive/extras/learned`: the sealed document `memory.key` and `memory.bin` of a folder `learned` of the user-data folder), kept on the real file
 * system of Windows, which the unit tests can only make a fake say: the document written and read back through the disk adapter of the memory, a replacement that leaves no temporary file,
 * a write that a private session refuses right before the file is put in place, and a folder that is put aside. Every check works in a folder of its own in the temporary folder of
 * the PC, which it removes. The key is sealed by a cipher that only scrambles: the real one is Electron's `safeStorage` (DPAPI), which has no Windows check that a program can make, and
 * its round trip is a manual check below. Switched on by `npm run verify:windows`.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { emptyLearned, usageOf, type LearnedFile, type Outcome } from '@shared/hive/extras/learned';
import { silentLogger } from '@shared/logger';
import { learnedCodec } from '@main/hive/extras/learned/codec';
import { SealedFile } from '@main/hive/extras/sealed/file';
import { SealedStore } from '@main/hive/extras/sealed/store';
import { LearnedService } from '@main/hive/extras/learned/service';
import { UsageCounters, type NamedFolder } from '@main/hive/extras/usage/service';
import { createDiskMemoryFiles } from '@main/memory/diskFiles';
import type { MemoryCipher } from '@main/memory/ports';
import { manualCheck } from '../support/manual';

const enabled = process.platform === 'win32' && process.env['BEEKEEPER_WINDOWS_VERIFY'] === '1';

/** A text that is scrambled, and the same text when it is opened: the cipher of the checks, which keeps nothing secret. */
const scrambler: MemoryCipher = {
  seal: (text) =>
    Buffer.from(Buffer.from(text, 'utf8').map((byte) => byte ^ 0x5a)).toString('base64'),
  open: (sealed) =>
    Buffer.from(Buffer.from(sealed, 'base64').map((byte) => byte ^ 0x5a)).toString('utf8'),
};

function outcome(n: number): Outcome {
  return {
    id: `verify-task-${String(n).padStart(4, '0')}`,
    at: 1_700_000_000_000 + n,
    result: n % 3 === 0 ? 'failed' : 'succeeded',
    kinds: ['launch', 'notes'],
    tools: ['open_app', 'add_note'],
    steps: 2,
    problems: 0,
    asked: false,
    screen: false,
    bees: 0,
    seconds: 3,
  };
}

describe.skipIf(!enabled)('what Beekeeper learned, on the real file system of Windows', () => {
  const roots: string[] = [];

  /** A folder of its own in the temporary folder of the PC, removed after the check whatever came of it. */
  function scratch(): string {
    const root = mkdtempSync(join(tmpdir(), 'beekeeper-verify-learned-'));
    roots.push(root);
    return root;
  }

  const fileOver = (dir: string): SealedFile<LearnedFile> =>
    new SealedFile({
      codec: learnedCodec,
      files: createDiskMemoryFiles(dir),
      cipher: scrambler,
      random: (count) => randomBytes(count),
    });

  const storeOver = (dir: string, mode: { isPrivate: boolean } = { isPrivate: false }) =>
    new SealedStore<LearnedFile>({
      file: fileOver(dir),
      empty: emptyLearned,
      enabled: () => true,
      isPrivate: () => mode.isPrivate,
    });

  afterEach(() => {
    for (const root of roots.splice(0)) {
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    }
  });

  it('[ME-04] keeps the outcomes of tasks in two files, reads them back after the program is made again, and leaves no temporary file', async () => {
    const dir = join(scratch(), 'learned');
    const store = storeOver(dir);
    for (let n = 1; n <= 30; n += 1) {
      const result = await store.record((file) => ({
        kind: 'write',
        next: { ...file, outcomes: [outcome(n), ...file.outcomes] },
        result: n,
      }));
      expect(result, `the record of task ${String(n)}`).toEqual({ ok: true, result: n });
    }
    expect(readdirSync(dir).sort(), 'what the folder holds').toEqual(['memory.bin', 'memory.key']);
    const bin = readFileSync(join(dir, 'memory.bin'));
    expect(bin.subarray(0, 6).toString('latin1'), 'the mark and the version').toBe('BKLRN\u0001');
    expect(bin.includes(Buffer.from('open_app')), 'a word of the document in clear').toBe(false);

    const again = storeOver(dir).view();
    expect(again.state).toBe('ready');
    expect(again.value.outcomes).toHaveLength(30);
    expect(again.value.outcomes[0]?.id).toBe('verify-task-0030');
  });

  it('[ME-04] puts nothing in place, the key included, when a private session begins before the file is put in place', async () => {
    const dir = join(scratch(), 'learned');
    const mode = { isPrivate: false };
    const store = storeOver(dir, mode);
    const waiting = store.record((file) => {
      // The session begins while the change is made: the one who writes is asked again right before the file is put in place.
      mode.isPrivate = true;
      return { kind: 'write', next: { ...file, outcomes: [outcome(1)] }, result: 1 };
    });
    expect(await waiting).toEqual({ ok: false, reason: 'private' });
    expect(existsSync(dir) ? readdirSync(dir) : [], 'what the folder holds').toEqual([]);
  });

  it('[ME-04] forgets it in one write that replaces the file, and puts the folder aside when it is to begin again', async () => {
    const dir = join(scratch(), 'learned');
    const store = storeOver(dir);
    await store.record((file) => ({
      kind: 'write',
      next: { ...file, outcomes: [outcome(1)] },
      result: undefined,
    }));
    expect(await store.forgetAll()).toEqual({ ok: true, result: undefined });
    expect(storeOver(dir).view().value.outcomes, 'what is held after a forget').toEqual([]);
    expect(readdirSync(dir).sort(), 'what the folder holds after a forget').toEqual([
      'memory.bin',
      'memory.key',
    ]);

    fileOver(dir).startFresh();
    expect(existsSync(dir), 'the folder that was put aside is still there').toBe(false);
    const aside = readdirSync(dirname(dir)).filter(
      (name) => name.startsWith(`${basename(dir)}.`) && name.endsWith('.old'),
    );
    expect(aside, 'the folder that was put aside').toHaveLength(1);
    expect(storeOver(dir).view().state).toBe('absent');
  });

  it('[ME-05] counts the apps, the choices and the folders of the documents of this PC, keeps them in the same two files, and reads them back with no name of theirs in clear', async () => {
    const dir = join(scratch(), 'learned');
    const store = storeOver(dir);
    const documents = join(homedir(), 'Documents');
    const places: NamedFolder[] = [{ root: 'documents', path: documents }];
    const counters = new UsageCounters({
      store,
      places: () => places,
      logger: silentLogger,
      now: () => 1_700_000_000_000,
    });
    const code = { key: 'visual studio code', name: 'Visual Studio Code', kind: 'shortcut' };
    for (let n = 0; n < 3; n += 1) counters.appOpened(counters.begin(), code, 'code');
    const acme = join(documents, 'Clients', 'Acme');
    counters.folderUsed(counters.begin(), acme);
    // The same folder as another program writes it: the drive and the names in another case, and the other slash.
    counters.folderUsed(counters.begin(), acme.toLowerCase().replaceAll('\\', '/'));
    // The place itself, a folder of another drive's kind of place (the temporary folder), and what is not a path at all: none is counted.
    counters.folderUsed(counters.begin(), documents);
    counters.folderUsed(counters.begin(), join(tmpdir(), 'elsewhere'));
    counters.folderUsed(counters.begin(), 'Clients\\Acme');
    await store.idle();

    expect(readdirSync(dir).sort(), 'what the folder holds').toEqual(['memory.bin', 'memory.key']);
    const bin = readFileSync(join(dir, 'memory.bin'));
    for (const word of ['Visual Studio Code', 'visual studio code', 'Acme', 'Clients']) {
      expect(bin.includes(Buffer.from(word)), `"${word}" in clear`).toBe(false);
    }
    const again = storeOver(dir).view();
    expect(again.state).toBe('ready');
    const parts = usageOf(again.value);
    expect(parts.apps).toMatchObject([{ key: 'visual studio code', count: 3 }]);
    expect(parts.choices).toMatchObject([{ query: 'code', key: 'visual studio code', count: 3 }]);
    expect(parts.folders).toHaveLength(1);
    expect(parts.folders[0]).toMatchObject({ root: 'documents', count: 2 });
    expect(parts.folders[0]?.parts.map((part) => part.toLowerCase())).toEqual(['clients', 'acme']);
    const names = [
      ...parts.apps.flatMap((app) => [app.key, app.name]),
      ...parts.folders.flatMap((one) => one.parts),
    ];
    expect(
      names.filter((name) => /[\\/:]/.test(name)),
      'a name that holds a path',
    ).toEqual([]);
  });

  it('[ME-05] reads a document that was made before the counters were, and keeps what it holds when the first counter is added', async () => {
    const dir = join(scratch(), 'learned');
    const store = storeOver(dir);
    // Written as the first version of the file did: no counters at all.
    const older = { version: 1, outcomes: [outcome(1)] } as unknown as LearnedFile;
    await fileOver(dir).commit(older);
    expect(usageOf(storeOver(dir).view().value)).toEqual({ apps: [], choices: [], folders: [] });

    const counters = new UsageCounters({ store, places: () => [], logger: silentLogger });
    counters.appOpened(counters.begin(), { key: 'notes', name: 'Notes', kind: 'shortcut' });
    await store.idle();
    const again = storeOver(dir).view();
    expect(again.value.outcomes.map((one) => one.id)).toEqual(['verify-task-0001']);
    expect(usageOf(again.value).apps.map((one) => one.key)).toEqual(['notes']);
  });

  it('[ME-07] keeps what the user decided in the same two files, reads it back after the program is made again, and gives the app that was kept for the words', async () => {
    const dir = join(scratch(), 'learned');
    const store = storeOver(dir);
    const service = new LearnedService(store, { now: () => 1_700_000_000_000 });
    const counters = new UsageCounters({ store, places: () => [], logger: silentLogger });
    const edge = { key: 'microsoft edge', name: 'Microsoft Edge', kind: 'shortcut' };
    for (let n = 0; n < 3; n += 1) counters.appOpened(counters.begin(), edge, 'micro');
    await store.idle();
    expect(
      await service.prefer({ op: 'use', subject: 'micro', key: edge.key, kind: edge.kind }),
    ).toEqual({ ok: true });

    expect(readdirSync(dir).sort(), 'what the folder holds').toEqual(['memory.bin', 'memory.key']);
    const bin = readFileSync(join(dir, 'memory.bin'));
    for (const word of ['micro', 'microsoft edge', 'Microsoft Edge']) {
      expect(bin.includes(Buffer.from(word)), `"${word}" in clear`).toBe(false);
    }
    // The program is made again over the same folder.
    const again = new UsageCounters({
      store: storeOver(dir),
      places: () => [],
      logger: silentLogger,
    });
    const offered = [
      { app: { key: 'microsoft store', name: 'Microsoft Store', kind: 'shortcut' } },
      { app: edge },
    ];
    expect(again.preferred('micro', offered)).toBe(offered[1]);
    expect(again.preferred('office', offered)).toBeNull();
  });

  it('[ME-13] tidies what was learned in the two files: the old task is folded into the totals of its month and the old app is forgotten, and a program made again over the folder reads the same', async () => {
    const dir = join(scratch(), 'learned');
    const day = 86_400_000;
    const longAgo = 1_700_000_000_000;
    const today = longAgo + 100 * day;
    const store = storeOver(dir);
    const service = new LearnedService(store, { now: () => today });
    const counters = new UsageCounters({
      store,
      places: () => [],
      logger: silentLogger,
      now: () => longAgo,
    });
    counters.appOpened(counters.begin(), {
      key: 'old editor',
      name: 'Old Editor',
      kind: 'shortcut',
    });
    await store.idle();
    await service.recordOutcome({ ...outcome(1), at: today }, service.ticket());
    await service.recordOutcome({ ...outcome(2), at: longAgo }, service.ticket());

    expect(await service.tidy()).toEqual({
      ok: true,
      did: { folded: 1, apps: 1, picks: 0, folders: 0, months: 0 },
    });
    expect(readdirSync(dir).sort(), 'what the folder holds').toEqual(['memory.bin', 'memory.key']);
    const bin = readFileSync(join(dir, 'memory.bin'));
    for (const word of ['expired-apps', 'folded', 'Old Editor', 'old editor']) {
      expect(bin.includes(Buffer.from(word)), `"${word}" in clear`).toBe(false);
    }
    // The program is made again over the same folder.
    const again = storeOver(dir).view();
    expect(again.state).toBe('ready');
    expect(again.value.outcomes.map((one) => one.id)).toEqual(['verify-task-0001']);
    expect(again.value.rollups).toHaveLength(1);
    expect(again.value.rollups[0]).toMatchObject({ failed: 0, succeeded: 1 });
    expect(usageOf(again.value).apps).toEqual([]);
    expect(again.value.log.map((line) => line.action)).toEqual(['folded', 'expired-apps']);
    expect(again.value.consolidatedAt).toBe(today);
    expect(await service.forget('log')).toEqual({ ok: true });
    expect(storeOver(dir).view().value.log).toEqual([]);
  });

  it('[ME-14] what is kept of the pointing out in the bar is written to the two files and read again, holds no word of anything, and Show suggestions again forgets it', async () => {
    const dir = join(scratch(), 'learned');
    const day = 86_400_000;
    const now = 1_800_000_000_000;
    const store = storeOver(dir);
    const service = new LearnedService(store, { now: () => now });
    const counters = new UsageCounters({
      store,
      places: () => [],
      logger: silentLogger,
      now: () => now,
    });
    const code = { key: 'visual studio code', name: 'Visual Studio Code', kind: 'shortcut' };
    for (let n = 0; n < 3; n += 1) counters.appOpened(counters.begin(), code, 'code');
    await store.idle();
    const due = service.suggestionDue();
    expect(due.ok, 'something was noticed').toBe(true);
    if (!due.ok) return;
    expect(await service.recordShown(due.ticket)).toEqual({ ok: true });
    expect(await service.recordAnswer('later', due.ticket)).toEqual({ ok: true });

    const bin = readFileSync(join(dir, 'memory.bin'));
    for (const word of ['suggestions', 'quietUntil', 'shown', 'Visual Studio']) {
      expect(bin.includes(Buffer.from(word)), `"${word}" in clear`).toBe(false);
    }
    // The program is made again over the same folder: what is kept of it is read, and it waits for a week.
    const again = storeOver(dir).view();
    expect(again.state).toBe('ready');
    expect(again.value.suggestions).toEqual({
      shown: [now],
      nots: 1,
      quietUntil: now + 7 * day,
      never: false,
    });
    expect(new LearnedService(storeOver(dir), { now: () => now }).suggestionDue()).toEqual({
      ok: false,
      why: 'paused',
    });
    expect(await service.forget('suggestions')).toEqual({ ok: true });
    expect(storeOver(dir).view().value.suggestions).toEqual({
      shown: [],
      nots: 0,
      quietUntil: null,
      never: false,
    });
    // What was learned is still there.
    expect(usageOf(storeOver(dir).view().value).apps).toHaveLength(1);
  });

  manualCheck(
    '[ME-14] the card in the bar points out that something was noticed, names nothing, and does not come again at once',
    {
      steps: [
        'In Settings > Memory switch "Learn from how I use Beekeeper" and "Suggest things based on what Beekeeper learned" on. Say `open micro` (or the first letters of two apps that begin alike) and press the same app four times and another once, so that the page lists a suggestion under **What Beekeeper noticed**.',
        'Close the bar and open it again with its hotkey, and wait a second without typing.',
        'Read the card with a screen reader (or Narrator), press Tab and Shift+Tab, then press **Not now**. Open the bar again.',
        'In Settings > Memory under **Suggestions in the bar** press **Show suggestions again**, and open the bar once more. Press **Look at it**.',
        'Press **Show suggestions again** once more and open the bar so that the card shows. With the card showing, start a private session with the lock button of the bar, and end it.',
      ],
      expected:
        'The card says only that Beekeeper noticed something about how you open apps and that you decide in Settings > Memory (no app, no word, no number), takes no focus from the input, is announced once, and its three buttons are reachable by keyboard. After **Not now** the chips are back and the card does not come when the bar is opened again (it waits a week). After **Show suggestions again** it comes at the next opening, and **Look at it** opens Settings > Memory at the page of what was noticed. With a task running, in a private session or in read-only mode, the bar shows the chips only. A card that is showing when a private session begins goes at once, and does not come back when the private session ends (it was drawn that day).',
    },
  );

  manualCheck(
    '[ME-13] the daily tidying runs by itself in the packaged app, and what it did is listed',
    {
      steps: [
        'In Settings > Memory switch "Learn from how I use Beekeeper" on. Say `open notepad` once (close Notepad), so that something is learned. Under **Tidying up** the page says "Not tidied yet." and "Nothing has been tidied yet."',
        'Quit Beekeeper from its tray icon and start it again. Do not open Settings. Wait three minutes, then open Settings > Memory.',
        'Press **Tidy up now**, answer the question with **Tidy up**, and look under the button.',
        'Switch "Learn from how I use Beekeeper" off, press **Show what was learned**, and look at **Tidying up**.',
      ],
      expected:
        '"Last tidied" shows a time a few minutes ago after the restart (the timer looked two minutes after the start and tidied, though nothing was old), the button says "Nothing needed tidying." right under it and keeps the focus, no line is added to the list for a tidying that did nothing, and with learning off the page offers no tidying. Memories that you asked Beekeeper to keep are as they were.',
    },
  );

  manualCheck(
    '[ME-07] the browser that was suggested is kept by the memory, sealed by Windows, and is opened by "open my browser" after a restart',
    {
      steps: [
        'In Settings > Memory switch the memory on and "Learn from how I use Beekeeper" on, and forget any browser that is remembered. Open a browser five times through the bar (`open edge`, closing it between).',
        'In **What Beekeeper noticed** press **Remember it as my browser**. The list of memories above gets "my browser is Edge" (or the browser that you used).',
        'Quit Beekeeper from its tray icon and start it again. Say `open my browser`.',
      ],
      expected:
        'The memory lists "my browser is Edge" after the restart, the line of the suggestion is gone, and `open my browser` opens that browser and says "Opening ..." on its card.',
    },
  );

  manualCheck(
    '[ME-05] the folders of the documents are found where Windows keeps them, also when they are on OneDrive or on a share, and the apps are counted as they are opened',
    {
      steps: [
        'In Settings > Memory switch "Learn from how I use Beekeeper" on. Say `open notepad` three times (close Notepad between), and look at "Apps that you open".',
        'Say `open code` (or two or three letters that more than one app of this PC begins with): the card "Which one did you mean?" shows the apps. Press the app that is not first, and do it three times. The next time that you say the same words, it asks again and the app that you pressed is first.',
        'Switch "Look for files and folders" on in Settings > Tools. Say `find budget` (or the name of a file that is in a folder of your Documents; for a PC whose Documents folder is kept on OneDrive or on a network share, one that is in it) and then `open 1`. Do the same for a file of your Downloads, and say `show 1 in explorer` for one that is on your Desktop.',
        'Open a file of a drive that is not one of those places (a USB stick, or `D:\\`) through the bar, if it can be reached.',
      ],
      expected:
        '"Notepad: 3 times" and the app that was pressed are listed; the folders of the three places are listed as "Documents \u203A ...", "Downloads \u203A ..." and "Desktop \u203A ..." (OneDrive is not in the words, and nothing begins with C:\\Users); the folder of the other drive is not listed.',
    },
  );

  manualCheck(
    '[ME-04] how a task ended is kept only when "Learn from how I use Beekeeper" is on, and the key is sealed by Windows (DPAPI)',
    {
      steps: [
        'Install the packaged app (the installer that `npm run dist` makes, not `npm run dev`) and start it. In Settings > Memory leave "Learn from how I use Beekeeper" off. Switch on the Queen in Settings > AI and give her a model.',
        'Ask the bar for something that needs a task ("what is my battery level and then lock nothing"), and let it end. Look in the user-data folder of the app (`%APPDATA%\\Beekeeper`): there is no folder `learned`.',
        'In Settings > Memory switch "Learn from how I use Beekeeper" on. Ask for the same task again and let it end. The page lists "1 task" and the kind of work in words, and no word of what you asked.',
        'Open `%APPDATA%\\Beekeeper\\learned`. It holds `memory.key` and `memory.bin` and nothing else. Open `memory.key` in Notepad: it is one long line of letters and digits (the key as Windows sealed it), and not 44 characters. Quit Beekeeper from its tray icon and start it again.',
        'Start a private session (Settings > Guardian), ask for a task and let it end, then end the private session.',
      ],
      expected:
        'The page still lists "1 task" after the restart (the key was opened again by Windows), the two files exist only after the switch was on, and the task of the private session is not listed. "Forget how my tasks ended" empties the list and asks first.',
    },
  );
});
