/**
 * What Windows says of a file that Node does not, for the engine that changes files: whether it is kept out of sight (the hidden or the system attribute) and whether all
 * of its bytes are on this PC (kernel32's GetFileAttributesW through koffi, the call that `attributes.ts` binds). A placeholder of OneDrive, or a file that an archive holds
 * offline, has the bits that say that reading it would bring it here: it is neither read, nor hashed, nor moved. Where Windows cannot say (the file is gone, or refused), off
 * Windows, or where the native module cannot be loaded, nothing is known of the file, and the engine leaves it alone.
 */
import { win32 } from 'node:path';
import { bindWin32Attributes, type Win32Attributes } from './attributes';
import { loadKoffi, type KoffiLoader } from './win32';

export interface FileFlags {
  /** The hidden or the system attribute: Explorer does not show the file, or it belongs to Windows. */
  hidden: boolean;
  /** Its bytes are not all here: reading it would download it (OneDrive on demand, an offline file). */
  placeholder: boolean;
}

export interface FileFlagsPort {
  /** What Windows says of the path, or null when it cannot say. Never rejects. */
  flags(path: string): Promise<FileFlags | null>;
}

const FILE_ATTRIBUTE_HIDDEN = 0x2;
const FILE_ATTRIBUTE_SYSTEM = 0x4;
const FILE_ATTRIBUTE_OFFLINE = 0x1000;
const FILE_ATTRIBUTE_RECALL_ON_OPEN = 0x40000;
const FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS = 0x400000;
const INVALID_FILE_ATTRIBUTES = 0xffffffff;

const OUT_OF_SIGHT = FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM;
const NOT_HERE =
  FILE_ATTRIBUTE_OFFLINE | FILE_ATTRIBUTE_RECALL_ON_OPEN | FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS;

/** The port over the native call. The path goes in its long form (`\\?\`), so that one of more than 260 characters can be asked about. */
export function createFileFlagsPort(native: Win32Attributes): FileFlagsPort {
  return {
    flags: (path) => {
      try {
        const attributes = native.getFileAttributesW(
          Buffer.from(`${win32.toNamespacedPath(path)}\0`, 'utf16le'),
        );
        if (attributes === INVALID_FILE_ATTRIBUTES) return Promise.resolve(null);
        return Promise.resolve({
          hidden: (attributes & OUT_OF_SIGHT) !== 0,
          placeholder: (attributes & NOT_HERE) !== 0,
        });
      } catch {
        return Promise.resolve(null);
      }
    },
  };
}

export interface LazyFileFlagsOptions {
  /** Default: this machine's. */
  platform?: string;
  /** Default: the real koffi. */
  load?: KoffiLoader;
}

/** The port of this PC. The native module is loaded at the first question; a module that is missing, or a platform that is not Windows, never keeps the app from starting: nothing is known then. */
export function createLazyFileFlagsPort(options: LazyFileFlagsOptions = {}): FileFlagsPort {
  const none: FileFlagsPort = { flags: () => Promise.resolve(null) };
  if ((options.platform ?? process.platform) !== 'win32') return none;
  let loading: Promise<FileFlagsPort> | null = null;
  const port = (): Promise<FileFlagsPort> => {
    loading ??= (options.load ?? loadKoffi)()
      .then((koffi) => createFileFlagsPort(bindWin32Attributes(koffi)))
      .catch(() => none);
    return loading;
  };
  return { flags: async (path) => (await port()).flags(path) };
}
