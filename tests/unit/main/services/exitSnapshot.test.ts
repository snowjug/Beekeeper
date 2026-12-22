/**
 * The copy that the end of the program leaves when it cannot put its last write in place (c-win 43b1c0d F2, P1): the end of the program writes the document whole to `<file>.exit.tmp` and puts it in
 * place by a rename; a program that has the file open (an antivirus, OneDrive) can keep the rename out and then the removal of the copy as well, and the copy, which is the plaintext of the notes or of the
 * history, stayed on the disk across the restarts and after the user cleared what it holds. The store takes the copy away again when it starts and after every write that puts the document in place, and
 * what clears private data says that it could not take the copy away (an error that names the copy, as the page shows the words of an error, and the page of a clear has no place for another answer).
 */
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as NodeFs from 'node:fs';
import type * as NodeFsPromises from 'node:fs/promises';
import { propertyAsync, type Random } from '../../support/property';
import { createFakeLogger, loggedText } from '../commands/helpers';
import { locks } from './lockedFiles';

vi.mock('node:fs', async (original) => {
  const { faultyFs } = await import('./lockedFiles');
  return faultyFs(await original<typeof NodeFs>());
});
vi.mock('node:fs/promises', async (original) => {
  const { faultyFsPromises } = await import('./lockedFiles');
  return faultyFsPromises(await original<typeof NodeFsPromises>());
});

const { JsonStore } = await import('@main/services/jsonStore');
const { createNotesService, openNotesStore } = await import('@main/services/notes');
const { HistoryServiceImpl, openHistoryStore } = await import('@main/services/history');

let dir: string;
/** The stores that a test opened: what they hold is written before the folder is taken away, so that no write comes later and makes the folder again. */
const opened: Array<{ flushSync(): void }> = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'beekeeper-exit-snapshot-'));
  locks.reset();
  // The rename at the end of the program is tried again with a wait between the tries: no test waits for it.
  vi.spyOn(Atomics, 'wait').mockReturnValue('timed-out');
});

afterEach(() => {
  locks.reset();
  for (const store of opened.splice(0)) store.flushSync();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

/** Every file of the folder that holds `word`. */
function filesHolding(word: string): string[] {
  return readdirSync(dir).filter((name) => readFileSync(join(dir, name), 'utf8').includes(word));
}

/** A kind of document that holds text of the user and is cleared in Settings > Privacy. */
interface Kind {
  name: string;
  file: string;
  /** The program starts: the store is opened on the file, as it is made. */
  open(filePath: string, logger?: ReturnType<typeof createFakeLogger>): Handle;
  keep(filePath: string, text: string): void;
}

interface Handle {
  store: { flush(): Promise<boolean>; flushSync(): void };
  add(text: string): void;
  clear(): number;
  texts(): string[];
}

const KINDS: Kind[] = [
  {
    name: 'notes',
    file: 'notes.json',
    open(filePath, logger = createFakeLogger()) {
      const store = openNotesStore(filePath, logger);
      opened.push(store);
      const notes = createNotesService({ store });
      return {
        store,
        add: (text) => void notes.add(text),
        clear: () => notes.clear(),
        texts: () => notes.list().notes.map((note) => note.text),
      };
    },
    keep(filePath, text) {
      writeFileSync(
        filePath,
        JSON.stringify({ version: 1, notes: [{ id: 'a', text, createdAt: 1 }] }),
      );
    },
  },
  {
    name: 'history',
    file: 'history.json',
    open(filePath, logger = createFakeLogger()) {
      const store = openHistoryStore(filePath, logger);
      opened.push(store);
      const history = new HistoryServiceImpl({ store });
      return {
        store,
        add: (text) =>
          void history.add({ at: 1, text, source: 'text', commandId: null, summary: '' }),
        clear: () => history.clear(),
        texts: () => history.list().map((entry) => entry.text),
      };
    },
    keep(filePath, text) {
      writeFileSync(
        filePath,
        JSON.stringify({
          version: 1,
          entries: [{ id: 'a', at: 1, text, source: 'text', commandId: null, summary: '' }],
        }),
      );
    },
  },
];

describe.each(KINDS)('the copy of the $name that the end of the program left', (kind) => {
  const filePath = (): string => join(dir, kind.file);
  const copy = (): string => `${filePath()}.exit.tmp`;

  /** A session in which the user adds to what was kept, and the program ends with the copy kept out of its place and out of the way by a program that has it open. */
  function sessionThatEndsBadly(): void {
    kind.keep(filePath(), 'old secret');
    locks.hold(`${kind.file}.exit.tmp`, ['rename', 'remove']);
    const first = kind.open(filePath());
    first.add('new secret');
    first.store.flushSync();
    // The plaintext of what the user wrote is in the copy, and the file holds what it held.
    expect(readFileSync(copy(), 'utf8')).toContain('new secret');
    expect(readFileSync(filePath(), 'utf8')).not.toContain('new secret');
  }

  it('is taken away when the program is started again after the program lets go of it, and a clear after that leaves no plaintext on the disk', async () => {
    sessionThatEndsBadly();
    locks.release();

    const second = kind.open(filePath());

    expect(existsSync(copy())).toBe(false);
    expect(second.clear()).toBe(1);
    await second.store.flush();
    expect(filesHolding('secret')).toEqual([]);
    expect(second.texts()).toEqual([]);
  });

  it('is told by the clear while a program still has it open, as an error that says so and names the copy, and the clear is made all the same', async () => {
    sessionThatEndsBadly();
    const second = kind.open(filePath());
    expect(existsSync(copy())).toBe(true);

    expect(() => second.clear()).toThrow(
      new RegExp(`still on your disk.*${kind.file.replace('.', '\\.')}\\.exit\\.tmp.*in use`),
    );

    expect(second.texts()).toEqual([]);
    await second.store.flush();
    expect(readFileSync(filePath(), 'utf8')).not.toContain('old secret');
    // The copy is still the plaintext that the clear was told to leave.
    expect(readFileSync(copy(), 'utf8')).toContain('new secret');
  });

  it('is taken away by the next write that puts the document in place, once the program lets go of it', async () => {
    sessionThatEndsBadly();
    const second = kind.open(filePath());
    second.add('written while the copy cannot be taken away');
    await second.store.flush();
    expect(existsSync(copy())).toBe(true);

    locks.release();
    second.add('written after');
    await second.store.flush();

    expect(existsSync(copy())).toBe(false);
    expect(filesHolding('new secret')).toEqual([]);
  });

  it('is taken away by a second clear once the program lets go of it, which is then a clear of nothing and is not an error', () => {
    sessionThatEndsBadly();
    const second = kind.open(filePath());
    expect(() => second.clear()).toThrow(/still on your disk/);
    locks.release();

    expect(second.clear()).toBe(0);

    expect(existsSync(copy())).toBe(false);
  });

  it('is not made, and no clear is an error, and nothing is said of a copy in the log, when the program ends as it should', async () => {
    kind.keep(filePath(), 'old secret');
    const first = kind.open(filePath());
    first.add('new secret');
    first.store.flushSync();
    expect(existsSync(copy())).toBe(false);

    const logger = createFakeLogger();
    const second = kind.open(filePath(), logger);

    expect(second.texts()).toContain('new secret');
    expect(second.clear()).toBe(2);
    await second.store.flush();
    expect(filesHolding('secret')).toEqual([]);
    expect(loggedText(logger)).not.toMatch(/copy/);
  });

  it('is said in the log once, as a failure and the name of the file, and not its words, and is said to be gone when it is', async () => {
    sessionThatEndsBadly();
    const logger = createFakeLogger();
    const second = kind.open(filePath(), logger);
    second.add('one');
    await second.store.flush();
    second.add('two');
    await second.store.flush();

    const stuck = logger.warn.mock.calls.filter((call) => String(call[0]).includes('copy'));
    expect(stuck).toHaveLength(1);
    expect(loggedText(logger)).toContain(kind.file);
    expect(loggedText(logger)).not.toMatch(/secret|beekeeper-exit-snapshot/);

    locks.release();
    second.add('three');
    await second.store.flush();

    expect(logger.info.mock.calls.filter((call) => String(call[0]).includes('copy'))).toHaveLength(
      1,
    );
    expect(loggedText(logger)).not.toMatch(/secret|beekeeper-exit-snapshot/);
  });
});

describe('the copy of the history that the end of the program left, and the delete of requests from it (ME-03)', () => {
  const filePath = (): string => join(dir, 'history.json');
  const copy = (): string => `${filePath()}.exit.tmp`;
  const rows = [
    { id: 'old', at: 1, text: 'old secret', source: 'text', commandId: null, summary: '' },
    { id: 'keep', at: 2, text: 'kept words', source: 'text', commandId: null, summary: '' },
  ];

  /** The program ended with the copy kept out of its place and out of the way by a program that has it open: the plaintext of the history is in it. */
  function copyLeft(): ReturnType<typeof openHistoryStore> {
    writeFileSync(filePath(), JSON.stringify({ version: 1, entries: rows }));
    locks.hold('history.json.exit.tmp', ['rename', 'remove']);
    const first = openHistoryStore(filePath(), createFakeLogger());
    opened.push(first);
    first.update((file) => ({ ...file, entries: [...file.entries] }));
    first.flushSync();
    expect(readFileSync(copy(), 'utf8')).toContain('old secret');
    return openHistoryStore(filePath(), createFakeLogger());
  }

  it('is told by the delete while a program still has it open, in words that say that the requests are gone and when the copy goes; the delete is made all the same', async () => {
    const store = copyLeft();
    opened.push(store);
    const history = new HistoryServiceImpl({ store });

    let said = '';
    try {
      history.remove(['old']);
    } catch (error) {
      said = (error as Error).message;
    }

    expect(said).toMatch(/^The requests that you deleted are gone/);
    expect(said).toContain('history.json.exit.tmp');
    expect(said).toMatch(/in use by another program/);
    expect(said).toMatch(/the copy goes at the next save/);
    expect(said.length).toBeLessThan(240);
    expect(history.list().map((entry) => entry.id)).toEqual(['keep']);
    await store.flush();
    expect(readFileSync(filePath(), 'utf8')).not.toContain('old secret');
    // The copy is still the plaintext that the delete was told to leave.
    expect(readFileSync(copy(), 'utf8')).toContain('old secret');
  });

  it('is told again by a delete of nothing while it is there, and is gone at the next save once the program lets go of it, with no error', async () => {
    const store = copyLeft();
    opened.push(store);
    const history = new HistoryServiceImpl({ store });
    expect(() => history.remove(['old'])).toThrow(/the copy goes at the next save/);
    // What was deleted is not in the list that a page draws after it, so the retry is of names that are not there: it is told all the same.
    expect(() => history.remove(['old'])).toThrow(/still on your disk/);

    locks.release();
    history.add({ at: 3, text: 'written after', source: 'text', commandId: null, summary: '' });
    await store.flush();

    expect(existsSync(copy())).toBe(false);
    expect(filesHolding('old secret')).toEqual([]);
    expect(history.remove(['nobody'])).toBe(0);
  });

  it('is no error when none is left: the delete is made and says how many', async () => {
    writeFileSync(filePath(), JSON.stringify({ version: 1, entries: rows }));
    const store = openHistoryStore(filePath(), createFakeLogger());
    opened.push(store);
    const history = new HistoryServiceImpl({ store });

    expect(history.remove(['old'])).toBe(1);
    expect(await history.flush()).toBe(true);
    expect(filesHolding('old secret')).toEqual([]);
  });
});

describe('the copy that the end of the program made and a program that has the file open kept out', () => {
  it('is the same copy when the rename could not be made and the copy could be taken away: nothing is left, and the document is what it was', () => {
    writeFileSync(join(dir, 'a.json'), JSON.stringify({ words: ['kept'] }));
    locks.hold('a.json.exit.tmp', ['rename']);
    const store = new JsonStore<{ words: string[] }>({
      filePath: join(dir, 'a.json'),
      defaults: () => ({ words: [] }),
    });
    opened.push(store);
    store.set({ words: ['kept', 'secret'] });

    store.flushSync();

    expect(readdirSync(dir)).toEqual(['a.json']);
    expect(readFileSync(join(dir, 'a.json'), 'utf8')).not.toContain('secret');
  });
});

describe('the copy that cannot be taken away, by what the removal says', () => {
  const COPY = 'a.json.exit.tmp';

  /** A store of a document with a copy of it beside it, held as a program that has the copy open holds it. */
  function withCopy(hold: () => void) {
    writeFileSync(join(dir, 'a.json'), JSON.stringify({ words: [] }));
    writeFileSync(join(dir, COPY), 'the plaintext of what the user wrote');
    hold();
    const store = new JsonStore({ filePath: join(dir, 'a.json'), defaults: () => ({ words: [] }) });
    opened.push(store);
    return store;
  }

  // Only a file that is not there is gone: `ENOENT`, and `ENOTDIR` for a folder on its path that is a file. Any other failure says that the file is there and could not be taken away.
  it.each([
    ['ENOENT', true],
    ['ENOTDIR', true],
    ['EBUSY', false],
    ['EPERM', false],
    ['EACCES', false],
    ['UNKNOWN', false],
    ['EIO', false],
  ])('is told as it is when the removal fails with %s (gone: %s)', (code, gone) => {
    const store = withCopy(() => locks.hold(COPY, ['remove'], Number.POSITIVE_INFINITY, code));

    if (gone) expect(() => store.assertNoExitSnapshot('words')).not.toThrow();
    else expect(() => store.assertNoExitSnapshot('words')).toThrow(/still on your disk/);
  });

  it('is there when a program has it open so that even a look at it is refused: the look says that it is not there, and the removal says that it is, and the removal is believed', () => {
    const store = withCopy(() => {
      locks.hold(COPY, ['remove']);
      locks.hide(COPY);
    });
    expect(existsSync(join(dir, COPY))).toBe(false);
    expect(readdirSync(dir)).toContain(COPY);

    expect(() => store.assertNoExitSnapshot('words')).toThrow(/still on your disk/);

    locks.release();
    expect(() => store.assertNoExitSnapshot('words')).not.toThrow();
    expect(readdirSync(dir)).not.toContain(COPY);
  });
});

/**
 * The model: the document is a list of words, it is changed, written by a write that is under way (`flush`) or at the end of the program (`flushSync`), the program is started again, and a program holds
 * the rename or the removal of the copy at any moment. What is on the disk is what the model says after every step: the document, and the copy that was left and is not yet gone.
 */
describe('the copy, whatever the order of the changes, the writes, the ends of the program and the locks', () => {
  async function run(random: Random): Promise<void> {
    locks.reset();
    const filePath = join(dir, `${random.int(0, 1_000_000)}-doc.json`);
    const copyPath = `${filePath}.exit.tmp`;
    const wholeDocument = (words: readonly string[]): string =>
      `${JSON.stringify({ words }, null, 2)}\n`;
    const open = () => {
      // No write is made but the ones that a step makes: the delay of the store is an hour.
      const store = new JsonStore<{ words: string[] }>({
        filePath,
        defaults: () => ({ words: [] }),
        debounceMs: 3_600_000,
        retryMs: 3_600_000,
        logger: createFakeLogger(),
      });
      opened.push(store);
      return store;
    };

    let disk = random.list(0, 2, (index) => `kept ${index}`);
    writeFileSync(filePath, JSON.stringify({ words: disk }));
    let memory = [...disk];
    /** What the copy that is left holds, or null when there is none. */
    let left: string | null = null;
    let renameHeld = false;
    let removalHeld = false;
    let store = open();
    let changes = 0;

    /** Takes the copy away, if it can be taken. */
    const tryToTakeAway = (): boolean => {
      if (left === null) return true;
      if (removalHeld) return false;
      left = null;
      return true;
    };
    const hold = (): void => {
      locks.release();
      if (renameHeld) locks.hold(`${filePath}.exit.tmp`, ['rename']);
      if (removalHeld) locks.hold(`${filePath}.exit.tmp`, ['remove']);
    };
    const endOfProgram = (): void => {
      store.flushSync();
      if (memory.join('\n') === disk.join('\n')) return;
      // The copy is written whole to its place (over what was left), and put in place by a rename.
      if (renameHeld) {
        left = wholeDocument(memory);
        tryToTakeAway();
      } else {
        disk = [...memory];
        left = null;
      }
    };

    const check = (): void => {
      expect(existsSync(copyPath), 'the copy is there as the model says').toBe(left !== null);
      if (left !== null) expect(readFileSync(copyPath, 'utf8')).toBe(left);
      expect((JSON.parse(readFileSync(filePath, 'utf8')) as { words: string[] }).words).toEqual(
        disk,
      );
    };

    for (let step = 0; step < 16; step += 1) {
      const op = random.pick([
        'change',
        'write',
        'end',
        'restart',
        'hold-rename',
        'hold-removal',
        'let-go',
        'clear',
      ]);
      switch (op) {
        case 'change': {
          changes += 1;
          memory = [...memory, `word ${changes}`];
          store.set({ words: [...memory] });
          break;
        }
        case 'write': {
          expect(await store.flush()).toBe(true);
          if (memory.join('\n') !== disk.join('\n')) {
            disk = [...memory];
            tryToTakeAway();
          }
          break;
        }
        case 'end': {
          endOfProgram();
          break;
        }
        case 'restart': {
          endOfProgram();
          store = open();
          memory = [...disk];
          tryToTakeAway();
          break;
        }
        case 'hold-rename': {
          renameHeld = true;
          hold();
          break;
        }
        case 'hold-removal': {
          removalHeld = true;
          hold();
          break;
        }
        case 'let-go': {
          renameHeld = false;
          removalHeld = false;
          hold();
          break;
        }
        case 'clear': {
          if (tryToTakeAway()) expect(() => store.assertNoExitSnapshot('words')).not.toThrow();
          else expect(() => store.assertNoExitSnapshot('words')).toThrow(/still on your disk/);
          break;
        }
      }
      check();
    }

    // The program lets go of everything and ends, and is started again: nothing of a copy is left, and the document is what it was last written as.
    renameHeld = false;
    removalHeld = false;
    hold();
    endOfProgram();
    store = open();
    tryToTakeAway();
    check();
    expect(left).toBeNull();
    expect(existsSync(copyPath)).toBe(false);
  }

  propertyAsync('is what the model says it is', run, { runs: 60 });
});
