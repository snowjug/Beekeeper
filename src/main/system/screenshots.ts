import { win32 } from 'node:path';
import type { SystemFs } from './systemFs';
import { ScreenshotLeftBehind, SystemError, type ScreenshotResult, type SystemApi } from './types';

export type ScreenshotApi = Pick<SystemApi, 'takeScreenshot'>;

export interface CapturedScreen {
  png: Buffer;
  width: number;
  height: number;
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

/** Takes away what was written for a request that ended; a file that stays (it is locked) is said, with where it is. */
async function takeAway(fs: SystemFs, path: string, stuck: Set<string>): Promise<void> {
  try {
    await fs.remove(path);
  } catch (error) {
    // Kept in mind: it is tried again at the next screenshot, when whatever holds the file may have let go of it.
    stuck.add(path);
    throw new ScreenshotLeftBehind(path, error);
  }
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
  const stuck = new Set<string>();
  return {
    async takeScreenshot(signal, beforeWrite): Promise<ScreenshotResult> {
      signal?.throwIfAborted();
      for (const path of [...stuck]) {
        try {
          await fs.remove(path);
          stuck.delete(path);
        } catch {
          // Still held: it stays in mind, and what was asked for now goes on.
        }
      }
      // The kept pictures were taken away while the request could have been stopped: nothing is started after that.
      signal?.throwIfAborted();
      /** The last look before the disk is touched: a stop comes first, and the caller's no ends the request as it said. */
      const mayWrite = (): void => {
        signal?.throwIfAborted();
        beforeWrite?.();
      };
      let captured: Awaited<ReturnType<typeof capture>>;
      try {
        captured = await capture();
      } catch (error) {
        throw new SystemError('failed', 'Could not capture the screen.', { cause: error });
      }
      // The screen was captured while the task could have been stopped: nothing is saved after that.
      signal?.throwIfAborted();
      const { png, width, height } = captured;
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
          // synchronised failed): what was made for this request is not kept, so no half picture is left in Pictures.
          await takeAway(fs, path, stuck);
          // A stop that came while it was written ends the request as the stop, and not as a failed write.
          signal?.throwIfAborted();
          throw new SystemError('failed', 'Could not save the screenshot.', { cause: error });
        }
        // The stop came while the file was being written (the folder is often synchronised, so that takes a while): what
        // was written for a request that is no more is not kept, and the request ends as it would have before the write.
        if (signal?.aborted) {
          await takeAway(fs, path, stuck);
          signal.throwIfAborted();
        }
        return { path, width, height };
      }
      throw new SystemError('failed', 'Could not find a free file name for the screenshot.');
    },
  };
}
