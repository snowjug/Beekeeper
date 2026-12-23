import { beforeEach, describe, expect, it, vi } from 'vitest';

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface FakeDisplay {
  id: number;
  /** In DIP: the points of the desktop, which a monitor of another scaling takes in another number of pixels. */
  bounds: Box;
  workArea: Box;
  scaleFactor: number;
  /** Where the top-left of the monitor is on the desktop, in physical pixels. */
  origin: { x: number; y: number };
}

const electron = vi.hoisted(() => ({
  displays: [] as FakeDisplay[],
  primary: 1,
  failure: null as Error | null,
}));

vi.mock('electron', () => {
  const primaryDisplay = (): FakeDisplay | undefined =>
    electron.displays.find((display) => display.id === electron.primary);
  return {
    screen: {
      getPrimaryDisplay: () => {
        if (electron.failure !== null) throw electron.failure;
        return { id: electron.primary };
      },
      getAllDisplays: () => electron.displays,
      // A point is converted with the scale of the monitor that holds it, from where that monitor is in pixels (the primary monitor where none holds it).
      dipToScreenPoint: (point: { x: number; y: number }) => {
        const home =
          electron.displays.find(
            ({ bounds }) =>
              point.x >= bounds.x &&
              point.x < bounds.x + bounds.width &&
              point.y >= bounds.y &&
              point.y < bounds.y + bounds.height,
          ) ?? primaryDisplay();
        if (home === undefined) throw new Error('There is no monitor.');
        return {
          x: Math.floor(home.origin.x + (point.x - home.bounds.x) * home.scaleFactor),
          y: Math.floor(home.origin.y + (point.y - home.bounds.y) * home.scaleFactor),
        };
      },
      // A rectangle is multiplied by the scale of the primary monitor as a whole, whatever monitor it is on.
      dipToScreenRect: (window: null, rect: Box) => {
        expect(window).toBeNull();
        const scale = primaryDisplay()?.scaleFactor ?? 1;
        return {
          x: rect.x * scale,
          y: rect.y * scale,
          width: rect.width * scale,
          height: rect.height * scale,
        };
      },
    },
  };
});

const { createElectronMonitors } = await import('@main/system/monitors.electron');

/** A monitor of 1920 by 1080 points at this distance from the left (the monitors of one scaling lie edge to edge, so its pixels begin at that distance times the scaling). */
const display = (id: number, x: number, scaleFactor: number): FakeDisplay => ({
  id,
  bounds: { x, y: 0, width: 1920, height: 1080 },
  workArea: { x, y: 0, width: 1920, height: 1040 },
  scaleFactor,
  origin: { x: x * scaleFactor, y: 0 },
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

  it('tells a monitor of another scaling by its own scale and from where it lies in pixels, and not by the scale of the primary monitor', () => {
    // The primary monitor at 100%, and one at 150% to its right, 270 pixels lower, that is 1920 by 1080 pixels (1280 by 720 points), with its taskbar at the top.
    electron.displays = [
      display(1, 0, 1),
      {
        id: 2,
        bounds: { x: 1920, y: 270, width: 1280, height: 720 },
        workArea: { x: 1920, y: 310, width: 1280, height: 680 },
        scaleFactor: 1.5,
        origin: { x: 1920, y: 270 },
      },
    ];
    expect(createElectronMonitors()()).toEqual([
      {
        id: '1',
        primary: true,
        bounds: { x: 0, y: 0, width: 1920, height: 1080 },
        work: { x: 0, y: 0, width: 1920, height: 1040 },
        dpi: 96,
      },
      {
        id: '2',
        primary: false,
        bounds: { x: 1920, y: 270, width: 1920, height: 1080 },
        work: { x: 1920, y: 330, width: 1920, height: 1020 },
        dpi: 144,
      },
    ]);
  });

  it('tells a monitor at 100% next to a primary monitor at 150% by its own scale too', () => {
    // The primary monitor is 1920 by 1080 pixels (1280 by 720 points), and the one to its right, 300 pixels lower (200 points), is 1920 by 1080 points.
    electron.displays = [
      {
        id: 1,
        bounds: { x: 0, y: 0, width: 1280, height: 720 },
        workArea: { x: 0, y: 0, width: 1280, height: 680 },
        scaleFactor: 1.5,
        origin: { x: 0, y: 0 },
      },
      {
        id: 2,
        bounds: { x: 1280, y: 200, width: 1920, height: 1080 },
        workArea: { x: 1280, y: 200, width: 1920, height: 1040 },
        scaleFactor: 1,
        origin: { x: 1920, y: 300 },
      },
    ];
    expect(createElectronMonitors()()).toEqual([
      {
        id: '1',
        primary: true,
        bounds: { x: 0, y: 0, width: 1920, height: 1080 },
        work: { x: 0, y: 0, width: 1920, height: 1020 },
        dpi: 144,
      },
      {
        id: '2',
        primary: false,
        bounds: { x: 1920, y: 300, width: 1920, height: 1080 },
        work: { x: 1920, y: 300, width: 1920, height: 1040 },
        dpi: 96,
      },
    ]);
  });

  it('tells a monitor above the primary one, of another scaling, at the distance in pixels that it lies at', () => {
    electron.displays = [
      display(1, 0, 1),
      {
        id: 2,
        bounds: { x: 0, y: -720, width: 1280, height: 720 },
        workArea: { x: 0, y: -720, width: 1280, height: 680 },
        scaleFactor: 1.5,
        origin: { x: 0, y: -1080 },
      },
    ];
    const [, above] = createElectronMonitors()();
    expect(above?.bounds).toEqual({ x: 0, y: -1080, width: 1920, height: 1080 });
    expect(above?.work).toEqual({ x: 0, y: -1080, width: 1920, height: 1020 });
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
