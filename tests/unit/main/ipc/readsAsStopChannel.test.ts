/**
 * The IPC call by which the assistant bar asks whether the commands read the words that were said to the question of a task as a stop (`assistant:readsAsStop`): it is answered by the
 * assistant service, which asks the commands, and for no window but the bar (c-sec 094931 F2).
 */
import { describe, expect, it, vi } from 'vitest';
import { canInvoke } from '@shared/ipc/channels';
import type { AppContext } from '@main/context';
import { validateInvoke } from '@main/ipc/validate';
import type { IpcRouter } from '@main/ipc/router';

vi.mock('electron', () => ({
  app: { getVersion: () => '1.0.0' },
  clipboard: { writeText: vi.fn() },
  nativeTheme: { shouldUseDarkColors: false },
  screen: {},
  shell: { openExternal: vi.fn(), openPath: vi.fn() },
}));

const { registerCoreHandlers } = await import('@main/ipc/handlers');

type Handler = (input: unknown, caller: unknown) => unknown;

function register(readsAsStop: (text: string) => boolean) {
  const handlers = new Map<string, Handler>();
  const router = {
    handle: (channel: string, handler: Handler) => {
      handlers.set(channel, handler);
    },
  };
  const ctx = {
    logger: {},
    models: { onProgress: vi.fn(), getStatus: vi.fn() },
    assistantService: { readsAsStop },
  } as unknown as AppContext;
  registerCoreHandlers(router as unknown as IpcRouter, ctx);
  return (text: string): unknown => {
    const handler = handlers.get('assistant:readsAsStop');
    if (!handler) throw new Error('no handler for assistant:readsAsStop');
    return handler({ text }, { role: 'assistant', sender: {} });
  };
}

describe('assistant:readsAsStop', () => {
  it('answers with what the assistant service makes of the words, and asks it of those words', () => {
    const asked: string[] = [];
    const ask = register((text) => {
      asked.push(text);
      return text === 'रूको';
    });
    expect(ask('रूको')).toBe(true);
    expect(ask('yes')).toBe(false);
    expect(asked).toEqual(['रूको', 'yes']);
  });

  it('is for the assistant bar and for no other window', () => {
    expect(canInvoke('assistant', 'assistant:readsAsStop')).toBe(true);
    for (const role of [
      'settings',
      'circle',
      'studio',
      'onboarding',
      'pin',
      'dictation',
    ] as const) {
      expect(canInvoke(role, 'assistant:readsAsStop'), role).toBe(false);
    }
  });

  it('takes the words and nothing else, and not words that are longer than a request may be', () => {
    expect(validateInvoke('assistant:readsAsStop', { text: 'stop' }).ok).toBe(true);
    expect(validateInvoke('assistant:readsAsStop', { text: '' }).ok).toBe(true);
    for (const input of [
      {},
      { text: 3 },
      { text: 'a'.repeat(2001) },
      undefined,
      { text: 'stop', extra: 1 },
    ]) {
      expect(validateInvoke('assistant:readsAsStop', input).ok, JSON.stringify(input)).toBe(false);
    }
  });
});
