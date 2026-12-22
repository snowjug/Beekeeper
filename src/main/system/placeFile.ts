/**
 * A file that was written beside another is put in its place in one step, through koffi. Over a file that is there with kernel32's ReplaceFileW, which keeps what Windows knows of that file (its
 * permissions, attributes and other streams): it is given a name for the file that was there, so that when Windows cannot finish the step and leaves that file under it, it is moved back. Where
 * nothing is there with MoveFileExW and no flag, which never puts a file over another (see `noReplaceMove.ts`). Where there are no such calls (off Windows, or where the native module cannot be
 * loaded) nothing is put anywhere.
 */
import { randomBytes } from 'node:crypto';
import { stat, unlink } from 'node:fs/promises';
import { win32 } from 'node:path';
import { createLazyNoReplaceMove, type NoReplaceMove } from './noReplaceMove';
import { loadKoffi, type KoffiLike, type KoffiLoader } from './win32';

/** `exists`: something is where the file was to go. `held`: the last word said no and nothing was done. `stranded`: it was not done, and the file that was there is left under the other name. */
export type PlaceResult = 'moved' | 'exists' | 'held' | 'stranded' | 'failed';

export interface PlaceFile {
  /** Never rejects. `proceed` is asked right before the call of Windows, with nothing awaited in between. */
  replace(from: string, to: string, proceed: () => boolean): Promise<PlaceResult>;
  createOnly(from: string, to: string, proceed: () => boolean): Promise<PlaceResult>;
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

export type RemoveFile = (path: string) => Promise<void>;
export type FileIsThere = (path: string) => Promise<boolean>;

const isThere: FileIsThere = (path) =>
  stat(path).then(
    () => true,
    () => false,
  );

export function replaceOver(
  native: Win32Replace,
  remove: RemoveFile = unlink,
  nonce: () => string = () => randomBytes(12).toString('hex'),
  exists: FileIsThere = isThere,
): PlaceFile['replace'] {
  return async (from, to, proceed) => {
    if (from.includes('\0') || to.includes('\0')) return 'failed';
    const long = (path: string): string => win32.toNamespacedPath(path);
    const backup = win32.join(win32.dirname(to), `.bk-old-${nonce()}.tmp`);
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
    // The file as it was before; its name is one that nothing else uses, and that is not read if it cannot be removed.
    await remove(long(backup)).catch(() => undefined);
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
  if ((options.platform ?? process.platform) !== 'win32') return { replace: none, createOnly };
  let loading: Promise<PlaceFile['replace']> | null = null;
  const port = (): Promise<PlaceFile['replace']> => {
    loading ??= (options.load ?? loadKoffi)()
      .then((koffi) => replaceOver(bindWin32Replace(koffi)))
      .catch(() => none);
    return loading;
  };
  return { replace: async (from, to, proceed) => (await port())(from, to, proceed), createOnly };
}
