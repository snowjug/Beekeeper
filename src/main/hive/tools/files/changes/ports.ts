/**
 * What the engine asks of the disk when it changes files. Every call is for one path and never follows a link, never replaces what is there and never copies: a call that could do
 * any of those is not on this port. A real one is thin (`disk.ts`, over Node and the calls of Windows that Node does not make); the tests use a disk in memory.
 */
import type { FileFacts } from './types';

/**
 * What a move came to: it was made; something is at the new place; nothing is at the old one; a program has the file; the last word said no and nothing was done; it could not be made, for any
 * other reason; or `stranded`, which is that a file that is only given the letters of another case was taken to the name that it waits under (`waitingPathOf`) and could be put neither at the
 * new letters nor back, so that it is in its folder under that name and at neither of its own.
 */
export type MoveResult = 'moved' | 'exists' | 'missing' | 'busy' | 'held' | 'failed' | 'stranded';

export interface FileOpsPort {
  /** What the disk says of the path itself, or null when nothing is there. Never throws. */
  facts(path: string): Promise<FileFacts | null>;
  /** The names in a folder, or null when it cannot be read. */
  names(path: string): Promise<readonly string[] | null>;
  /** Where the path really is, with every link on the way followed; null when it is not there or cannot be told. */
  realpath(path: string): Promise<string | null>;
  /** Makes a folder whose parent is there. `there` when it was a folder already. */
  makeFolder(path: string): Promise<'made' | 'there' | 'failed'>;
  /**
   * Takes a folder away when nothing is in it. `proceed` is the last word: it is asked right before the call, after what the adapter looked at was awaited, and when it says no nothing is
   * taken away and the answer is `held`.
   */
  removeFolderIfEmpty(
    path: string,
    proceed?: () => boolean,
  ): Promise<'removed' | 'not-empty' | 'missing' | 'held' | 'failed'>;
  /**
   * Puts the file at the new place, on the same volume, under the new name. Nothing at the new place is ever replaced (`exists`), and a move that would have to copy is not made
   * (`failed`): the file is at the old place or the new one, never at both and never cut in two. `proceed` is the last word: it is asked once more as the last thing before the file is
   * touched, after everything that was awaited (the loading of a native module included), and when it says no nothing is done and the answer is `held`.
   */
  move(from: string, to: string, proceed?: () => boolean): Promise<MoveResult>;
  /** Whether the drive of the path is a drive of this PC; false for a share, a drive that is mapped to one, and where that cannot be told. */
  isLocal(path: string): Promise<boolean>;
}
