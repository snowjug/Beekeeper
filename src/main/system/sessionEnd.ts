/**
 * What the program does when Windows ends the session (shutdown, restart, log off). Electron does not send `before-quit` then, and what the stores still held back (a write that waits for its debounce, one that
 * waits to be tried again) was lost (c-win 081847 F1). Each window of Windows is told that the session ends (`session-end`, an event of `BrowserWindow` that Windows alone sends), and the stores are
 * written out at once, with the same function that the end of the program uses. Every window that is told writes them out: they write only what is still held back, so that more than once does no harm.
 */
import { failureForLog } from '@shared/failure';
import type { Logger } from '@shared/logger';

/** What a window has of Electron's `BrowserWindow` that this needs. */
export interface SessionWindow {
  on(event: 'session-end', listener: () => void): unknown;
}

export interface SessionEndDeps {
  /** The windows that there are now. */
  windows: () => readonly SessionWindow[];
  /** Tells every window that is made from now on (Electron's `browser-window-created`). */
  onWindowCreated: (listener: (window: SessionWindow) => void) => void;
  /** Writes out what the stores hold back, at once and without waiting. */
  flush: () => void;
  logger: Logger;
}

export function flushWhenTheSessionEnds(deps: SessionEndDeps): void {
  const told = (): void => {
    try {
      deps.flush();
    } catch (error) {
      deps.logger.error(
        'The stores could not be written out when the session ended',
        failureForLog(error),
      );
    }
  };
  const arm = (window: SessionWindow): void => {
    window.on('session-end', told);
  };
  for (const window of deps.windows()) arm(window);
  deps.onWindowCreated(arm);
}
