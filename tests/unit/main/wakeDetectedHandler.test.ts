/**
 * The IPC call with which the wake worker says that it heard its phrase: the handler hands on which phrase it was, and the
 * controller behind it drops a wake that was heard for a phrase that has been changed since.
 */
import { describe, expect, it, vi } from 'vitest';
import { silentLogger } from '@shared/logger';
import { SettingsSchema } from '@shared/settings';
import type { AppContext } from '@main/context';
import type { IpcRouter } from '@main/ipc/router';
import { WakeWordController } from '@main/wake/controller';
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

function register(wake: unknown) {
  const handlers = new Map<string, Handler>();
  const router = {
    handle: (channel: string, handler: Handler) => {
      handlers.set(channel, handler);
    },
  };
  const models = { onProgress: vi.fn(), getStatus: vi.fn() };
  const ctx = { logger: createFakeLogger(), models, wake } as unknown as AppContext;
  registerCoreHandlers(router as unknown as IpcRouter, ctx);
  const call = (channel: string, input: unknown): unknown => {
    const handler = handlers.get(channel);
    if (!handler) throw new Error(`no handler for ${channel}`);
    return handler(input, { role: 'worker', sender: {} });
  };
  return { call };
}

describe('voice:wakeDetected', () => {
  it('tells the wake controller which phrase the worker heard', () => {
    const wake = { handleDetected: vi.fn(), handleStatus: vi.fn(), evaluate: vi.fn() };
    const { call } = register(wake);
    call('voice:wakeDetected', { phrase: 'okay hive' });
    expect(wake.handleDetected).toHaveBeenCalledTimes(1);
    expect(wake.handleDetected).toHaveBeenCalledWith({ phrase: 'okay hive' });
  });

  it('opens the bar for the phrase that is listened for, and not for the one that was listened for before it was changed', () => {
    let phrase = 'okay hive';
    const opened = vi.fn();
    const controller = new WakeWordController({
      getSettings: () => SettingsSchema.parse({ voice: { wakeWord: true } }),
      wakePhrase: () => phrase,
      modelUrl: () => 'beekeeper://app/models/m.tar.gz',
      worker: { run: vi.fn(), stop: vi.fn() },
      publish: vi.fn(),
      setArmed: vi.fn(),
      wake: opened,
      batterySaverOn: () => Promise.resolve(false),
      logger: silentLogger,
    });
    controller.evaluate();
    controller.handleStatus({ state: 'armed' });
    const { call } = register(controller);

    // The worker heard the phrase that it was started with, and the phrase was edited a moment later.
    phrase = 'bee hive';
    controller.evaluate();
    controller.handleStatus({ state: 'armed' });
    call('voice:wakeDetected', { phrase: 'okay hive' });
    expect(opened).not.toHaveBeenCalled();

    call('voice:wakeDetected', { phrase: 'bee hive' });
    expect(opened).toHaveBeenCalledTimes(1);
  });
});
