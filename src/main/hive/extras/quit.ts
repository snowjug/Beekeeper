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
