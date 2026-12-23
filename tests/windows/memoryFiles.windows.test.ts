/**
 * The files of the memory (`createDiskMemoryFiles`: the sealed `memory.key` and `memory.bin` of a folder of the user-data folder) on
 * the real file system of Windows, which the unit tests can only make a fake say: what Windows does when another program holds a file
 * (a replacement is refused for a moment, a file cannot be read, a folder cannot be renamed), in a folder with letters outside ASCII
 * and with a long path. Every check works in a folder of its own in the temporary folder of the PC, which it removes. The key is
 * sealed by a cipher that only scrambles: the real one is Electron's `safeStorage` (DPAPI), which has no Windows check that a
 * program can make, and its round trip is a manual check below. Switched on by `npm run verify:windows`.
 */
import { randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDiskMemoryFiles } from '@main/memory/diskFiles';
import { MemoryFile } from '@main/memory/memoryFile';
import { MemoryWriteError, type MemoryCipher } from '@main/memory/ports';
import { MemoryStore } from '@main/memory/store';
import { createDurableMove } from '@main/system/win32Move';
import type { MemoryItem, MemoryResult } from '@shared/memory/types';
import { holdFile, type FileHolder } from './support/fileHolder';
import { manualCheck } from './support/manual';
import { observe } from './support/observe';

const enabled = process.platform === 'win32' && process.env['BEEKEEPER_WINDOWS_VERIFY'] === '1';

/**
 * The tries of a write that Windows refuses wait 20, 40, 80, 160, 320, 320 and 320 ms: the sixth is made 620 ms after the first,
 * and the last 1260 ms after it. A file that is held for half a second is let go before the sixth, and one held for three seconds
 * is still held at the last.
 */
const HOLD_BRIEFLY_MS = 500;
const HOLD_LONG_MS = 3_000;

/** A text that is scrambled, and the same text when it is opened: the cipher of the checks, which keeps nothing secret. */
const scrambler: MemoryCipher = {
  seal: (text) =>
    Buffer.from(Buffer.from(text, 'utf8').map((byte) => byte ^ 0x5a)).toString('base64'),
  open: (sealed) =>
    Buffer.from(Buffer.from(sealed, 'base64').map((byte) => byte ^ 0x5a)).toString('utf8'),
};

const ITEM: MemoryItem = {
  id: 'memory-00000001',
  version: 1,
  kind: 'preference',
  text: 'I like tea, \u00E9, \u65E5\u672C\u8A9E',
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000,
};

/** Bytes that are every byte there is, in an order that no editor would write: what a sealed file is like. */
function someBytes(count: number, seed: number): Buffer {
  const bytes = Buffer.alloc(count);
  let state = seed >>> 0;
  for (let at = 0; at < count; at += 1) {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    bytes[at] = state >>> 24;
  }
  return bytes;
}

function expectSame(found: Uint8Array | null, wanted: Uint8Array, what: string): void {
  expect(
    found === null ? 'no file' : `${String(found.length)} bytes`,
    `${what}: what was read`,
  ).toBe(`${String(wanted.length)} bytes`);
  expect(
    Buffer.from(found ?? []).equals(wanted),
    `${what}: the bytes that were read are not the bytes that were written`,
  ).toBe(true);
}

/** The code that Node gives an error of the file system, or what it says when it has none. */
function codeOf(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const { code } = error;
    if (typeof code === 'string') return code;
  }
  return error instanceof Error ? error.message : String(error);
}

/** What a call that may fail did: nothing was thrown (`null`), or this. */
function failureOf(call: () => unknown): unknown {
  try {
    call();
    return null;
  } catch (error) {
    return error;
  }
}

/** A folder in `root` such that `memory.bin` in it has a path of exactly `length` characters. */
function folderWithFilePath(root: string, length: number): string {
  let extra = length - join(root, 'memory.bin').length;
  if (extra < 2)
    throw new Error(
      `The temporary folder ${root} is too long for a path of ${String(length)} characters.`,
    );
  let dir = root;
  while (extra > 0) {
    // A folder adds its name and a separator, and a name has a letter at least: never leave one character.
    let name = Math.min(100, extra - 1);
    if (extra - (name + 1) === 1) name -= 1;
    dir = join(dir, 'd'.repeat(name));
    extra -= name + 1;
  }
  return dir;
}

describe.skipIf(!enabled)('the files of the memory, on the real file system of Windows', () => {
  const roots: string[] = [];
  const holders: FileHolder[] = [];

  /** A folder of its own in the temporary folder of the PC, removed after the check whatever came of it. */
  function scratch(): string {
    const root = mkdtempSync(join(tmpdir(), 'beekeeper-verify-memory-'));
    roots.push(root);
    return root;
  }

  /** Another program that holds the file, from now on, for this long. */
  async function holding(file: string, ms: number): Promise<FileHolder> {
    const holder = await holdFile(file, ms);
    holders.push(holder);
    return holder;
  }

  const memoryOver = (dir: string): MemoryFile =>
    new MemoryFile({
      files: createDiskMemoryFiles(dir),
      cipher: scrambler,
      random: (count) => randomBytes(count),
    });

  let counter = 0;
  const storeOver = (dir: string, mode: { isPrivate: boolean } = { isPrivate: false }) =>
    new MemoryStore({
      file: memoryOver(dir),
      newId: () => `memory-${String((counter += 1)).padStart(8, '0')}`,
      now: () => Date.now(),
      enabled: () => true,
      isPrivate: () => mode.isPrivate,
    });

  const kept = <Done extends object>(result: MemoryResult<Done>): Done => {
    if (!result.ok) throw new Error(`The memory said ${result.reason}.`);
    return result;
  };

  /** What the memory does with a folder: it makes it, writes both files, reads them back, replaces one, clears what a write that was cut off left, puts the folder aside and makes it again. */
  async function useFolder(dir: string): Promise<void> {
    const files = createDiskMemoryFiles(dir);
    const key = someBytes(100, 11);
    const first = someBytes(5_000, 12);
    const second = someBytes(3_000, 13);
    expect(files.read('memory.bin'), 'a folder that is not there holds no file').toBeNull();
    await files.write('memory.key', key);
    await files.write('memory.bin', first);
    expectSame(files.read('memory.key'), key, 'the key');
    expectSame(files.read('memory.bin'), first, 'the memory');
    await files.write('memory.bin', second);
    expectSame(files.read('memory.bin'), second, 'the memory that replaced it');
    writeFileSync(join(dir, 'memory.bin.0123456789ab.tmp'), 'left behind');
    files.removeStale();
    expect(readdirSync(dir).sort()).toEqual(['memory.bin', 'memory.key']);
    files.moveAside();
    expect(existsSync(dir), 'the folder that was put aside is still there').toBe(false);
    const aside = readdirSync(dirname(dir)).filter(
      (name) => name.startsWith(`${basename(dir)}.`) && name.endsWith('.old'),
    );
    expect(aside, 'the folder that was put aside').toHaveLength(1);
    const asideDir = join(dirname(dir), aside[0] ?? '');
    expect(readdirSync(asideDir).sort()).toEqual(['memory.bin', 'memory.key']);
    expectSame(readFileSync(join(asideDir, 'memory.bin')), second, 'the memory that was put aside');
    expect(files.read('memory.bin'), 'nothing is found where the folder was').toBeNull();
    await files.write('memory.bin', first);
    expectSame(files.read('memory.bin'), first, 'the memory written again');
  }

  afterEach(async () => {
    // The programs that hold a file go first: a file that is held cannot be removed.
    for (const holder of holders.splice(0)) await holder.stop();
    for (const root of roots.splice(0)) {
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    }
  });

  it('[ME-01] writes the two files, reads them back byte for byte, replaces one and reads it back, and leaves no temporary file', async () => {
    const dir = join(scratch(), 'memory');
    const files = createDiskMemoryFiles(dir);
    expect(files.read('memory.bin'), 'a folder that is not there holds no file').toBeNull();
    const key = someBytes(120, 1);
    const first = someBytes(70_000, 2);
    await files.write('memory.key', key);
    await files.write('memory.bin', first);
    expectSame(files.read('memory.key'), key, 'the key');
    expectSame(files.read('memory.bin'), first, 'the memory');
    // A file that is shorter than the one that it replaces has nothing of it left, and an empty one is a file and not no file.
    const second = someBytes(31, 3);
    await files.write('memory.bin', second);
    expectSame(files.read('memory.bin'), second, 'the memory that replaced it');
    expect(statSync(join(dir, 'memory.bin')).size).toBe(second.length);
    await files.write('memory.bin', new Uint8Array(0));
    expect(files.read('memory.bin')?.length).toBe(0);
    await files.write('memory.bin', second);
    expectSame(files.read('memory.key'), key, 'the key, which was not touched');
    expect(readdirSync(dir).sort()).toEqual(['memory.bin', 'memory.key']);
  });

  it('[ME-01] writes the new file when another program has the old one open for half a second: Windows refuses the replacement at first, and the write tries again', async ({
    task,
  }) => {
    const dir = join(scratch(), 'memory');
    const files = createDiskMemoryFiles(dir);
    const old = someBytes(2_000, 4);
    const fresh = someBytes(2_500, 5);
    await files.write('memory.bin', old);
    const holder = await holding(join(dir, 'memory.bin'), HOLD_BRIEFLY_MS);
    const started = performance.now();
    await files.write('memory.bin', fresh);
    const waited = Math.round(performance.now() - started);
    await holder.released;
    expect(
      waited,
      'The write did not wait: Windows let the old file be replaced while another program had it open, or the file was not held.',
    ).toBeGreaterThanOrEqual(250);
    expect(waited, 'The write took far longer than the file was held for.').toBeLessThan(3_000);
    expectSame(files.read('memory.bin'), fresh, 'the new memory');
    expect(readdirSync(dir), 'what is in the folder after the write').toEqual(['memory.bin']);
    observe(
      task,
      `The write was held up for ${String(waited)} ms by a file that was held for ${String(HOLD_BRIEFLY_MS)} ms.`,
    );
  });

  it('[ME-01] gives up when another program has the old file open for three seconds: the write fails as an I/O error after about a second and a quarter, the old file is as it was, and no temporary file is left', async ({
    task,
  }) => {
    const dir = join(scratch(), 'memory');
    const files = createDiskMemoryFiles(dir);
    const old = someBytes(2_000, 6);
    const fresh = someBytes(2_500, 7);
    await files.write('memory.bin', old);
    const holder = await holding(join(dir, 'memory.bin'), HOLD_LONG_MS);
    const started = performance.now();
    const failure = await files.write('memory.bin', fresh).then(
      () => null,
      (error: unknown) => error,
    );
    const waited = Math.round(performance.now() - started);
    expect(
      failure,
      'The write did not fail while another program had the old file open.',
    ).toBeInstanceOf(MemoryWriteError);
    const failed = failure as MemoryWriteError;
    expect(failed.kind).toBe('io');
    expect(waited, 'The write gave up too early.').toBeGreaterThanOrEqual(1_000);
    expect(waited, 'The write waited for the other program to let go.').toBeLessThan(2_800);
    expect(readdirSync(dir), 'what is in the folder after the write failed').toEqual([
      'memory.bin',
    ]);
    await holder.released;
    expectSame(files.read('memory.bin'), old, 'the old memory');
    // Nothing is left that a later write cannot use.
    await files.write('memory.bin', fresh);
    expectSame(files.read('memory.bin'), fresh, 'the memory written after the failure');
    observe(task, `The write failed after ${String(waited)} ms: ${failed.message}.`);
  });

  it('[ME-01] puts the files in place with MoveFileExW and write-through and flushes the folder after it (the move that is on the disk when it returns): it replaces a file and reads it back, waits for a program that has the old file open for half a second, and leaves no temporary file', async ({
    task,
  }) => {
    const dir = join(scratch(), 'memory');
    const durableMove = createDurableMove();
    expect(
      durableMove,
      'There is no move that is on the disk to ask for on this platform.',
    ).toBeDefined();
    expect(
      typeof (await durableMove?.()),
      'The move was not given: koffi could not be loaded, or MoveFileExW, CreateFileW, FlushFileBuffers or CloseHandle could not be bound.',
    ).toBe('function');
    // A write whose folder cannot be flushed for a fault of the disk fails as "it is not known that it is kept". A folder that Windows will not open for writing, or will not flush (the errors 1, 5, 50, 87 and 120), has no
    // flush to give, and is no failure: the write is kept as the move left it. The move says which of the two this PC gives, and it is written down below.
    const flushes: string[] = [];
    const watched = async () => {
      const move = await durableMove?.();
      if (move === undefined) return undefined;
      return (from: string, to: string) => {
        const flush = move(from, to);
        flushes.push(flush);
        return flush;
      };
    };
    const files = createDiskMemoryFiles(dir, { durableMove: watched });
    const key = someBytes(120, 21);
    const first = someBytes(70_000, 22);
    const second = someBytes(31, 23);
    await files.write('memory.key', key);
    await files.write('memory.bin', first);
    expectSame(files.read('memory.key'), key, 'the key');
    expectSame(files.read('memory.bin'), first, 'the memory');
    await files.write('memory.bin', second);
    expectSame(files.read('memory.bin'), second, 'the memory that replaced it');
    expect(readdirSync(dir).sort(), 'what is in the folder after the writes').toEqual([
      'memory.bin',
      'memory.key',
    ]);
    // A refusal of Windows (the error numbers 5 and 32 of the move) is told as the codes that are waited for, as the rename's are.
    const third = someBytes(2_500, 24);
    const holder = await holding(join(dir, 'memory.bin'), HOLD_BRIEFLY_MS);
    const started = performance.now();
    await files.write('memory.bin', third);
    const waited = Math.round(performance.now() - started);
    await holder.released;
    expect(
      waited,
      'The write did not wait: the move put the file in place while another program had the old one open, or the file was not held.',
    ).toBeGreaterThanOrEqual(250);
    expect(waited, 'The write took far longer than the file was held for.').toBeLessThan(3_000);
    expectSame(files.read('memory.bin'), third, 'the memory written while the file was held');
    expect(readdirSync(dir).sort(), 'what is in the folder after the last write').toEqual([
      'memory.bin',
      'memory.key',
    ]);
    observe(
      task,
      `The move that writes through was held up for ${String(waited)} ms by a file that was held for ${String(HOLD_BRIEFLY_MS)} ms.`,
    );
    observe(
      task,
      flushes.length > 0 && flushes.every((flush) => flush === 'flushed')
        ? `The folder of the memory was flushed after each of the ${String(flushes.length)} moves.`
        : `Windows gave no flush of the folder of the memory after ${String(flushes.filter((flush) => flush !== 'flushed').length)} of ${String(flushes.length)} moves: the writes were kept as the move left them.`,
    );
  });

  it('[ME-11] puts the memory aside while another program has a file of it open: it either fails as an I/O error or moves the whole folder, and loses nothing', async ({
    task,
  }) => {
    const root = scratch();
    const dir = join(root, 'memory');
    const files = createDiskMemoryFiles(dir);
    const key = someBytes(80, 8);
    const bin = someBytes(900, 9);
    await files.write('memory.key', key);
    await files.write('memory.bin', bin);
    const holder = await holding(join(dir, 'memory.bin'), 1_500);
    const failure = failureOf(() => {
      memoryOver(dir).startFresh();
    });
    await holder.released;
    const asides = readdirSync(root).filter((name) => /^memory\..+\.old$/.test(name));
    if (failure !== null) {
      expect(failure).toBeInstanceOf(MemoryWriteError);
      expect((failure as MemoryWriteError).kind).toBe('io');
      expect(asides, 'a folder that was put aside though it was said that it was not').toEqual([]);
      expect(readdirSync(dir).sort()).toEqual(['memory.bin', 'memory.key']);
      expectSame(files.read('memory.bin'), bin, 'the memory');
      expectSame(files.read('memory.key'), key, 'the key');
      observe(
        task,
        'Windows refused to rename the folder while another program had a file of it open: starting again failed as an I/O error and nothing was lost.',
      );
    } else {
      expect(asides, 'the folder that was put aside').toHaveLength(1);
      const aside = join(root, asides[0] ?? '');
      expect(existsSync(dir), 'the folder is still where it was').toBe(false);
      expect(readdirSync(aside).sort()).toEqual(['memory.bin', 'memory.key']);
      expectSame(readFileSync(join(aside, 'memory.bin')), bin, 'the memory that was put aside');
      expectSame(readFileSync(join(aside, 'memory.key')), key, 'the key that was put aside');
      observe(
        task,
        'Windows renamed the folder while another program had a file of it open: the whole folder was put aside and nothing was lost.',
      );
    }
  });

  it('[ME-01] works in a folder whose name has letters outside ASCII: it writes, reads, replaces, clears what was left behind and puts the folder aside', async () => {
    await useFolder(
      join(
        scratch(),
        'Z\u00FCrich-\u0141\u00F3d\u017A-\u0416-\u65E5\u672C\u8A9E-\u{1F41D}',
        'memory',
      ),
    );
  });

  it('[ME-01] works in a folder whose path is about 240 characters long, where the temporary file and the folder put aside are at the edge of the 260 that Windows counts', async () => {
    const dir = folderWithFilePath(scratch(), 240);
    expect(join(dir, 'memory.bin').length).toBe(240);
    await useFolder(dir);
  });

  it('[ME-01] works in a folder whose path goes past 260 characters, where only the long form of a path can name the files', async () => {
    const dir = folderWithFilePath(scratch(), 290);
    expect(join(dir, 'memory.bin').length).toBe(290);
    await useFolder(dir);
  });

  it('[ME-01] removes the temporary files of the memory and no other file: a neighbour called notes.tmp, and one that only looks like a temporary file of the memory, stay', async () => {
    const dir = join(scratch(), 'memory');
    const files = createDiskMemoryFiles(dir);
    await files.write('memory.key', someBytes(60, 14));
    await files.write('memory.bin', someBytes(200, 15));
    const ours = ['memory.bin.0123456789ab.tmp', 'memory.key.fedcba987654.tmp'];
    const neighbours = [
      'notes.tmp',
      'memory.key.zz.tmp',
      'memory.bin.0123456789ab.tmp.bak',
      'xmemory.bin.0123456789ab.tmp',
      'memory.bin.tmp',
    ];
    for (const name of [...ours, ...neighbours]) writeFileSync(join(dir, name), name);
    files.removeStale();
    expect(readdirSync(dir).sort()).toEqual(['memory.bin', 'memory.key', ...neighbours].sort());
    for (const name of neighbours) {
      expect(readFileSync(join(dir, name), 'utf8'), `the neighbour ${name}`).toBe(name);
    }
  });

  it('[ME-01] does not mistake a file that another program holds for no file: reading it fails, and the memory says that it is not available, until the other program lets go', async ({
    task,
  }) => {
    const dir = join(scratch(), 'memory');
    await memoryOver(dir).commit([ITEM]);
    const files = createDiskMemoryFiles(dir);
    const holder = await holding(join(dir, 'memory.bin'), 1_500);
    const failure = failureOf(() => files.read('memory.bin'));
    expect(
      failure,
      'Reading a file that another program holds returned instead of failing.',
    ).not.toBeNull();
    const code = codeOf(failure);
    expect(
      ['EBUSY', 'EPERM', 'EACCES'],
      `Windows said ${code}: a file that is held must not be told as no file (ENOENT) or as a file that is not a file`,
    ).toContain(code);
    expect(memoryOver(dir).load()).toEqual({ state: 'unavailable' });
    observe(
      task,
      `Reading a file that another program holds failed with ${code}, and the memory said "unavailable".`,
    );
    await holder.released;
    expect(memoryOver(dir).load()).toEqual({ state: 'ready', items: [ITEM] });
  });

  it('[ME-12] writes nothing in a private session: the folder of the memory is not made, and what is said once the session is not private is kept', async () => {
    const root = scratch();
    const dir = join(root, 'memory');
    const mode = { isPrivate: true };
    const store = storeOver(dir, mode);
    expect(store.view()).toMatchObject({ state: 'absent', private: true });
    expect(await store.remember('I like tea')).toEqual({ ok: false, reason: 'private' });
    expect(await store.forgetAll()).toEqual({ ok: false, reason: 'private' });
    expect(existsSync(dir), 'the folder of the memory was made in a private session').toBe(false);
    expect(readdirSync(root)).toEqual([]);
    mode.isPrivate = false;
    kept(await store.remember('I like tea'));
    expect(readdirSync(dir).sort()).toEqual(['memory.bin', 'memory.key']);
  });

  it('[ME-01, ME-11] keeps what the user said through a restart, forgets one thing in one write, and a restart finds the rest', async () => {
    const dir = join(scratch(), 'memory');
    const first = storeOver(dir);
    const tea = kept(await first.remember('I like tea, \u00E9, \u65E5\u672C\u8A9E')).item;
    const cat = kept(await first.remember('My cat is called Mia')).item;
    expect(readdirSync(dir).sort()).toEqual(['memory.bin', 'memory.key']);
    const second = storeOver(dir);
    expect(second.view()).toMatchObject({ state: 'ready' });
    expect(second.view().items.map((item) => item.text)).toEqual([tea.text, cat.text]);
    expect(await second.forget(tea.id, tea.version)).toEqual({ ok: true });
    expect(readdirSync(dir).sort()).toEqual(['memory.bin', 'memory.key']);
    const third = storeOver(dir);
    expect(third.view().items.map((item) => item.text)).toEqual([cat.text]);
    expect(await third.forgetAll()).toEqual({ ok: true });
    expect(storeOver(dir).view()).toMatchObject({ state: 'ready', items: [] });
    expect(readdirSync(dir).sort()).toEqual(['memory.bin', 'memory.key']);
  });

  manualCheck(
    '[ME-01] the key of the memory is sealed by Windows (DPAPI) and opened again after the packaged app is restarted',
    {
      steps: [
        'Install the packaged app (the installer that `npm run dist` makes, not `npm run dev`) and start it. In Settings > Memory switch the memory on.',
        'Say to the bar: `remember that I like tea`. It answers that it will remember that.',
        'Open the folder `memory` in the user-data folder of the app (`%APPDATA%\\Beekeeper`, unless the environment variable `BEEKEEPER_USER_DATA` names another). It holds `memory.key` and `memory.bin` and nothing else. Write down the SHA-256 of both: `Get-FileHash -Algorithm SHA256 memory.key, memory.bin`. Open `memory.key` in Notepad: it is one long line of letters and digits (the key as Windows sealed it), and not 44 characters.',
        'Quit Beekeeper from its tray icon (Quit) and look in Task Manager that no Beekeeper process is left. Start it again and open Settings > Memory.',
      ],
      expected:
        'The page lists "I like tea" and says that the memory is ready, and nothing was asked of the user. The two files have the same hashes as before the restart.',
    },
  );

  manualCheck(
    '[ME-01] a copy of the memory folder that another Windows user opens is told as a memory that Beekeeper cannot open, and nothing in it is changed',
    {
      steps: [
        'With a memory that holds something (as in the check above), quit Beekeeper and copy the whole `memory` folder to a place that another Windows user can read, for instance `C:\\Users\\Public\\memory-copy`. Write down the SHA-256 of its two files.',
        'Sign in to Windows as another user (a local test user will do), start Beekeeper once and quit it, so that it has a user-data folder of its own.',
        'Copy `memory.key` and `memory.bin` from the copy into the `memory` folder of that user-data folder (`%APPDATA%\\Beekeeper\\memory`; make the folder by hand if it is not there). Start Beekeeper, switch the memory on in Settings > Memory and open the page.',
        'Press Start again, if the page offers it.',
      ],
      expected:
        'The page says "Beekeeper cannot open its memory" (the key was sealed for another Windows user), lists nothing, and nothing that it does changes the two files: their hashes are those of the copy, and no other file is in the folder. Start again puts the files aside in a folder next to it whose name ends in `.old`, and deletes nothing.',
    },
  );

  manualCheck(
    '[ME-01] an antivirus or the indexer that holds the file for a moment does not make a memory be lost or be refused for good',
    {
      steps: [
        'In Settings > Memory switch the memory on. Open Windows Security > Virus & threat protection > Scan options > Custom scan, choose the user-data folder of the app (`%APPDATA%\\Beekeeper`) and start the scan. (Where another antivirus is installed, scan that folder with it. To try the indexer, add the folder in Indexing Options > Modify and let it index.)',
        'While it runs, say ten different things to the bar, one after the other (`remember that my cat is called Mia`, `remember that my desk is by the window`, and so on).',
        'When the scan has ended, open Settings > Memory. Quit Beekeeper, start it and open the page again. Look in the `memory` folder.',
      ],
      expected:
        'Each of the ten answers says that it was kept, and all ten are listed before and after the restart. The folder holds `memory.key` and `memory.bin` only (the leftover of a write that was cut off is removed at the next start). The app waits about a second and a quarter for a file that is held: if an answer says that it could not be kept, write down which program was scanning and for how long. That is a finding and not a pass.',
    },
  );

  manualCheck(
    '[ME-01] a user-data folder in a folder that OneDrive synchronises, or on a network drive, keeps the memory',
    {
      steps: [
        'OneDrive: make the folder `%USERPROFILE%\\OneDrive\\BeekeeperData`. Quit Beekeeper and start it from a PowerShell window in which the user-data folder is that one: `$env:BEEKEEPER_USER_DATA = "$env:USERPROFILE\\OneDrive\\BeekeeperData"`, then start `Beekeeper.exe` from that same window.',
        'Switch the memory on and say ten things to remember. Wait until OneDrive says that it is up to date. Quit Beekeeper and start it the same way again.',
        'Network drive: do the same in a folder of a shared drive, once through a mapped drive (`$env:BEEKEEPER_USER_DATA = "Z:\\BeekeeperData"`) and once through a network path (`$env:BEEKEEPER_USER_DATA = "\\\\server\\share\\BeekeeperData"`).',
      ],
      expected:
        'In each place the ten memories are kept and are listed again after the restart, and the folder holds `memory.key` and `memory.bin` only. Where a place does not work, the page says that the memory could not be kept or is not available, and no memory that was kept before is lost: write down the place (OneDrive, a mapped drive, a network path), the kind of share (a Windows PC, a NAS, the SMB version) and the words of the page.',
    },
  );
});
