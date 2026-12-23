/** The scroll capture on this PC: Electron, Windows' list of windows, its mouse and its screen. */
import { release } from 'node:os';
import { globalShortcut, nativeImage, screen } from 'electron';
import { failureForLog } from '@shared/failure';
import type { Rect } from '@shared/geometry';
import { isOffLimits } from '@shared/guardian/policy';
import type { Logger } from '@shared/logger';
import type { Settings } from '@shared/settings';
import { loadScreenGrabber } from '../../capture/screen';
import type { EmergencyStop } from '../../guardian/stop';
import { programsOf } from '../../system/appPrograms';
import { createLazyWindowProbe } from '../../system/windowProbe';
import { loadKoffi } from '../../system/win32';
import type { WindowManager } from '../../windows/manager';
import { bindMouse, type Mouse } from './mouse';
import { createScrollCapture, type ScrollCapture } from './service';

/** What only the application can give the scroll capture. */
export interface ScrollHost {
  /** The emergency stop, which ends a scroll capture too. */
  stop: Pick<EmergencyStop, 'begin'>;
  /** Takes the bar and the glow off the screen; returns how to bring them back. */
  hideOverlays: () => () => void;
}

const MARK = { width: 120, height: 44, margin: 4 } as const;

/**
 * Whether Windows leaves a protected window out of captures (from Windows 10 version 2004 on; before, it is black in
 * them). `release` is `os.release()`.
 */
export const leavesProtectedOut = (release: string): boolean =>
  Number(release.split('.')[2]) >= 19041;

/**
 * The work area of a display in physical pixels: its corner converted by Windows, its size by this display's scale, so
 * that a display scaled unlike the primary one is not measured by the primary's (as `monitors.electron.ts` does).
 */
export function physicalArea({ workArea, scaleFactor }: { workArea: Rect; scaleFactor: number }) {
  const { x, y } = screen.dipToScreenPoint({ x: workArea.x, y: workArea.y });
  return {
    x,
    y,
    width: Math.round(workArea.width * scaleFactor),
    height: Math.round(workArea.height * scaleFactor),
  };
}

/**
 * The "Esc" mark: a click-through window at the bottom of the display, over the taskbar, and left out of captures by
 * Windows, so that it is never in the picture.
 */
function showMark(windows: WindowManager, display: Rect): () => void {
  const win = windows.createExtra(
    'pin',
    {
      x: Math.round(display.x + (display.width - MARK.width) / 2),
      y: display.y + display.height - MARK.height - MARK.margin,
      width: MARK.width,
      height: MARK.height,
      focusable: false,
      show: false,
    },
    'scrolling',
  );
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setIgnoreMouseEvents(true);
  win.setContentProtection(true);
  win.once('ready-to-show', () => {
    if (!win.isDestroyed()) win.showInactive();
  });
  return () => {
    if (!win.isDestroyed()) win.destroy();
  };
}

export function createStudioScrollCapture(deps: {
  host: ScrollHost;
  windows: WindowManager;
  settings: () => Settings;
  logger: Logger;
}): ScrollCapture {
  const { host, windows, settings, logger } = deps;
  let mouse: Promise<Mouse | null> | undefined;
  const probe = createLazyWindowProbe({
    selfPid: process.pid,
    ownImages: () => [process.execPath],
  });
  return createScrollCapture({
    windows: probe,
    mouse: () =>
      (mouse ??= loadKoffi()
        .then(bindMouse)
        .catch((error: unknown) => {
          logger.warn('The mouse cannot be moved on this PC', failureForLog(error));
          return null;
        })),
    grabber: () => loadScreenGrabber(logger),
    physical: physicalArea,
    offLimits: (window) =>
      isOffLimits(
        settings().guardian,
        { app: window.app ?? undefined, title: window.title, titleCut: window.titleCut },
        programsOf,
      ),
    cover: () => settings().guardian.coverInCaptures,
    hideOverlays: host.hideOverlays,
    mark: (display) =>
      leavesProtectedOut(release()) ? showMark(windows, display) : () => undefined,
    onEscape(onPress) {
      const registered = globalShortcut.register('Escape', onPress);
      // Dictation may hold it: Esc is still seen among the keys that are looked at, which stops the capture too.
      if (!registered) logger.info('The Esc shortcut is taken; Esc is seen as a key press');
      return () => {
        if (registered) globalShortcut.unregister('Escape');
      };
    },
    stop: host.stop,
    encode: ({ data, width, height }) =>
      nativeImage.createFromBitmap(data, { width, height }).toPNG(),
    logger,
  });
}
