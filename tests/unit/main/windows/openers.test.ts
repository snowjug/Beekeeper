/** The settings window: opened on a page, the dashboard in full screen, and what its page is told of full screen (UX-10). */
import { describe, expect, it, vi, type Mock } from 'vitest';
import type { WindowManager } from '@main/windows/manager';
import { WindowOpeners } from '@main/windows/openers';

vi.mock('@main/windows/assistantController', () => ({
  displayUnderCursor: () => ({}),
  toDisplayLike: () => ({
    id: 1,
    bounds: { x: 0, y: 0, width: 1920, height: 1080 },
    workArea: { x: 0, y: 0, width: 1920, height: 1040 },
    scaleFactor: 1,
  }),
}));

function fakeWindow() {
  const listeners = new Map<string, Array<() => void>>();
  let full = false;
  let visible = false;
  return {
    on: (event: string, listener: () => void) => {
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
    },
    setFullScreen: vi.fn((on: boolean) => {
      if (on === full) return;
      full = on;
      for (const listener of listeners.get(on ? 'enter-full-screen' : 'leave-full-screen') ?? []) {
        listener();
      }
    }),
    isFullScreen: () => full,
    isMinimized: () => false,
    isVisible: () => visible,
    setBounds: vi.fn(),
    show: () => {
      visible = true;
    },
    focus: vi.fn(),
  };
}

type Send = Mock<(role: string, channel: string, payload: unknown) => void>;

function setup() {
  let win: ReturnType<typeof fakeWindow> | undefined;
  const send: Send = vi.fn<(role: string, channel: string, payload: unknown) => void>();
  const ensure = vi.fn((_role: string, _query?: string) => (win ??= fakeWindow()));
  const windows = {
    get: () => win,
    ensure,
    send,
    updateTitleBarOverlays: vi.fn(),
  } as unknown as WindowManager;
  return {
    openers: new WindowOpeners(windows),
    ensure,
    send,
    window: () => win,
    close: () => {
      win = undefined;
    },
  };
}

const told = (send: Send) =>
  send.mock.calls.filter(([, channel]) => channel === 'window:fullScreenChanged');

describe('the dashboard', () => {
  it('opens the settings window on it, in full screen, after the window is shown', () => {
    const { openers, ensure, send, window } = setup();
    openers.openDashboard();
    expect(ensure).toHaveBeenCalledWith('settings', 'section=dashboard');
    const win = window();
    expect(win?.isVisible()).toBe(true);
    expect(win?.isFullScreen()).toBe(true);
    // Sized first, then full screen: a size that is set after would take it out of it.
    expect(win?.setBounds.mock.invocationCallOrder[0]).toBeLessThan(
      win?.setFullScreen.mock.invocationCallOrder[0] ?? 0,
    );
    expect(told(send)).toEqual([['settings', 'window:fullScreenChanged', { fullScreen: true }]]);
  });

  it('takes a window that is open to it and into full screen', () => {
    const { openers, send, window } = setup();
    openers.openSettings('voice');
    openers.openDashboard();
    expect(send).toHaveBeenCalledWith('settings', 'settings:navigate', { section: 'dashboard' });
    expect(window()?.isFullScreen()).toBe(true);
    // The window is told of full screen once for each change, however often it was opened.
    expect(told(send)).toHaveLength(1);
  });
});

describe('full screen of the settings window', () => {
  it('is put on and taken off, and said, and nothing without the window', () => {
    const { openers, send, window, close } = setup();
    expect(openers.fullScreen(true)).toBe(false);
    openers.openSettings();
    expect(openers.fullScreen()).toBe(false);
    expect(openers.fullScreen(true)).toBe(true);
    expect(openers.fullScreen()).toBe(true);
    window()?.setFullScreen(false);
    expect(told(send).map(([, , payload]) => payload)).toEqual([
      { fullScreen: true },
      { fullScreen: false },
    ]);
    close();
    expect(openers.fullScreen()).toBe(false);
  });
});
