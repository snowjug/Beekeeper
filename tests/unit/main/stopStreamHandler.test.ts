/**
 * The IPC call of the Stop button of an answer card: it names its card, and the handler hands the card on, so that the answer of that
 * card is the one that is ended (c-cor 121346 F5).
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

function register(assistantService: unknown) {
  const handlers = new Map<string, Handler>();
  const router = {
    handle: (channel: string, handler: Handler) => {
      handlers.set(channel, handler);
    },
  };
  const models = { onProgress: vi.fn(), getStatus: vi.fn() };
  const ctx = { logger: createFakeLogger(), models, assistantService } as unknown as AppContext;
  registerCoreHandlers(router as unknown as IpcRouter, ctx);
  const call = (channel: string, input: unknown): unknown => {
    const handler = handlers.get(channel);
    if (!handler) throw new Error(`no handler for ${channel}`);
    return handler(input, { role: 'assistant', sender: {} });
  };
  return { call };
}

describe('assistant:stopStream', () => {
  it('ends the answer of the card that the button names, and no other', () => {
    const assistantService = { cancelStreams: vi.fn(() => 1) };
    const { call } = register(assistantService);

    call('assistant:stopStream', { cardId: 'answer-7' });

    expect(assistantService.cancelStreams).toHaveBeenCalledTimes(1);
    expect(assistantService.cancelStreams).toHaveBeenCalledWith('answer-7');
  });

  it('asks for the stop of the answer that is being written when it names no card', () => {
    const assistantService = { cancelStreams: vi.fn(() => 1) };
    const { call } = register(assistantService);

    call('assistant:stopStream', {});

    expect(assistantService.cancelStreams).toHaveBeenCalledTimes(1);
    expect(assistantService.cancelStreams).toHaveBeenCalledWith(undefined);
  });
});
