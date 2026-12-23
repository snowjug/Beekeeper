/**
 * The IPC call that changes the settings: a change of what restricts what Beekeeper may keep or do (the switch of the memory, Guardian, the privacy
 * settings, "keep questions on this PC") is on disk before the page is told that it was made, and the page is told when it could not be: the settings
 * are written a moment after a change, and a write that fails brings back, at the next start, what was turned off. These run the real store of the
 * settings, over a folder that a file blocks.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SettingsPatch } from '@shared/settings';
import type { AppContext } from '@main/context';
import type { IpcRouter } from '@main/ipc/router';
import { SettingsStore } from '@main/services/settingsStore';
import { createFakeLogger, loggedText } from './commands/helpers';

vi.mock('electron', () => ({
  app: { getVersion: () => '1.0.0' },
  clipboard: { writeText: vi.fn() },
  nativeTheme: { shouldUseDarkColors: false },
  screen: {},
  shell: { openExternal: vi.fn(), openPath: vi.fn() },
}));

const { registerCoreHandlers } = await import('@main/ipc/handlers');

type Handler = (input: unknown, caller: unknown) => unknown;

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'beekeeper-settings-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** What the handler asks of the store of the settings (the real one, or a fake that says in what order it was asked). */
interface SettingsPort {
  update(patch: SettingsPatch): unknown;
  flush(): Promise<boolean>;
  get(): unknown;
}

function register(settings: SettingsPort) {
  const handlers = new Map<string, Handler>();
  const router = {
    handle: (channel: string, handler: Handler) => {
      handlers.set(channel, handler);
    },
  };
  const view = { view: 'of the settings' };
  const ctx = {
    logger: createFakeLogger(),
    models: { onProgress: vi.fn(), getStatus: vi.fn() },
    settings,
    settingsView: () => view,
  } as unknown as AppContext;
  registerCoreHandlers(router as unknown as IpcRouter, ctx);
  const call = (input: SettingsPatch): Promise<unknown> => {
    const handler = handlers.get('settings:update');
    if (!handler) throw new Error('no handler for settings:update');
    return Promise.resolve(handler(input, { role: 'settings', sender: {} }));
  };
  return { call, view };
}

/** The real store of the settings, in a folder that a file stands in the place of, which `unblock` removes. */
function blockedStore() {
  const logger = createFakeLogger();
  writeFileSync(join(dir, 'Priya-folder'), 'x', 'utf8');
  const filePath = join(dir, 'Priya-folder', 'settings.json');
  const settings = new SettingsStore({ filePath, logger, retryMs: 3_600_000 });
  const unblock = (): void => rmSync(join(dir, 'Priya-folder'), { force: true });
  return { settings, filePath, unblock, logger };
}

const memoryOn = (filePath: string): boolean =>
  (JSON.parse(readFileSync(filePath, 'utf8')) as { memory: { enabled: boolean } }).memory.enabled;

const NOT_SAVED = /could not save that setting/;

describe('settings:update, in the order that it does things', () => {
  it('writes the settings to disk before it answers, when the memory is changed', async () => {
    let written: (saved: boolean) => void = () => undefined;
    const order: string[] = [];
    const settings = {
      update: vi.fn(() => {
        order.push('update');
      }),
      flush: vi.fn(() => {
        order.push('flush');
        return new Promise<boolean>((resolve) => {
          written = resolve;
        });
      }),
      get: vi.fn(),
    };
    const { call, view } = register(settings);
    let answered = false;
    const answer = call({ memory: { enabled: false } }).then((result) => {
      answered = true;
      return result;
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(settings.update).toHaveBeenCalledWith({ memory: { enabled: false } });
    // The page is not told until the write is over.
    expect(order).toEqual(['update', 'flush']);
    expect(answered).toBe(false);
    written(true);
    expect(await answer).toBe(view);
  });

  it('does not write for a change of anything else: the settings are written a moment after, as always', async () => {
    const settings = { update: vi.fn(), flush: vi.fn(() => Promise.resolve(true)), get: vi.fn() };
    const { call, view } = register(settings);
    expect(await call({ general: { units: 'imperial' } })).toBe(view);
    expect(settings.update).toHaveBeenCalledOnce();
    expect(settings.flush).not.toHaveBeenCalled();
  });
});

describe('settings:update, over the real store of the settings', () => {
  it('writes the change that restricts, and answers, when the disk takes it', async () => {
    const filePath = join(dir, 'settings.json');
    const settings = new SettingsStore({ filePath, retryMs: 3_600_000 });
    settings.update({ memory: { enabled: true } });
    await settings.flush();
    const { call, view } = register(settings);
    expect(await call({ memory: { enabled: false } })).toBe(view);
    expect(memoryOn(filePath)).toBe(false);
  });

  it('does not tell the page that the memory was turned off when it could not be written: it says so, the memory is off for now, and it is written when the disk is back', async () => {
    const { settings, filePath, unblock } = blockedStore();
    settings.update({ memory: { enabled: true } });
    const { call } = register(settings);
    await expect(call({ memory: { enabled: false } })).rejects.toThrow(NOT_SAVED);
    // The setting holds for this session, which is the safe way for a switch that turns something off.
    expect(settings.get().memory.enabled).toBe(false);
    unblock();
    expect(await settings.flush()).toBe(true);
    expect(memoryOn(filePath)).toBe(false);
  });

  it('says the same for the switch that turns the memory on', async () => {
    const { settings } = blockedStore();
    const { call } = register(settings);
    await expect(call({ memory: { enabled: true } })).rejects.toThrow(NOT_SAVED);
    expect(settings.get().memory.enabled).toBe(true);
  });

  it('says what may go back, and holds no folder and no name of a person', async () => {
    const { settings, logger } = blockedStore();
    settings.update({ memory: { enabled: true } });
    const { call } = register(settings);
    const failure = await call({ memory: { enabled: false } }).then(
      () => new Error('it was not refused'),
      (error: unknown) => error as Error,
    );
    expect(failure.message).toMatch(NOT_SAVED);
    expect(failure.message).toMatch(/started again/);
    expect(failure.message).not.toContain('Priya');
    expect(failure.message).not.toContain(dir);
    expect(loggedText(logger)).not.toContain('Priya');
  });

  it.each<[string, SettingsPatch]>([
    ['Guardian', { guardian: { readOnly: true } }],
    ['the privacy settings', { privacy: { saveHistory: false } }],
    ['keeping questions on this PC', { ai: { localOnly: true } }],
    ['the workflows', { workflows: { enabled: true } }],
  ])(
    'holds a change of %s to the same: it is written before the page is told, or the page is told that it was not',
    async (_name, patch) => {
      const { settings, unblock } = blockedStore();
      const { call, view } = register(settings);
      await expect(call(patch)).rejects.toThrow(NOT_SAVED);
      unblock();
      expect(await call(patch)).toBe(view);
    },
  );

  it('holds a live conversation turned off to the same, and not one turned on', async () => {
    const { settings } = blockedStore();
    settings.update({ voice: { liveConversation: true } });
    const { call, view } = register(settings);
    await expect(call({ voice: { liveConversation: false } })).rejects.toThrow(NOT_SAVED);
    expect(await call({ voice: { liveConversation: true } })).toBe(view);
  });

  // GU-01: a microphone that was switched off and comes back on at the next start listens again.
  it('holds the microphone switched off to the same, and not switched on', async () => {
    const { settings } = blockedStore();
    const { call, view } = register(settings);
    await expect(call({ voice: { microphoneAllowed: false } })).rejects.toThrow(NOT_SAVED);
    expect(settings.get().voice.microphoneAllowed).toBe(false);
    expect(await call({ voice: { microphoneAllowed: true } })).toBe(view);
  });

  it('does not wait for the disk, or say that anything is wrong, for a change of anything else', async () => {
    const { settings } = blockedStore();
    const { call, view } = register(settings);
    expect(await call({ general: { units: 'imperial' } })).toBe(view);
    expect(settings.get().general.units).toBe('imperial');
  });
});
