/**
 * What clears or deletes, on a file that a program has open (c-cor aa44e55 F6, P1): the document that stands for a file that cannot be read holds nothing, and a clear that counted nothing in it took
 * "nothing to clear" for its answer and said so as a success, while every note was still on the disk and came back as soon as the program let go. A destructive operation needs a readable file before it
 * takes "empty" for something to do nothing about: it is an error then, for the notes, the history, the timers, the count of what was spent and the keys.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as NodeFs from 'node:fs';
import type * as NodeFsPromises from 'node:fs/promises';
import type { ProviderInfo } from '@shared/ai/providers';
import { emptyUsageFile, monthKeyOf, UsageFileSchema } from '@shared/ai/usage';
import type { Logger } from '@shared/logger';
import { StoreLockedError } from '@shared/storeLocked';
import { property, type Random } from '../../support/property';
import { locks } from './lockedFiles';

vi.mock('node:fs', async (original) => {
  const { faultyFs } = await import('./lockedFiles');
  return faultyFs(await original<typeof NodeFs>());
});
vi.mock('node:fs/promises', async (original) => {
  const { faultyFsPromises } = await import('./lockedFiles');
  return faultyFsPromises(await original<typeof NodeFsPromises>());
});

const { UsageMeter } = await import('@main/ai/usageMeter');
const { JsonStore } = await import('@main/services/jsonStore');
const { SecureKeys } = await import('@main/services/secureKeys');
const { createNotesService, openNotesStore } = await import('@main/services/notes');
const { HistoryServiceImpl, openHistoryStore } = await import('@main/services/history');
const { TimersServiceImpl, openTimersStore } = await import('@main/services/timers');

const NOW = new Date(2026, 11, 21, 12).getTime();

let dir: string;
/** The stores that a test opened: what they hold is written before the folder is taken away, so that no write comes later and makes the folder again. */
const opened: Array<{ flushSync(): void }> = [];

const quiet = (): Logger => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() });

// Only the clock is faked: the store reads the file again at most every quarter of a second, and a program that lets go of the file is let go of a moment after the last look at it.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  dir = mkdtempSync(join(tmpdir(), 'beekeeper-destructive-'));
  locks.reset();
  // A file that is held when the store starts is waited for, half a second in all: no test waits for it.
  vi.spyOn(Atomics, 'wait').mockReturnValue('timed-out');
});

afterEach(() => {
  locks.reset();
  for (const store of opened.splice(0)) store.flushSync();
  vi.useRealTimers();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

/** The program lets go of the files, and the next look at one is a moment later than the last. */
const unlock = (): void => {
  locks.release();
  vi.setSystemTime(Date.now() + 300);
};

const track = <T extends { flushSync(): void }>(store: T): T => {
  opened.push(store);
  return store;
};

/** A document of the program, as a user who kept something has it on the disk. */
function keep(name: string, document: unknown): string {
  const filePath = join(dir, name);
  writeFileSync(filePath, JSON.stringify(document));
  return filePath;
}

const NOTES = {
  version: 1,
  notes: [
    { id: 'b', text: 'call mum', createdAt: 2 },
    { id: 'a', text: 'buy milk', createdAt: 1 },
  ],
};
const HISTORY = {
  version: 1,
  entries: [
    { id: 'h2', at: 2, text: 'what time is it', source: 'text', commandId: null, summary: '' },
    { id: 'h1', at: 1, text: 'open notepad', source: 'text', commandId: null, summary: '' },
  ],
};
const TIMERS = {
  version: 1,
  records: [
    {
      id: 'kept-0',
      type: 'reminder',
      label: 'tea',
      durationMs: 600_000,
      startedAt: NOW,
      endsAt: NOW + 600_000,
      state: 'running',
    },
  ],
};

const timersOver = (filePath: string) =>
  new TimersServiceImpl({
    store: track(openTimersStore(filePath, quiet())),
    now: () => NOW,
    setTimer: () => 0,
    clearTimer: () => undefined,
    logger: quiet(),
  });

describe('a clear or a delete, on a file that cannot be read', () => {
  it('is an error for the notes, and deletes nothing: every note is there when the program lets go', () => {
    const filePath = keep('notes.json', NOTES);
    locks.hold('notes.json', ['read']);
    const notes = createNotesService({ store: track(openNotesStore(filePath, quiet())) });

    expect(() => notes.clear()).toThrow(StoreLockedError);
    expect(() => notes.deleteLast()).toThrow(StoreLockedError);
    unlock();

    expect(notes.list().notes.map((note) => note.text)).toEqual(['call mum', 'buy milk']);
    expect(notes.deleteLast()?.text).toBe('call mum');
    expect(notes.clear()).toBe(1);
  });

  it('is an error for the history, and deletes nothing', () => {
    const filePath = keep('history.json', HISTORY);
    locks.hold('history.json', ['read']);
    const history = new HistoryServiceImpl({ store: track(openHistoryStore(filePath, quiet())) });

    expect(() => history.clear()).toThrow(StoreLockedError);
    // Taking a request or a conversation out is no different: no request is there to remove while the file cannot be read, and "none removed" would be a lie.
    expect(() => history.remove(['h1'])).toThrow(StoreLockedError);
    unlock();

    expect(history.list().map((entry) => entry.text)).toEqual(['what time is it', 'open notepad']);
    expect(history.remove(['h1'])).toBe(1);
    expect(history.clear()).toBe(1);
  });

  it('is an error for the timers, whether one is cancelled or all of them, and cancels nothing', () => {
    const filePath = keep('timers.json', TIMERS);
    locks.hold('timers.json', ['read']);
    const timers = timersOver(filePath);

    expect(() => timers.cancel('kept-0')).toThrow(StoreLockedError);
    expect(() => timers.cancel('not-a-timer')).toThrow(StoreLockedError);
    expect(() => timers.cancelAll()).toThrow(StoreLockedError);
    unlock();

    expect(timers.list().map((timer) => timer.label)).toEqual(['tea']);
    expect(timers.cancel('kept-0')).toBe(true);
    expect(timers.cancelAll()).toBe(0);
  });

  it('is an error for the count of what was spent, and forgets nothing of it', () => {
    const cloud: ProviderInfo = {
      id: 'cloud',
      label: 'Cloud',
      kind: 'openai-compatible',
      model: 'cloud-model',
      local: false,
      tier: 'balanced',
      capabilities: [],
      price: { inputPerMillion: 2, outputPerMillion: 8 },
    };
    const filePath = keep('usage.json', {
      version: 1,
      months: {
        [monthKeyOf(NOW)]: {
          cloud: {
            requests: 3,
            inputTokens: 10,
            outputTokens: 10,
            costUsd: 2,
            unpricedRequests: 0,
          },
        },
      },
    });
    locks.hold('usage.json', ['read']);
    const meter = new UsageMeter({
      store: track(
        new JsonStore({
          filePath,
          defaults: emptyUsageFile,
          parse: (raw) => UsageFileSchema.parse(raw),
          logger: quiet(),
        }),
      ),
      now: () => NOW,
      limitUsd: () => null,
      logger: quiet(),
    });

    expect(() => meter.clear()).toThrow(StoreLockedError);
    unlock();

    expect(meter.summary().byProvider.map((provider) => provider.id)).toEqual([cloud.id]);
    expect(meter.summary().total.costUsd).toBe(2);
  });

  it('is an error for a key, and removes nothing', async () => {
    const cipher = {
      isEncryptionAvailable: () => true,
      encryptString: (plain: string) => Buffer.from(`enc:${plain}`),
      decryptString: (buffer: Buffer) => buffer.toString().slice(4),
    };
    const filePath = join(dir, 'secrets.json');
    await new SecureKeys({ filePath, cipher }).set('openai', 'the-key-that-was-kept');
    locks.hold('secrets.json', ['read']);
    const keys = new SecureKeys({ filePath, cipher });

    await expect(keys.delete('openai')).rejects.toThrow(StoreLockedError);
    unlock();

    expect(keys.get('openai')).toBe('the-key-that-was-kept');
  });
});

describe('a clear or a delete, on a file that can be read and holds nothing', () => {
  it('is nothing to do, and no error: for the notes, the history and the timers', () => {
    const notes = createNotesService({
      store: track(openNotesStore(join(dir, 'notes.json'), quiet())),
    });
    const history = new HistoryServiceImpl({
      store: track(openHistoryStore(join(dir, 'history.json'), quiet())),
    });
    const timers = timersOver(join(dir, 'timers.json'));

    expect(notes.clear()).toBe(0);
    expect(notes.deleteLast()).toBeNull();
    expect(history.clear()).toBe(0);
    expect(timers.cancelAll()).toBe(0);
    expect(timers.cancel('not-a-timer')).toBe(false);
  });

  it('is nothing to do once the file that could not be read can be, and it held nothing', () => {
    const filePath = keep('notes.json', { version: 1, notes: [] });
    locks.hold('notes.json', ['read']);
    const notes = createNotesService({ store: track(openNotesStore(filePath, quiet())) });
    expect(() => notes.clear()).toThrow(StoreLockedError);
    unlock();

    expect(notes.clear()).toBe(0);
    expect(notes.deleteLast()).toBeNull();
  });
});

/**
 * A store of one kind and what it is to do, for the model below: what is kept is a set of labels, a lock is held or let go of at any moment, the program is started again at any moment, and what the
 * store says to every call is what the model says: an error while the file cannot be read, and the document of the file when it can.
 */
interface Handle {
  add(label: string): void;
  /** Removes one that is kept (the last one that was added, for the notes) and says which, or null when none is kept. */
  removeOne(): string | null;
  clearAll(): number;
  labels(): string[];
  flushSync(): void;
}

interface Kind {
  file: string;
  /** What a call that adds does while the file cannot be read: the notes and the timers refuse it, and the history drops it. */
  addWhileLocked: 'throws' | 'drops';
  hasRemoveOne: boolean;
  open(filePath: string): Handle;
  write(filePath: string, labels: readonly string[]): void;
}

const KINDS: Record<string, Kind> = {
  notes: {
    file: 'notes.json',
    addWhileLocked: 'throws',
    hasRemoveOne: true,
    open(filePath) {
      const store = track(openNotesStore(filePath, quiet()));
      const notes = createNotesService({ store, now: () => NOW });
      return {
        add: (label) => void notes.add(label),
        removeOne: () => notes.deleteLast()?.text ?? null,
        clearAll: () => notes.clear(),
        labels: () => notes.list().notes.map((note) => note.text),
        flushSync: () => store.flushSync(),
      };
    },
    write(filePath, labels) {
      writeFileSync(
        filePath,
        JSON.stringify({
          version: 1,
          notes: labels.map((text, index) => ({ id: `w${index}`, text, createdAt: NOW })),
        }),
      );
    },
  },
  history: {
    file: 'history.json',
    addWhileLocked: 'drops',
    hasRemoveOne: false,
    open(filePath) {
      const store = track(openHistoryStore(filePath, quiet()));
      const history = new HistoryServiceImpl({ store, now: () => NOW });
      return {
        add: (label) =>
          void history.add({ at: NOW, text: label, source: 'text', commandId: null, summary: '' }),
        removeOne: () => null,
        clearAll: () => history.clear(),
        labels: () => history.list().map((entry) => entry.text),
        flushSync: () => store.flushSync(),
      };
    },
    write(filePath, labels) {
      writeFileSync(
        filePath,
        JSON.stringify({
          version: 1,
          entries: labels.map((text, index) => ({
            id: `w${index}`,
            at: NOW,
            text,
            source: 'text',
            commandId: null,
            summary: '',
          })),
        }),
      );
    },
  },
  timers: {
    file: 'timers.json',
    addWhileLocked: 'throws',
    hasRemoveOne: true,
    open(filePath) {
      const store = track(openTimersStore(filePath, quiet()));
      const timers = new TimersServiceImpl({
        store,
        now: () => NOW,
        setTimer: () => 0,
        clearTimer: () => undefined,
        logger: quiet(),
      });
      return {
        add: (label) => void timers.startTimer({ durationMs: 3_600_000, label }),
        removeOne: () => {
          const first = timers.list()[0];
          return timers.cancel(first?.id ?? 'not-a-timer') ? (first?.label ?? null) : null;
        },
        clearAll: () => timers.cancelAll(),
        labels: () => timers.list().map((timer) => timer.label),
        flushSync: () => store.flushSync(),
      };
    },
    write(filePath, labels) {
      writeFileSync(
        filePath,
        JSON.stringify({
          version: 1,
          records: labels.map((label, index) => ({
            id: `w${index}`,
            type: 'timer',
            label,
            durationMs: 3_600_000,
            startedAt: NOW,
            endsAt: NOW + 3_600_000 + index,
            state: 'running',
          })),
        }),
      );
    },
  },
};

function runModel(random: Random, kind: Kind): void {
  locks.reset();
  vi.setSystemTime(NOW);
  const filePath = join(dir, `${random.int(0, 1_000_000)}-${kind.file}`);
  const kept = random.list(0, 3, (index) => `kept ${index}`);
  kind.write(filePath, kept);
  let disk = [...kept];
  let held = random.chance(0.5);
  // Whatever the failure is that the program that has the file open causes, a file that is there and cannot be read is a file that cannot be read now.
  const code = random.pick(['EBUSY', 'EPERM', 'EACCES', 'UNKNOWN', 'EIO']);
  if (held) locks.hold(filePath, ['read'], Number.POSITIVE_INFINITY, code);
  let handle = kind.open(filePath);
  /** What the store of the model holds: undefined while the file cannot be read (and, if it was let go of, has not been looked at since). */
  let memory: string[] | undefined = held ? undefined : [...disk];
  let added = 0;

  const restart = (): void => {
    handle = kind.open(filePath);
    memory = held ? undefined : [...disk];
  };
  /** A call finds the file readable when it was let go of (the clock is moved by `unlock`), and takes the document that it holds. */
  const look = (): string[] | undefined => {
    if (memory === undefined && !held) memory = [...disk];
    return memory;
  };
  const sorted = (labels: readonly string[]): string[] => [...labels].sort();

  for (let step = 0; step < 30; step += 1) {
    const op = random.pick([
      'add',
      'remove',
      'clear',
      'list',
      'flush',
      'hold',
      'unlock',
      'restart',
    ]);
    switch (op) {
      case 'add': {
        added += 1;
        const label = `added ${added}`;
        const document = look();
        if (document !== undefined) {
          expect(() => handle.add(label)).not.toThrow();
          document.unshift(label);
        } else if (kind.addWhileLocked === 'throws') {
          expect(() => handle.add(label)).toThrow(StoreLockedError);
        } else {
          expect(() => handle.add(label)).not.toThrow();
        }
        break;
      }
      case 'remove': {
        if (!kind.hasRemoveOne) break;
        const document = look();
        if (document === undefined) {
          expect(() => handle.removeOne()).toThrow(StoreLockedError);
        } else {
          const removed = handle.removeOne();
          if (document.length === 0) {
            expect(removed).toBeNull();
          } else {
            expect(removed).not.toBeNull();
            expect(document).toContain(removed);
            document.splice(document.indexOf(removed ?? ''), 1);
          }
        }
        break;
      }
      case 'clear': {
        const document = look();
        if (document === undefined) {
          expect(() => handle.clearAll()).toThrow(StoreLockedError);
        } else {
          expect(handle.clearAll()).toBe(document.length);
          document.length = 0;
        }
        break;
      }
      case 'list': {
        const document = look();
        expect(sorted(handle.labels())).toEqual(sorted(document ?? []));
        break;
      }
      case 'flush': {
        handle.flushSync();
        if (memory !== undefined) disk = [...memory];
        break;
      }
      case 'hold': {
        held = true;
        locks.hold(filePath, ['read'], Number.POSITIVE_INFINITY, code);
        break;
      }
      case 'unlock': {
        held = false;
        unlock();
        break;
      }
      case 'restart': {
        // The program ends (what it holds is written, when its file could be read) and is started again.
        handle.flushSync();
        if (memory !== undefined) disk = [...memory];
        restart();
        break;
      }
    }
  }

  // The program ends, the lock is let go of, and it is started again: what is kept is what the model has written, and nothing was lost to a clear that was said to be nothing.
  handle.flushSync();
  if (memory !== undefined) disk = [...memory];
  held = false;
  unlock();
  restart();
  expect(sorted(handle.labels())).toEqual(sorted(disk));
}

describe('what is kept, whatever is cleared, deleted or added on a file that is held and let go of, and whenever the program starts again', () => {
  for (const name of Object.keys(KINDS)) {
    property(
      `is what the model says it is, for the ${name}`,
      (random) => {
        const kind = KINDS[name];
        if (kind === undefined) throw new Error('no such kind');
        runModel(random, kind);
      },
      { runs: 40 },
    );
  }
});
