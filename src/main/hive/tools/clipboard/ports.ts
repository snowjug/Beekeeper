/**
 * What the smart clipboard history (TO-04) asks of the PC, as ports, so that all of it is tested against fakes that can fail at every step. The real ones are made in `app.ts` over user32
 * (the number that Windows counts the changes of the clipboard with, who owns it, which formats it has: none of them opens the clipboard), Electron's clipboard (its text) and the window
 * probe (the window in front), and over a sealed file of the user-data folder.
 */
import type { AppRef } from '@shared/hive/tools/clipboard/capture';
import type { ClipboardItem } from '@shared/hive/tools/clipboard/item';

/** What Windows says of the clipboard without opening it: a program that has it open is not disturbed by a question that these answer. */
export interface ClipboardProbe {
  /** The number that Windows counts the changes of the clipboard with; null when it cannot be read, and 0 when Windows says nothing. */
  sequence(): number | null;
  /** Who put the copy on the clipboard (`GetClipboardOwner`); null when nobody owns it or the owner cannot be told. */
  owner(): AppRef | null;
  /**
   * A format of the clipboard says that the copy is not to be recorded: any of `ExcludeClipboardContentFromMonitorProcessing`, `CanIncludeInClipboardHistory` and
   * `CanUploadToCloudClipboard` is there (what they hold is not read: a copy that names one of them is left alone, whatever it says). Null when it cannot be told.
   */
  excluded(): boolean | null;
  /** Resolves once the questions above can be answered (the native module loads at the first one): what is asked on demand waits for it. Never rejects. Absent: they can be answered at once. */
  ready?(): Promise<void>;
}

/** The text of the clipboard. Electron's clipboard is asynchronous, and either call can reject (another program has the clipboard open). */
export interface ClipboardText {
  /** The text that is on the clipboard, or '' when there is none. */
  read(): Promise<string>;
  write(text: string): Promise<void>;
}

/** What the history holds, as it was left on the disk, sealed. */
export type StorageLoad =
  | { state: 'absent' }
  | { state: 'ready'; items: ClipboardItem[] }
  /** There is a file that cannot be opened (it was sealed by another user of Windows, or it is damaged): of no use to anyone. */
  | { state: 'damaged' }
  /** Nothing can be sealed on this PC. */
  | { state: 'unavailable' };

export interface ClipboardStorage {
  load(): Promise<StorageLoad>;
  /** Writes what is kept. Calls that follow one another are written in order and the last one wins; a write that is waiting is never written after an `erase`. Never rejects. */
  save(items: readonly ClipboardItem[]): void;
  /**
   * Resolves once the last write or erase that was asked for is done, or what was asked for after it in its place, and says whether it did what it was asked (false: it could not be written or removed,
   * or nothing can be sealed here). It is how a deletion of one item learns that the file no longer holds it. Never rejects.
   */
  flush(): Promise<boolean>;
  /** Removes what is kept on the disk and says whether nothing of it is left (false: a file could not be removed, or is locked). Never rejects. */
  erase(): Promise<boolean>;
  /** The last write could not be made (nothing can be sealed here, or the disk refused): what is kept is in memory only until one can. */
  failed(): boolean;
  /** A copy of the file that should be gone could not be removed: the disk may hold more than the list. Absent: it never does. */
  lingering?(): boolean;
}

/** Calls `run` every `ms` milliseconds until the function that is returned is called. A timer that never keeps the program alive. */
export type Every = (ms: number, run: () => void) => () => void;
