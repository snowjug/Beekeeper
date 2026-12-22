/**
 * The microphone switched off (GU-01): the real permissions, window manager, bar and openers, on windows whose pages
 * ignore all that they are told. What records is a window that was given the microphone and is still there.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WindowRole } from '@shared/windows';
import { createFakeLogger } from '../commands/helpers';

const electron = vi.hoisted(() => {
  type Listener = (...args: unknown[]) => void;
  /** A window whose page does nothing that it is told: it lets go of nothing until it is destroyed. */
  class FakeWindow {
    static all: FakeWindow[] = [];
    url = '';
    given = false;
    visible = false;
    private destroyed = false;
    private readonly listeners = new Map<string, Listener[]>();
    /** What the page was sent, once it had loaded. */
    readonly sent: Array<{ channel: string; payload: unknown }> = [];
    private loaded: Listener = () => undefined;
    readonly webContents = {
      id: FakeWindow.all.length + 1,
      on: (event: string, listener: Listener) => {
        if (event === 'did-finish-load') this.loaded = listener;
      },
      send: (channel: string, payload: unknown) => {
        this.sent.push({ channel, payload });
      },
    };
    finishLoading(): void {
      this.loaded();
    }
    constructor() {
      FakeWindow.all.push(this);
    }
    on(event: string, listener: Listener): void {
      this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
    }
    listenerCount(event: string): number {
      return this.listeners.get(event)?.length ?? 0;
    }
    loadURL(url: string): Promise<void> {
      this.url = url;
      return Promise.resolve();
    }
    isDestroyed(): boolean {
      return this.destroyed;
    }
    destroy(): void {
      this.destroyed = true;
      for (const listener of this.listeners.get('closed') ?? []) listener();
    }
    isVisible(): boolean {
      return this.visible && !this.destroyed;
    }
    show(): void {
      this.visible = true;
    }
    hide(): void {
      this.visible = false;
    }
    focus(): void {}
    isFocused(): boolean {
      return true;
    }
    isMinimized(): boolean {
      return false;
    }
    setBounds(): void {}
    setAlwaysOnTop(): void {}
    setTitleBarOverlay(): void {}
  }
  const display = {
    id: 1,
    bounds: { x: 0, y: 0, width: 1920, height: 1080 },
    workArea: { x: 0, y: 0, width: 1920, height: 1040 },
    scaleFactor: 1,
  };
  const handlers: { request: unknown } = { request: undefined };
  return {
    FakeWindow,
    handlers,
    module: {
      BrowserWindow: FakeWindow,
      nativeTheme: { shouldUseDarkColors: false },
      screen: {
        getAllDisplays: () => [display],
        getPrimaryDisplay: () => display,
        getCursorScreenPoint: () => ({ x: 10, y: 10 }),
      },
      app: { on: () => undefined },
      shell: {},
      session: {
        defaultSession: {
          setPermissionRequestHandler: (handler: unknown) => {
            handlers.request = handler;
          },
          setPermissionCheckHandler: () => undefined,
        },
      },
    },
  };
});
vi.mock('electron', () => electron.module);

const { installSecurity } = await import('@main/security');
const { AssistantController } = await import('@main/windows/assistantController');
const { WindowManager } = await import('@main/windows/manager');
const { MicrophoneGrants, recordsSound, revokeMicrophone } =
  await import('@main/windows/microphone');
const { WindowOpeners } = await import('@main/windows/openers');

type Request = (
  contents: { id: number },
  permission: string,
  callback: (allowed: boolean) => void,
  details: { requestingUrl: string; mediaTypes: string[] },
) => void;

function setup() {
  let allowed = true;
  const logger = createFakeLogger();
  const grants = new MicrophoneGrants();
  const windows = new WindowManager({
    paths: { preloadDir: '/preload' } as never,
    logger,
    dev: false,
    devOrigin: null,
  });
  installSecurity({
    dev: false,
    devOrigin: null,
    logger,
    microphoneAllowed: () => allowed,
    mayRecord: (contents) => recordsSound(windows.roleOf(contents)),
    microphoneGranted: (id) => grants.add(id),
  });
  const assistant = new AssistantController({ windows, logger, hideOnBlur: false });
  const openers = new WindowOpeners(windows);
  const windowOf = (role: WindowRole): InstanceType<typeof electron.FakeWindow> => {
    const win = windows.get(role);
    if (win === undefined) throw new Error(`no ${role} window`);
    return win as unknown as InstanceType<typeof electron.FakeWindow>;
  };
  /** A page asks for the microphone, as getUserMedia does. */
  const askFrom = (win: InstanceType<typeof electron.FakeWindow>): boolean => {
    let answer = false;
    (electron.handlers.request as Request)(win.webContents, 'media', (given) => (answer = given), {
      requestingUrl: win.url,
      mediaTypes: ['audio'],
    });
    win.given ||= answer;
    return answer;
  };
  /** The page of the role asks for the microphone. */
  const ask = (role: WindowRole): boolean => askFrom(windowOf(role));
  const recording = () => electron.FakeWindow.all.filter((win) => win.given && !win.isDestroyed());
  const flush = vi.fn(() => Promise.resolve(true));
  const glow = { hideImmediately: vi.fn(() => true) };
  const tray = { setMicActive: vi.fn() };
  const switchOff = (): void => {
    allowed = false;
    revokeMicrophone({
      windows,
      grants,
      assistant,
      openers,
      glow,
      tray,
      settings: { flush },
      notSaved: 'Not saved.',
    });
  };
  return {
    windows,
    assistant,
    openers,
    windowOf,
    ask,
    askFrom,
    recording,
    switchOff,
    flush,
    glow,
    tray,
  };
}

beforeEach(() => {
  electron.FakeWindow.all = [];
});

describe('the microphone switched off', () => {
  it('ends what records, whatever the pages do, and makes the bar and Settings again without it', () => {
    const w = setup();
    w.windows.ensure('worker');
    w.windows.ensure('dictation');
    w.assistant.preload();
    w.assistant.show({ listen: true, source: 'hotkey' });
    w.openers.openSettings();
    w.openers.openOnboarding();
    const roles = ['worker', 'dictation', 'assistant', 'settings', 'onboarding'] as const;
    for (const role of roles) expect(w.ask(role), role).toBe(true);
    const before = roles.map((role) => w.windowOf(role));
    expect(w.recording()).toHaveLength(5);

    w.switchOff();

    expect(w.recording()).toEqual([]);
    for (const win of before) expect(win.isDestroyed()).toBe(true);
    // c-wire 104802 F1: the page that turned them on is gone, so the glow and the tray are turned off here.
    expect(w.glow.hideImmediately).toHaveBeenCalled();
    expect(w.tray.setMicActive).toHaveBeenCalledWith(false);
    expect(w.windows.get('worker')).toBeUndefined();
    expect(w.windows.get('dictation')).toBeUndefined();
    // The bar is made again, hidden; Settings on the page of the switch, shown; and the welcome window.
    expect(w.assistant.isVisible()).toBe(false);
    expect(w.windowOf('assistant').isVisible()).toBe(false);
    expect(w.windowOf('settings').isVisible()).toBe(true);
    expect(w.windowOf('settings').url).toContain('section=guardian');
    expect(w.windowOf('onboarding').isVisible()).toBe(true);
    // And none of them can have it again.
    for (const role of ['assistant', 'settings', 'onboarding'] as const)
      expect(w.ask(role), role).toBe(false);
    expect(w.recording()).toEqual([]);
  });

  it('leaves the bar and Settings as they are when they were never given it', () => {
    const w = setup();
    w.windows.ensure('worker');
    w.assistant.preload();
    w.assistant.show({ listen: false, source: 'hotkey' });
    w.openers.openSettings();
    expect(w.ask('worker')).toBe(true);
    const bar = w.windowOf('assistant');
    const settings = w.windowOf('settings');

    w.switchOff();

    expect(w.windows.get('worker')).toBeUndefined();
    expect(w.windowOf('assistant')).toBe(bar);
    expect(w.assistant.isVisible()).toBe(true);
    expect(w.windowOf('settings')).toBe(settings);
    expect(electron.FakeWindow.all).toHaveLength(3);
  });

  // c-cor 103108 F1: a page of another window was given it, and the switch never destroyed that window.
  it('gives it to no page but those of the windows that record, whatever address they show', () => {
    const w = setup();
    const others = (['circle', 'edgeGlow', 'studio'] as const).map((role) => {
      w.windows.ensure(role);
      return w.windowOf(role);
    });
    others.push(w.windows.createExtra('pin') as unknown as (typeof others)[number]);
    // And a page that is none of the windows of the app.
    others.push(new electron.FakeWindow());
    for (const win of others) {
      expect(w.askFrom(win), win.url).toBe(false);
      // As a page of it could write its address (history.pushState).
      win.url = 'beekeeper://app/assistant/index.html';
      expect(w.askFrom(win), win.url).toBe(false);
    }
    expect(w.recording()).toEqual([]);
  });

  // c-win 105537 F2: the page that asked was destroyed with the answer that said the switch could not be saved.
  it.each([
    ['says that the switch could not be saved on the Settings page that is made again', false],
    ['says nothing when it was saved', true],
  ])('%s', async (_name, saved) => {
    const w = setup();
    w.flush.mockResolvedValue(saved);
    w.openers.openSettings();
    w.ask('settings');

    w.switchOff();
    w.windowOf('settings').finishLoading();
    await Promise.resolve();

    expect(w.windowOf('settings').sent.filter(({ channel }) => channel === 'toast:show')).toEqual(
      saved
        ? []
        : [
            {
              channel: 'toast:show',
              payload: {
                title: 'Could not save that setting',
                message: 'Not saved.',
                tone: 'error',
              },
            },
          ],
    );
  });

  it('takes it from a page that is made anew only when that page was given it', () => {
    const w = setup();
    w.openers.openSettings();
    w.ask('settings');
    w.windowOf('settings').destroy();
    w.openers.openSettings();
    const fresh = w.windowOf('settings');

    w.switchOff();

    expect(w.windowOf('settings')).toBe(fresh);
  });
});
