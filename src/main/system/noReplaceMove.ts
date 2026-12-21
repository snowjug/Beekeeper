/**
 * A file put at a new place on the same volume without replacing anything and without copying (kernel32's MoveFileExW with no flag at all, through koffi). Node's own rename is
 * the same call with MOVEFILE_REPLACE_EXISTING (libuv's `fs__rename`), which would put the file over one that is at the new place, and `win32Move.ts` asks for that on purpose;
 * the engine that sorts the files of the user must never do it, and a move that would have to copy (another volume: MOVEFILE_COPY_ALLOWED) is not made either. So what the call says
 * is one of: it was made, something is at the new place, there is nothing at the old one, a program has the file, or it was not made for another reason.
 *
 * The last error of Windows is read with GetLastError right after the call, bound through koffi as `win32Move.ts` binds it, and not with `koffi.errno()`.
 * Where there is no such move (off Windows, or where the native module cannot be loaded) nothing is moved: the answer is that it was not made.
 */
import { win32 } from 'node:path';
import { bindWin32Move, type Win32Move } from './win32Move';
import { loadKoffi, type KoffiLoader } from './win32';

/** What the call came to. `not-found` is either that the file is gone or that a folder on the way is: the caller looks at which. `held` is that the last word of the caller said no and the call was not made. */
export type NativeMoveResult = 'moved' | 'exists' | 'not-found' | 'busy' | 'held' | 'failed';

export interface NoReplaceMove {
  /** Never rejects. `proceed` is asked right before the native call (after the module is loaded, with nothing awaited in between), and when it says no the call is not made. */
  move(from: string, to: string, proceed?: () => boolean): Promise<NativeMoveResult>;
}

const ERROR_FILE_NOT_FOUND = 2;
const ERROR_PATH_NOT_FOUND = 3;
const ERROR_SHARING_VIOLATION = 32;
const ERROR_LOCK_VIOLATION = 33;
const ERROR_FILE_EXISTS = 80;
const ERROR_ALREADY_EXISTS = 183;

/** What an error number of Windows says of a move. */
export function resultOfWin32Error(error: number): NativeMoveResult {
  switch (error) {
    case ERROR_FILE_EXISTS:
    case ERROR_ALREADY_EXISTS:
      return 'exists';
    case ERROR_FILE_NOT_FOUND:
    case ERROR_PATH_NOT_FOUND:
      return 'not-found';
    case ERROR_SHARING_VIOLATION:
    case ERROR_LOCK_VIOLATION:
      return 'busy';
    default:
      return 'failed';
  }
}

/** No flag: not MOVEFILE_REPLACE_EXISTING, not MOVEFILE_COPY_ALLOWED. */
const NO_FLAGS = 0;

/** The port over the raw calls. The paths go in their long form (`\\?\`), as Node's own calls send them. */
export function noReplaceMoveOver(native: Win32Move): NoReplaceMove {
  return {
    move: (from, to, proceed) => {
      if (from.includes('\0') || to.includes('\0')) return Promise.resolve('failed');
      try {
        // The last word, and the call right after it: nothing is awaited in between.
        if (proceed !== undefined && !proceed()) return Promise.resolve('held');
        const moved = native.moveFileExW(
          win32.toNamespacedPath(from),
          win32.toNamespacedPath(to),
          NO_FLAGS,
        );
        if (moved !== 0) return Promise.resolve('moved');
        // Read at once: anything that is called before it may change it.
        return Promise.resolve(resultOfWin32Error(native.getLastError()));
      } catch {
        return Promise.resolve('failed');
      }
    },
  };
}

export interface LazyNoReplaceMoveOptions {
  /** Default: this machine's. */
  platform?: string;
  /** Default: the real koffi. */
  load?: KoffiLoader;
}

/** The move of this PC. The native module is loaded at the first move; where it cannot be, or off Windows, no file is moved. */
export function createLazyNoReplaceMove(options: LazyNoReplaceMoveOptions = {}): NoReplaceMove {
  const none: NoReplaceMove = { move: () => Promise.resolve('failed') };
  if ((options.platform ?? process.platform) !== 'win32') return none;
  let loading: Promise<NoReplaceMove> | null = null;
  const port = (): Promise<NoReplaceMove> => {
    loading ??= (options.load ?? loadKoffi)()
      .then((koffi) => noReplaceMoveOver(bindWin32Move(koffi)))
      .catch(() => none);
    return loading;
  };
  return { move: async (from, to, proceed) => (await port()).move(from, to, proceed) };
}
