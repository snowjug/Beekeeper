/**
 * Capture Studio's scroll capture: scrolls the window under the picture with the mouse wheel, takes it again and again and
 * puts the frames together (`stitch.ts`), until the page ends, the user stops it (Esc, moving the mouse, the emergency
 * stop) or it is too long. Everything of Windows is behind `ScrollPorts`.
 */
import type { PixelRect, Point } from '@shared/hive/drive';
import type { Frame } from './stitch';
import { Stitcher, wordsOf } from './stitch';

export interface ScrollPorts {
  /** Whether the wheel at this point reaches the window that is scrolled: it is under the point and in front. */
  reaches(point: Point): Promise<boolean>;
  /** A picture of the area, with what may not be taken blacked out. */
  grab(area: PixelRect): Promise<Frame>;
  cursor(): Point | null;
  moveCursor(point: Point): void;
  /** A key or a mouse button is held: the user is doing something. */
  pressed(): boolean;
  /** Turns the mouse wheel by `notches` (negative scrolls down, also parts of one); false when Windows would not take it. */
  wheel(notches: number): boolean;
  sleep(ms: number): Promise<void>;
}

export interface ScrollRequest {
  /** The window's part of the screen, in pixels. */
  area: PixelRect;
  /** A place off the page where the pointer waits, so that no hover is in the pictures. */
  park: Point;
  signal: AbortSignal;
  /** How far one notch of the wheel is likely to scroll, in pixels: tells repeating lines apart at the first step. */
  notch: number;
  /** The most rows the picture may have. */
  maxHeight: number;
}

export type ScrollEnd = 'end' | 'stopped' | 'mouse' | 'covered' | 'refused' | 'lost' | 'limit';

export interface ScrollResult {
  frame: Frame;
  /** How far the page was scrolled and why the capture ended; `scrolled` 0 means that nothing moved. */
  scrolled: number;
  end: ScrollEnd;
}

export const SCROLL_LIMITS = { steps: 80, height: 20_000 } as const;
/** The user moved the mouse to stop when the pointer is further than this from where it waits; a nudge does not. */
const MOVED_PX = 100;
/** The part of the window that one step is meant to scroll: enough overlap is left to match. */
const STEP_SHARE = 0.4;
const MAX_NOTCHES = 6;
const SETTLE = { first: 100, between: 70, tries: 14 } as const;
/** A wait for a page that loads as it is scrolled, before it is taken to have ended. */
const LOAD_WAIT_MS = 700;
const END_TRIES = 2;
const RECOVERIES = 3;

/** Whether two pictures are the same but for a blinking caret or a spinner. */
function settled(a: Frame, b: Frame): boolean {
  if (a.data.equals(b.data)) return true;
  if (a.data.length !== b.data.length) return false;
  const first = wordsOf(a.data);
  const second = wordsOf(b.data);
  let different = 0;
  const allowed = Math.ceil(a.width * a.height * 0.0005);
  for (let at = 0; at < first.length; at += 1) {
    if (first[at] !== second[at]) {
      different += 1;
      if (different > allowed) return false;
    }
  }
  return true;
}

const distance = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y);

export async function scrollAndStitch(
  ports: ScrollPorts,
  { area, park, signal, notch, maxHeight }: ScrollRequest,
): Promise<ScrollResult> {
  const wheelAt = {
    x: area.x + Math.round(area.width / 2),
    y: area.y + Math.round(area.height / 2),
  };
  const origin = ports.cursor();
  /** Where the pointer was put last: only while it is there is it given back to where the user had it. */
  let placed = park;
  const place = (point: Point): void => {
    ports.moveCursor(point);
    placed = point;
  };
  const stopped = (): boolean => signal.aborted;
  /** The user took the mouse or a key: the pointer is left where they have it. */
  let takenOver = false;
  const userActs = (): boolean => {
    const cursor = ports.cursor();
    takenOver ||= (cursor !== null && distance(cursor, park) > MOVED_PX) || ports.pressed();
    return takenOver;
  };

  /** The picture once the scrolling has come to rest. */
  const rest = async (): Promise<Frame> => {
    await ports.sleep(SETTLE.first);
    let previous = await ports.grab(area);
    // The keys are looked at between pictures too, so that a short press is not missed.
    for (let tries = 0; tries < SETTLE.tries && !stopped() && !userActs(); tries += 1) {
      await ports.sleep(SETTLE.between);
      const next = await ports.grab(area);
      if (settled(previous, next)) return next;
      previous = next;
    }
    return previous;
  };

  /** Turns the wheel over the window; why not, when it may not. */
  const turn = async (
    notches: number,
  ): Promise<'sent' | 'stopped' | 'mouse' | 'covered' | 'refused'> => {
    if (stopped()) return 'stopped';
    if (userActs()) return 'mouse';
    const reaches = await ports.reaches(wheelAt);
    // Looking took a moment: the user may have acted meanwhile.
    if (stopped()) return 'stopped';
    if (userActs()) return 'mouse';
    if (!reaches) return 'covered';
    place(wheelAt);
    const at = ports.cursor();
    // Where the pointer cannot be told, nor can what the wheel would reach.
    if (!at) return 'covered';
    // Someone else holds the mouse: the wheel would go to whatever is under it.
    if (distance(at, wheelAt) > 2) {
      takenOver = true;
      return 'mouse';
    }
    if (!ports.wheel(notches)) return 'refused';
    await ports.sleep(20);
    const after = ports.cursor();
    if (after && distance(after, wheelAt) > 2) takenOver = true;
    else place(park);
    return 'sent';
  };

  let stitcher: Stitcher | undefined;
  let scrolled = 0;
  let end: ScrollEnd = 'limit';
  let notches = 1;
  /** Fewer once a step has leapt past what could be matched. */
  let most = MAX_NOTCHES;
  let perNotch: number | undefined;
  let still = 0;
  let recoveries = 0;
  try {
    // What was pressed before (the button that started this) does not count.
    ports.pressed();
    place(park);
    stitcher = new Stitcher(await rest());
    for (let step = 0; step < SCROLL_LIMITS.steps; step += 1) {
      const sent = await turn(-notches);
      if (sent !== 'sent') {
        end = sent;
        break;
      }
      const frame = await rest();
      const added = stitcher.add(frame, (perNotch ?? notch) * notches);
      if (added.status === 'moved') {
        scrolled += added.offset;
        perNotch = added.offset / notches;
        notches = Math.min(most, Math.max(1, Math.floor((area.height * STEP_SHARE) / perNotch)));
        still = 0;
      } else if (added.status === 'still') {
        still += 1;
        // Before anything moved there is nothing to wait for: it does not scroll.
        if (still > (scrolled > 0 ? END_TRIES : 1)) {
          end = 'end';
          break;
        }
        await ports.sleep(LOAD_WAIT_MS);
      } else if (recoveries < RECOVERIES) {
        // Scrolled too far to be matched: back up and take smaller steps.
        recoveries += 1;
        const back = await turn(notches);
        if (back !== 'sent') {
          end = back;
          break;
        }
        await rest();
        notches = notches > 1 ? Math.ceil(notches / 2) : notches / 2;
        most = notches;
      } else {
        end = 'lost';
        break;
      }
      if (stitcher.length >= maxHeight) break;
      if (takenOver) {
        end = 'mouse';
        break;
      }
    }
  } finally {
    const now = ports.cursor();
    if (origin && !takenOver && now && distance(now, placed) <= 2) ports.moveCursor(origin);
  }
  return { frame: stitcher.result(maxHeight), scrolled, end };
}
