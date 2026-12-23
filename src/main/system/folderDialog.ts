/**
 * The folder dialog of Windows, for the project folder of agents (AG-07): over the settings window, and nothing of what is chosen is remembered by Windows as a recent document. It is an adapter of
 * Electron, so it is outside the Hive, and `app.ts` hands it to the handler that asks for it.
 */
import { dialog, type BrowserWindow, type OpenDialogOptions } from 'electron';

export function createFolderPicker(
  parentOf: () => BrowserWindow | undefined,
  words: { title: string; buttonLabel: string } = {
    title: 'Choose your project folder',
    buttonLabel: 'Use this folder',
  },
): () => Promise<string | null> {
  return async () => {
    const options: OpenDialogOptions = {
      ...words,
      properties: ['openDirectory', 'dontAddToRecent'],
    };
    const parent = parentOf();
    const result =
      parent !== undefined && !parent.isDestroyed()
        ? await dialog.showOpenDialog(parent, options)
        : await dialog.showOpenDialog(options);
    return result.canceled ? null : (result.filePaths[0] ?? null);
  };
}
