/**
 * What the page of the settings may ask of the clipboard history: where it stands (a count and a few flags, never a word of what was copied) and to forget
 * all of it. The router has checked by now that the window is the settings window and that the payload is what the channel takes (`clear` comes with
 * `confirm: true`). Nothing else of the history is reachable from a window: what it holds is read and put back on the clipboard through the commands of the
 * bar, which are the user's own words.
 */
import type { IpcRouter } from '../../../ipc/router';
import type { ClipboardHistory } from './history';

export interface ClipboardHandlerDeps {
  router: Pick<IpcRouter, 'handle'>;
  history: Pick<ClipboardHistory, 'status' | 'clear'>;
}

export function registerClipboardHandlers({ router, history }: ClipboardHandlerDeps): void {
  router.handle('clipboard:status', () => history.status());
  router.handle('clipboard:clear', () => history.clear());
}
