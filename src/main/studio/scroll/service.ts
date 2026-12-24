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
  /** Nothing moved, the program is one that is never touched, it could not be done, or it was stopped before it began. */
  | { status: 'nothing' | 'not-allowed' | 'unavailable' | 'stopped' };

/** The window under a picture, as it was told then: its handle alone may be given to another window later. */
export type ScrollTarget = Pick<ProbedWindow, 'id' | 'pid' | 'app'>;

export interface ScrollCapture {
  /**
   * The window that a picture of `display` taken now shows on top, which is the one a scroll capture of that picture
   * scrolls; null when there is none or it cannot be told.
   */
  under(display: { workArea: Rect; scaleFactor: number }): Promise<ScrollTarget | null>;
  /**
   * Scrolls `target`, the window under a picture of `display`, and only it. Aborting `signal` stops it, keeping what it
   * has.
   */
  run(
    display: { bounds: Rect; workArea: Rect; scaleFactor: number },
    signal: AbortSignal,
    target: ScrollTarget,
  ): Promise<ScrollOutcome>;
}

export interface ScrollCaptureDeps {
  windows: Pick<WindowProbe, 'visible' | 'foreground' | 'activate'>;
  mouse: () => Promise<Mouse | null>;
  grabber: () => Promise<ScreenGrabber | null>;
  /** The part of a display that is free of the taskbar, in physical pixels. */
  physical: (display: { workArea: Rect; scaleFactor: number }) => PixelRect;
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
/** What the preview needs to leave the screen before the first picture. */
const SETTLE_MS = 70;
/** How often the keys are looked at while waiting: a press is held longer than this. */
const KEY_LOOK_MS = 20;
/** How long the keys that stopped a capture are waited for to be let go. */
const RELEASE_MS = 3000;
/** A look at the windows can fail for a moment, while one closes or the keys move: it is tried this often. */
const LOOKS = 3;
const LOOK_AGAIN_MS = 50;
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

/** Whether two looks saw the same window: its handle alone may be given to another program's once it closes. */
const same = (a: ScrollTarget, b: ScrollTarget): boolean =>
  a.id === b.id && a.pid === b.pid && a.app === b.app;

/** The window that a picture of the screen shows on top: the one in front, else the topmost one that is big enough. */
export function pickTarget(
  windows: readonly ProbedWindow[],
  work: PixelRect,
  front: string | undefined,
): { window: ProbedWindow; area: PixelRect } | null {
  const candidates = windows.flatMap((window) => {
    // Explorer also runs the desktop and the taskbar, which show no folder.
    const shell = window.app === 'explorer.exe' && !window.folder;
    if (window.own || window.clickThrough || shell) return [];
    if (window.topmost && window.id !== front) return [];
    const area = intersect(window.bounds, work);
    return area && area.width >= MIN_SIDE && area.height >= MIN_SIDE ? [{ window, area }] : [];
  });
  return candidates.find(({ window }) => window.id === front) ?? candidates[0] ?? null;
}

export function createScrollCapture(deps: ScrollCaptureDeps): ScrollCapture {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const visible = () => deps.windows.visible(AbortSignal.timeout(PROBE_MS));
  /**
   * The windows on screen. The walk fails, or ends early, when a window closes under it, so it is made again while it
   * fails or lacks the window that has to be there.
   */
  const survey = async (
    pause: (ms: number) => Promise<void>,
    expected?: ScrollTarget,
  ): Promise<readonly ProbedWindow[] | null> => {
    for (let look = 1; ; look += 1) {
      const list = await visible();
      const whole =
        list !== null && (expected === undefined || list.some((window) => same(window, expected)));
      if (whole || look === LOOKS) return list;
      await pause(LOOK_AGAIN_MS);
    }
  };
  const excluded = (window: ProbedWindow): boolean =>
    window.app === null || window.app === UNKNOWN_HOST || deps.offLimits(window);

  const run: ScrollCapture['run'] = async (display, signal, wanted) => {
    // Heard from the first moment: a stop while the screen settles or the mouse is loaded must not be lost.
    const scope = deps.stop.begin('scroll-capture');
    const abort = (): void => scope.cancel('ui');
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    const release = deps.onEscape(() => scope.cancel('esc'));
    try {
      return await scroll(display, scope.signal, wanted);
    } finally {
      release();
      signal.removeEventListener('abort', abort);
      scope.end();
    }
  };

  const scroll = async (
    display: Parameters<ScrollCapture['run']>[0],
    signal: AbortSignal,
    wanted: ScrollTarget,
  ): Promise<ScrollOutcome> => {
    const mouse = await deps.mouse();
    if (signal.aborted) return { status: 'stopped' };
    if (!mouse) return { status: 'unavailable' };
    // What was pressed before (the click or key that asked for this) does not count; anything pressed from now on does.
    const acted = mouse.watchKeys();
    let tapped = false;
    const look = (): boolean => (tapped ||= acted());
    // A short press is seen while it is held, also when another program takes the "pressed since" bit.
    const wait = async (ms: number): Promise<void> => {
      for (let left = ms; left > 0; left -= KEY_LOOK_MS) {
        await sleep(Math.min(left, KEY_LOOK_MS));
        look();
      }
    };
    /** Stopped by Esc, the emergency stop or a key before anything moved. */
    const stopped = (): boolean => signal.aborted || look();

    // The preview was hidden just now: a moment for it to leave the screen.
    await wait(SETTLE_MS);
    const [grabber, windows] = await Promise.all([deps.grabber(), survey(wait, wanted)]);
    if (stopped()) return { status: 'stopped' };
    if (!grabber || !windows) return { status: 'unavailable' };
    // Only the window of the picture: another one that has its place (or its handle) now is not what was asked for.
    const target = pickTarget(
      windows.filter((window) => same(window, wanted)),
      deps.physical(display),
      wanted.id,
    );
    if (!target) return { status: 'nothing' };
    const { window, area } = target;
    if (excluded(window)) return { status: 'not-allowed' };
    const isTarget = (other: ProbedWindow | null): other is ProbedWindow =>
      other !== null && same(other, window);
    /** The windows on screen, only as a walk that reached the window that is scrolled tells them. */
    const around = async (): Promise<readonly ProbedWindow[] | null> => {
      const list = await visible();
      return list?.some(isTarget) ? list : null;
    };

    /** The last picture that was checked, for a stop that comes while one is taken again. */
    let checked: Frame | undefined;
    /**
     * A picture of the area, with the programs that are never touched blacked out while Guardian says so: the windows
     * right before it and right after it say where they are. One whose walk fails is thrown away and taken again.
     */
    const grab = async (rect: PixelRect): Promise<Frame> => {
      for (let look = 1; ; look += 1) {
        const before = deps.cover() ? await around() : undefined;
        const picture = grabber.grab(rect);
        const frame = { width: picture.width, height: picture.height, data: picture.bitmap };
        if (before === undefined) return frame;
        const after = await around();
        if (before && after) {
          const parts = [
            ...excludedParts(before, rect, excluded),
            ...excludedParts(after, rect, excluded),
          ];
          const boxes = parts.map((part) => ({ ...part, x: part.x - rect.x, y: part.y - rect.y }));
          checked =
            boxes.length === 0
              ? frame
              : { ...frame, data: paintBoxes(frame.data, frame.width, frame.height, boxes) };
          return checked;
        }
        if (look === LOOKS) throw new CaptureNotChecked();
        await wait(LOOK_AGAIN_MS);
        if (signal.aborted && checked) return checked;
      }
    };
    /** The wheel goes to the window under the pointer or, on a PC set up so, to the one in front: both must be it. */
    const reachesNow = async (point: Point): Promise<boolean> => {
      const [list, front] = await Promise.all([
        visible(),
        deps.windows.foreground(AbortSignal.timeout(PROBE_MS)),
      ]);
      const top = topAt(list ?? [], point);
      return isTarget(top) && isTarget(front) && !excluded(top);
    };
    const ports: ScrollPorts = {
      async reaches(point: Point) {
        if (await reachesNow(point)) return true;
        // Once more: one failed look tells nothing (see survey).
        await wait(LOOK_AGAIN_MS);
        return reachesNow(point);
      },
      grab,
      cursor: () => mouse.position(),
      moveCursor: (point) => mouse.move(point),
      pressed: look,
      wheel: (notches) => mouse.wheel(notches),
      sleep: wait,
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

    const restore = deps.hideOverlays();
    let unmark: (() => void) | undefined;
    try {
      unmark = deps.mark(display.bounds);
      // Windows may hand over the keys a moment late: it is asked a few times before giving up.
      for (let look = 1; ; look += 1) {
        const active = await deps.windows.activate(window, signal);
        if (stopped()) return { status: 'stopped' };
        if (active) break;
        if (look === LOOKS) return { status: 'unavailable' };
        await wait(LOOK_AGAIN_MS);
        if (stopped()) return { status: 'stopped' };
      }
      const result = await scrollAndStitch(ports, { ...request, signal });
      deps.logger.info('Scroll capture ended', { end: result.end, rows: result.frame.height });
      // Let what stopped it be let go: the rest of a combination (Alt+Shift+S) then still comes while it scrolls, and is
      // taken as a stop, not as a new screenshot that would replace this one.
      for (
        let waited = 0;
        result.end === 'mouse' && !signal.aborted && waited < RELEASE_MS && acted();
      ) {
        await sleep(KEY_LOOK_MS);
        waited += KEY_LOOK_MS;
      }
      if (result.scrolled === 0) {
        if (signal.aborted || result.end === 'mouse') return { status: 'stopped' };
        // Only a page that came to its end has nothing to scroll: else it could not be done.
        return { status: result.end === 'end' ? 'nothing' : 'unavailable' };
      }
      const { width, height } = result.frame;
      return { status: 'ok', png: deps.encode(result.frame), width, height, end: result.end };
    } finally {
      unmark?.();
      restore();
    }
  };

  const under: ScrollCapture['under'] = async (display) => {
    // Loaded before it is asked for, so that a key pressed as a scroll capture starts is not missed.
    void deps.mouse();
    const front = await deps.windows.foreground(AbortSignal.timeout(PROBE_MS));
    const windows = await survey(sleep, front ?? undefined);
    // Without the window in front among them, another one must not be taken for it.
    if (!windows || (front && !windows.some((window) => same(window, front)))) return null;
    const window = pickTarget(windows, deps.physical(display), front?.id)?.window;
    return window ? { id: window.id, pid: window.pid, app: window.app } : null;
  };

  return { under, run };
}
