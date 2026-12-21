import { beforeEach, describe, expect, it, vi } from 'vitest';

interface FakeDisplay {
  id: number;
  bounds: { x: number; y: number; width: number; height: number };
  workArea: { x: number; y: number; width: number; height: number };
  scaleFactor: number;
}

const electron = vi.hoisted(() => ({
  displays: [] as FakeDisplay[],
  primary: 1,
  failure: null as Error | null,
  /** The scale that a rectangle is converted by: a rectangle in DIP is physical pixels times this. */
  scales: new Map<number, number>(),
}));

vi.mock('electron', () => ({
  screen: {
    getPrimaryDisplay: () => {
      if (electron.failure !== null) throw electron.failure;
      return { id: electron.primary };
    },
    getAllDisplays: () => electron.displays,
    // The nearest display to the rectangle gives the scale, as Electron does: the display that holds its top-left corner here.
    dipToScreenRect: (
      window: null,
      rect: { x: number; y: number; width: number; height: number },
    ) => {
      expect(window).toBeNull();
      const home = electron.displays.find(
        (display) =>
          rect.x >= display.bounds.x &&
          rect.x < display.bounds.x + display.bounds.width &&
          rect.y >= display.bounds.y &&
          rect.y < display.bounds.y + display.bounds.height,
      );
      const scale = home?.scaleFactor ?? 1;
      return {
        x: rect.x * scale,
        y: rect.y * scale,
        width: rect.width * scale,
        height: rect.height * scale,
      };
    },
  },
}));

const { createElectronMonitors } = await import('@main/system/monitors.electron');

const display = (id: number, x: number, scaleFactor: number): FakeDisplay => ({
  id,
  bounds: { x, y: 0, width: 1920, height: 1080 },
  workArea: { x, y: 0, width: 1920, height: 1040 },
  scaleFactor,
});

describe('the monitors of Electron as the arrangement of windows uses them', () => {
  beforeEach(() => {
    electron.displays = [];
    electron.primary = 1;
    electron.failure = null;
  });

  it('tells each monitor in physical pixels, with the part that is free of the taskbar and its scale', () => {
    electron.displays = [display(1, 0, 1.5)];
    expect(createElectronMonitors()()).toEqual([
      {
        id: '1',
        primary: true,
        bounds: { x: 0, y: 0, width: 2880, height: 1620 },
        work: { x: 0, y: 0, width: 2880, height: 1560 },
        dpi: 144,
      },
    ]);
  });

  it('tells which monitor is the primary one, and keeps a monitor to the left at a negative origin', () => {
    electron.displays = [display(2, -1920, 1), display(7, 0, 1)];
    electron.primary = 7;
    const monitors = createElectronMonitors()();
    expect(monitors.map((monitor) => [monitor.id, monitor.primary, monitor.bounds.x])).toEqual([
      ['2', false, -1920],
      ['7', true, 0],
    ]);
  });

  it('rounds the rectangles to whole pixels and never gives a scale below 100%', () => {
    electron.displays = [display(1, 0, 1.25)];
    electron.displays[0] = {
      ...display(1, 0, 1.25),
      workArea: { x: 0, y: 0, width: 1919, height: 1039 },
    };
    const [monitor] = createElectronMonitors()();
    expect(monitor?.work).toEqual({ x: 0, y: 0, width: 2399, height: 1299 });
    expect(monitor?.dpi).toBe(120);
    electron.displays = [display(1, 0, 0.5)];
    expect(createElectronMonitors()()[0]?.dpi).toBe(96);
  });

  it('leaves out a monitor that gives no sound rectangle', () => {
    electron.displays = [
      { ...display(1, 0, 1), bounds: { x: 0, y: 0, width: 0, height: 1080 } },
      { ...display(2, 1920, 1), workArea: { x: 1920, y: 0, width: Number.NaN, height: 1040 } },
      display(3, 3840, 1),
    ];
    expect(createElectronMonitors()().map((monitor) => monitor.id)).toEqual(['3']);
  });

  it('tells nothing when Windows cannot be asked, and never throws', () => {
    electron.displays = [display(1, 0, 1)];
    electron.failure = new Error('The screen module is not ready.');
    expect(createElectronMonitors()()).toEqual([]);
  });
});
