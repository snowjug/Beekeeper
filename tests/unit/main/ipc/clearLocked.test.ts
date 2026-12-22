/**
 * Clearing what a file that a program has open holds, through the handlers that the pages call (c-cor aa44e55 F6, P1): Settings > Privacy "Clear notes" came back as a success ("Cleared 0 notes")
 * while every note was still on the disk, because the clear counted the notes in the empty document that stands for a file that cannot be read and took "nothing to clear" for its answer. The page is
 * told with an error, in the words of what it asked, that nothing was deleted; the notes, the history, the timers and the count of what was spent are as they were when the program lets go.
 * And a clear that is made while a copy of the document that the end of the program left cannot be taken away is an error as well, which names the copy (c-win 43b1c0d F2, P1).
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as NodeFs from 'node:fs';
import type * as NodeFsPromises from 'node:fs/promises';
import { emptyUsageFile, monthKeyOf, UsageFileSchema } from '@shared/ai/usage';
import type { TaskView } from '@shared/hive/task';
import type { Logger } from '@shared/logger';
import { SettingsSchema, type SettingsView } from '@shared/settings';
import { StoreLockedError } from '@shared/storeLocked';
import type { AppContext } from '@main/context';
import type { AiHandlerDeps } from '@main/ipc/circleHandlers';
import type { IpcRouter } from '@main/ipc/router';
import { locks } from '../services/lockedFiles';

vi.mock('electron', () => ({
  app: { getVersion: () => '1.0.0' },
  clipboard: { writeText: vi.fn() },
  nativeTheme: { shouldUseDarkColors: false },
  screen: {},
  shell: { openExternal: vi.fn(), openPath: vi.fn() },
}));
vi.mock('node:fs', async (original) => {
  const { faultyFs } = await import('../services/lockedFiles');
  return faultyFs(await original<typeof NodeFs>());
});
vi.mock('node:fs/promises', async (original) => {
  const { faultyFsPromises } = await import('../services/lockedFiles');
  return faultyFsPromises(await original<typeof NodeFsPromises>());
});

const { registerCoreHandlers } = await import('@main/ipc/handlers');
const { registerAiHandlers } = await import('@main/ipc/circleHandlers');
const { UsageMeter } = await import('@main/ai/usageMeter');
const { JsonStore } = await import('@main/services/jsonStore');
const { SecureKeys } = await import('@main/services/secureKeys');
const { createNotesService, openNotesStore } = await import('@main/services/notes');
const { HistoryServiceImpl, openHistoryStore } = await import('@main/services/history');
const { TimersServiceImpl, openTimersStore } = await import('@main/services/timers');
const { HiveActivity } = await import('@main/hive/monitor/activity');

const NOW = new Date(2026, 11, 21, 12).getTime();

type Handler = (input: unknown, caller: unknown) => unknown;

let dir: string;
/** The stores that a test opened: what they hold is written before the folder is taken away, so that no write comes later and makes the folder again. */
const opened: Array<{ flushSync(): void }> = [];

const quiet = (): Logger => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  dir = mkdtempSync(join(tmpdir(), 'beekeeper-clear-locked-'));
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

/** The handlers of the core of the program over the services that are made as the program makes them, on the files of the test. */
function core() {
  const notesStore = openNotesStore(join(dir, 'notes.json'), quiet());
  const historyStore = openHistoryStore(join(dir, 'history.json'), quiet());
  const timersStore = openTimersStore(join(dir, 'timers.json'), quiet());
  opened.push(notesStore, historyStore, timersStore);
  const notes = createNotesService({ store: notesStore });
  const history = new HistoryServiceImpl({ store: historyStore });
  const timers = new TimersServiceImpl({
    store: timersStore,
    now: () => NOW,
    setTimer: () => 0,
    clearTimer: () => undefined,
    logger: quiet(),
  });
  const handlers = new Map<string, Handler>();
  const router = {
    handle: (channel: string, handler: Handler) => {
      handlers.set(channel, handler);
    },
  };
  // What the program holds in memory of the conversation: a clear and a delete of the history make it forget (ME-03).
  const assistantService = { forgetConversation: vi.fn(), forgetHistory: vi.fn() };
  // The windows are told that the saved requests changed, so that the bar does not go on showing what was cleared or deleted.
  const windows = { send: vi.fn() };
  const forgotten = vi.fn();
  const hiveActivity = new HiveActivity({
    enabled: () => true,
    isPrivate: () => false,
    forget: forgotten,
  });
  const ctx = {
    logger: { ...quiet(), scope: () => quiet() },
    models: { onProgress: vi.fn(), getStatus: vi.fn() },
    notes,
    history,
    timers,
    assistantService,
    hiveActivity,
    windows,
  } as unknown as AppContext;
  registerCoreHandlers(router as unknown as IpcRouter, ctx);
  const call = (channel: string, input?: unknown): Promise<unknown> => {
    const handler = handlers.get(channel);
    if (!handler) return Promise.reject(new Error(`no handler for ${channel}`));
    return Promise.resolve().then(() => handler(input, { role: 'settings', sender: {} }));
  };
  return { call, notes, history, timers, assistantService, hiveActivity, forgotten, windows };
}

/** A task of the Queen that is over, as the history of the tasks is handed it. */
const OVER: TaskView = {
  id: 'task-1',
  instruction: 'open the report',
  state: 'succeeded',
  steps: [],
  startedAt: NOW - 5_000,
  endedAt: NOW,
};

describe('Clear notes, in Settings > Privacy, while the file of the notes cannot be read', () => {
  it('is an error that says that nothing was deleted, and not a success, and every note is there when the program lets go', async () => {
    keep('notes.json', NOTES);
    locks.hold('notes.json', ['read']);
    const { call, notes } = core();

    await expect(call('privacy:clearNotes')).rejects.toThrow(/nothing was deleted/);
    await expect(call('privacy:clearNotes')).rejects.toBeInstanceOf(Error);
    unlock();

    expect(notes.list().notes.map((note) => note.text)).toEqual(['call mum', 'buy milk']);
    await expect(call('privacy:clearNotes')).resolves.toBe(2);
    expect(notes.list().total).toBe(0);
  });

  it('says nothing of the file or of the disk in its words', async () => {
    keep('notes.json', NOTES);
    locks.hold('notes.json', ['read']);
    const { call } = core();

    const error = await call('privacy:clearNotes').catch((failure: unknown) => failure);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).not.toMatch(/notes\.json|\\|\//);
    expect((error as Error).message.length).toBeLessThan(240);
  });

  it('is nothing to do, and not an error, when the file can be read and holds no note', async () => {
    const { call } = core();

    await expect(call('privacy:clearNotes')).resolves.toBe(0);
  });
});

describe('Clear history, in Settings > Privacy and in the history of the bar, while the file of the history cannot be read', () => {
  it('is an error that says that nothing was deleted, and not a success, and every entry is there when the program lets go', async () => {
    keep('history.json', HISTORY);
    locks.hold('history.json', ['read']);
    const { call, history } = core();

    await expect(call('assistant:clearHistory')).rejects.toThrow(/nothing was deleted/);
    unlock();

    expect(history.list().map((entry) => entry.text)).toEqual(['what time is it', 'open notepad']);
    await expect(call('assistant:clearHistory')).resolves.toBe(2);
  });

  it('is nothing to do, and not an error, when the file can be read and holds nothing', async () => {
    const { call } = core();

    await expect(call('assistant:clearHistory')).resolves.toBe(0);
  });

  it('forgets how the tasks went with it (AG-16), and counts those with what it cleared', async () => {
    keep('history.json', HISTORY);
    const { call, hiveActivity, forgotten } = core();
    hiveActivity.recording()?.(OVER);
    expect(hiveActivity.kept()).toBe(1);

    await expect(call('assistant:clearHistory')).resolves.toBe(3);

    expect(hiveActivity.kept()).toBe(0);
    // The tasks that ended, which the bar and the page list, are let go with it.
    expect(forgotten).toHaveBeenCalledTimes(1);
  });

  it('forgets none of how the tasks went when it could not clear the history: nothing was deleted, and it says so', async () => {
    keep('history.json', HISTORY);
    locks.hold('history.json', ['read']);
    const { call, hiveActivity, forgotten } = core();
    hiveActivity.recording()?.(OVER);

    await expect(call('assistant:clearHistory')).rejects.toThrow(/nothing was deleted/);

    expect(hiveActivity.kept()).toBe(1);
    expect(forgotten).not.toHaveBeenCalled();
  });

  it('does not hide another failure of a clear behind that message', async () => {
    const { call, notes, history } = core();
    vi.spyOn(notes, 'clear').mockImplementation(() => {
      throw new Error('the disk is full');
    });
    vi.spyOn(history, 'clear').mockImplementation(() => {
      throw new Error('the disk is full');
    });

    await expect(call('privacy:clearNotes')).rejects.toThrow('the disk is full');
    await expect(call('assistant:clearHistory')).rejects.toThrow('the disk is full');
  });
});

describe('Clear notes and Clear history, while a copy that the end of the program left cannot be taken away', () => {
  it.each([
    ['notes', 'privacy:clearNotes', 'notes.json', NOTES],
    ['saved conversations', 'assistant:clearHistory', 'history.json', HISTORY],
  ])(
    'are errors that name the copy, within what the page shows of an error, and the %s are cleared all the same',
    async (what, channel, file, document) => {
      keep(file, document);
      // The program that ended before left a copy of the document that it could not put in place and could not take away.
      writeFileSync(join(dir, `${file}.exit.tmp`), 'the plaintext of what was kept');
      locks.hold(`${file}.exit.tmp`, ['remove']);
      const { call, notes, history } = core();

      const error = await call(channel).catch((failure: unknown) => failure);

      expect(error).toBeInstanceOf(Error);
      const message = (error as Error).message;
      expect(message).toContain(`Your ${what} were cleared`);
      expect(message).toMatch(/still on your disk/);
      expect(message).toContain(`${file}.exit.tmp`);
      expect(message.length).toBeLessThan(240);
      expect(notes.list().total + history.list().length).toBe(0);

      locks.release();
      await expect(call(channel)).resolves.toBe(0);
      expect(readdirSync(dir)).not.toContain(`${file}.exit.tmp`);
    },
  );
});

describe('Clear history and delete requests from it, in the bar: what the program holds of the conversation goes with them (ME-03)', () => {
  it('a clear that was made forgets the conversation, also when nothing was in the history, and a clear that was refused does not', async () => {
    keep('history.json', HISTORY);
    locks.hold('history.json', ['read']);
    const { call, assistantService } = core();

    await expect(call('assistant:clearHistory')).rejects.toThrow(/nothing was deleted/);
    expect(assistantService.forgetConversation).not.toHaveBeenCalled();
    unlock();

    await expect(call('assistant:clearHistory')).resolves.toBe(2);
    expect(assistantService.forgetConversation).toHaveBeenCalledTimes(1);
    await expect(call('assistant:clearHistory')).resolves.toBe(0);
    expect(assistantService.forgetConversation).toHaveBeenCalledTimes(2);
  });

  it('a clear that says that a copy is left was made, and forgets the conversation as well', async () => {
    keep('history.json', HISTORY);
    writeFileSync(join(dir, 'history.json.exit.tmp'), 'the plaintext of what was kept');
    locks.hold('history.json.exit.tmp', ['remove']);
    const { call, assistantService } = core();

    await expect(call('assistant:clearHistory')).rejects.toThrow(/still on your disk/);

    expect(assistantService.forgetConversation).toHaveBeenCalledTimes(1);
  });

  it('says that a clear is made but not saved when the disk did not take it, forgets the conversation, and says that it is kept when it is tried again: a clear is told as done only when the file holds it', async () => {
    keep('history.json', HISTORY);
    const { call, history, assistantService } = core();
    // The next write is refused once, with a failure that no try again is made for.
    locks.hold('history.json', ['rename'], 1, 'EIO');

    const error = await call('assistant:clearHistory').catch((failure: unknown) => failure);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(
      /was cleared, but the file on this PC has not been updated yet/,
    );
    expect((error as Error).message.length).toBeLessThan(260);
    expect(history.list()).toEqual([]);
    expect(assistantService.forgetConversation).toHaveBeenCalledTimes(1);
    expect(readFileSync(join(dir, 'history.json'), 'utf8')).toContain('open notepad');

    await expect(call('assistant:clearHistory')).resolves.toBe(0);
    expect(readFileSync(join(dir, 'history.json'), 'utf8')).not.toContain('open notepad');
  });

  it('takes the requests out of the list, says that the file does not hold it yet, and writes it later, when another program lets the history be read but not replaced, and says of a refused delete that it could not delete (c-win 025413 F3)', async () => {
    keep('history.json', HISTORY);
    locks.hold('history.json', ['rename']);
    const world = core();
    await expect(world.call('assistant:deleteHistory', { ids: ['h1'] })).resolves.toEqual({
      removed: 1,
      saved: false,
    });
    expect(readFileSync(join(dir, 'history.json'), 'utf8')).toContain('open notepad');
    unlock();
    await expect(world.call('assistant:deleteHistory', { ids: ['h1'] })).resolves.toEqual({
      removed: 0,
      saved: true,
    });
    expect(readFileSync(join(dir, 'history.json'), 'utf8')).not.toContain('open notepad');

    keep('history.json', HISTORY);
    locks.hold('history.json', ['read']);
    await expect(core().call('assistant:deleteHistory', { ids: ['h1'] })).rejects.toThrow(
      /could not delete that.*nothing was deleted/,
    );
  });

  it('tells the bar that the saved requests changed, when they were cleared or deleted, whatever came of the disk afterwards, and not when nothing was changed', async () => {
    keep('history.json', HISTORY);
    locks.hold('history.json', ['read']);
    const refused = core();
    await expect(refused.call('assistant:clearHistory')).rejects.toThrow(/nothing was deleted/);
    await expect(refused.call('assistant:deleteHistory', { ids: ['h1'] })).rejects.toThrow(
      /nothing was deleted/,
    );
    expect(refused.windows.send).not.toHaveBeenCalled();
    unlock();

    const world = core();
    // The bar, which lists the requests, and the dashboard of Settings, which lists the newest (c-wire 104955 F2).
    const told = () => world.windows.send.mock.calls.map(([role, channel]) => `${role} ${channel}`);
    const both = ['assistant assistant:historyChanged', 'settings assistant:historyChanged'];
    await world.call('assistant:deleteHistory', { ids: ['h1'] });
    expect(told()).toEqual(both);
    world.windows.send.mockClear();
    await world.call('assistant:clearHistory');
    expect(told()).toEqual(both);

    // A clear or a delete that says that a copy of the file is left was made, and the bar is told.
    keep('history.json', HISTORY);
    writeFileSync(join(dir, 'history.json.exit.tmp'), 'the plaintext of what was kept');
    locks.hold('history.json.exit.tmp', ['remove']);
    const left = core();
    await expect(left.call('assistant:deleteHistory', { ids: ['h1'] })).rejects.toThrow(/are gone/);
    expect(left.windows.send).toHaveBeenCalledTimes(2);
    await expect(left.call('assistant:clearHistory')).rejects.toThrow(/still on your disk/);
    expect(left.windows.send).toHaveBeenCalledTimes(4);
  });

  it('a clear that says that a copy is left was made, and forgets how the tasks went and the tasks that ended as well: the rows are gone, and so are the words of the tasks', async () => {
    keep('history.json', HISTORY);
    writeFileSync(join(dir, 'history.json.exit.tmp'), 'the plaintext of what was kept');
    locks.hold('history.json.exit.tmp', ['remove']);
    const { call, hiveActivity, forgotten } = core();
    hiveActivity.recording()?.(OVER);
    expect(hiveActivity.kept()).toBe(1);

    await expect(call('assistant:clearHistory')).rejects.toThrow(/still on your disk/);

    expect(hiveActivity.kept()).toBe(0);
    expect(forgotten).toHaveBeenCalledTimes(1);
    // Tried again while the copy is still there, it is told again and nothing of the tasks is left to forget.
    hiveActivity.recording()?.(OVER);
    await expect(call('assistant:clearHistory')).rejects.toThrow(/still on your disk/);
    expect(hiveActivity.kept()).toBe(0);
    expect(forgotten).toHaveBeenCalledTimes(2);
  });

  it('a failure of another kind is not hidden, and forgets nothing', async () => {
    const { call, history, assistantService, hiveActivity, forgotten } = core();
    hiveActivity.recording()?.(OVER);
    vi.spyOn(history, 'clear').mockImplementation(() => {
      throw new Error('the disk is full');
    });

    await expect(call('assistant:clearHistory')).rejects.toThrow('the disk is full');

    expect(assistantService.forgetConversation).not.toHaveBeenCalled();
    expect(hiveActivity.kept()).toBe(1);
    expect(forgotten).not.toHaveBeenCalled();
  });

  it('a delete takes the requests out, makes the program forget the turns of them, and says whether the file holds it', async () => {
    keep('history.json', HISTORY);
    const { call, history, assistantService } = core();

    await expect(call('assistant:deleteHistory', { ids: ['h1', 'h1', 'nobody'] })).resolves.toEqual(
      {
        removed: 1,
        saved: true,
      },
    );

    expect(history.list().map((entry) => entry.id)).toEqual(['h2']);
    expect(assistantService.forgetHistory).toHaveBeenCalledWith(['h1', 'h1', 'nobody']);
    expect(readFileSync(join(dir, 'history.json'), 'utf8')).not.toContain('open notepad');
    expect(assistantService.forgetConversation).not.toHaveBeenCalled();
  });

  it('a delete of names that are not there says none, and still makes the program forget the turns that carry them (a retry after a copy was left)', async () => {
    keep('history.json', HISTORY);
    const { call, history, assistantService } = core();

    await expect(call('assistant:deleteHistory', { ids: ['gone'] })).resolves.toEqual({
      removed: 0,
      saved: true,
    });

    expect(history.list()).toHaveLength(2);
    expect(assistantService.forgetHistory).toHaveBeenCalledWith(['gone']);
  });

  it('a delete from a file that cannot be read is an error that says that nothing was deleted, forgets nothing, and every request is there when the program lets go', async () => {
    keep('history.json', HISTORY);
    locks.hold('history.json', ['read']);
    const { call, history, assistantService } = core();

    await expect(call('assistant:deleteHistory', { ids: ['h1'] })).rejects.toThrow(
      /nothing was deleted/,
    );
    expect(assistantService.forgetHistory).not.toHaveBeenCalled();
    unlock();

    expect(history.list().map((entry) => entry.id)).toEqual(['h2', 'h1']);
    await expect(call('assistant:deleteHistory', { ids: ['h1'] })).resolves.toMatchObject({
      removed: 1,
    });
  });

  it('a delete while a copy is left is an error that says that the requests are gone and names the copy, and the turns of them are forgotten', async () => {
    keep('history.json', HISTORY);
    writeFileSync(join(dir, 'history.json.exit.tmp'), 'the plaintext of what was kept');
    locks.hold('history.json.exit.tmp', ['remove']);
    const { call, history, assistantService } = core();

    const error = await call('assistant:deleteHistory', { ids: ['h1'] }).catch(
      (failure: unknown) => failure,
    );

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/^The requests that you deleted are gone/);
    expect((error as Error).message).toContain('history.json.exit.tmp');
    expect((error as Error).message.length).toBeLessThan(240);
    expect(history.list().map((entry) => entry.id)).toEqual(['h2']);
    expect(assistantService.forgetHistory).toHaveBeenCalledWith(['h1']);
  });

  it('a delete that the disk did not take says that it is not saved, and says that it is when it is tried again', async () => {
    keep('history.json', HISTORY);
    const { call, history } = core();
    // The next write is refused once, with a failure that no try again is made for.
    locks.hold('history.json', ['rename'], 1, 'EIO');

    await expect(call('assistant:deleteHistory', { ids: ['h1'] })).resolves.toEqual({
      removed: 1,
      saved: false,
    });
    expect(history.list().map((entry) => entry.id)).toEqual(['h2']);

    await expect(call('assistant:deleteHistory', { ids: ['h2'] })).resolves.toEqual({
      removed: 1,
      saved: true,
    });
    expect(readFileSync(join(dir, 'history.json'), 'utf8')).not.toContain('what time is it');
  });

  it('does not hide another failure of a delete behind those words', async () => {
    const { call, history, assistantService } = core();
    vi.spyOn(history, 'remove').mockImplementation(() => {
      throw new Error('the disk is full');
    });

    await expect(call('assistant:deleteHistory', { ids: ['h1'] })).rejects.toThrow(
      'the disk is full',
    );
    expect(assistantService.forgetHistory).not.toHaveBeenCalled();
  });
});

describe('Cancelling a timer, from its card, while the file of the timers cannot be read', () => {
  it('is an error and not "no such timer", and the timer is there when the program lets go', async () => {
    keep('timers.json', TIMERS);
    locks.hold('timers.json', ['read']);
    const { call, timers } = core();

    await expect(call('assistant:cancelTimer', { id: 'kept-0' })).rejects.toBeInstanceOf(
      StoreLockedError,
    );
    unlock();

    expect(timers.list().map((timer) => timer.label)).toEqual(['tea']);
    await expect(call('assistant:cancelTimer', { id: 'kept-0' })).resolves.toBe(true);
    await expect(call('assistant:cancelTimer', { id: 'kept-0' })).resolves.toBe(false);
  });
});

describe('Clear usage and remove a key, in Settings > AI, while their files cannot be read', () => {
  const cipher = {
    isEncryptionAvailable: () => true,
    encryptString: (plain: string) => Buffer.from(`enc:${plain}`),
    decryptString: (buffer: Buffer) => buffer.toString().slice(4),
  };

  function aiHandlers(usageFile: string, keys: InstanceType<typeof SecureKeys>) {
    const store = new JsonStore({
      filePath: usageFile,
      defaults: emptyUsageFile,
      parse: (raw) => UsageFileSchema.parse(raw),
      logger: quiet(),
    });
    opened.push(store);
    const meter = new UsageMeter({
      store,
      now: () => NOW,
      limitUsd: () => null,
      logger: quiet(),
    });
    const handlers = new Map<string, Handler>();
    const router = {
      handle: (channel: string, handler: Handler) => {
        handlers.set(channel, handler);
      },
    };
    const view: SettingsView = {
      ...SettingsSchema.parse({}),
      secrets: { speechKey: null, openAiKey: null, elevenLabsKey: null, llmKeys: {} },
    };
    registerAiHandlers(router as unknown as IpcRouter, {
      ai: {} as AiHandlerDeps['ai'],
      usage: meter,
      keys,
      settingsView: () => view,
      windows: { broadcast: vi.fn() } as unknown as AiHandlerDeps['windows'],
      testElevenLabs: () => Promise.resolve({ ok: true, message: 'tested' }),
    });
    const call = (channel: string, input?: unknown): Promise<unknown> => {
      const handler = handlers.get(channel);
      if (!handler) return Promise.reject(new Error(`no handler for ${channel}`));
      return Promise.resolve().then(() => handler(input, { role: 'settings', sender: {} }));
    };
    return { call, meter };
  }

  it('are errors, and not successes, and the count and the key are there when the program lets go', async () => {
    const usageFile = keep('usage.json', {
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
    const secretsFile = join(dir, 'secrets.json');
    await new SecureKeys({ filePath: secretsFile, cipher }).set('openai', 'the-key-that-was-kept');
    locks.hold('usage.json', ['read']);
    locks.hold('secrets.json', ['read']);
    const keys = new SecureKeys({ filePath: secretsFile, cipher });
    const { call, meter } = aiHandlers(usageFile, keys);

    await expect(call('ai:clearUsage')).rejects.toBeInstanceOf(StoreLockedError);
    await expect(call('ai:clearKey', { name: 'openai' })).rejects.toBeInstanceOf(StoreLockedError);
    unlock();

    expect(meter.summary().total.costUsd).toBe(2);
    expect(keys.get('openai')).toBe('the-key-that-was-kept');
  });
});
