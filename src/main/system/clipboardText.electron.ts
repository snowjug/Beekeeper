import { clipboard } from 'electron';
import type { ClipboardText } from '../hive/tools/clipboard/ports';

/** Electron's clipboard as the smart clipboard history needs it: the text that is on it, and a text put on it. Both are asynchronous in this version of Electron, and either can reject. */
export function createElectronClipboardText(): ClipboardText {
  return {
    read: () => clipboard.readText(),
    write: (text) => clipboard.writeText(text),
  };
}
