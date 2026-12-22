import { describe, expect, it, vi } from 'vitest';
import { viewFor } from '@shared/settingsViews';
import { WINDOW_ROLES, type WindowRole } from '@shared/windows';
import { createFakeLogger, loggedText } from '../commands/helpers';
import { loadedView, NEVER_GIVEN } from '../../support/loadedSettings';

const electron = vi.hoisted(() => {
  /** A window that keeps what it is sent, and finishes loading when the test says so. */
  class FakeWindow {
    private static made = 0;
    /** Run while the next window is being made, as the message loop that Electron may run inside its constructor would. */
    static whileMade: (() => void) | null = null;
    static readonly instances: FakeWindow[] = [];
    readonly sent: Array<{ channel: string; payload: unknown }> = [];
    private readonly listeners = new Map<string, () => void>();
    private readonly windowListeners = new Map<string, () => void>();
    private readonly afterLoad: Array<() => void> = [];
    private destroyed = false;
    loading = true;
    readonly webContents = {
      id: (FakeWindow.made += 1),
      on: (event: string, listener: () => void) => {
        this.listeners.set(event, listener);
      },
      once: (_event: string, listener: () => void) => {
        this.afterLoad.push(listener);
      },
      isLoading: () => this.loading,
      send: (channel: string, payload: unknown) => {
        this.sent.push({ channel, payload });
      },
    };
    constructor() {
      FakeWindow.instances.push(this);
      const during = FakeWindow.whileMade;
      FakeWindow.whileMade = null;
      during?.();
    }
    on(event: string, listener: () => void): void {
      this.windowListeners.set(event, listener);
    }
    isDestroyed(): boolean {
      return this.destroyed;
    }
    destroy(): void {
      this.destroyed = true;
    }
    /** It is destroyed, and its end is told later (`close` tells it). */
    endLate(): void {
      this.destroy();
    }
    /** The process of its page dies. */
    crash(): void {
      const listener = this.listeners.get('render-process-gone') as
        ((event: object, details: { reason: string }) => void) | undefined;
      listener?.({}, { reason: 'crashed' });
    }
    /** The user closes the window: it is gone, and the manager is told. */
    close(): void {
      this.destroyed = true;
      this.windowListeners.get('closed')?.();
    }
    loadURL(): Promise<void> {
      return Promise.resolve();
    }
    finishLoading(): void {
      this.loading = false;
      this.listeners.get('did-finish-load')?.();
      for (const run of this.afterLoad.splice(0)) run();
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

describe('a window that is asked for while it is being made', () => {
  it('is one window: the one registered first stays, and the other is destroyed', () => {
    const { manager, windowOf } = setup();
    const before = electron.FakeWindow.instances.length;
    let inner: unknown;
    electron.FakeWindow.whileMade = () => {
      inner = manager.ensure('assistant');
    };
    const outer = manager.ensure('assistant');
    expect(outer).toBe(inner);
    expect(manager.get('assistant')).toBe(inner);
    const made = electron.FakeWindow.instances.slice(before);
    expect(made.filter((win) => !win.isDestroyed())).toEqual([inner]);
    expect(made).toHaveLength(2);
    windowOf('assistant').finishLoading();
    manager.send('assistant', 'assistant:hide', { reason: 'api' });
    expect(windowOf('assistant').sent).toEqual([
      { channel: 'assistant:hide', payload: { reason: 'api' } },
    ]);
  });
});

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
    const theme = { theme: 'dark', accent: '#ffb300', seq: 1 } as const;
    manager.broadcast('theme:changed', theme);
    expect(windowOf('worker').sent).toHaveLength(1);
    expect(windowOf('worker').sent[0]?.payload).toBe(theme);
  });
});

describe('what the pinned screenshots are sent: they are windows of a role that exists many times, made one by one', () => {
  const look = { theme: 'dark', accent: '#2ea96b', seq: 3 } as const;
  const pin = (manager: InstanceType<typeof WindowManager>) =>
    manager.createExtra('pin') as unknown as InstanceType<typeof electron.FakeWindow>;

  it('is the colours of the interface, to every pin that is open and to the window of each role: a pin that was made before the accent was chosen follows it', () => {
    const { manager, windowOf } = setup();
    manager.ensure('assistant');
    windowOf('assistant').finishLoading();
    const first = pin(manager);
    const second = pin(manager);
    first.finishLoading();
    second.finishLoading();
    manager.broadcast('theme:changed', look);
    const told = [{ channel: 'theme:changed', payload: look }];
    expect(windowOf('assistant').sent).toEqual(told);
    expect(first.sent).toEqual(told);
    expect(second.sent).toEqual(told);
  });

  it('is not sent to a pin that was closed, and does not keep one that is closed', () => {
    const { manager } = setup();
    const first = pin(manager);
    const second = pin(manager);
    first.finishLoading();
    second.finishLoading();
    second.close();
    manager.broadcast('theme:changed', look);
    manager.broadcast('theme:changed', { ...look, seq: 4 });
    expect(first.sent.map((event) => event.payload)).toEqual([look, { ...look, seq: 4 }]);
    expect(second.sent).toEqual([]);
  });

  it('waits for a pin whose page is still loading, and tells it once it has loaded, in the order in which the looks were made', () => {
    const { manager } = setup();
    const loading = pin(manager);
    manager.broadcast('theme:changed', look);
    manager.broadcast('theme:changed', { ...look, seq: 4 });
    expect(loading.sent).toEqual([]);
    loading.finishLoading();
    expect(loading.sent.map((event) => event.payload)).toEqual([look, { ...look, seq: 4 }]);
  });

  it('is nothing that is not for every window: the settings are not told to a pinned screenshot, which does not read them', () => {
    const { manager } = setup();
    const shot = pin(manager);
    shot.finishLoading();
    manager.broadcast('settings:changed', view);
    expect(shot.sent).toEqual([]);
  });
});

describe('a page that is gone', () => {
  it('keeps the newer window of a role when the end of the older one is told late', () => {
    const { manager, windowOf } = setup();
    manager.ensure('assistant');
    const old = windowOf('assistant');
    old.finishLoading();
    old.endLate();
    manager.ensure('assistant');
    const fresh = windowOf('assistant');
    expect(fresh).not.toBe(old);
    // The new page has not loaded: what it is told waits for it.
    manager.send('assistant', 'settings:changed', view);
    expect(fresh.sent).toEqual([]);
    old.close();
    expect(manager.get('assistant')).toBe(fresh);
    expect(manager.roleOf(fresh.webContents as never)).toBe('assistant');
    fresh.finishLoading();
    expect(fresh.sent.map((event) => event.channel)).toEqual(['settings:changed']);
  });

  it('takes nothing from a window that was replaced: a late load, the end of its process or of itself', () => {
    const { manager, windowOf } = setup();
    const gone: WindowRole[] = [];
    manager.onGone((role) => gone.push(role));
    manager.ensure('assistant');
    const old = windowOf('assistant');
    old.finishLoading();
    old.endLate();
    manager.ensure('assistant');
    const fresh = windowOf('assistant');
    old.finishLoading();
    manager.send('assistant', 'settings:changed', view);
    expect(fresh.sent).toEqual([]);
    fresh.finishLoading();
    // c-win 105537 F1: Windows tells the end of the old page's process after the new one has loaded.
    old.crash();
    old.close();
    manager.send('assistant', 'settings:changed', view);
    expect(fresh.sent).toHaveLength(2);
    expect(gone).toEqual([]);
  });

  it('is told to whoever asked, when its process dies and when its window is closed', () => {
    const { manager, windowOf } = setup();
    const gone: WindowRole[] = [];
    const stop = manager.onGone((role) => gone.push(role));
    manager.ensure('assistant');
    manager.ensure('settings');
    windowOf('assistant').crash();
    windowOf('settings').close();
    expect(gone).toEqual(['assistant', 'settings']);
    stop();
    windowOf('assistant').crash();
    expect(gone).toHaveLength(2);
  });
});
