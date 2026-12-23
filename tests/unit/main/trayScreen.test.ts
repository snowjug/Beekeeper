/**
 * GU-02: the tray shows that a task is working the screen. The icon gets a dot, the hover text says so and the menu can stop the task; the state comes from the tasks of the Queen. Electron is a fake.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { trackScreenUse } from '@main/screenIndicator';
import { withDot } from '@main/trayDot';
import type { TaskView } from '@shared/hive/task';
import { createFakeLogger } from './commands/helpers';

interface MenuItem {
  label?: string;
  click?: () => void;
}

const shown = vi.hoisted(() => ({
  tooltips: [] as string[],
  menus: [] as unknown[][],
  images: [] as unknown[],
}));

vi.mock('electron', () => ({
  Tray: class {
    on = vi.fn();
    setImage = (image: unknown): void => {
      shown.images.push(image);
    };
    setToolTip = (text: string): void => {
      shown.tooltips.push(text);
    };
    setContextMenu = vi.fn();
    isDestroyed = (): boolean => false;
    destroy = vi.fn();
  },
  Menu: {
    buildFromTemplate: (template: unknown[]): object => {
      shown.menus.push(template);
      return {};
    },
  },
  nativeImage: {
    createFromPath: (path: string) => ({
      path,
      isEmpty: () => false,
      getSize: () => ({ width: 16, height: 16 }),
      toBitmap: () => Buffer.alloc(16 * 16 * 4),
    }),
    createFromBitmap: (bitmap: Buffer, size: object) => ({ painted: bitmap, size }),
  },
}));

const { TrayController } = await import('@main/tray');

function trayWith(stopScreen?: () => void, stopRecording?: () => void) {
  shown.tooltips.length = 0;
  shown.menus.length = 0;
  shown.images.length = 0;
  const tray = new TrayController({
    assetsDir: 'assets',
    actions: {
      toggleAssistant: vi.fn(),
      openCircle: vi.fn(),
      captureScreen: vi.fn(),
      startDictation: vi.fn(),
      openNotes: vi.fn(),
      openTimers: vi.fn(),
      openSettings: vi.fn(),
      setStartWithWindows: vi.fn(),
      checkForUpdates: vi.fn(),
      quit: vi.fn(),
      ...(stopScreen === undefined ? {} : { stopScreen }),
      ...(stopRecording === undefined ? {} : { stopRecording }),
    },
    startWithWindows: () => false,
    assistantHotkey: () => 'Ctrl+Shift+Space',
    version: '1.0.0',
    logger: createFakeLogger(),
  });
  tray.create();
  const labels = (): Array<string | undefined> =>
    (shown.menus.at(-1) as MenuItem[]).map((item) => item.label);
  return { tray, labels };
}

const painted = (): boolean => (shown.images.at(-1) as { painted?: Buffer }).painted !== undefined;

describe('the tray while a task runs the command of a project (AG-07c)', () => {
  it('has a dot, says so, and stops it from its menu, which works wherever the user is', () => {
    const stop = vi.fn();
    const { tray, labels } = trayWith(stop);

    tray.setCommandRunning(true);

    expect(painted()).toBe(true);
    expect(shown.tooltips.at(-1)).toContain(' - running a command');
    expect(labels()[0]).toBe('Stop the command that is running');
    (shown.menus.at(-1) as MenuItem[])[0]?.click?.();
    expect(stop).toHaveBeenCalledTimes(1);

    tray.setCommandRunning(false);

    expect(painted()).toBe(false);
    expect(labels()[0]).toBe('Open Beekeeper');
  });
});

describe('the tray while a task works the screen', () => {
  it('has a dot on its icon, says so when it is pointed at, and stops the task from its menu', () => {
    const stop = vi.fn();
    const { tray, labels } = trayWith(stop);
    expect(painted()).toBe(false);

    tray.setScreenInUse(true);

    expect(painted()).toBe(true);
    expect(shown.tooltips.at(-1)).toContain(' - using your screen');
    expect(labels()[0]).toBe('Stop the task that is using your screen');
    (shown.menus.at(-1) as MenuItem[])[0]?.click?.();
    expect(stop).toHaveBeenCalledTimes(1);

    tray.setScreenInUse(false);

    expect(painted()).toBe(false);
    expect(shown.tooltips.at(-1)).not.toContain('using your screen');
    expect(labels()[0]).toBe('Open Beekeeper');
  });

  it('keeps the dot while it also listens, and has no item where nothing can stop the task', () => {
    const { tray, labels } = trayWith();
    tray.setScreenInUse(true);
    tray.setState('listening');

    expect(painted()).toBe(true);
    expect(shown.tooltips.at(-1)).toContain(' - listening - using your screen');
    expect(labels()).not.toContain('Stop the task that is using your screen');
    tray.destroy();
  });
});

describe('the tray while a recording watches what the user does (LE-02)', () => {
  it('has the dot, says so when it is pointed at, and ends the recording from its menu', () => {
    const stop = vi.fn();
    const { tray, labels } = trayWith(undefined, stop);

    tray.setRecording(true);

    expect(painted()).toBe(true);
    expect(shown.tooltips.at(-1)).toContain(' - recording what you do');
    expect(labels()[0]).toBe('Stop recording what you do');
    (shown.menus.at(-1) as MenuItem[])[0]?.click?.();
    expect(stop).toHaveBeenCalledTimes(1);

    tray.setRecording(false);

    expect(painted()).toBe(false);
    expect(shown.tooltips.at(-1)).not.toContain('recording');
    expect(labels()).not.toContain('Stop recording what you do');
    tray.destroy();
  });
});

describe('the dot of the icon', () => {
  const at = (bitmap: Buffer, x: number, y: number): number[] => [
    ...bitmap.subarray((y * 16 + x) * 4, (y * 16 + x) * 4 + 4),
  ];

  it('is red with a white rim, in the lower right corner, and leaves the rest of the icon as it was', () => {
    const plain = Buffer.alloc(16 * 16 * 4, 7);
    const marked = withDot(plain, 16, 16);

    // The colours are blue, green, red and alpha: the dot is red.
    expect(at(marked, 10, 10)).toEqual([0x30, 0x3b, 0xff, 0xff]);
    expect(at(marked, 15, 10)).toEqual([0xff, 0xff, 0xff, 0xff]);
    expect(at(marked, 0, 0)).toEqual([7, 7, 7, 7]);
    expect(at(marked, 15, 0)).toEqual([7, 7, 7, 7]);
    expect(plain.every((byte) => byte === 7)).toBe(true);
  });

  it('is not painted on what is not an icon of that size', () => {
    const short = Buffer.alloc(10, 7);
    expect(withDot(short, 16, 16)).toBe(short);
    const tiny = Buffer.alloc(4 * 4 * 4, 7);
    expect(withDot(tiny, 4, 4)).toBe(tiny);
  });
});

describe('which tasks work the screen', () => {
  const view = (id: string, extra: Partial<TaskView> = {}): TaskView => ({
    id,
    instruction: 'x',
    state: 'running',
    steps: [],
    startedAt: 1,
    ...extra,
  });

  it('is told while any task does, until the last of them ends or stops working it', () => {
    const show = vi.fn();
    const onChange = trackScreenUse(show);

    onChange(view('a'));
    expect(show).toHaveBeenLastCalledWith(false);
    onChange(view('a', { usingScreen: true }));
    onChange(view('b', { usingScreen: true }));
    expect(show).toHaveBeenLastCalledWith(true);
    onChange(view('a', { usingScreen: true, state: 'succeeded' }));
    expect(show).toHaveBeenLastCalledWith(true);
    onChange(view('b'));
    expect(show).toHaveBeenLastCalledWith(false);
  });
});

describe('app.ts', () => {
  const app = readFileSync(
    join(resolve(__dirname, '..', '..', '..'), 'src/main/app.ts'),
    'utf8',
  ).replace(/\s+/g, ' ');

  it('tells the tray which tasks work the screen, and lets its menu stop them as the bar does', () => {
    expect(app).toContain(
      'queen.manager.onChange(trackScreenUse((inUse) => tray.setScreenInUse(inUse)));',
    );
    expect(app).toContain("stopScreen: () => { stop.trigger('ui'); },");
  });
});
