/**
 * The native window of the workflows, through Electron: a message box of the operating system, shown over the window that the question belongs to (so that it cannot be clicked past), with
 * Cancel as the button that Enter and Esc press and the one that the close box is. It answers true only for the button that does the thing, and false for anything else, including an error.
 */
import { dialog, type BrowserWindow, type MessageBoxOptions } from 'electron';
import type { ConfirmOwner, ConfirmPort } from './confirmer';

export function createElectronConfirm(
  windowOf: (owner: ConfirmOwner) => BrowserWindow | undefined,
): ConfirmPort {
  return {
    async ask(page, owner, signal) {
      if (signal.aborted) return false;
      const options: MessageBoxOptions = {
        type: 'question',
        title: 'Beekeeper',
        message: page.message,
        detail: page.detail,
        buttons: ['Cancel', page.ok],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
        signal,
      };
      try {
        const parent = windowOf(owner);
        const result =
          parent !== undefined && !parent.isDestroyed()
            ? await dialog.showMessageBox(parent, options)
            : await dialog.showMessageBox(options);
        return result.response === 1 && !signal.aborted;
      } catch {
        return false;
      }
    },
  };
}
