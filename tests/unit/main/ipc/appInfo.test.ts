/**
 * What a window is told of the app when it starts (`app:info`): the look of the interface (UX-17), from the one place that counts it, so that what the window is told when it starts is what the events after it
 * follow, and a window that starts while the look changes can tell which of the two is the newer.
 */
import { describe, expect, it, vi } from 'vitest';
import { createAppearance } from '@main/appearance';
import type { AppContext } from '@main/context';
import type { IpcRouter } from '@main/ipc/router';
import type { AppInfo } from '@shared/ipc/types';

vi.mock('electron', () => ({
  app: { getVersion: () => '1.2.3' },
  clipboard: {},
  shell: {},
}));

const { registerCoreHandlers } = await import('@main/ipc/handlers');

type Handler = (input: unknown, caller: unknown) => unknown;

function world() {
  const state = { dark: true, accent: '#ffb300' };
  const appearance = createAppearance({
    accent: () => state.accent,
    dark: () => state.dark,
    publish: () => undefined,
  });
  const handlers = new Map<string, Handler>();
  const router = {
    handle: (channel: string, handler: Handler) => handlers.set(channel, handler),
  };
  const ctx = {
    logger: { scope: () => ({}) },
    models: { onProgress: vi.fn() },
    windows: { materialFor: () => 'mica', osBuild: 26100 },
    appearance,
    packaged: true,
    dev: false,
    portable: false,
    paths: { userData: '/data' },
  };
  registerCoreHandlers(router as unknown as IpcRouter, ctx as unknown as AppContext);
  const info = (): AppInfo => {
    const handler = handlers.get('app:info');
    if (handler === undefined) throw new Error('app:info has no handler');
    return handler(undefined, { role: 'pin' }) as AppInfo;
  };
  return { state, appearance, info };
}

describe('what a window is told of the app when it starts', () => {
  it('has the scheme, the accent and the number of that look, from the one place that counts them', () => {
    const { info, state, appearance } = world();
    state.dark = false;
    state.accent = '#2ea96b';
    const first = info();
    expect(first).toMatchObject({ theme: 'light', accent: '#2ea96b' });
    expect(first.appearanceSeq).toBe(appearance.current().seq);
    state.accent = '#ff5a5f';
    const second = info();
    expect(second.accent).toBe('#ff5a5f');
    expect(second.appearanceSeq).toBeGreaterThan(first.appearanceSeq);
    expect(info().appearanceSeq).toBe(second.appearanceSeq);
  });

  it('is the honey of the brand in the dark scheme for a fresh install, and says what else it did before', () => {
    const { info } = world();
    expect(info()).toEqual({
      name: 'Beekeeper',
      version: '1.2.3',
      platform: process.platform,
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      isPackaged: true,
      isDev: false,
      portable: false,
      material: 'mica',
      theme: 'dark',
      accent: '#ffb300',
      appearanceSeq: 1,
      role: 'pin',
      osBuild: 26100,
      userDataPath: '/data',
    });
  });
});
