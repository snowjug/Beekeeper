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
 * The monitors, as Electron tells them: their bounds and the part of each that is free of the taskbar come in points of the desktop (DIP) and are converted to the physical pixels that the windows are
 * placed in, each by the scale of the monitor that it is on. A monitor that gives no sound rectangle is left out, and nothing is told when Windows cannot be asked.
 */
export function createElectronMonitors(): MonitorsPort {
  return () => {
    try {
      const primary = screen.getPrimaryDisplay().id;
      const monitors: Monitor[] = [];
      for (const display of screen.getAllDisplays()) {
        const bounds = toRect(screen.dipToScreenRect(null, display.bounds));
        const work = toRect(screen.dipToScreenRect(null, display.workArea));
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
