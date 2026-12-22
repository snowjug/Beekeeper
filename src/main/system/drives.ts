/**
 * What kind of drive a letter is, as Windows says it without reading anything from the drive (kernel32's GetDriveTypeW
 * through koffi). A drive that is mapped to a share looks like any other drive to a path, but looking at what is on it
 * makes Windows contact that server, and send what it knows of the user, so nothing is looked at on a drive that is not
 * known to be one of this PC. Off Windows, or where the native module cannot be loaded, every drive is unknown.
 */
import { win32 } from 'node:path';
import { loadKoffi, type KoffiLike, type KoffiLoader } from './win32';

/** A drive of this PC, a drive that is a share (or a mapping of one), or one that Windows cannot say anything of. */
export type DriveKind = 'local' | 'remote' | 'unknown';

export interface DrivePort {
  /** What the drive of a root ("C:\") is. Never rejects: what cannot be told is unknown. */
  kindOf(root: string): Promise<DriveKind>;
}

/** The raw call: the root is UTF-16 ended by a zero, and the answer is one of the DRIVE_ numbers. */
export interface Win32Drives {
  getDriveTypeW: (root: Buffer) => number;
}

/** Binds the function through koffi. */
export function bindWin32Drives(koffi: KoffiLike): Win32Drives {
  const kernel32 = koffi.load('kernel32.dll');
  return {
    getDriveTypeW: kernel32.func(
      'uint32 GetDriveTypeW(void *lpRootPathName)',
    ) as Win32Drives['getDriveTypeW'],
  };
}

const DRIVE_REMOVABLE = 2;
const DRIVE_FIXED = 3;
const DRIVE_REMOTE = 4;
const DRIVE_CDROM = 5;
const DRIVE_RAMDISK = 6;

function kindOfType(type: number): DriveKind {
  switch (type) {
    case DRIVE_FIXED:
    case DRIVE_REMOVABLE:
    case DRIVE_CDROM:
    case DRIVE_RAMDISK:
      return 'local';
    case DRIVE_REMOTE:
      return 'remote';
    default:
      // DRIVE_UNKNOWN (0), DRIVE_NO_ROOT_DIR (1) and whatever Windows may add: nothing is known of it.
      return 'unknown';
  }
}

/** The port over the native call. A call that fails is a drive that is unknown. */
export function createDrivePort(win32: Win32Drives): DrivePort {
  return {
    kindOf: (root) => {
      try {
        return Promise.resolve(
          kindOfType(win32.getDriveTypeW(Buffer.from(`${root}\0`, 'utf16le'))),
        );
      } catch {
        return Promise.resolve('unknown');
      }
    },
  };
}

export interface LazyDrivePortOptions {
  /** Default: this machine's. */
  platform?: string;
  /** Default: the real koffi. */
  load?: KoffiLoader;
}

/**
 * Whether the drive of a path is a fixed disk of this PC: the only drives that are sure to have a Recycle Bin (a memory stick or a card has none, and Windows deletes what is removed from
 * one). Where that cannot be told, it is not.
 */
export function createLazyFixedDrives(
  options: LazyDrivePortOptions = {},
): (path: string) => Promise<boolean> {
  if ((options.platform ?? process.platform) !== 'win32') return () => Promise.resolve(false);
  let loading: Promise<Win32Drives | null> | null = null;
  return async (path) => {
    loading ??= (options.load ?? loadKoffi)()
      .then((koffi) => bindWin32Drives(koffi))
      .catch(() => null);
    const native = await loading;
    const root = win32.parse(win32.normalize(path)).root;
    if (native === null || root === '') return false;
    try {
      return native.getDriveTypeW(Buffer.from(`${root}\0`, 'utf16le')) === DRIVE_FIXED;
    } catch {
      return false;
    }
  };
}

/**
 * The port of this PC. The native module is loaded at the first question, and a module that is missing (or a platform
 * that is not Windows) never keeps the app from starting: every drive is then unknown, which is looked at by nobody.
 */
export function createLazyDrivePort(options: LazyDrivePortOptions = {}): DrivePort {
  const none: DrivePort = { kindOf: () => Promise.resolve('unknown') };
  if ((options.platform ?? process.platform) !== 'win32') return none;
  let loading: Promise<DrivePort> | null = null;
  const port = (): Promise<DrivePort> => {
    loading ??= (options.load ?? loadKoffi)()
      .then((koffi) => createDrivePort(bindWin32Drives(koffi)))
      .catch(() => none);
    return loading;
  };
  return { kindOf: async (root) => (await port()).kindOf(root) };
}
