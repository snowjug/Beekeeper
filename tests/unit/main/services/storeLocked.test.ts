/**
 * What each of the documents of the program does while its file is there and cannot be read (a program has it open), and when it can be read again (c-adv 095539 F1, P0): the lock lasted a moment
 * at the start, and the settings were the defaults for the whole session (the restrictions that the user had kept were off), a note was said to be saved and was not, and what was spent was
 * forgotten. Until the file can be read what stands for the document fails closed, and a change is refused with an error; as soon as it can be read the document is the file's.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as NodeFs from 'node:fs';
import type { SecretCipher } from '@main/services/secureKeys';
import { FIRST_LOOK_MS } from '@main/services/backoff';
import type { ProviderInfo } from '@shared/ai/providers';
import { emptyUsageFile, monthKeyOf, UsageFileSchema, type UsageFile } from '@shared/ai/usage';
import type { Logger } from '@shared/logger';
import { DEFAULT_SETTINGS, type Settings } from '@shared/settings';
import { StoreLockedError } from '@shared/storeLocked';

const fault = vi.hoisted(() => ({
  /** A read of a file whose path ends with this fails, as for a file that a program has open. */
  locked: '',
  /** A look at a file whose path ends with this fails as well (`existsSync` says that it is not there, and a read fails): a file that a program has open so that even `stat` is refused. */
  unseen: '',
  /** What the failing reads are told with. */
  code: 'EBUSY',
}));

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof NodeFs>();
  const refused = (path: unknown, name: string): boolean =>
    name !== '' && typeof path === 'string' && path.endsWith(name);
  return {
    ...fs,
    existsSync: (...args: Parameters<typeof fs.existsSync>) =>
      refused(args[0], fault.unseen) ? false : fs.existsSync(...args),
    readFileSync: (...args: Parameters<typeof fs.readFileSync>) => {
      const [path] = args;
      if (refused(path, fault.locked) || refused(path, fault.unseen)) {
        throw Object.assign(new Error('the file is in use by another program'), {
          code: fault.code,
        });
      }
      return fs.readFileSync(...args);
    },
  };
});

const { UsageMeter } = await import('@main/ai/usageMeter');
const { AiError } = await import('@main/ai/errors');
const { JsonStore } = await import('@main/services/jsonStore');
const { SettingsStore } = await import('@main/services/settingsStore');
const { SecureKeys } = await import('@main/services/secureKeys');
const { createNotesService, openNotesStore } = await import('@main/services/notes');
const { HistoryServiceImpl, openHistoryStore } = await import('@main/services/history');
const { TimersServiceImpl, openTimersStore } = await import('@main/services/timers');
/** The file system as it is, for looking at what is on the disk while a fault is in place. */
const real = await vi.importActual<typeof NodeFs>('node:fs');

let dir: string;

// Only the clock is faked: the store reads the file again at most every quarter of a second, and a program that lets go of the file is let go of a moment after it was looked at.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 11, 18, 12));
  dir = mkdtempSync(join(tmpdir(), 'beekeeper-locked-'));
  fault.locked = '';
  fault.unseen = '';
  fault.code = 'EBUSY';
});

afterEach(() => {
  vi.useRealTimers();
  fault.locked = '';
  fault.unseen = '';
  fault.code = 'EBUSY';
  rmSync(dir, { recursive: true, force: true });
});

const quiet = (): Logger => ({
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
});

/** The file that a program has open, from now on and until `unlock`. */
const lock = (name: string): void => {
  fault.locked = name;
};
/** The program lets go of the file, and the next look at it is a moment later than the last. */
const unlock = (): void => {
  fault.locked = '';
  fault.unseen = '';
  vi.setSystemTime(Date.now() + 300);
};

describe('the settings, while their file cannot be read', () => {
  /** Settings that the user kept: a dark theme and the memory on, with the restrictions on. */
  function kept(): string {
    const filePath = join(dir, 'settings.json');
    const first = new SettingsStore({ filePath, debounceMs: 1 });
    first.update({
      general: { theme: 'dark' },
      memory: { enabled: true },
      guardian: { readOnly: true },
    });
    first.flushSync();
    return filePath;
  }

  it('are the safe ones: what restricts is on, whatever the user had kept, and what is off by default is off', () => {
    const filePath = kept();
    lock('settings.json');

    const settings = new SettingsStore({ filePath }).get();

    expect(settings.guardian.readOnly).toBe(true);
    expect(settings.privacy.saveHistory).toBe(false);
    expect(settings.ai.localOnly).toBe(true);
    expect(settings.memory.enabled).toBe(false);
    expect(settings.general.theme).toBe(DEFAULT_SETTINGS.general.theme);
  });

  it('are the safe ones even when the user had kept the restrictions off: nothing is known of them', () => {
    const filePath = join(dir, 'settings.json');
    const first = new SettingsStore({ filePath, debounceMs: 1 });
    first.update({
      general: { theme: 'dark' },
      privacy: { saveHistory: true },
      ai: { localOnly: false },
    });
    first.flushSync();
    lock('settings.json');

    const settings = new SettingsStore({ filePath }).get();

    expect(settings.guardian.readOnly).toBe(true);
    expect(settings.privacy.saveHistory).toBe(false);
    expect(settings.ai.localOnly).toBe(true);
  });

  it('refuse a change, with an error, and keep none of it', () => {
    const filePath = kept();
    lock('settings.json');
    const settings = new SettingsStore({ filePath });
    const told: Settings[] = [];
    settings.onChange((next) => told.push(next));

    expect(() => settings.update({ general: { theme: 'light' } })).toThrow(StoreLockedError);
    expect(() => settings.setHotkey('assistant', 'Ctrl+Alt+Space')).toThrow(StoreLockedError);

    expect(told).toEqual([]);
    expect(settings.get().general.theme).toBe(DEFAULT_SETTINGS.general.theme);
  });

  it('are the ones that the file holds, with what restricts as the user kept it, as soon as the file can be read, and the listeners are told with what stood for them', () => {
    const filePath = kept();
    lock('settings.json');
    const settings = new SettingsStore({ filePath });
    const told: Array<{ next: Settings; previous: Settings }> = [];
    settings.onChange((next, previous) => told.push({ next, previous }));
    expect(settings.get().memory.enabled).toBe(false);

    unlock();

    expect(settings.get().general.theme).toBe('dark');
    expect(settings.get().memory.enabled).toBe(true);
    expect(settings.get().guardian.readOnly).toBe(true);
    expect(told).toHaveLength(1);
    expect(told[0]?.next.general.theme).toBe('dark');
    expect(told[0]?.previous.memory.enabled).toBe(false);
  });

  it('take a change once the file can be read, on what the file holds and not on what stood for it, and write it', async () => {
    const filePath = kept();
    lock('settings.json');
    const settings = new SettingsStore({ filePath, debounceMs: 1 });
    unlock();

    settings.update({ general: { units: 'imperial' } });
    expect(await settings.flush()).toBe(true);

    const reread = new SettingsStore({ filePath }).get();
    expect(reread.general.units).toBe('imperial');
    expect(reread.general.theme).toBe('dark');
    expect(reread.memory.enabled).toBe(true);
  });
});

describe('the count of what was spent, while its file cannot be read', () => {
  const CLOUD: ProviderInfo = {
    id: 'cloud',
    label: 'Cloud',
    kind: 'openai-compatible',
    model: 'cloud-model',
    local: false,
    tier: 'balanced',
    capabilities: [],
    price: { inputPerMillion: 2, outputPerMillion: 8 },
  };
  const LOCAL: ProviderInfo = { ...CLOUD, id: 'local', label: 'Local', local: true, price: null };
  const NOW = new Date(2026, 11, 18, 12).getTime();

  /** A count of two dollars this month, against a limit of one. */
  function spent(): string {
    const filePath = join(dir, 'usage.json');
    const file: UsageFile = {
      version: 1,
      months: {
        [monthKeyOf(NOW)]: {
          cloud: {
            requests: 3,
            inputTokens: 1000,
            outputTokens: 1000,
            costUsd: 2,
            unpricedRequests: 0,
          },
        },
      },
    };
    writeFileSync(filePath, JSON.stringify(file));
    return filePath;
  }
  const open = (filePath: string) =>
    new JsonStore<UsageFile>({
      filePath,
      defaults: emptyUsageFile,
      parse: (raw) => UsageFileSchema.parse(raw),
      logger: quiet(),
    });
  const meterOver = (store: ReturnType<typeof open>, limit: number | null = 1) =>
    new UsageMeter({ store, now: () => NOW, limitUsd: () => limit, logger: quiet() });

  it('lets no model in the cloud in, and says why, and lets one on this PC in', () => {
    const filePath = spent();
    lock('usage.json');
    const meter = meterOver(open(filePath));

    expect(() => meter.assertAllowed(CLOUD)).toThrow(AiError);
    expect(() => meter.assertAllowed(CLOUD)).toThrow(/cannot be read right now/);
    expect(() => meter.assertAllowed(LOCAL)).not.toThrow();
  });

  it('lets a model in the cloud in when there is no limit, as it always did', () => {
    const filePath = spent();
    lock('usage.json');

    expect(() => meterOver(open(filePath), null).assertAllowed(CLOUD)).not.toThrow();
  });

  it('holds the limit once the file can be read: two dollars were spent, and the limit is one', () => {
    const filePath = spent();
    lock('usage.json');
    const meter = meterOver(open(filePath));
    expect(() => meter.assertAllowed(CLOUD)).toThrow(/cannot be read right now/);

    unlock();

    expect(() => meter.assertAllowed(CLOUD)).toThrow(AiError);
    expect(() => meter.assertAllowed(CLOUD)).not.toThrow(/cannot be read right now/);
    expect(meter.summary().total.costUsd).toBe(2);
  });

  // c-win 144533 F1 [P0]: a file that a program has open exclusively is not looked at either, and was taken for one that is not there: what was spent was counted as nothing, and a model in the cloud was let in.
  it('lets no model in the cloud in when even a look at the file fails, and holds the limit once it can be made: two dollars were spent, and the limit is one', () => {
    const filePath = spent();
    fault.unseen = 'usage.json';
    const meter = meterOver(open(filePath));
    expect(() => meter.assertAllowed(CLOUD)).toThrow(/cannot be read right now/);
    expect(() => meter.assertAllowed(LOCAL)).not.toThrow();

    unlock();

    expect(() => meter.assertAllowed(CLOUD)).toThrow(AiError);
    expect(() => meter.assertAllowed(CLOUD)).not.toThrow(/cannot be read right now/);
    expect(meter.summary().total.costUsd).toBe(2);
  });

  it('keeps the count of a request that it cannot write, and does not make the request fail, and is not made to fail by the clean-up of the start: the file has it, once, with what it held, when it can be read (c-sec 5551e57 F3)', () => {
    const filePath = spent();
    lock('usage.json');
    const meter = meterOver(open(filePath));

    expect(() => meter.record(LOCAL, { inputTokens: 10, outputTokens: 10 })).not.toThrow();
    expect(meter.prune()).toBe(0);

    unlock();
    // The three requests that the file holds, and the one that could not be written.
    expect(meter.summary().total.requests).toBe(4);
  });

  it('does not make a request fail for a store that refuses its count with the lock, and does not hide a fault of a store that is no lock', () => {
    const old = new Date(2024, 0, 1).getTime();
    const file: UsageFile = {
      version: 1,
      months: {
        [monthKeyOf(old)]: {
          cloud: { requests: 1, inputTokens: 1, outputTokens: 1, costUsd: 1, unpricedRequests: 0 },
        },
      },
    };
    const meterOfStore = (update: () => never) =>
      new UsageMeter({
        store: { get: () => file, update },
        now: () => NOW,
        limitUsd: () => 1,
        logger: quiet(),
      });
    const locked = meterOfStore(() => {
      throw new StoreLockedError();
    });
    const full = meterOfStore(() => {
      throw new Error('the disk is full');
    });

    expect(locked.prune()).toBe(0);
    expect(() => locked.record(LOCAL, { inputTokens: 1, outputTokens: 1 })).not.toThrow();
    expect(() => full.prune()).toThrow('the disk is full');
    expect(() => full.record(LOCAL, { inputTokens: 1, outputTokens: 1 })).toThrow(
      'the disk is full',
    );
  });
});

describe('the notes, the history and the timers, while their files cannot be read', () => {
  it('refuse a note with an error and do not say that it was saved, and keep the notes that were saved: a note that is added after the file can be read is added to them', async () => {
    const filePath = join(dir, 'notes.json');
    const store = openNotesStore(filePath, quiet());
    createNotesService({ store, newId: () => 'one' }).add('buy milk');
    expect(await store.flush()).toBe(true);
    lock('notes.json');
    const notes = createNotesService({
      store: openNotesStore(filePath, quiet()),
      newId: () => 'two',
    });

    expect(() => notes.add('call mum')).toThrow(StoreLockedError);
    expect(notes.list().notes).toEqual([]);
    unlock();
    notes.add('call mum');

    expect(notes.list().notes.map((note) => note.text)).toEqual(['call mum', 'buy milk']);
  });

  it('do not make a request fail for the history that cannot be kept, and keep the history that was kept', async () => {
    const filePath = join(dir, 'history.json');
    const store = openHistoryStore(filePath, quiet());
    new HistoryServiceImpl({ store, newId: () => 'one' }).add({
      at: 1,
      text: 'open notepad',
      source: 'text',
      commandId: 'open-app',
      summary: 'Opening Notepad',
    });
    expect(await store.flush()).toBe(true);
    lock('history.json');
    const history = new HistoryServiceImpl({
      store: openHistoryStore(filePath, quiet()),
      newId: () => 'two',
    });

    expect(() =>
      history.add({
        at: 2,
        text: 'what time is it',
        source: 'text',
        commandId: 'time',
        summary: '10:00',
      }),
    ).not.toThrow();
    expect(history.list()).toEqual([]);
    unlock();

    expect(history.list().map((entry) => entry.text)).toEqual(['open notepad']);
  });

  it('do not hide a fault of the history that is no lock', () => {
    const store = openHistoryStore(join(dir, 'history.json'), quiet());
    vi.spyOn(store, 'update').mockImplementation(() => {
      throw new Error('the disk is full');
    });
    const history = new HistoryServiceImpl({ store, newId: () => 'one' });

    expect(() =>
      history.add({ at: 1, text: 'open notepad', source: 'text', commandId: 'x', summary: 'x' }),
    ).toThrow('the disk is full');
  });

  it('refuse a timer with an error, and arm the timers that the file holds once it can be read', async () => {
    const filePath = join(dir, 'timers.json');
    const now = 1_000_000;
    const store = openTimersStore(filePath, quiet());
    const saved = new TimersServiceImpl({
      store,
      now: () => now,
      newId: () => 'one',
      setTimer: () => 0,
      clearTimer: () => undefined,
    });
    saved.startTimer({ durationMs: 60_000, label: 'tea' });
    expect(await store.flush()).toBe(true);
    lock('timers.json');
    const armed: number[] = [];
    const timers = new TimersServiceImpl({
      store: openTimersStore(filePath, quiet()),
      now: () => now,
      newId: () => 'two',
      setTimer: (_fn, delay) => {
        armed.push(delay);
        return armed.length;
      },
      clearTimer: () => undefined,
    });
    timers.start();

    expect(() => timers.startTimer({ durationMs: 1000 })).toThrow(StoreLockedError);
    expect(timers.list()).toEqual([]);
    // Nothing that the file holds is armed, and the one timer that the service has is the one that waits to look at the file again.
    expect(armed).toEqual([FIRST_LOOK_MS]);
    unlock();

    expect(timers.list().map((timer) => timer.label)).toEqual(['tea']);
    expect(armed).toEqual([FIRST_LOOK_MS, 60_000]);
  });
});

describe('the keys, while their file cannot be read', () => {
  const cipher: SecretCipher = {
    isEncryptionAvailable: () => true,
    encryptString: (plain) => Buffer.from(`enc:${plain}`),
    decryptString: (buffer) => buffer.toString().slice(4),
  };

  it('are none, and a key is refused with an error and not set over the file; they are the keys of the file once it can be read', async () => {
    const filePath = join(dir, 'secrets.json');
    await new SecureKeys({ filePath, cipher }).set('openai', 'the-key-that-was-kept');
    lock('secrets.json');
    const keys = new SecureKeys({ filePath, cipher });

    expect(keys.get('openai')).toBeNull();
    await expect(keys.set('openai', 'another-key')).rejects.toThrow(StoreLockedError);
    unlock();

    expect(keys.get('openai')).toBe('the-key-that-was-kept');
  });
});

// c-win 144533 F1 [P0]: a document was read only when `existsSync` said that its file was there, and for a file that a program has open exclusively even the look at it is refused (the `stat` fails with
// `EBUSY`, which `existsSync` says is "not there"): the document was empty and not locked, the next write replaced the file that was never read, and the notes, the history, the keys, the spending and
// the settings were lost. F3 [P1]: a read that failed with a code that was not on the list of locks (`UNKNOWN`, which Node says for a status of a filter that it has no name for, `EIO`) put the file aside or removed
// it. The only thing that says that a file is not there is `ENOENT`: every other failure says that it is there and cannot be read now, and it is left as it is.
describe('a file that is there and cannot even be looked at, or whose read fails with a code that nothing names (c-win 144533 F1, F3)', () => {
  const make = (filePath: string) =>
    new JsonStore<{ items: string[] }>({
      filePath,
      defaults: () => ({ items: [] }),
      locked: () => ({ items: [] }),
      debounceMs: 1,
      logger: quiet(),
    });

  /** A document of a few things that the user kept, as the store wrote it. */
  function kept(): { filePath: string; bytes: string } {
    const filePath = join(dir, 'doc.json');
    const bytes = `${JSON.stringify({ items: ['kept'] }, null, 2)}\n`;
    writeFileSync(filePath, bytes);
    return { filePath, bytes };
  }

  it.each(['EBUSY', 'UNKNOWN', 'EIO'])(
    'is a file that cannot be read, and is left as it is, when even a look at it fails with %s: the document is the safe one, a change is refused, and nothing is written over the file',
    async (code) => {
      const { filePath, bytes } = kept();
      fault.unseen = 'doc.json';
      fault.code = code;
      const store = make(filePath);

      expect(store.isReady()).toBe(false);
      expect(store.get()).toEqual({ items: [] });
      expect(() =>
        store.update((doc) => {
          doc.items.push('new');
        }),
      ).toThrow(StoreLockedError);
      expect(() => store.set({ items: ['new'] })).toThrow(StoreLockedError);
      expect(await store.flush()).toBe(false);
      store.flushSync();

      expect(real.readFileSync(filePath, 'utf8')).toBe(bytes);
      expect(real.readdirSync(dir)).toEqual(['doc.json']);
    },
  );

  it('is the file’s document, with what it holds, once the look can be made, and a change is then made on it', async () => {
    const { filePath } = kept();
    fault.unseen = 'doc.json';
    const store = make(filePath);
    expect(store.isReady()).toBe(false);

    unlock();

    expect(store.isReady()).toBe(true);
    store.update((doc) => {
      doc.items.push('new');
    });
    expect(await store.flush()).toBe(true);
    expect(JSON.parse(real.readFileSync(filePath, 'utf8'))).toEqual({ items: ['kept', 'new'] });
  });

  it('keeps the notes that were saved when a look at their file fails, and refuses a new note', async () => {
    const filePath = join(dir, 'notes.json');
    const store = openNotesStore(filePath, quiet());
    createNotesService({ store, newId: () => 'one' }).add('buy milk');
    expect(await store.flush()).toBe(true);
    fault.unseen = 'notes.json';
    const notes = createNotesService({
      store: openNotesStore(filePath, quiet()),
      newId: () => 'two',
    });

    expect(() => notes.add('call mum')).toThrow(StoreLockedError);
    unlock();
    notes.add('call mum');

    expect(notes.list().notes.map((note) => note.text)).toEqual(['call mum', 'buy milk']);
  });

  it.each(['UNKNOWN', 'EIO'])(
    'does not put aside or remove a file whose later read fails with %s: it stays where it is, the store stays locked, and it is the file’s document once it can be read',
    (code) => {
      const { filePath, bytes } = kept();
      fault.locked = 'doc.json';
      const store = make(filePath);
      expect(store.isReady()).toBe(false);

      fault.code = code;
      vi.setSystemTime(Date.now() + 300);
      expect(store.isReady()).toBe(false);
      expect(() => store.update(() => undefined)).toThrow(StoreLockedError);
      expect(real.readdirSync(dir)).toEqual(['doc.json']);
      expect(real.readFileSync(filePath, 'utf8')).toBe(bytes);

      unlock();
      expect(store.isReady()).toBe(true);
      expect(store.get()).toEqual({ items: ['kept'] });
    },
  );

  it('is an empty document, and not a locked one, for a file that is not there', () => {
    const store = make(join(dir, 'none.json'));
    expect(store.isReady()).toBe(true);
    expect(store.get()).toEqual({ items: [] });
  });

  it('still puts a bad file aside, and starts with the defaults, when it could be read and is not a document', () => {
    const filePath = join(dir, 'doc.json');
    writeFileSync(filePath, '{ this is not json');
    const store = make(filePath);

    expect(store.isReady()).toBe(true);
    expect(store.get()).toEqual({ items: [] });
    const left = real.readdirSync(dir);
    expect(left).toHaveLength(1);
    expect(left[0]).toMatch(/^doc\.json\.corrupt-\d+$/);
  });
});
