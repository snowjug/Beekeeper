import { describe, expect, it, vi } from 'vitest';
import { viewFor } from '@shared/settingsViews';
import { WINDOW_ROLES, type WindowRole } from '@shared/windows';
import { createFakeLogger, loggedText } from '../commands/helpers';
import { loadedView, NEVER_GIVEN } from '../../support/loadedSettings';

const electron = vi.hoisted(() => {
  /** A window that keeps what it is sent, and finishes loading when the test says so. */
  class FakeWindow {
    private static made = 0;
    readonly sent: Array<{ channel: string; payload: unknown }> = [];
    private readonly listeners = new Map<string, () => void>();
    readonly webContents = {
      id: (FakeWindow.made += 1),
      on: (event: string, listener: () => void) => {
        this.listeners.set(event, listener);
      },
      send: (channel: string, payload: unknown) => {
        this.sent.push({ channel, payload });
      },
    };
    on(): void {}
    isDestroyed(): boolean {
      return false;
    }
    destroy(): void {}
    loadURL(): Promise<void> {
      return Promise.resolve();
    }
    finishLoading(): void {
      this.listeners.get('did-finish-load')?.();
    }
  }
  return {
    FakeWindow,
    module: { BrowserWindow: FakeWindow, nativeTheme: { shouldUseDarkColors: false } },
  };
});
vi.mock('electron', () => electron.module);

const { WindowManager } = await import('@main/windows/manager');

const view = loadedView();
/** The windows whose page reads the settings: the others are told nothing of them. */
const READERS: readonly WindowRole[] = ['assistant', 'circle', 'onboarding', 'settings', 'studio'];

function setup() {
  const logger = createFakeLogger();
  const manager = new WindowManager({
    paths: { preloadDir: '/preload' } as never,
    logger,
    dev: false,
    devOrigin: null,
  });
  const windowOf = (role: WindowRole): InstanceType<typeof electron.FakeWindow> =>
    manager.get(role) as unknown as InstanceType<typeof electron.FakeWindow>;
  return { manager, logger, windowOf };
}

describe('what the windows are sent when the settings change', () => {
  it('is, for each window that reads the settings, the part of them that it is given, and for none but the settings window the whole; the other windows are sent nothing', () => {
    const { manager, windowOf } = setup();
    for (const role of WINDOW_ROLES) {
      manager.ensure(role);
      windowOf(role).finishLoading();
    }
    manager.broadcast('settings:changed', view);
    for (const role of WINDOW_ROLES) {
      if (!READERS.includes(role)) {
        expect(windowOf(role).sent, role).toEqual([]);
        continue;
      }
      expect(windowOf(role).sent, role).toEqual([
        { channel: 'settings:changed', payload: viewFor(role, view) },
      ]);
      if (role === 'settings') continue;
      const text = JSON.stringify(windowOf(role).sent).toLowerCase();
      for (const word of NEVER_GIVEN)
        expect(text, `${role}: ${word}`).not.toContain(word.toLowerCase());
    }
  });

  it('is the same part when the page of the window is still loading: it is what is delivered once it has loaded', () => {
    const { manager, windowOf } = setup();
    manager.ensure('assistant');
    manager.send('assistant', 'settings:changed', view);
    expect(windowOf('assistant').sent).toEqual([]);
    windowOf('assistant').finishLoading();
    expect(windowOf('assistant').sent).toEqual([
      { channel: 'settings:changed', payload: viewFor('assistant', view) },
    ]);
  });

  it('is nothing at all, and the log says so, when what is sent as the settings is not the whole view', () => {
    const { manager, logger, windowOf } = setup();
    manager.ensure('assistant');
    windowOf('assistant').finishLoading();
    manager.send('assistant', 'settings:changed', viewFor('assistant', view) as never);
    expect(windowOf('assistant').sent).toEqual([]);
    expect(loggedText(logger)).toContain(
      'Refused to send settings:changed to the assistant window',
    );
  });

  it('leaves what is not the settings as it is', () => {
    const { manager, windowOf } = setup();
    manager.ensure('worker');
    windowOf('worker').finishLoading();
    const theme = { theme: 'dark' } as const;
    manager.broadcast('theme:changed', theme);
    expect(windowOf('worker').sent).toHaveLength(1);
    expect(windowOf('worker').sent[0]?.payload).toBe(theme);
  });
});
