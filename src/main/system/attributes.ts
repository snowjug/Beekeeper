/**
 * Whether Windows keeps a file or a folder out of sight, as Windows says it (kernel32's GetFileAttributesW through
 * koffi). The hidden attribute is not in what Node tells of a file, and a name that starts with a dot is only a habit of
 * other systems: a file with an ordinary name may be hidden, and so may a folder. Explorer shows neither of them unless it
 * is told to, so the person who owns them does not know of them. The files of the system that it also keeps out of sight
 * (the protected ones) are hidden as well, and it is that attribute that says so: a file that is only marked as belonging
 * to the system is shown by Explorer, and so is no file that is kept out of sight here. Where Windows cannot say (the file
 * is gone, or refused), off Windows, or where the native module cannot be loaded, the file is kept out of sight too.
 */
import { win32 } from 'node:path';
import { loadKoffi, type KoffiLike, type KoffiLoader } from './win32';

export interface AttributesPort {
  /** True when Windows keeps the path out of sight, and when that cannot be told. Never rejects. */
  isHidden(path: string): Promise<boolean>;
}

/** The raw call: the path is UTF-16 ended by a zero, and the answer is the FILE_ATTRIBUTE_ bits, or all of them on failure. */
export interface Win32Attributes {
  getFileAttributesW: (path: Buffer) => number;
}

/** Binds the function through koffi. */
export function bindWin32Attributes(koffi: KoffiLike): Win32Attributes {
  const kernel32 = koffi.load('kernel32.dll');
  return {
    getFileAttributesW: kernel32.func(
      'uint32 GetFileAttributesW(void *lpFileName)',
    ) as Win32Attributes['getFileAttributesW'],
  };
}

const FILE_ATTRIBUTE_HIDDEN = 0x2;
const INVALID_FILE_ATTRIBUTES = 0xffffffff;

/**
 * The port over the native call. The path goes in its long form (`\\?\`), as Node's own calls send it, so that a path
 * of more than 260 characters is no path that cannot be told. A call that fails is a file that is kept out of sight.
 */
export function createAttributesPort(native: Win32Attributes): AttributesPort {
  return {
    isHidden: (path) => {
      try {
        const attributes = native.getFileAttributesW(
          Buffer.from(`${win32.toNamespacedPath(path)}\0`, 'utf16le'),
        );
        if (attributes === INVALID_FILE_ATTRIBUTES) return Promise.resolve(true);
        return Promise.resolve((attributes & FILE_ATTRIBUTE_HIDDEN) !== 0);
      } catch {
        return Promise.resolve(true);
      }
    },
  };
}

export interface LazyAttributesPortOptions {
  /** Default: this machine's. */
  platform?: string;
  /** Default: the real koffi. */
  load?: KoffiLoader;
}

/**
 * The port of this PC. The native module is loaded at the first question, and a module that is missing (or a platform
 * that is not Windows) never keeps the app from starting: every file is then kept out of sight, as nothing is known of it.
 */
export function createLazyAttributesPort(options: LazyAttributesPortOptions = {}): AttributesPort {
  const none: AttributesPort = { isHidden: () => Promise.resolve(true) };
  if ((options.platform ?? process.platform) !== 'win32') return none;
  let loading: Promise<AttributesPort> | null = null;
  const port = (): Promise<AttributesPort> => {
    loading ??= (options.load ?? loadKoffi)()
      .then((koffi) => createAttributesPort(bindWin32Attributes(koffi)))
      .catch(() => none);
    return loading;
  };
  return { isHidden: async (path) => (await port()).isHidden(path) };
}
