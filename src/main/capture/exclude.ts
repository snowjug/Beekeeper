/**
 * What of a picture that the user takes (Circle to Search, Capture Studio, "take a screenshot") is blacked out while Settings > Guardian says to (GU-06): the parts of it that show a window of a
 * program that is never touched (the built-in list and the user's), or of a program that cannot be named. What another window covers is not in the picture, and is not painted. Tasks are held to a
 * stricter rule (`hive/drive/tools.ts`: the whole picture is dropped).
 */
import { nativeImage, type NativeImage } from 'electron';
import type { PixelRect } from '@shared/hive/drive';
import type { Box } from '../hive/drive/ports';
import { overlaps, type ProbedWindow } from '../hive/drive/windows';
import { paintBoxes } from './coverPicture';
import { CaptureNotChecked } from './notChecked';

/** The windows are told within this time: a probe that does not answer must not hold the picture for ever. */
const LIST_MS = 2000;

export interface CaptureRules {
  /** The switch of the settings, asked for every picture. */
  enabled: () => boolean;
  /** The windows that can be seen, the one on top first; null when that cannot be told. */
  windows: (signal: AbortSignal) => Promise<readonly ProbedWindow[] | null>;
  /** Whether a window is of a program that is never touched. */
  excluded: (window: ProbedWindow) => boolean;
}

export interface Picture {
  image: NativeImage;
  /** The size of the image in pixels. */
  width: number;
  height: number;
}

/** `part` without what `cover` lies over: at most four rectangles that do not overlap. */
function without(part: PixelRect, cover: PixelRect): PixelRect[] {
  if (!overlaps(part, cover)) return [part];
  const left = Math.max(part.x, cover.x);
  const right = Math.min(part.x + part.width, cover.x + cover.width);
  const top = Math.max(part.y, cover.y);
  const bottom = Math.min(part.y + part.height, cover.y + cover.height);
  return [
    { x: part.x, y: part.y, width: part.width, height: top - part.y },
    { x: part.x, y: bottom, width: part.width, height: part.y + part.height - bottom },
    { x: part.x, y: top, width: left - part.x, height: bottom - top },
    { x: right, y: top, width: part.x + part.width - right, height: bottom - top },
  ].filter((rect) => rect.width > 0 && rect.height > 0);
}

/**
 * The parts of the excluded windows that are seen inside the frame, in the pixels of the screen. Beekeeper's own windows are hidden before a picture is taken, so that they neither cover nor are
 * painted; a window that lets clicks through or stays on top of all may be see-through (an overlay), so it is not taken to cover what is below it.
 */
export function excludedParts(
  windows: readonly ProbedWindow[],
  frame: PixelRect,
  excluded: (window: ProbedWindow) => boolean,
): PixelRect[] {
  const covers: PixelRect[] = [];
  const parts: PixelRect[] = [];
  for (const window of windows) {
    if (window.own) continue;
    if (overlaps(window.bounds, frame) && excluded(window)) {
      const x = Math.max(window.bounds.x, frame.x);
      const y = Math.max(window.bounds.y, frame.y);
      let seen: PixelRect[] = [
        {
          x,
          y,
          width: Math.min(window.bounds.x + window.bounds.width, frame.x + frame.width) - x,
          height: Math.min(window.bounds.y + window.bounds.height, frame.y + frame.height) - y,
        },
      ];
      for (const cover of covers) seen = seen.flatMap((part) => without(part, cover));
      parts.push(...seen);
    }
    if (window.clickThrough !== true && window.topmost !== true) covers.push(window.bounds);
  }
  return parts;
}

/** The parts as pixels of the picture, which can be of another size than the frame of the display, rounded outwards. */
function boxesOf(parts: readonly PixelRect[], frame: PixelRect, picture: Picture): Box[] {
  const sx = picture.width / frame.width;
  const sy = picture.height / frame.height;
  return parts.map((part) => {
    const x = Math.floor((part.x - frame.x) * sx);
    const y = Math.floor((part.y - frame.y) * sy);
    return {
      x,
      y,
      width: Math.ceil((part.x + part.width - frame.x) * sx) - x,
      height: Math.ceil((part.y + part.height - frame.y) * sy) - y,
    };
  });
}

async function windowsNow(rules: CaptureRules): Promise<readonly ProbedWindow[]> {
  let windows: readonly ProbedWindow[] | null;
  try {
    windows = await rules.windows(AbortSignal.timeout(LIST_MS));
  } catch (error) {
    throw new CaptureNotChecked({ cause: error });
  }
  if (windows === null) throw new CaptureNotChecked();
  return windows;
}

/** Takes the picture, and blacks out what of the excluded windows is on it. Where the windows cannot be told, there is no picture. */
export async function captureExcluding<T extends Picture>(
  rules: CaptureRules,
  frame: () => PixelRect,
  take: () => Promise<T>,
): Promise<T> {
  if (!rules.enabled()) return take();
  // A window that is there when the picture is begun or when it is done may be in it.
  const before = await windowsNow(rules);
  const picture = await take();
  const after = await windowsNow(rules);
  const rect = frame();
  const excluded = (window: ProbedWindow): boolean => window.app === null || rules.excluded(window);
  const parts = [...excludedParts(before, rect, excluded), ...excludedParts(after, rect, excluded)];
  if (parts.length === 0) return picture;
  const bitmap = picture.image.toBitmap();
  if (bitmap.length !== picture.width * picture.height * 4) throw new CaptureNotChecked();
  const size = { width: picture.width, height: picture.height };
  const painted = paintBoxes(bitmap, size.width, size.height, boxesOf(parts, rect, picture));
  return { ...picture, image: nativeImage.createFromBitmap(painted, size) };
}
