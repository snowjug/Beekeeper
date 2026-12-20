/**
 * Letting the screen engine go. The engine is a program of its own, started when a task first looks at the screen.
 * Left running it would sit in memory all day, and an idle Beekeeper is meant to stay small. So a while after the
 * last task that worked the screen is over, the program is ended; the next look starts it again. It is never ended
 * while a task works the screen: a step lands where the engine's last look was, and a program that was started
 * afresh has not looked at anything.
 */
import { failureForLog } from '@shared/failure';
import type { Logger } from '@shared/logger';

/** How long the engine is kept after the last task that worked the screen: the next task may follow at once. */
export const IDLE_RELEASE_MS = 60_000;

export interface IdleReleaseDeps {
  /** Ends the engine's program. The next look starts it again. */
  release: () => void;
  logger: Logger;
  afterMs?: number;
}

export class IdleRelease {
  private readonly working = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly deps: IdleReleaseDeps) {}

  /** A task has begun to work the screen: the engine is kept for as long as it does. */
  begin(taskId: string): void {
    this.working.add(taskId);
    this.cancel();
  }

  /** The task is over. When it was the last one that worked the screen, the engine is let go after a while. */
  end(taskId: string): void {
    if (!this.working.delete(taskId) || this.working.size > 0) return;
    this.cancel();
    const timer = setTimeout(() => {
      this.timer = null;
      try {
        this.deps.release();
      } catch (error) {
        this.deps.logger.warn(
          'The screen engine could not be ended while nothing needed it',
          failureForLog(error),
        );
      }
    }, this.deps.afterMs ?? IDLE_RELEASE_MS);
    // A pending release must not keep the app from closing.
    timer.unref();
    this.timer = timer;
  }

  /** Nothing is let go any more, as at the quit of the app. */
  cancel(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }
}
