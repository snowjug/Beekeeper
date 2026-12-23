/**
 * Capture Studio's scroll capture on this PC: picks the window that the picture was taken of, holds it to Guardian's rules,
 * brings it to the front and scrolls it (`engine.ts`), with Beekeeper's bar and glow off the screen. Esc, the emergency
 * stop or the user's mouse or keys end it.
 */
import type { Rect } from '@shared/geometry';
import type { PixelRect, Point } from '@shared/hive/drive';
import type { Logger } from '@shared/logger';
import { paintBoxes } from '../../capture/coverPicture';
import { excludedParts } from '../../capture/exclude';
import type { ScreenGrabber } from '../../capture/gdi';
import { CaptureNotChecked } from '../../capture/notChecked';
import type { EmergencyStop } from '../../guardian/stop';
import { topAt, type ProbedWindow, type WindowProbe } from '../../hive/drive/windows';
import { MAX_IMAGE_PIXELS, MAX_IMAGE_SIDE } from '../png';
import { SCROLL_LIMITS, scrollAndStitch, type ScrollEnd, type ScrollPorts } from './engine';
import type { Mouse } from './mouse';
import type { Frame } from './stitch';

export type ScrollOutcome =
  | { status: 'ok'; png: Buffer; width: number; height: number; end: ScrollEnd }
  /** Nothing moved, the program is one that is never touched, or it could not be done. */
  | { status: 'nothing' | 'not-allowed' | 'unavailable' };

export interface ScrollCapture {
  /** The window in front now, to be remembered with a picture of the screen; null when it cannot be told. */
  front(): string | null;
  /**
   * Scrolls the window under a picture of `display`, `front` being the window that was in front when it was taken.
   * Aborting `signal` stops it, keeping what it has.
   */
  run(
    display: { bounds: Rect; workArea: Rect; scaleFactor: number },
    signal: AbortSignal,
    front: string | null,
  ): Promise<ScrollOutcome>;
}

export interface ScrollCaptureDeps {
  windows: Pick<WindowProbe, 'visible' | 'foreground' | 'activate' | 'foregroundNow'>;
  mouse: () => Promise<Mouse | null>;
  grabber: () => Promise<ScreenGrabber | null>;
  /** A rectangle of the screen in DIPs, in physical pixels. */
  physical: (rect: Rect) => PixelRect;
  /** A program that Guardian never lets Beekeeper touch. */
  offLimits: (window: ProbedWindow) => boolean;
  /** Settings > Guardian blacks such programs out of captures. */
  cover: () => boolean;
  /** Takes Beekeeper's bar and glow off the screen; returns how to bring them back. */
  hideOverlays: () => () => void;
  /** Shows the small "Esc" mark on the display; returns how to take it away. */
  mark: (display: Rect) => () => void;
  /** Calls `onPress` when Esc is pressed anywhere, until the returned function is called. */
  onEscape: (onPress: () => void) => () => void;
  stop: Pick<EmergencyStop, 'begin'>;
  encode: (frame: Frame) => Buffer;
  logger: Pick<Logger, 'info'>;
  sleep?: (ms: number) => Promise<void>;
}

/** A window smaller than this each way is not one whose content is scrolled. */
const MIN_SIDE = 200;
const PROBE_MS = 2000;
/** How far a notch of the wheel scrolls in most browsers and editors, at 100 %. */
const NOTCH_PX = 100;
/** The frame that Windows puts a program of the store in: a window that is only that cannot be told apart. */
const UNKNOWN_HOST = 'applicationframehost.exe';

function intersect(a: PixelRect, b: PixelRect): PixelRect | null {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const width = Math.min(a.x + a.width, b.x + b.width) - x;
  const height = Math.min(a.y + a.height, b.y + b.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

/** The window that the picture is of: the preferred one, else the topmost one of this display that is big enough. */
export function pickTarget(
  windows: readonly ProbedWindow[],
  work: PixelRect,
  preferred: readonly (string | null | undefined)[],
): { window: ProbedWindow; area: PixelRect } | null {
  const candidates = windows.flatMap((window) => {
    const asked = preferred.includes(window.id);
    // Explorer also runs the desktop and the taskbar, which show no folder.
    const shell = window.app === 'explorer.exe' && !window.folder;
    if (window.own || window.clickThrough || shell || (window.topmost && !asked)) return [];
    const area = intersect(window.bounds, work);
    return area && area.width >= MIN_SIDE && area.height >= MIN_SIDE ? [{ window, area }] : [];
  });
  for (const id of preferred) {
    const found = candidates.find(({ window }) => window.id === id);
    if (found) return found;
  }
  return candidates[0] ?? null;
}

export function createScrollCapture(deps: ScrollCaptureDeps): ScrollCapture {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const visible = () => deps.windows.visible(AbortSignal.timeout(PROBE_MS));
  const excluded = (window: ProbedWindow): boolean =>
    window.app === null || window.app === UNKNOWN_HOST || deps.offLimits(window);

  const run: ScrollCapture['run'] = async (display, signal, front) => {
    const [mouse, grabber, windows] = await Promise.all([deps.mouse(), deps.grabber(), visible()]);
    if (!mouse || !grabber || !windows) return { status: 'unavailable' };
    const foreground = await deps.windows.foreground(AbortSignal.timeout(PROBE_MS));
    const target = pickTarget(windows, deps.physical(display.workArea), [front, foreground?.id]);
    if (!target) return { status: 'nothing' };
    const { window, area } = target;
    if (excluded(window)) return { status: 'not-allowed' };

    let before = windows;
    /** A picture of the area, with the programs that are never touched blacked out while Guardian says so. */
    const grab = async (rect: PixelRect): Promise<Frame> => {
      const picture = grabber.grab(rect);
      const frame = { width: picture.width, height: picture.height, data: picture.bitmap };
      if (!deps.cover()) return frame;
      const after = await visible();
      if (!after) throw new CaptureNotChecked();
      const parts = [
        ...excludedParts(before, rect, excluded),
        ...excludedParts(after, rect, excluded),
      ];
      before = after;
      if (parts.length === 0) return frame;
      const boxes = parts.map((part) => ({ ...part, x: part.x - rect.x, y: part.y - rect.y }));
      return { ...frame, data: paintBoxes(frame.data, frame.width, frame.height, boxes) };
    };
    const ports: ScrollPorts = {
      async onTop(point: Point) {
        const top = topAt((await visible()) ?? [], point);
        return (
          top !== null &&
          top.id === window.id &&
          top.pid === window.pid &&
          top.app === window.app &&
          !excluded(top)
        );
      },
      grab,
      cursor: () => mouse.position(),
      moveCursor: (point) => mouse.move(point),
      pressed: () => mouse.pressed(),
      wheel: (notches) => mouse.wheel(notches),
      sleep,
    };
    // In the scroll bar, near the bottom, where a hover light stays out of what is added.
    const park = { x: area.x + area.width - 2, y: area.y + Math.round(area.height * 0.92) };
    const request = {
      area,
      park,
      notch: Math.round(NOTCH_PX * display.scaleFactor),
      maxHeight: Math.min(
        SCROLL_LIMITS.height,
        MAX_IMAGE_SIDE,
        Math.floor(MAX_IMAGE_PIXELS / area.width),
      ),
    };

    const scope = deps.stop.begin('scroll-capture');
    const abort = (): void => scope.cancel('ui');
    signal.addEventListener('abort', abort, { once: true });
    const release = deps.onEscape(() => scope.cancel('esc'));
    const restore = deps.hideOverlays();
    let unmark: (() => void) | undefined;
    try {
      unmark = deps.mark(display.bounds);
      await deps.windows.activate(window, scope.signal);
      if (signal.aborted) return { status: 'nothing' };
      const result = await scrollAndStitch(ports, { ...request, signal: scope.signal });
      deps.logger.info('Scroll capture ended', { end: result.end, rows: result.frame.height });
      // A page that was scrolled but could not be put together is not one with nothing to scroll.
      if (result.scrolled === 0) {
        return { status: result.end === 'lost' ? 'unavailable' : 'nothing' };
      }
      const { width, height } = result.frame;
      return { status: 'ok', png: deps.encode(result.frame), width, height, end: result.end };
    } finally {
      unmark?.();
      restore();
      release();
      signal.removeEventListener('abort', abort);
      scope.end();
    }
  };

  return { front: () => deps.windows.foregroundNow?.()?.id ?? null, run };
}
