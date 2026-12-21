/**
 * The end of the program, for the sealed documents. A change of a sealed document is asked for and made a moment later, one at a time, so that something that was asked for just before
 * the quit may not have been written: the quit waits for it, for `waitMs` at the most, and goes on in the end whatever came of it. Nothing is waited for when nothing is asked for.
 */
import { failureForLog } from '@shared/failure';
import type { Logger } from '@shared/logger';

/** The longest that the quit of the app waits for what the sealed documents still hold back. */
export const STORES_QUIT_WAIT_MS = 1_500;

export interface QuittingStore {
  /** A change that was asked for is not over. */
  busy(): boolean;
  /** Resolves when what was asked for is over. */
  idle(): Promise<void>;
}

/** Holds the quit while a store has a change that is not over, and says whether it is held (and `quit` is what runs it again): it is not when there is nothing to wait for. */
export function holdQuitForStores(
  stores: readonly QuittingStore[],
  quit: () => void,
  logger: Logger,
  waitMs: number = STORES_QUIT_WAIT_MS,
): boolean {
  const waiting = stores.filter((store) => store.busy());
  if (waiting.length === 0) return false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, waitMs);
  });
  Promise.race([Promise.all(waiting.map((store) => store.idle())).then(() => undefined), limit])
    .catch((error: unknown) => {
      logger.warn(
        'What was learned could not be written before the app quit',
        failureForLog(error),
      );
    })
    .finally(() => {
      if (timer !== undefined) clearTimeout(timer);
      quit();
    });
  return true;
}

export interface QuitHold {
  /** The screen engine: asked to stop, and `quit` is what runs after it when it takes a moment. Says whether the quit is held for it. */
  engine: (quit: () => void) => boolean;
  /** What is waited for besides it. */
  stores: readonly QuittingStore[];
  /** The quit of the app. */
  quit: () => void;
  logger: Logger;
  waitMs?: number;
}

/**
 * The end of the program: the screen engine first, which has its own hold and runs `quit` when it is over, and what the sealed documents still hold back after it. The documents are
 * looked at again when the engine is over, for a change can be asked for while it ends, and the quit never goes ahead of a write that is under way (for as long as `waitMs`). Says
 * whether the quit is held (and `quit` is what runs it): it is not when there is nothing to wait for.
 */
export function holdQuit({ engine, stores, quit, logger, waitMs }: QuitHold): boolean {
  const afterEngine = (): void => {
    if (!holdQuitForStores(stores, quit, logger, waitMs)) quit();
  };
  if (engine(afterEngine)) return true;
  return holdQuitForStores(stores, quit, logger, waitMs);
}

/**
 * A sealed document and the task that goes on while the program quits. The quit stops the task, and the record of how it ended is asked for a moment after the stop: a look at the document
 * alone, made when the stop is given, is too early to see it. So the quit is held while a task goes on, and what is waited for is the task, and then the document.
 */
export function storeAtQuit(
  store: QuittingStore,
  tasks: { active(): boolean; idle(): Promise<void> },
): QuittingStore {
  return {
    busy: () => store.busy() || tasks.active(),
    idle: async () => {
      await tasks.idle();
      await store.idle();
    },
  };
}
