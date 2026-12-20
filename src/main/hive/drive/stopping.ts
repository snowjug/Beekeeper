/**
 * The screen engine as the emergency stop meets it. The program stays up for a minute after the last task that worked the
 * screen, with no task left to be cancelled, so the stop that reaches only it has to say so: it counts as a stop that
 * reached something, which is what puts it in the audit log and keeps the toast from saying that nothing was running.
 */
import type { StoppableOperation } from '@main/guardian/stop';
import { failureForLog } from '@shared/failure';
import type { Logger } from '@shared/logger';

/** What the stop needs of the engine. */
export interface StoppableEngine {
  /** Whether there is a program for a stop to reach: one that runs, or one that is still starting. */
  readonly running: boolean;
  /** Never throws and starts nothing. */
  stop(): Promise<void>;
}

export function screenEngineStop(engine: StoppableEngine, logger: Logger): StoppableOperation {
  return {
    id: 'screen-engine',
    cancel: () => {
      // Looked at before the stop is sent, and the stop is not waited for: it is counted as it is sent. It is sent when
      // there is no program as well, so that a call that is waiting for its turn is not sent after it.
      const reached = engine.running;
      engine.stop().catch((error: unknown) => {
        logger.warn('The screen engine could not be stopped', failureForLog(error));
      });
      return reached ? 1 : 0;
    },
  };
}
