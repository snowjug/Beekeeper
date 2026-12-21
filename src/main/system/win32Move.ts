/**
 * A file put in place over another so that the move is on the disk when the call returns (kernel32's MoveFileExW with MOVEFILE_REPLACE_EXISTING and MOVEFILE_WRITE_THROUGH, through koffi).
 * Node's own rename (libuv's `fs__rename`) is the same call without the second flag, and a flush of the file that follows it does not flush the entry of the folder that records the rename, so a
 * power loss soon after could bring back the file that was there before. Windows' own words for the flag are that the call "does not return until the file is actually moved on the disk". Where
 * there is no such move (off Windows, or where the native module cannot be loaded) nothing is given, and the one who asks goes on with the rename and the flush of the file, which is the most that
 * Node alone can do.
 *
 * The last error of Windows is read with GetLastError, which is bound through koffi like the move, and not with `koffi.errno()`: that one is the `errno` of the C library, which MoveFileExW does not
 * set. koffi keeps the last error of the thread safe from Node and V8 between two calls that go through it (the change log of koffi 2.6.10, and `abi_x64_win.cc`), so the call that comes right after
 * the move reads the move's.
 */
import { win32 } from 'node:path';
import { loadKoffi, type KoffiLike, type KoffiLoader } from './win32';

/** Puts the file `from` over the file `to` and returns when that is on the disk. What it throws carries a `code`, as the errors of Node's file system do. */
export type DurableMove = (from: string, to: string) => void;

/** The raw calls: `MoveFileExW` answers 0 when the move was not made, and `GetLastError` then says why. */
export interface Win32Move {
  moveFileExW: (from: string, to: string, flags: number) => number;
  getLastError: () => number;
}

/** Binds the functions through koffi. `str16` is the type of a string that koffi makes UTF-16 and ends with a zero. */
export function bindWin32Move(koffi: KoffiLike): Win32Move {
  const kernel32 = koffi.load('kernel32.dll');
  return {
    moveFileExW: kernel32.func(
      'int MoveFileExW(str16 lpExistingFileName, str16 lpNewFileName, uint32 dwFlags)',
    ) as Win32Move['moveFileExW'],
    getLastError: kernel32.func('uint32 GetLastError()') as Win32Move['getLastError'],
  };
}

const MOVEFILE_REPLACE_EXISTING = 0x1;
const MOVEFILE_WRITE_THROUGH = 0x8;
/** Put the file over the one that is there, and do not return before the move is on the disk. */
const MOVE_FLAGS = MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH;

const ERROR_FILE_NOT_FOUND = 2;
const ERROR_PATH_NOT_FOUND = 3;
const ERROR_ACCESS_DENIED = 5;
const ERROR_SHARING_VIOLATION = 32;
const ERROR_LOCK_VIOLATION = 33;

/**
 * The code that Node's file system gives for an error number of Windows (the ones that it gives for a rename that a program that has the file open refuses), so that the waits for such a program are
 * the ones of the rename. Any other number is a code that nobody waits for.
 */
export function codeOfWin32Error(error: number): string {
  switch (error) {
    case ERROR_ACCESS_DENIED:
      return 'EPERM';
    case ERROR_SHARING_VIOLATION:
    case ERROR_LOCK_VIOLATION:
      return 'EBUSY';
    case ERROR_FILE_NOT_FOUND:
    case ERROR_PATH_NOT_FOUND:
      return 'ENOENT';
    default:
      return 'EIO';
  }
}

function failure(code: string, message: string): NodeJS.ErrnoException {
  return Object.assign(new Error(message), { code });
}

/**
 * The move over the raw calls. The paths go in their long form (`\\?\`), as Node's own calls send them, so that a path of more than 260 characters is no path that cannot be named. The error carries the
 * code and the number of Windows and no path.
 */
export function durableMoveOver(native: Win32Move): DurableMove {
  return (from, to) => {
    if (from.includes('\0') || to.includes('\0')) {
      throw failure('EINVAL', 'a path with a zero in it is no path that can be moved');
    }
    const moved = native.moveFileExW(
      win32.toNamespacedPath(from),
      win32.toNamespacedPath(to),
      MOVE_FLAGS,
    );
    if (moved !== 0) return;
    // Read at once: anything that is called before it may change it.
    const error = native.getLastError();
    throw failure(
      codeOfWin32Error(error),
      `MoveFileExW did not make the move (the Windows error ${String(error)})`,
    );
  };
}

/** What gives the move: it loads the native module when it is first asked, and gives nothing when that cannot be done. */
export type DurableMoveSource = () => Promise<DurableMove | undefined>;

export interface DurableMoveOptions {
  /** Default: this machine's. */
  platform?: string;
  /** Default: the real koffi. */
  load?: KoffiLoader;
}

/**
 * What gives the move of this PC, for `createDiskMemoryFiles(dir, { durableMove })`. Nothing is loaded here: the native module is loaded when the move is first asked for (the first time that a file
 * comes to be put in place), and a module that is missing or cannot be bound (or a platform that is not Windows) never keeps the app from starting: there is then no move, which is looked at by
 * nobody but the memory, and it renames and flushes as before. Off Windows there is nothing to ask.
 */
export function createDurableMove(options: DurableMoveOptions = {}): DurableMoveSource | undefined {
  if ((options.platform ?? process.platform) !== 'win32') return undefined;
  const bind = async (): Promise<DurableMove | undefined> => {
    try {
      return durableMoveOver(bindWin32Move(await (options.load ?? loadKoffi)()));
    } catch {
      return undefined;
    }
  };
  let loading: Promise<DurableMove | undefined> | null = null;
  return () => {
    loading ??= bind();
    return loading;
  };
}
