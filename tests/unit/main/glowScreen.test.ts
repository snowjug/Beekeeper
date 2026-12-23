/** The listening glow goes on the screen of the bar that listens, not on whichever screen the pointer is on. */
import { describe, expect, it, vi } from 'vitest';
import type { AppContext } from '@main/context';
import type { IpcRouter } from '@main/ipc/router';
import { createFakeLogger } from './commands/helpers';

const screenAt = (x: number) => ({
  id: x,
  bounds: { x, y: 0, width: 800, height: 600 },
  workArea: { x, y: 0, width: 800, height: 560 },
  scaleFactor: 1,
});
const pointers = screenAt(0);
const bars = screenAt(800);

vi.mock('electron', () => ({
  app: { getVersion: () => '1.0.0' },
  clipboard: { writeText: vi.fn() },
  nativeTheme: { shouldUseDarkColors: false },
  screen: {
    getAllDisplays: () => [pointers, bars],
    getCursorScreenPoint: () => ({ x: 10, y: 10 }),
    getPrimaryDisplay: () => pointers,
  },
  shell: { openExternal: vi.fn(), openPath: vi.fn() },
}));

const { registerCoreHandlers } = await import('@main/ipc/handlers');

function glowOn(barScreen: typeof bars | null): unknown {
  const handlers = new Map<string, (input: unknown, caller: unknown) => unknown>();
  const router = {
    handle: (channel: string, handler: (input: unknown, caller: unknown) => unknown) =>
      handlers.set(channel, handler),
  };
  const show = vi.fn();
  const ctx = {
    logger: createFakeLogger(),
    models: { onProgress: vi.fn(), getStatus: vi.fn() },
    assistant: { display: () => barScreen },
    edgeGlow: { show, hide: vi.fn() },
  } as unknown as AppContext;
  registerCoreHandlers(router as unknown as IpcRouter, ctx);
  handlers.get('glow:set')?.({ active: true }, { role: 'assistant', sender: {} });
  return show.mock.calls[0]?.[0];
}

describe('glow:set', () => {
  it('lights the screen that the bar is on', () => {
    expect(glowOn(bars)).toBe(bars);
  });

  it('lights the screen under the pointer while the bar is not up', () => {
    expect(glowOn(null)).toEqual(pointers);
  });
});
