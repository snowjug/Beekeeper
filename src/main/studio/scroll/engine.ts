/**
 * Capture Studio's scroll capture: scrolls the window under the picture with the mouse wheel, takes it again and again and
 * puts the frames together (`stitch.ts`), until the page ends, the user stops it (Esc, moving the mouse, the emergency
 * stop) or it is too long. Everything of Windows is behind `ScrollPorts`.
 */
import type { PixelRect, Point } from '@shared/hive/drive';
import type { Frame } from './stitch';
import { Stitcher } from './stitch';

export interface ScrollPorts {
  /** Where the window that is scrolled is drawn now, or null when another window lies over the point. */
  onTop(point: Point): Promise<boolean>;
  /** A picture of the area, with what may not be taken blacked out. */
  grab(area: PixelRect): Promise<Frame>;
  cursor(): Point | null;
  moveCursor(point: Point): void;
  /** Turns the mouse wheel by `notches` (negative scrolls down); false when Windows would not take it. */
  wheel(notches: number): boolean;
  sleep(ms: number): Promise<void>;
}

export interface ScrollRequest {
  /** The window's part of the screen, in pixels. */
  area: PixelRect;
  /** A place off the page where the pointer waits, so that no hover is in the pictures. */
  park: Point;
  signal: AbortSignal;
}

export type ScrollEnd = 'end' | 'stopped' | 'mouse' | 'covered' | 'lost' | 'limit';

export interface ScrollResult {
  frame: Frame;
  /** How far the page was scrolled and why the capture ended; `scrolled` 0 means that nothing moved. */
  scrolled: number;
  end: ScrollEnd;
}

export const SCROLL_LIMITS = { steps: 80, height: 20_000 } as const;
/** The pointer has been moved by the user when it is further than this from where it waits. */
const MOVED_PX = 8;
/** The part of the window that one step is meant to scroll: enough overlap is left to match. */
const STEP_SHARE = 0.4;
const MAX_NOTCHES = 6;
const SETTLE = { first: 100, between: 70, tries: 14 } as const;
/** A wait for a page that loads as it is scrolled, before it is taken to have ended. */
const LOAD_WAIT_MS = 500;
const END_TRIES = 2;
const RECOVERIES = 2;

/** Whether two pictures are the same but for a blinking caret or a spinner. */
function settled(a: Frame, b: Frame): boolean {
  if (a.data.length !== b.data.length) return false;
  let different = 0;
  const allowed = Math.ceil(a.width * a.height * 0.0005);
  for (let at = 0; at < a.data.length; at += 4) {
    if (a.data.readUInt32LE(at) !== b.data.readUInt32LE(at)) {
      different += 1;
      if (different > allowed) return false;
    }
  }
  return true;
}

export async function scrollAndStitch(
  ports: ScrollPorts,
  { area, park, signal }: ScrollRequest,
): Promise<ScrollResult> {
  const wheelAt = {
    x: area.x + Math.round(area.width / 2),
    y: area.y + Math.round(area.height / 2),
  };
  const origin = ports.cursor();
  const stopped = (): boolean => signal.aborted;

  /** The picture once the scrolling has come to rest. */
  const rest = async (): Promise<Frame> => {
    await ports.sleep(SETTLE.first);
    let previous = await ports.grab(area);
    for (let tries = 0; tries < SETTLE.tries && !stopped(); tries += 1) {
      await ports.sleep(SETTLE.between);
      const next = await ports.grab(area);
      if (settled(previous, next)) return next;
      previous = next;
    }
    return previous;
  };

  const turn = async (notches: number): Promise<boolean> => {
    ports.moveCursor(wheelAt);
    const taken = ports.wheel(notches);
    await ports.sleep(20);
    ports.moveCursor(park);
    return taken;
  };

  ports.moveCursor(park);
  const stitcher = new Stitcher(await rest());
  let scrolled = 0;
  let end: ScrollEnd = 'limit';
  let notches = 1;
  /** Fewer once a step has leapt past what could be matched. */
  let most = MAX_NOTCHES;
  let perNotch: number | undefined;
  let still = 0;
  let recoveries = 0;
  try {
    for (let step = 0; step < SCROLL_LIMITS.steps; step += 1) {
      if (stopped()) {
        end = 'stopped';
        break;
      }
      const cursor = ports.cursor();
      if (cursor && Math.hypot(cursor.x - park.x, cursor.y - park.y) > MOVED_PX) {
        end = 'mouse';
        break;
      }
      if (!(await ports.onTop(wheelAt))) {
        end = 'covered';
        break;
      }
      if (!(await turn(-notches))) {
        end = 'covered';
        break;
      }
      const frame = await rest();
      const added = stitcher.add(frame, perNotch === undefined ? undefined : perNotch * notches);
      if (added.status === 'moved') {
        scrolled += added.offset;
        perNotch = added.offset / notches;
        notches = Math.min(most, Math.max(1, Math.floor((area.height * STEP_SHARE) / perNotch)));
        still = 0;
      } else if (added.status === 'still') {
        still += 1;
        if (still > END_TRIES) {
          end = 'end';
          break;
        }
        await ports.sleep(LOAD_WAIT_MS);
      } else if (notches > 1 && recoveries < RECOVERIES) {
        // Scrolled too far to be matched: back up and take smaller steps.
        recoveries += 1;
        await turn(notches);
        await rest();
        notches = Math.ceil(notches / 2);
        most = notches;
      } else {
        end = 'lost';
        break;
      }
      if (stitcher.length >= SCROLL_LIMITS.height) break;
    }
  } finally {
    if (origin) ports.moveCursor(origin);
  }
  return { frame: stitcher.result(), scrolled, end };
}
