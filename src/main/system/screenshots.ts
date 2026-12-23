import { win32 } from 'node:path';
import { CaptureNotChecked } from '../capture/notChecked';
import { fingerprintOf, type SystemFs } from './systemFs';
import {
  ScreenshotLeftBehind,
  SystemError,
  type LastLook,
  type ScreenshotResult,
  type SystemApi,
} from './types';

export type ScreenshotApi = Pick<SystemApi, 'takeScreenshot'>;

export interface CapturedScreen {
  png: Buffer;
  width: number;
  height: number;
  /** The display that the picture was taken of, when it is told. */
  display?: number;
}

export interface ScreenshotOptions {
  /** Grabs the display under the cursor as PNG (implemented by src/main/capture). */
  capture: () => Promise<CapturedScreen>;
  /** Folder that receives the files, e.g. Pictures\Beekeeper. Created on demand. */
  picturesDir: string;
  fs: SystemFs;
  now: () => number;
}

const MAX_NAME_ATTEMPTS = 50;

/** Pictures that could not be taken away: where each is, and what it held when it was written. */
type Kept = Map<string, string>;

/** Windows does not tell capitals apart in a name. */
const sameFile = (one: string, other: string): boolean =>
  win32.normalize(one).toLowerCase() === win32.normalize(other).toLowerCase();

/**
 * Takes away what was written for a request that ended. A file that stays (it is locked) is said, with where it is, and is
 * kept in mind with what it held (`held`), so that it is taken away later only for as long as it still holds that. What is
 * known to be held is taken away only while it still holds it, also at the second try that follows a wait: a file that was
 * changed or put in its place meanwhile is left, and nothing of this request is then left behind.
 */
async function takeAway(fs: SystemFs, path: string, held: string, kept: Kept): Promise<void> {
  try {
    await fs.removeWhileHolding(path, held);
  } catch (error) {
    // Tried again at the next screenshot, when whatever holds the file may have let go of it.
    kept.set(path, held);
    throw new ScreenshotLeftBehind(path, error);
  }
}

/**
 * Takes away what a write that failed may have left at `path`: the half of the picture, and only that. What is there is
 * the beginning of what was written, or it is not, and then somebody else put it there (the file that the write made was
 * taken away, and this name is free again to them): such a file is theirs and is left as it is. A file that cannot be
 * looked at is left too, and said, with where it is: whether it is the half is not known.
 */
async function takeAwayHalf(
  fs: SystemFs,
  path: string,
  whole: Uint8Array,
  kept: Kept,
): Promise<void> {
  let half: string | null;
  try {
    half = await fs.fingerprintPartOf(path, whole);
  } catch (error) {
    throw new ScreenshotLeftBehind(path, error);
  }
  if (half !== null) await takeAway(fs, path, half, kept);
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/** "Screenshot 2026-11-10 16-20-53.png"; later attempts in the same second get " (2)", " (3)"... */
export function screenshotFileName(date: Date, attempt = 1): string {
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const time = `${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`;
  return `Screenshot ${day} ${time}${attempt > 1 ? ` (${attempt})` : ''}.png`;
}

export function createScreenshotApi(options: ScreenshotOptions): ScreenshotApi {
  const { capture, picturesDir, fs, now } = options;
  /** Pictures of requests that ended, that could not be taken away: a screen may be on them, so they are not forgotten. */
  const kept: Kept = new Map();
  /**
   * Takes away the pictures that were kept, now that this request has its own picture (`current`): they are never touched
   * for a request that has none (one that was refused, stopped or failed changes nothing of them). It is housekeeping, and
   * no part of the request: the caller's last look is asked before each, as for a request that has changed something
   * already, and a no (or a stop) only leaves them kept; one that is still held stays kept, and is tried at the next.
   *
   * A name is not a picture: it may be free again, and then be the name of `current` (which is never taken away), or of a
   * file that somebody else put there. Only a file that still holds what was written is taken away; one that is gone, or
   * holds something else, is forgotten and not touched.
   */
  async function takeAwayKept(
    signal: AbortSignal | undefined,
    lastLook: LastLook | undefined,
    current: string,
  ): Promise<void> {
    for (const [path, held] of [...kept]) {
      if (sameFile(path, current)) {
        kept.delete(path);
        continue;
      }
      try {
        signal?.throwIfAborted();
      } catch {
        return;
      }
      let found: string | null;
      try {
        found = await fs.fingerprint(path);
      } catch {
        // It cannot be looked at (it is still held): it stays in mind, and what was asked for now goes on.
        continue;
      }
      if (found !== held) {
        kept.delete(path);
        continue;
      }
      try {
        signal?.throwIfAborted();
        lastLook?.(true);
      } catch {
        return;
      }
      try {
        // It is looked at again by the deletion itself, before each try and after each wait: the file may be changed, or
        // another put in its place, while Windows holds the deletion back.
        await fs.removeWhileHolding(path, held);
        kept.delete(path);
      } catch {
        // Still held: it stays in mind, and what was asked for now goes on.
      }
    }
  }
  return {
    async takeScreenshot(signal, lastLook): Promise<ScreenshotResult> {
      signal?.throwIfAborted();
      /** The last look before the disk is touched: a stop comes first, and the caller's no ends the request as it said. */
      const mayWrite = (): void => {
        signal?.throwIfAborted();
        lastLook?.(false);
      };
      let captured: Awaited<ReturnType<typeof capture>>;
      try {
        captured = await capture();
      } catch (error) {
        throw new SystemError(
          'failed',
          error instanceof CaptureNotChecked ? error.message : 'Could not capture the screen.',
          { cause: error },
        );
      }
      // The screen was captured while the task could have been stopped: nothing is saved after that.
      signal?.throwIfAborted();
      const { png, width, height, display } = captured;
      if (png.length === 0 || !Number.isInteger(width) || !Number.isInteger(height)) {
        throw new SystemError('failed', 'The screen capture was empty.');
      }
      // The screen was captured while read-only mode could have been switched on: not even the folder is made then.
      mayWrite();

      try {
        await fs.mkdir(picturesDir);
      } catch (error) {
        throw new SystemError('failed', 'Could not create the Pictures\\Beekeeper folder.', {
          cause: error,
        });
      }

      const takenAt = new Date(now());
      for (let attempt = 1; attempt <= MAX_NAME_ATTEMPTS; attempt += 1) {
        // The folder was made while the task could have been stopped: nothing is written after that.
        mayWrite();
        const path = win32.join(picturesDir, screenshotFileName(takenAt, attempt));
        try {
          await fs.writeNewFile(path, png);
        } catch (error) {
          // A file that is there is not ours: it is left as it is, and the next name is tried.
          if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue;
          // Any other failure may have come after the file was made (the disk filled up, or the closing of a folder that is
          // synchronised failed): what was made for this request is not kept, so no half picture is left in Pictures. The
          // write took away what it made as far as it could; what is there now is the half of the picture when a hold did
          // not let it go, or something that somebody put there since: only the half is taken away, and only while it is that.
          await takeAwayHalf(fs, path, png, kept);
          // A stop that came while it was written ends the request as the stop, and not as a failed write.
          signal?.throwIfAborted();
          throw new SystemError('failed', 'Could not save the screenshot.', { cause: error });
        }
        // The pictures that were kept are taken away now that this request has one of its own, and not before.
        await takeAwayKept(signal, lastLook, path);
        // The stop came while the file was being written (the folder is often synchronised, so that takes a while) or
        // the kept pictures were taken away: what was written for a request that is no more is not kept, and the request
        // ends as it would have before the write.
        if (signal?.aborted) {
          await takeAway(fs, path, fingerprintOf(png), kept);
          signal.throwIfAborted();
        }
        return { path, width, height, display };
      }
      throw new SystemError('failed', 'Could not find a free file name for the screenshot.');
    },
  };
}
