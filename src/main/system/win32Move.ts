/**
 * A file put in place over another so that the move is on the disk when the call returns: kernel32's MoveFileExW with MOVEFILE_REPLACE_EXISTING and MOVEFILE_WRITE_THROUGH, through koffi, and then the folder that holds the
 * new name is flushed. Node's own rename (libuv's `fs__rename`) is the same call without the second flag, and a flush of the file that follows it does not flush the entry of the folder that records the rename, so a
 * power loss soon after could bring back the file that was there before. Windows' own words for the flag are narrower than that, though: it "guarantees that a move performed as a copy and delete operation is
 * flushed to disk", and the replace of a file in its own folder is no such move but a change of the entry of the folder. So the folder is opened (CreateFileW with FILE_FLAG_BACKUP_SEMANTICS, and write access, which
 * Windows asks for to flush a handle), flushed (FlushFileBuffers) and closed, as a folder is flushed where Node can open one, and the move is on the disk when both are done. A folder that Windows will not open for
 * writing, or not flush, for what it is (the access is refused, the volume has no such request) is one that has no flush to give: the write is kept as the move left it, and not said to be unknown, for the file is
 * in place, and Windows does not promise that a flush of the handle of a folder puts its entry on the disk where it does open one. Where there is no such move (off
 * Windows, or where the native module cannot be loaded or bound) nothing is given, and the one who asks goes on with the rename and the flush of the file, which is the most that Node alone can do.
 *
 * The last error of Windows is read with GetLastError, which is bound through koffi like the move, and not with `koffi.errno()`: that one is the `errno` of the C library, which MoveFileExW does not
 * set. koffi keeps the last error of the thread safe from Node and V8 between two calls that go through it (the change log of koffi 2.6.10, and `abi_x64_win.cc`), so the call that comes right after
 * the move reads the move's.
 */
import { win32 } from 'node:path';
import { loadKoffi, type KoffiLike, type KoffiLoader } from './win32';

/**
 * What the move says of the folder that holds the new name: it was flushed, or Windows gave no flush of it (the access to it for writing was refused, or the volume has no such request: see
 * `NO_FLUSH_OF_THIS_FOLDER`) and the write is kept as the move left it. A check on a PC says which of the two a PC gives.
 */
export type FolderFlush = 'flushed' | 'not-offered';

/**
 * Puts the file `from` over the file `to` and returns when that is on the disk. What it throws carries a `code`, as the errors of Node's file system do. A `MovedButNotFlushed` is the one thing that it throws
 * once the file is in place: the move was made, and it is not known that it is on the disk. Whoever puts a file in place asks for no more than this.
 */
export type DurableMove = (from: string, to: string) => void;

/** The move that Windows gives (`durableMoveOver`): it also says whether the folder was flushed, which a check of Windows writes down and the files that use the move do not ask. */
export type ReportingMove = (from: string, to: string) => FolderFlush;

/**
 * The move was made and the folder that holds the new name could not be flushed: the file is in place (the old one is gone), and it is not known that the move is on the disk. Whoever put the file in place says
 * so, and does not try the move again: there is nothing to move. The code is the one of Node for the error of Windows.
 */
export class MovedButNotFlushed extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'MovedButNotFlushed';
    this.code = code;
  }
}

/**
 * The raw calls of the move: `MoveFileExW` answers 0 when the move was not made, and `GetLastError` then says why. What only moves (and replaces nothing, as the engine that sorts the files of the user does) is
 * given this and no more.
 */
export interface Win32Move {
  moveFileExW: (from: string, to: string, flags: number) => number;
  getLastError: () => number;
}

/**
 * The raw calls that flush a folder: `CreateFileW` answers -1 (INVALID_HANDLE_VALUE) when it could not open, and `FlushFileBuffers` and `CloseHandle` answer 0 when they could not; `GetLastError` of the
 * `Win32Move` that they come with then says why.
 */
export interface Win32Folder {
  createFileW: (
    path: string,
    access: number,
    share: number,
    security: null,
    disposition: number,
    flags: number,
    template: number,
  ) => number;
  flushFileBuffers: (handle: number) => number;
  closeHandle: (handle: number) => number;
}

/** What the move that is on the disk when it returns is made of: the move, and the flush of the folder that holds the new name. */
export type Win32Durable = Win32Move & Win32Folder;

type Kernel32 = ReturnType<KoffiLike['load']>;

/** `str16` is the type of a string that koffi makes UTF-16 and ends with a zero. */
function bindMove(kernel32: Kernel32): Win32Move {
  return {
    moveFileExW: kernel32.func(
      'int MoveFileExW(str16 lpExistingFileName, str16 lpNewFileName, uint32 dwFlags)',
    ) as Win32Move['moveFileExW'],
    getLastError: kernel32.func('uint32 GetLastError()') as Win32Move['getLastError'],
  };
}

/** A handle is `intptr_t`, which is -1 for the one that is not (INVALID_HANDLE_VALUE). */
function bindFolder(kernel32: Kernel32): Win32Folder {
  return {
    createFileW: kernel32.func(
      'intptr_t CreateFileW(str16 lpFileName, uint32 dwDesiredAccess, uint32 dwShareMode, void *lpSecurityAttributes, uint32 dwCreationDisposition, uint32 dwFlagsAndAttributes, intptr_t hTemplateFile)',
    ) as Win32Folder['createFileW'],
    flushFileBuffers: kernel32.func(
      'int FlushFileBuffers(intptr_t hFile)',
    ) as Win32Folder['flushFileBuffers'],
    closeHandle: kernel32.func('int CloseHandle(intptr_t hObject)') as Win32Folder['closeHandle'],
  };
}

/** Binds the move and the last error through koffi, and nothing more: what only moves is not given the calls that flush. */
export function bindWin32Move(koffi: KoffiLike): Win32Move {
  return bindMove(koffi.load('kernel32.dll'));
}

/** Binds the move, the last error and the calls that flush a folder, in one load of kernel32. */
export function bindWin32Durable(koffi: KoffiLike): Win32Durable {
  const kernel32 = koffi.load('kernel32.dll');
  return { ...bindMove(kernel32), ...bindFolder(kernel32) };
}

const MOVEFILE_REPLACE_EXISTING = 0x1;
const MOVEFILE_WRITE_THROUGH = 0x8;
/** Put the file over the one that is there, and do not return before the move is on the disk. */
const MOVE_FLAGS = MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH;

/** To flush a folder it is opened for writing (Windows refuses FlushFileBuffers for a handle that cannot write), for everyone to go on using it, and as a folder (which CreateFileW opens only with the backup flag). */
const GENERIC_WRITE = 0x40000000;
const FILE_SHARE_READ = 0x1;
const FILE_SHARE_WRITE = 0x2;
const FILE_SHARE_DELETE = 0x4;
const OPEN_EXISTING = 3;
const FILE_FLAG_BACKUP_SEMANTICS = 0x02000000;
const INVALID_HANDLE_VALUE = -1;

const ERROR_FILE_NOT_FOUND = 2;
const ERROR_PATH_NOT_FOUND = 3;
const ERROR_ACCESS_DENIED = 5;
const ERROR_SHARING_VIOLATION = 32;
const ERROR_LOCK_VIOLATION = 33;
const ERROR_INVALID_FUNCTION = 1;
const ERROR_NOT_SUPPORTED = 50;
const ERROR_INVALID_PARAMETER = 87;
const ERROR_CALL_NOT_IMPLEMENTED = 120;

/**
 * What Windows answers when a folder is not opened for a flush, or not flushed, for what the folder is or where it is and not for a fault of the disk: the access is refused (a folder that the user may put a file in
 * and still not open for writing, an ACL that gives no right to write its attributes, a share), or the volume has no such request (a share, a volume that is not NTFS). A folder like that has no flush to give, and the
 * move that was made is all that can be asked of it: the file is in place, and a power loss is as much of a risk as it is where the folder is flushed, for Windows does not promise either way that the entry of a folder
 * is on the disk when a handle of it is flushed. So the write is kept as the move left it (see `flushFolder`).
 */
const NO_FLUSH_OF_THIS_FOLDER: ReadonlySet<number> = new Set([
  ERROR_INVALID_FUNCTION,
  ERROR_ACCESS_DENIED,
  ERROR_NOT_SUPPORTED,
  ERROR_INVALID_PARAMETER,
  ERROR_CALL_NOT_IMPLEMENTED,
]);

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
 * The folder is not known to be flushed, for what Windows said: the number of the error is told, and no path. A folder that Windows gives no flush of (`NO_FLUSH_OF_THIS_FOLDER`) is no failure, and gives nothing: what
 * a refusal of the open for writing says is that there is no flush to be had here, and says nothing of the file, which the move has put in place.
 */
function unflushed(error: number, what: string): MovedButNotFlushed | null {
  if (NO_FLUSH_OF_THIS_FOLDER.has(error)) return null;
  return new MovedButNotFlushed(
    codeOfWin32Error(error),
    `${what} (the Windows error ${String(error)})`,
  );
}

/**
 * Opens the folder, flushes it and closes it, so that the entry that the move changed is on the disk where Windows gives that. A folder that Windows gives no flush of (the open for writing, or the flush, is refused, or
 * the volume has no such request: see `NO_FLUSH_OF_THIS_FOLDER`) is no failure, and the move that was made is kept as it is: or every write would be said not to be known to be kept, on every PC where the folder
 * cannot be opened so, and the file is in place. Whatever else goes wrong (the disk says that it could not, or a call is not there) is one thing: the move was made, and it is not known to be on the disk. The error
 * of Windows is read right after the call that failed and before the handle is closed, which would leave its own.
 */
function flushFolder(native: Win32Durable, folder: string): FolderFlush {
  try {
    const handle = native.createFileW(
      win32.toNamespacedPath(folder),
      GENERIC_WRITE,
      FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
      null,
      OPEN_EXISTING,
      FILE_FLAG_BACKUP_SEMANTICS,
      0,
    );
    if (handle === INVALID_HANDLE_VALUE) {
      const failed = unflushed(
        native.getLastError(),
        'the folder could not be opened to be flushed',
      );
      if (failed !== null) throw failed;
      return 'not-offered';
    }
    try {
      if (native.flushFileBuffers(handle) === 0) {
        const failed = unflushed(native.getLastError(), 'the folder could not be flushed');
        if (failed !== null) throw failed;
        return 'not-offered';
      }
      return 'flushed';
    } finally {
      try {
        native.closeHandle(handle);
      } catch {
        // A handle that cannot be closed is a leak, and no reason to say that the folder was not flushed.
      }
    }
  } catch (error) {
    if (error instanceof MovedButNotFlushed) throw error;
    throw new MovedButNotFlushed('EIO', 'the folder could not be flushed');
  }
}

/**
 * The move over the raw calls. The paths go in their long form (`\\?\`), as Node's own calls send them, so that a path of more than 260 characters is no path that cannot be named. The error carries the
 * code and the number of Windows and no path. Once the move is made the folder that holds the new name is flushed, and what goes wrong then (but a folder that gives no flush, which is no failure) is a `MovedButNotFlushed`.
 */
export function durableMoveOver(native: Win32Durable): ReportingMove {
  return (from, to) => {
    if (from.includes('\0') || to.includes('\0')) {
      throw failure('EINVAL', 'a path with a zero in it is no path that can be moved');
    }
    const moved = native.moveFileExW(
      win32.toNamespacedPath(from),
      win32.toNamespacedPath(to),
      MOVE_FLAGS,
    );
    if (moved !== 0) return flushFolder(native, win32.dirname(to));
    // Read at once: anything that is called before it may change it.
    const error = native.getLastError();
    throw failure(
      codeOfWin32Error(error),
      `MoveFileExW did not make the move (the Windows error ${String(error)})`,
    );
  };
}

/** What gives the move: it loads the native module when it is first asked, and gives nothing when that cannot be done. */
export type DurableMoveSource = () => Promise<ReportingMove | undefined>;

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
  const bind = async (): Promise<ReportingMove | undefined> => {
    try {
      return durableMoveOver(bindWin32Durable(await (options.load ?? loadKoffi)()));
    } catch {
      return undefined;
    }
  };
  let loading: Promise<ReportingMove | undefined> | null = null;
  return () => {
    loading ??= bind();
    return loading;
  };
}
