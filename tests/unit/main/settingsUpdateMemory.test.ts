/**
 * The IPC call that changes the settings: a change of the memory (the switch that turns it on and off) is on disk before the page is told that it was made,
 * since the settings are written a moment after a change and a crash in that moment would bring a memory back that was turned off.
 */
import { describe, expect, it, vi } from 'vitest';
import type { AppContext } from '@main/context';
import type { IpcRouter } from '@main/ipc/router';
import { createFakeLogger } from './commands/helpers';

vi.mock('electron', () => ({
  app: { getVersion: () => '1.0.0' },
  clipboard: { writeText: vi.fn() },
  nativeTheme: { shouldUseDarkColors: false },
  screen: {},
  shell: { openExternal: vi.fn(), openPath: vi.fn() },
}));

const { registerCoreHandlers } = await import('@main/ipc/handlers');

type Handler = (input: unknown, caller: unknown) => unknown;

function register(flush: () => Promise<void>) {
  const handlers = new Map<string, Handler>();
  const router = {
    handle: (channel: string, handler: Handler) => {
      handlers.set(channel, handler);
    },
  };
  const order: string[] = [];
  const settings = {
    update: vi.fn(() => {
      order.push('update');
    }),
    flush: vi.fn(() => {
      order.push('flush');
      return flush();
    }),
  };
  const view = { view: 'of the settings' };
  const models = { onProgress: vi.fn(), getStatus: vi.fn() };
  const ctx = {
    logger: createFakeLogger(),
    models,
    settings,
    settingsView: () => view,
  } as unknown as AppContext;
  registerCoreHandlers(router as unknown as IpcRouter, ctx);
  const call = (input: unknown): Promise<unknown> => {
    const handler = handlers.get('settings:update');
    if (!handler) throw new Error('no handler for settings:update');
    return Promise.resolve(handler(input, { role: 'settings', sender: {} }));
  };
  return { call, settings, order, view };
}

describe('settings:update, for the memory', () => {
  it('writes the settings to disk before it answers, when the memory is changed', async () => {
    let written: () => void = () => undefined;
    const { call, settings, order, view } = register(
      () =>
        new Promise<void>((resolve) => {
          written = resolve;
        }),
    );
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
    written();
    expect(await answer).toBe(view);
  });

  it('does not write for a change of anything else: the settings are written a moment after, as always', async () => {
    const { call, settings, view } = register(() => Promise.resolve());
    expect(await call({ general: { units: 'imperial' } })).toBe(view);
    expect(settings.update).toHaveBeenCalledOnce();
    expect(settings.flush).not.toHaveBeenCalled();
  });

  it('does not tell the page that the memory was changed when the settings could not be written', async () => {
    const { call } = register(() => Promise.reject(new Error('the disk is full')));
    await expect(call({ memory: { enabled: true } })).rejects.toThrow('the disk is full');
  });
});
