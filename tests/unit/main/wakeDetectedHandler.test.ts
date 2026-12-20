/**
 * The IPC call with which the wake worker says that it heard its phrase: the handler hands on which phrase it was, so that
 * the controller can drop a wake that was heard for a phrase that has been changed since.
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

function register() {
  const handlers = new Map<string, Handler>();
  const router = {
    handle: (channel: string, handler: Handler) => {
      handlers.set(channel, handler);
    },
  };
  const wake = { handleDetected: vi.fn(), handleStatus: vi.fn(), evaluate: vi.fn() };
  const models = { onProgress: vi.fn(), getStatus: vi.fn() };
  const ctx = { logger: createFakeLogger(), models, wake } as unknown as AppContext;
  registerCoreHandlers(router as unknown as IpcRouter, ctx);
  const call = (channel: string, input: unknown): unknown => {
    const handler = handlers.get(channel);
    if (!handler) throw new Error(`no handler for ${channel}`);
    return handler(input, { role: 'worker', sender: {} });
  };
  return { wake, call };
}

describe('voice:wakeDetected', () => {
  it('tells the wake controller which phrase the worker heard', () => {
    const { wake, call } = register();
    call('voice:wakeDetected', { phrase: 'okay hive' });
    expect(wake.handleDetected).toHaveBeenCalledTimes(1);
    expect(wake.handleDetected).toHaveBeenCalledWith({ phrase: 'okay hive' });
  });
});
