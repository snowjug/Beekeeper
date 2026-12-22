/**
 * What of a picture that the user takes (Circle to Search, Capture Studio, "take a screenshot") is blacked out while Settings > Guardian says to (GU-06): where a window of a program that is never
 * touched (the built-in list and the user's), or of a program that cannot be named, is inside it. The whole of each such window is painted, also where another window lies over it: a window can be
 * see-through in ways that Windows does not tell, and one that lies over it can go while the picture is taken. Tasks are held to a stricter rule (`hive/drive/tools.ts`: the whole picture is dropped).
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

/**
 * The excluded windows as far as they are inside the frame, in the pixels of the screen. Beekeeper's own windows are held to the same rules: the bar and the glow are taken off the screen before a
 * picture, and what is left of it (Settings, a pinned screenshot) is painted when the user excluded Beekeeper.
 */
export function excludedParts(
  windows: readonly ProbedWindow[],
  frame: PixelRect,
  excluded: (window: ProbedWindow) => boolean,
): PixelRect[] {
  return windows
    .filter((window) => overlaps(window.bounds, frame) && excluded(window))
    .map(({ bounds }) => {
      const x = Math.max(bounds.x, frame.x);
      const y = Math.max(bounds.y, frame.y);
      return {
        x,
        y,
        width: Math.min(bounds.x + bounds.width, frame.x + frame.width) - x,
        height: Math.min(bounds.y + bounds.height, frame.y + frame.height) - y,
      };
    });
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
  const signal = AbortSignal.timeout(LIST_MS);
  // The signal ends a probe that looks at it; the race ends the wait for one that does not.
  const late = new Promise<never>((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason as Error), { once: true });
  });
  let windows: readonly ProbedWindow[] | null;
  try {
    windows = await Promise.race([rules.windows(signal), late]);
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
