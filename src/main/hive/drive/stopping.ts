/**
 * The screen engine as the emergency stop meets it. The program stays up for a minute after the last task that worked the
 * screen, with no task left to be cancelled, so the stop that reaches only it has to say so: it counts as a stop that
 * reached something, which is what puts it in the audit log and keeps the toast from saying that nothing was running. So is
 * a program that was ended and whose tree could not be: what it started may run still, and the engine keeps it for that. A stop
 * reaches it as well, ends it again behind the stop (which does not wait for it), and says that not all of what it reached is
 * over, for nobody knows yet whether the end works this time: the next stop finds out.
 */
import type { StoppableOperation } from '@main/guardian/stop';
import { failureForLog } from '@shared/failure';
import type { Logger } from '@shared/logger';

/** The longest that the quit of the app waits for the program of the screen to be gone. */
export const QUIT_WAIT_MS = 3_000;

/** What the stop needs of the engine. */
export interface StoppableEngine {
  /** Whether there is a program for a stop to reach: one that runs, or one that is still starting. */
  readonly running: boolean;
  /** How many programs that were ended could not be ended to the end, so that what they started may run still. Absent: none. */
  readonly stranded?: number;
  /** Never throws and starts nothing. It ends again what could not be ended to the end, and does not wait for that. */
  stop(): Promise<void>;
}

export function screenEngineStop(engine: StoppableEngine, logger: Logger): StoppableOperation {
  return {
    id: 'screen-engine',
    cancel: () => {
      // Looked at before the stop is sent, and the stop is not waited for: it is counted as it is sent. It is sent when
      // there is no program as well, so that a call that is waiting for its turn is not sent after it.
      const stranded = engine.stranded ?? 0;
      const reached = (engine.running ? 1 : 0) + stranded;
      engine.stop().catch((error: unknown) => {
        logger.warn('The screen engine could not be stopped', failureForLog(error));
      });
      return stranded > 0 ? { cancelled: reached, incomplete: true } : reached;
    },
  };
}

/** What the quit of the app needs of the engine. */
export interface QuittingEngine {
  /** A program that runs, or is starting. */
  readonly running: boolean;
  /** A program that was ended a moment ago and is not over yet: not gone, what it held down not let go of, or what it started not ended. */
  readonly ending: boolean;
  /** Ends the program, asking it to stop first, and nothing starts it again. */
  shutdown(): void;
  /**
   * Resolves when what was ended is over (gone, what it held down let go of, what it started ended: what failed to be is ended
   * again), and fails when it is not, or when `timeoutMs` has passed.
   */
  terminate(timeoutMs: number): Promise<void>;
}

/**
 * Ends the program of the screen for the quit of the app, and holds the quit until it is over. Once the app is gone nothing can
 * ask the program to let go of a key or a button that it holds, and Windows ends it at once, so that it cannot: the program is
 * asked to stop first, and when it did not say that it stopped, Beekeeper lets go of what it left pressed once it is gone. The
 * quit waits for all of that, for `waitMs` at the most, and goes on in the end whatever came of it. Says whether the quit is held
 * (and `quit` is what runs it again): when there is nothing to wait for it is not.
 */
export function holdQuitForEngine(
  engine: QuittingEngine,
  quit: () => void,
  logger: Logger,
  waitMs: number = QUIT_WAIT_MS,
): boolean {
  const waiting = engine.running || engine.ending;
  engine.shutdown();
  if (!waiting) return false;
  engine
    .terminate(waitMs)
    .catch((error: unknown) => {
      logger.warn('The screen engine was still running when the app quit', failureForLog(error));
    })
    .finally(quit);
  return true;
}
