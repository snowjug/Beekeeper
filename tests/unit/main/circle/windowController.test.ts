import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Logger } from '@shared/logger';

const display = {
  id: 1,
  bounds: { x: 0, y: 0, width: 1280, height: 720 },
  workArea: { x: 0, y: 0, width: 1280, height: 680 },
  scaleFactor: 1.5,
};

vi.mock('electron', () => ({
  nativeImage: { createFromBuffer: () => ({ getSize: () => ({ width: 1920, height: 1080 }) }) },
  screen: {
    getAllDisplays: () => [display],
    getCursorScreenPoint: () => ({ x: 10, y: 10 }),
    getPrimaryDisplay: () => display,
    on: vi.fn(),
  },
}));

const capture = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock('@main/capture/screen', () => ({
  captureDisplay: (...args: unknown[]): Promise<unknown> =>
    capture.run(...args) as Promise<unknown>,
}));

const { CircleWindowController } = await import('@main/circle/windowController');

class FakeWindow {
  visible = false;
  focused = true;
  readonly listeners = new Map<string, Array<() => void>>();
  readonly show = vi.fn(() => {
    this.visible = true;
  });
  readonly hide = vi.fn(() => {
    this.visible = false;
  });
  readonly focus = vi.fn();
  readonly setBounds = vi.fn();
  readonly setAlwaysOnTop = vi.fn();

  on(event: string, listener: () => void): this {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
    return this;
  }

  isVisible(): boolean {
    return this.visible;
  }

  isFocused(): boolean {
    return this.focused;
  }

  emit(event: string): void {
    for (const listener of this.listeners.get(event) ?? []) listener();
  }
}

const loggerError = vi.fn();
const logger: Logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: loggerError };

function setup(
  options: {
    idleDestroyMs?: number;
    cancelOnBlur?: boolean;
    capture?: NonNullable<ConstructorParameters<typeof CircleWindowController>[0]['capture']>;
  } = {},
) {
  let current: FakeWindow | undefined;
  const created: FakeWindow[] = [];
  const events: string[] = [];
  const send = vi.fn((_role: string, channel: string) => {
    events.push(channel);
  });
  const windows = {
    ensure: vi.fn(() => {
      if (!current) {
        current = new FakeWindow();
        created.push(current);
        events.push('window-created');
      }
      return current;
    }),
    get: () => current,
    whenLoaded: () => Promise.resolve(),
    send,
    destroy: vi.fn(() => {
      current = undefined;
      events.push('window-destroyed');
    }),
  };
  const service = {
    register: vi.fn(() => ({ id: 'session-1' })),
    end: vi.fn(),
  };
  const controller = new CircleWindowController({
    windows: windows as never,
    service: service as never,
    logger,
    clearScreen: () => false,
    notify: vi.fn(),
    ...options,
  });
  return { controller, windows, service, created, events, send };
}

/** Opens the overlay: the renderer confirms the frozen frame, then the window is shown. */
async function open(controller: InstanceType<typeof CircleWindowController>): Promise<void> {
  const opening = controller.toggle('test');
  await vi.advanceTimersByTimeAsync(0);
  controller.markReady('session-1');
  await opening;
}

describe('CircleWindowController window lifetime', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T10:00:00Z'));
    capture.run.mockReset();
    capture.run.mockImplementation(() =>
      Promise.resolve({ image: {}, width: 1920, height: 1080, scaleFactor: 1.5, display }),
    );
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('takes the picture that it is given to take, which app.ts makes to black out what Settings > Guardian says', async () => {
    const taken = vi.fn(() =>
      Promise.resolve({ image: {}, width: 1920, height: 1080, scaleFactor: 1.5, display }),
    );
    const { controller, service } = setup({ capture: taken as never });
    await open(controller);
    expect(taken).toHaveBeenCalledWith(display);
    expect(capture.run).not.toHaveBeenCalled();
    expect(service.register).toHaveBeenCalledOnce();
  });

  it('creates nothing until the hotkey is used', () => {
    const { windows } = setup();
    expect(windows.ensure).not.toHaveBeenCalled();
  });

  it('starts creating the window before the screenshot has finished', async () => {
    const { controller, events } = setup();
    let finishCapture: (value: unknown) => void = () => undefined;
    capture.run.mockImplementation(
      () =>
        new Promise((resolve) => {
          finishCapture = resolve;
        }),
    );
    const opening = controller.toggle('hotkey');
    await vi.advanceTimersByTimeAsync(0);
    expect(events).toEqual(['window-created']);

    finishCapture({ image: {}, width: 1920, height: 1080, scaleFactor: 1.5, display });
    await vi.advanceTimersByTimeAsync(0);
    controller.markReady('session-1');
    await opening;
    expect(controller.isOpen()).toBe(true);
  });

  it('shows the overlay on the display bounds once the renderer is ready', async () => {
    const { controller, created } = setup();
    await open(controller);
    const win = created[0];
    expect(win?.show).toHaveBeenCalledOnce();
    expect(win?.setBounds).toHaveBeenCalledWith(display.bounds);
    expect(win?.setAlwaysOnTop).toHaveBeenCalledWith(true, 'screen-saver');
  });

  it('keeps the hidden window for the next use, then destroys it after the idle time', async () => {
    const { controller, windows, created } = setup({ idleDestroyMs: 5_000 });
    await open(controller);
    controller.cancel('api');
    controller.acknowledgeClosed();
    expect(created[0]?.hide).toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(4_900);
    expect(windows.destroy).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    expect(windows.destroy).toHaveBeenCalledWith('circle');
  });

  it('does not destroy the window while it is in use or when it is used again in time', async () => {
    const { controller, windows, created } = setup({ idleDestroyMs: 5_000 });
    await open(controller);
    controller.acknowledgeClosed();
    await vi.advanceTimersByTimeAsync(3_000);

    await open(controller);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(windows.destroy).not.toHaveBeenCalled();
    expect(created).toHaveLength(1);
  });

  it('wires blur handling again on the window it creates after a destroy', async () => {
    const { controller, created, events } = setup({ idleDestroyMs: 1_000 });
    await open(controller);
    controller.acknowledgeClosed();
    await vi.advanceTimersByTimeAsync(1_100);
    expect(events).toContain('window-destroyed');

    await open(controller);
    expect(created).toHaveLength(2);
    expect(created[1]?.listeners.get('blur')).toHaveLength(1);
    expect(created[1]?.show).toHaveBeenCalledOnce();

    // Losing focus on the new window cancels the overlay, like on the first one.
    vi.setSystemTime(Date.now() + 2_000);
    created[1]!.focused = false;
    created[1]!.emit('blur');
    await vi.advanceTimersByTimeAsync(700);
    expect(events).toContain('circle:cancel');
  });

  it('closes cleanly and reports the failure when the screenshot cannot be taken', async () => {
    const { controller, service } = setup();
    capture.run.mockImplementation(() => Promise.reject(new Error('Windows refused')));
    await controller.toggle('hotkey');
    expect(controller.isOpen()).toBe(false);
    expect(service.end).toHaveBeenCalled();
    expect(loggerError).toHaveBeenCalled();
  });

  it('writes what kind of failure the start had, and not its words, which can hold a path', async () => {
    const { controller } = setup();
    loggerError.mockClear();
    capture.run.mockImplementation(() =>
      Promise.reject(new RangeError('Cannot capture C:\\Users\\Priya\\quietly\\tango')),
    );
    await controller.toggle('hotkey');
    expect(loggerError).toHaveBeenCalledWith(
      'Circle to Search failed to start',
      expect.stringMatching(/^RangeError(?: \||$)/),
    );
    expect(JSON.stringify(loggerError.mock.calls)).not.toMatch(/Priya|quietly|tango/);
  });

  it('lets go of the capture when its window is closed from outside (Alt+F4), and opens again at the next hotkey', async () => {
    const { controller, windows, service, created } = setup();
    await open(controller);
    expect(controller.isOpen()).toBe(true);
    expect(service.end).not.toHaveBeenCalled();

    // The window is gone, and with it the page that would have said that the overlay is over: nothing else frees the picture.
    windows.destroy();
    created[0]?.emit('closed');
    expect(service.end).toHaveBeenCalledTimes(1);
    expect(controller.isOpen()).toBe(false);

    // The next hotkey is a new overlay, and not the end of one that is not there.
    await open(controller);
    expect(created).toHaveLength(2);
    expect(service.register).toHaveBeenCalledTimes(2);
    expect(controller.isOpen()).toBe(true);
  });

  it('lets go of the capture at once when the window is closed from outside while the overlay is closing, and only once', async () => {
    const { controller, windows, service, created } = setup();
    await open(controller);
    controller.cancel('api');
    windows.destroy();
    created[0]?.emit('closed');
    expect(service.end).toHaveBeenCalledTimes(1);
    expect(controller.isOpen()).toBe(false);
    // The timer that waited for the page to say that it is over is gone with the window.
    await vi.advanceTimersByTimeAsync(1_000);
    expect(service.end).toHaveBeenCalledTimes(1);
  });

  it('has nothing to let go of when its window closes while no overlay is open', async () => {
    const { controller, service, created } = setup();
    await open(controller);
    controller.cancel('api');
    controller.acknowledgeClosed();
    service.end.mockClear();
    created[0]?.emit('closed');
    expect(service.end).not.toHaveBeenCalled();
    expect(controller.isOpen()).toBe(false);
  });
});
