import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { JsonStore } from '@main/services/jsonStore';
import { createFakeLogger, loggedText } from '../commands/helpers';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'beekeeper-store-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('JsonStore', () => {
  it('starts with defaults when the file is missing', () => {
    const store = new JsonStore({
      filePath: join(dir, 'a.json'),
      defaults: () => ({ items: [] as string[] }),
    });
    expect(store.get()).toEqual({ items: [] });
  });

  it('persists changes atomically and reloads them', async () => {
    const filePath = join(dir, 'nested', 'a.json');
    const store = new JsonStore({ filePath, defaults: () => ({ items: [] as string[] }) });
    store.update((draft) => {
      draft.items.push('one');
    });
    await store.flush();
    expect(JSON.parse(readFileSync(filePath, 'utf8'))).toEqual({ items: ['one'] });
    expect(readdirSync(join(dir, 'nested'))).toEqual(['a.json']);

    const reloaded = new JsonStore({ filePath, defaults: () => ({ items: [] as string[] }) });
    expect(reloaded.get().items).toEqual(['one']);
  });

  it('supports replacing the value and debounced writes', async () => {
    const filePath = join(dir, 'b.json');
    const store = new JsonStore<number[]>({ filePath, defaults: () => [], debounceMs: 10 });
    store.set([1, 2]);
    store.update((current) => [...current, 3]);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(JSON.parse(readFileSync(filePath, 'utf8'))).toEqual([1, 2, 3]);
  });

  it('quarantines corrupt files and falls back to defaults', () => {
    const filePath = join(dir, 'c.json');
    writeFileSync(filePath, '{ not json', 'utf8');
    const store = new JsonStore({ filePath, defaults: () => ({ ok: true }) });
    expect(store.get()).toEqual({ ok: true });
    expect(readdirSync(dir).some((name) => name.startsWith('c.json.corrupt-'))).toBe(true);
  });

  it('rejects values that fail the custom parser', () => {
    const filePath = join(dir, 'd.json');
    writeFileSync(filePath, JSON.stringify({ version: 'wrong' }), 'utf8');
    const store = new JsonStore({
      filePath,
      defaults: () => ({ version: 1 }),
      parse: (raw) => {
        if (
          typeof raw === 'object' &&
          raw !== null &&
          (raw as { version?: unknown }).version === 1
        ) {
          return raw as { version: number };
        }
        throw new Error('bad version');
      },
    });
    expect(store.get()).toEqual({ version: 1 });
  });

  it('flushes synchronously for process exit, and only what is pending: what it wrote is not written again', async () => {
    const filePath = join(dir, 'e.json');
    const store = new JsonStore<string[]>({ filePath, defaults: () => [] });
    store.set(['bye']);
    store.flushSync();
    expect(JSON.parse(readFileSync(filePath, 'utf8'))).toEqual(['bye']);
    // Nothing is pending now: a file that is taken away stays away, whether it is the end of the process again or a flush.
    rmSync(filePath);
    store.flushSync();
    expect(existsSync(filePath)).toBe(false);
    expect(await store.flush()).toBe(true);
    expect(existsSync(filePath)).toBe(false);
  });
});

describe('JsonStore: a write that did not happen is told, and is not forgotten', () => {
  /** A store whose folder is blocked by a file, which `unblock` removes. A retry that is not asked for does not come while the test runs. */
  function blocked(options: { retryMs?: number } = {}) {
    writeFileSync(join(dir, 'blocker'), 'x', 'utf8');
    const filePath = join(dir, 'blocker', 'a.json');
    const store = new JsonStore<string[]>({
      filePath,
      defaults: () => [],
      retryMs: 3_600_000,
      ...options,
    });
    const unblock = (): void => rmSync(join(dir, 'blocker'), { force: true });
    return { store, filePath, unblock };
  }

  it('says that it is on disk when it is, and that it is not when the write failed', async () => {
    const { store, filePath, unblock } = blocked();
    store.set(['one']);
    expect(await store.flush()).toBe(false);
    unblock();
    store.set(['two']);
    expect(await store.flush()).toBe(true);
    expect(JSON.parse(readFileSync(filePath, 'utf8'))).toEqual(['two']);
  });

  it('writes a change that could not be written the next time, though nothing was changed since', async () => {
    const { store, filePath, unblock } = blocked();
    store.set(['one']);
    expect(await store.flush()).toBe(false);
    unblock();
    expect(await store.flush()).toBe(true);
    expect(JSON.parse(readFileSync(filePath, 'utf8'))).toEqual(['one']);
  });

  it('writes it at the end of the process too: the change is still waiting after the write failed', async () => {
    const { store, filePath, unblock } = blocked();
    store.set(['one']);
    expect(await store.flush()).toBe(false);
    unblock();
    store.flushSync();
    expect(JSON.parse(readFileSync(filePath, 'utf8'))).toEqual(['one']);
  });

  it('does not forget a change when the temporary file could not be written (it was forgotten when the failure came before the rename)', async () => {
    const filePath = join(dir, 'c.json');
    // A folder stands where the temporary file should be.
    mkdirSync(`${filePath}.tmp`);
    const store = new JsonStore<string[]>({ filePath, defaults: () => [], retryMs: 3_600_000 });
    store.set(['one']);
    expect(await store.flush()).toBe(false);
    rmSync(`${filePath}.tmp`, { recursive: true });
    expect(await store.flush()).toBe(true);
    expect(JSON.parse(readFileSync(filePath, 'utf8'))).toEqual(['one']);
  });

  it('does not forget a change when the rename failed for good', async () => {
    const filePath = join(dir, 'd.json');
    const store = new JsonStore<string[]>({ filePath, defaults: () => [], retryMs: 3_600_000 });
    // A folder stands where the file should be (made after the store was, which moves such a folder aside when it starts).
    mkdirSync(filePath);
    store.set(['one']);
    expect(await store.flush()).toBe(false);
    rmSync(filePath, { recursive: true });
    expect(await store.flush()).toBe(true);
    expect(JSON.parse(readFileSync(filePath, 'utf8'))).toEqual(['one']);
  });

  it('tries again by itself after a while, with nothing changed, until it is written', async () => {
    const { store, filePath, unblock } = blocked({ retryMs: 30 });
    store.set(['one']);
    expect(await store.flush()).toBe(false);
    unblock();
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(JSON.parse(readFileSync(filePath, 'utf8'))).toEqual(['one']);
  });

  it('answers for what was changed before it was asked, and not for what is changed while it writes', async () => {
    const filePath = join(dir, 'e.json');
    const store = new JsonStore<string[]>({ filePath, defaults: () => [] });
    store.set(['one']);
    const written = store.flush();
    // Another change comes in while the first is being written: it waits for its own write.
    store.set(['two']);
    expect(await written).toBe(true);
    expect(await store.flush()).toBe(true);
    expect(JSON.parse(readFileSync(filePath, 'utf8'))).toEqual(['two']);
  });

  it('does not take a change that came in while a write was under way for written by it: it is written by the next one', async () => {
    const filePath = join(dir, 'g.json');
    const store = new JsonStore<string[]>({ filePath, defaults: () => [] });
    store.set(['one']);
    const written = store.flush();
    // The write is under way (the words of the first change are going to the disk): the second change comes in now.
    await new Promise((resolve) => setImmediate(resolve));
    store.set(['two']);
    expect(await written).toBe(true);
    expect(await store.flush()).toBe(true);
    expect(JSON.parse(readFileSync(filePath, 'utf8'))).toEqual(['two']);
  });

  it('says that it is on disk when there was nothing to write', async () => {
    const store = new JsonStore<string[]>({ filePath: join(dir, 'f.json'), defaults: () => [] });
    expect(await store.flush()).toBe(true);
  });

  it('says that it is not on disk for a change that was made after the last write failed, until the next write is made', async () => {
    const { store, unblock } = blocked();
    store.set(['one']);
    expect(await store.flush()).toBe(false);
    store.set(['two']);
    expect(await store.flush()).toBe(false);
    unblock();
    expect(await store.flush()).toBe(true);
  });
});

describe('what the store writes to the log', () => {
  // The words of a failure may be a path with the name of the person, or a piece of what the file held (a note that was
  // typed): the log stays on the disk, so only which file (Beekeeper's own, by its name) and what kind of failure it was.
  const KIND = /\((?:ENOTDIR|EEXIST|ENOENT|EPERM|EACCES)\)/;
  const said = (written: string): void => {
    expect(written).not.toContain('Priya');
    expect(written).not.toContain('divorce');
    expect(written).not.toContain('quietly');
  };

  it('writes the name of a file that could not be read and that it started again, but no piece of what it held', () => {
    const logger = createFakeLogger();
    const filePath = join(dir, 'Priya-divorce', 'notes.json');
    mkdirSync(join(dir, 'Priya-divorce'));
    writeFileSync(filePath, 'quietly-private-tango is not json', 'utf8');
    const store = new JsonStore({ filePath, defaults: () => ({ ok: true }), logger });
    expect(store.get()).toEqual({ ok: true });
    const written = loggedText(logger);
    expect(written).toContain('JsonStore: unreadable file, starting fresh');
    expect(written).toContain('notes.json');
    expect(written).toContain('SyntaxError');
    said(written);
  });

  it('writes the name of a file that could not be written and what kind of failure it was, but not the folder or the words of the failure', async () => {
    const logger = createFakeLogger();
    // A file stands where the folder of the store should be.
    writeFileSync(join(dir, 'Priya-divorce'), 'x', 'utf8');
    const filePath = join(dir, 'Priya-divorce', 'history.json');
    const store = new JsonStore<string[]>({ filePath, defaults: () => [], logger });
    store.set(['one']);
    await store.flush();
    store.set(['two']);
    store.flushSync();
    const written = loggedText(logger);
    expect(written).toContain('JsonStore write failed');
    expect(written).toContain('JsonStore sync write failed');
    expect(written).toContain('history.json');
    expect(written).toMatch(KIND);
    said(written);
  });
});
