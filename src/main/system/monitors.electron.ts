import { screen } from 'electron';
import type { Monitor, Rect } from '@shared/hive/tools/windows/types';
import type { MonitorsPort } from '../hive/tools/windows/ports';

const toRect = (rect: Rect): Rect => ({
  x: Math.round(rect.x),
  y: Math.round(rect.y),
  width: Math.round(rect.width),
  height: Math.round(rect.height),
});

const sound = (rect: Rect): boolean =>
  [rect.x, rect.y, rect.width, rect.height].every((value) => Number.isFinite(value)) &&
  rect.width > 0 &&
  rect.height > 0;

/**
 * A rectangle of a monitor, in points, in the physical pixels of the desktop: its top-left corner is converted as a point (Electron converts a point with the scale of the monitor that holds it, from where
 * that monitor is in pixels), and its size is its size in points times the scale of this monitor. A rectangle is never converted whole (`dipToScreenRect` with no window multiplies all of it by the scale
 * of the primary monitor): a monitor of another scaling would land at the wrong place and have the wrong size.
 */
function inPixels(rect: Rect, scaleFactor: number): Rect {
  const corner = screen.dipToScreenPoint({ x: rect.x, y: rect.y });
  return toRect({
    x: corner.x,
    y: corner.y,
    width: rect.width * scaleFactor,
    height: rect.height * scaleFactor,
  });
}

/**
 * The monitors, as Electron tells them: their bounds and the part of each that is free of the taskbar come in points of the desktop (DIP) and are converted to the physical pixels that the windows are
 * placed in, each by the scale of the monitor that it is on (see `inPixels`). A monitor that gives no sound rectangle is left out, and nothing is told when Windows cannot be asked.
 */
export function createElectronMonitors(): MonitorsPort {
  return () => {
    try {
      const primary = screen.getPrimaryDisplay().id;
      const monitors: Monitor[] = [];
      for (const display of screen.getAllDisplays()) {
        const bounds = inPixels(display.bounds, display.scaleFactor);
        const work = inPixels(display.workArea, display.scaleFactor);
        if (!sound(bounds) || !sound(work)) continue;
        monitors.push({
          id: String(display.id),
          primary: display.id === primary,
          bounds,
          work,
          dpi: Math.max(96, Math.round(96 * display.scaleFactor)),
        });
      }
      return monitors;
    } catch {
      return [];
    }
  };
}
