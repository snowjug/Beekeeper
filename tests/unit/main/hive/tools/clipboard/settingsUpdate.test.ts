/**
 * The IPC call that changes the settings, for the everyday tools: the clipboard history keeps what the user copies, so a switch of Settings > Tools that is
 * turned off is on the disk before the page is told that it was (a write that fails would bring the history back, at the next start, after the user turned it
 * off), and the page is told when it could not be. The same as `doctor/settingsUpdate.test.ts` and `settingsUpdateMemory.test.ts`, for this section.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SettingsPatch } from '@shared/settings';
import type { AppContext } from '@main/context';
import type { IpcRouter } from '@main/ipc/router';
import { SettingsStore } from '@main/services/settingsStore';
import { createFakeLogger } from '../../../commands/helpers';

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
  dir = mkdtempSync(join(tmpdir(), 'beekeeper-tools-settings-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function register(settings: { update(patch: SettingsPatch): unknown; flush(): Promise<boolean> }) {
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

const historyOn = (filePath: string): boolean =>
  (JSON.parse(readFileSync(filePath, 'utf8')) as { tools: { clipboardHistory: boolean } }).tools
    .clipboardHistory;

describe('settings:update for the everyday tools', () => {
  it('writes the settings to disk before it answers, and not for anything else', async () => {
    const order: string[] = [];
    let written: (saved: boolean) => void = () => undefined;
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
    };
    const { call, view } = register(settings);
    let answered = false;
    const answer = call({ tools: { clipboardHistory: false } }).then((result) => {
      answered = true;
      return result;
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(order).toEqual(['update', 'flush']);
    expect(answered).toBe(false);
    written(true);
    expect(await answer).toBe(view);

    const quiet = { update: vi.fn(), flush: vi.fn(() => Promise.resolve(true)) };
    expect(await register(quiet).call({ general: { units: 'imperial' } })).toEqual(view);
    expect(quiet.flush).not.toHaveBeenCalled();
  });

  it('says so, and keeps the switch as it is for now, when the disk does not take it', async () => {
    writeFileSync(join(dir, 'a-file-in-the-way'), 'x', 'utf8');
    const filePath = join(dir, 'a-file-in-the-way', 'settings.json');
    const settings = new SettingsStore({
      filePath,
      logger: createFakeLogger(),
      retryMs: 3_600_000,
    });
    settings.update({ tools: { clipboardHistory: true } });
    const { call } = register(settings);
    await expect(call({ tools: { clipboardHistory: false } })).rejects.toThrow(
      /could not save that setting/,
    );
    expect(settings.get().tools.clipboardHistory).toBe(false);
  });

  it('writes the turned off history through the real store of the settings', async () => {
    const filePath = join(dir, 'settings.json');
    const settings = new SettingsStore({ filePath, retryMs: 3_600_000 });
    settings.update({ tools: { clipboardHistory: true } });
    await settings.flush();
    expect(historyOn(filePath)).toBe(true);
    const { call, view } = register(settings);
    expect(await call({ tools: { clipboardHistory: false } })).toBe(view);
    expect(historyOn(filePath)).toBe(false);
  });
});
