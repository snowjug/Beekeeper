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

/** The raw calls: names are UTF-16 ended by a zero, and the answer of `getDriveTypeW` is one of the DRIVE_ numbers. */
export interface Win32Drives {
  getDriveTypeW: (root: Buffer) => number;
  /** Writes what a letter ("C:") stands for into `target` (`max` characters); the count of characters written, or 0 when it fails. */
  queryDosDeviceW: (name: Buffer, target: Buffer, max: number) => number;
}

/** Binds the functions through koffi. */
export function bindWin32Drives(koffi: KoffiLike): Win32Drives {
  const kernel32 = koffi.load('kernel32.dll');
  return {
    getDriveTypeW: kernel32.func(
      'uint32 GetDriveTypeW(void *lpRootPathName)',
    ) as Win32Drives['getDriveTypeW'],
    queryDosDeviceW: kernel32.func(
      'uint32 QueryDosDeviceW(void *lpDeviceName, void *lpTargetPath, uint32 ucchMax)',
    ) as Win32Drives['queryDosDeviceW'],
  };
}

const DRIVE_UNKNOWN = 0;
const DRIVE_REMOVABLE = 2;
const DRIVE_FIXED = 3;
const DRIVE_REMOTE = 4;
const DRIVE_CDROM = 5;
const DRIVE_RAMDISK = 6;

/** The most characters read of what a letter stands for, and the most letters that a SUBST may be on another. */
const DEVICE_CHARS = 4_096;
const SUBST_DEPTH = 4;

const wide = (text: string): Buffer => Buffer.from(`${text}\0`, 'utf16le');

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

/**
 * The type of the drive of a root, with SUBST seen through. A letter that SUBST made looks like a fixed disk whatever it stands for, a share among them: the device of the letter says what that is
 * (`\??\UNC\server\share` for a share, `\??\C:\folder` for a folder of another letter).
 */
function driveType(native: Win32Drives, root: string, depth = 0): number {
  const type = native.getDriveTypeW(wide(root));
  const letter = /^([a-z]):\\?$/i.exec(root)?.[1];
  if (letter === undefined || kindOfType(type) !== 'local') return type;
  const target = Buffer.alloc(DEVICE_CHARS * 2);
  if (native.queryDosDeviceW(wide(`${letter}:`), target, DEVICE_CHARS) === 0) return DRIVE_UNKNOWN;
  const device = target.toString('utf16le').split('\0', 1)[0] ?? '';
  if (/^\\device\\(mup|lanmanredirector)/i.test(device)) return DRIVE_REMOTE;
  if (!device.startsWith('\\??\\')) return type;
  const stands = device.slice(4);
  if (/^unc\\/i.test(stands)) return DRIVE_REMOTE;
  if (/^volume\{/i.test(stands)) return type;
  const other = /^([a-z]):/i.exec(stands)?.[1];
  // Anything else that a letter was made to stand for is not known to be of this PC.
  if (other === undefined || depth >= SUBST_DEPTH) return DRIVE_UNKNOWN;
  return driveType(native, `${other}:\\`, depth + 1);
}

/** The port over the native calls. A call that fails is a drive that is unknown. */
export function createDrivePort(win32: Win32Drives): DrivePort {
  return {
    kindOf: (root) => {
      try {
        return Promise.resolve(kindOfType(driveType(win32, root)));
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
      return driveType(native, root) === DRIVE_FIXED;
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
