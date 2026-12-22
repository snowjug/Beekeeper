/**
 * A file that was written beside another is put in its place in one step, through koffi. Over a file that is there with kernel32's ReplaceFileW, which keeps what Windows knows of that file (its
 * permissions, attributes and other streams) and leaves the file that was there under a name that the caller gives, for the caller to look at before it takes it away; when Windows cannot finish the
 * step and leaves that file there, it is moved back. Where nothing is there with MoveFileExW and no flag, which never puts a file over another (see `noReplaceMove.ts`). A file that is taken away
 * is taken away only while it holds what the caller expects, through one handle that no program can write through meanwhile. Where there are no such calls (off Windows, or where the native module
 * cannot be loaded) nothing is put anywhere and nothing is taken away.
 */
import { stat } from 'node:fs/promises';
import { win32 } from 'node:path';
import { createLazyNoReplaceMove, type NoReplaceMove } from './noReplaceMove';
import { loadKoffi, type KoffiLike, type KoffiLoader } from './win32';

/** `exists`: something is where the file was to go. `held`: the last word said no and nothing was done. `stranded`: it was not done, and the file that was there is left under the other name. */
export type PlaceResult = 'moved' | 'exists' | 'held' | 'stranded' | 'failed';

/** `changed`: it holds something else than was expected. `busy`: another program has it open to write, or it could not be removed. In both it is left where it is. */
export type RemoveResult = 'removed' | 'changed' | 'busy';

export interface PlaceFile {
  /** Never rejects. `proceed` is asked right before the call of Windows, with nothing awaited in between. */
  replace(from: string, to: string, backup: string, proceed: () => boolean): Promise<PlaceResult>;
  createOnly(from: string, to: string, proceed: () => boolean): Promise<PlaceResult>;
  /** Never rejects. Removes the file only when it holds exactly `expected`, read and removed through one handle. */
  removeSame(path: string, expected: Uint8Array): Promise<RemoveResult>;
}

/** The raw calls: both answer 0 when they did not do it. */
export interface Win32Replace {
  replaceFileW: (
    replaced: string,
    replacement: string,
    backup: string,
    flags: number,
    exclude: null,
    reserved: null,
  ) => number;
  moveFileExW: (from: string, to: string, flags: number) => number;
}

export function bindWin32Replace(koffi: KoffiLike): Win32Replace {
  const kernel32 = koffi.load('kernel32.dll');
  return {
    replaceFileW: kernel32.func(
      'int ReplaceFileW(str16 lpReplacedFileName, str16 lpReplacementFileName, str16 lpBackupFileName, uint32 dwReplaceFlags, void *lpExclude, void *lpReserved)',
    ) as Win32Replace['replaceFileW'],
    moveFileExW: kernel32.func(
      'int MoveFileExW(str16 lpExistingFileName, str16 lpNewFileName, uint32 dwFlags)',
    ) as Win32Replace['moveFileExW'],
  };
}

/** The calls that take a file away through one handle. `createFileW` answers -1 (INVALID_HANDLE_VALUE) when it did not open it; the others answer 0 when they did not do it. */
export interface Win32Remove {
  createFileW: (
    path: string,
    access: number,
    share: number,
    security: null,
    disposition: number,
    flags: number,
    template: number,
  ) => number;
  getFileSizeEx: (handle: number, size: Buffer) => number;
  readFile: (
    handle: number,
    buffer: Uint8Array,
    most: number,
    read: Buffer,
    overlapped: null,
  ) => number;
  setFileInformationByHandle: (handle: number, info: number, data: Buffer, size: number) => number;
  closeHandle: (handle: number) => number;
}

export function bindWin32Remove(koffi: KoffiLike): Win32Remove {
  const kernel32 = koffi.load('kernel32.dll');
  return {
    createFileW: kernel32.func(
      'intptr_t CreateFileW(str16 lpFileName, uint32 dwDesiredAccess, uint32 dwShareMode, void *lpSecurityAttributes, uint32 dwCreationDisposition, uint32 dwFlagsAndAttributes, intptr_t hTemplateFile)',
    ) as Win32Remove['createFileW'],
    getFileSizeEx: kernel32.func(
      'int GetFileSizeEx(intptr_t hFile, void *lpFileSize)',
    ) as Win32Remove['getFileSizeEx'],
    readFile: kernel32.func(
      'int ReadFile(intptr_t hFile, void *lpBuffer, uint32 nNumberOfBytesToRead, void *lpNumberOfBytesRead, void *lpOverlapped)',
    ) as Win32Remove['readFile'],
    setFileInformationByHandle: kernel32.func(
      'int SetFileInformationByHandle(intptr_t hFile, int FileInformationClass, void *lpFileInformation, uint32 dwBufferSize)',
    ) as Win32Remove['setFileInformationByHandle'],
    closeHandle: kernel32.func('int CloseHandle(intptr_t hObject)') as Win32Remove['closeHandle'],
  };
}

const GENERIC_READ = 0x80000000;
const DELETE = 0x00010000;
/** Others may read it meanwhile: none may write it, move it or remove it, and one that has it open to write keeps it from being opened so. */
const FILE_SHARE_READ = 0x1;
const OPEN_EXISTING = 3;
/** A link that was put in its place is opened itself, not what it leads to. */
const FILE_FLAG_OPEN_REPARSE_POINT = 0x00200000;
const INVALID_HANDLE_VALUE = -1;
/** FileDispositionInfo: the file is removed once the handle is closed. */
const FILE_DISPOSITION_INFO = 4;

function removeThrough(native: Win32Remove, path: string, expected: Uint8Array): RemoveResult {
  const handle = native.createFileW(
    path,
    GENERIC_READ + DELETE,
    FILE_SHARE_READ,
    null,
    OPEN_EXISTING,
    FILE_FLAG_OPEN_REPARSE_POINT,
    0,
  );
  if (handle === INVALID_HANDLE_VALUE) return 'busy';
  try {
    const size = Buffer.alloc(8);
    if (native.getFileSizeEx(handle, size) === 0) return 'busy';
    if (size.readBigInt64LE(0) !== BigInt(expected.length)) return 'changed';
    const held = Buffer.alloc(expected.length);
    const count = Buffer.alloc(4);
    for (let total = 0; total < held.length;) {
      const rest = held.subarray(total);
      if (native.readFile(handle, rest, rest.length, count, null) === 0) return 'busy';
      const got = count.readUInt32LE(0);
      if (got === 0) return 'changed';
      total += got;
    }
    if (!held.equals(expected)) return 'changed';
    const gone = Buffer.from([1]);
    return native.setFileInformationByHandle(handle, FILE_DISPOSITION_INFO, gone, 1) === 0
      ? 'busy'
      : 'removed';
  } finally {
    native.closeHandle(handle);
  }
}

export function removeHeld(native: Win32Remove): PlaceFile['removeSame'] {
  return (path, expected) => {
    if (path.includes('\0')) return Promise.resolve('busy');
    try {
      return Promise.resolve(removeThrough(native, win32.toNamespacedPath(path), expected));
    } catch {
      return Promise.resolve('busy');
    }
  };
}

export type FileIsThere = (path: string) => Promise<boolean>;

const isThere: FileIsThere = (path) =>
  stat(path).then(
    () => true,
    () => false,
  );

export function replaceOver(
  native: Win32Replace,
  exists: FileIsThere = isThere,
): PlaceFile['replace'] {
  return async (from, to, backup, proceed) => {
    if ([from, to, backup].some((path) => path.includes('\0'))) return 'failed';
    const long = (path: string): string => win32.toNamespacedPath(path);
    // Windows can leave the file that was there under the other name: it is moved back, and where that cannot be done the caller is told so.
    const restore = async (): Promise<PlaceResult> => {
      try {
        if (native.moveFileExW(long(backup), long(to), 0) !== 0) return 'failed';
      } catch {
        // Asked below whether it is there all the same.
      }
      return (await exists(long(backup))) ? 'stranded' : 'failed';
    };
    try {
      // The last word, and the call right after it.
      if (!proceed()) return 'held';
      if (native.replaceFileW(long(to), long(from), long(backup), 0, null, null) === 0) {
        return await restore();
      }
    } catch {
      return restore();
    }
    return 'moved';
  };
}

export interface LazyPlaceFileOptions {
  /** Default: this machine's. */
  platform?: string;
  /** Default: the real koffi. */
  load?: KoffiLoader;
  /** Default: the move of this PC that never replaces. */
  noReplace?: NoReplaceMove;
}

/** The calls of this PC. The native module is loaded at the first use. */
export function createLazyPlaceFile(options: LazyPlaceFileOptions = {}): PlaceFile {
  const noReplace =
    options.noReplace ??
    createLazyNoReplaceMove({
      ...(options.platform === undefined ? {} : { platform: options.platform }),
      ...(options.load === undefined ? {} : { load: options.load }),
    });
  const createOnly: PlaceFile['createOnly'] = async (from, to, proceed) => {
    const result = await noReplace.move(from, to, proceed);
    return result === 'moved' || result === 'exists' || result === 'held' ? result : 'failed';
  };
  const none: PlaceFile['replace'] = () => Promise.resolve('failed');
  const keep: PlaceFile['removeSame'] = () => Promise.resolve('busy');
  if ((options.platform ?? process.platform) !== 'win32') {
    return { replace: none, createOnly, removeSame: keep };
  }
  let loading: Promise<Pick<PlaceFile, 'replace' | 'removeSame'>> | null = null;
  const port = (): Promise<Pick<PlaceFile, 'replace' | 'removeSame'>> => {
    loading ??= (options.load ?? loadKoffi)()
      .then((koffi) => ({
        replace: replaceOver(bindWin32Replace(koffi)),
        removeSame: removeHeld(bindWin32Remove(koffi)),
      }))
      .catch(() => ({ replace: none, removeSame: keep }));
    return loading;
  };
  return {
    replace: async (from, to, backup, proceed) => (await port()).replace(from, to, backup, proceed),
    createOnly,
    removeSame: async (path, expected) => (await port()).removeSame(path, expected),
  };
}
