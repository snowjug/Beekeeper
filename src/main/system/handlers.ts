/**
 * Which program Windows starts for a web address, a mail address or a kind of file, as the user chose it (shlwapi's
 * AssocQueryStringW through koffi). Guardian holds a step that opens something to the rules for the program that it
 * opens in, and it can do that only if it is told which program that is. Only the name of the program's file is read.
 * Off Windows, or where the native module cannot be loaded, it tells nothing, and the steps that need it ask.
 */
import { win32 as winPath } from 'node:path';
import type { HandedOver, HandlerPort } from '../hive/tools/ports';
import { loadKoffi, type KoffiLike, type KoffiLoader } from './win32';

/** The raw call. Buffers are filled in place, as the C function fills them; strings are UTF-16 ended by a zero. */
export interface Win32Assoc {
  /** An HRESULT: 0 is success. `size` (4 bytes) holds the room of `out` in characters. */
  assocQueryStringW: (
    flags: number,
    what: number,
    assoc: Buffer,
    extra: Buffer,
    out: Buffer,
    size: Buffer,
  ) => number;
}

/** Binds the function through koffi. */
export function bindWin32Assoc(koffi: KoffiLike): Win32Assoc {
  const shlwapi = koffi.load('shlwapi.dll');
  return {
    assocQueryStringW: shlwapi.func(
      'int32 AssocQueryStringW(uint32 flags, uint32 str, void *pszAssoc, void *pszExtra, void *pszOut, void *pcchOut)',
    ) as Win32Assoc['assocQueryStringW'],
  };
}

/** A failed answer is an error and never a truncated one. */
const ASSOCF_NOTRUNCATE = 0x20;
/** A kind of file that nothing is set for is not "Unknown": there is no program to name. */
const ASSOCF_INIT_IGNOREUNKNOWN = 0x400;
/** The thing asked about is the scheme of an address ("https"), and not a kind of file. */
const ASSOCF_IS_PROTOCOL = 0x1000;
const ASSOCSTR_EXECUTABLE = 2;
const MAX_CHARS = 1024;
/** Programs that start another program, or draw what one does: which one it ends up in is not what they say. */
const HOSTS: ReadonlySet<string> = new Set([
  'rundll32',
  'explorer',
  'applicationframehost',
  'wwahost',
  'dllhost',
  'openwith',
  'msiexec',
  'mshta',
]);
/** What a rule could be written for: letters, digits and the few marks that program names have. No control or format characters. */
const PROGRAM_NAME = /^[\p{L}\p{N}][\p{L}\p{N} ._()+-]{0,79}$/u;
const EXTENSION = /^\.[a-z0-9_+-]{1,20}$/;

const wide = (text: string): Buffer => Buffer.from(`${text}\0`, 'utf16le');

/** "C:\Program Files\Google\Chrome\Application\chrome.exe" is "chrome". Null for anything that is not the name of a program. */
function programName(path: string): string | null {
  const file = winPath.basename(path).toLowerCase();
  if (!file.endsWith('.exe')) return null;
  const name = file.slice(0, -'.exe'.length);
  return PROGRAM_NAME.test(name) && !HOSTS.has(name) ? name : null;
}

/** What the port needs of the disk: where a path really leads. */
export interface HandlerFiles {
  /** The path with every link resolved, or null when there is nothing there. */
  realpath(path: string): Promise<string | null>;
}

export function createHandlerPort(win32: Win32Assoc, files: HandlerFiles): HandlerPort {
  const ask = (what: HandedOver): string | null => {
    const extension = what.kind === 'file' ? winPath.extname(what.path).toLowerCase() : null;
    if (extension !== null && !EXTENSION.test(extension)) return null;
    const flags =
      ASSOCF_NOTRUNCATE |
      ASSOCF_INIT_IGNOREUNKNOWN |
      (what.kind === 'address' ? ASSOCF_IS_PROTOCOL : 0);
    const out = Buffer.alloc(MAX_CHARS * 2);
    const size = Buffer.alloc(4);
    size.writeUInt32LE(MAX_CHARS, 0);
    const result = win32.assocQueryStringW(
      flags,
      ASSOCSTR_EXECUTABLE,
      wide(what.kind === 'address' ? what.scheme : (extension ?? '')),
      wide('open'),
      out,
      size,
    );
    if (result !== 0) return null;
    const text = out.toString('utf16le');
    const end = text.indexOf('\0');
    return end < 0 ? null : programName(text.slice(0, end));
  };
  return {
    programFor: async (what) => {
      try {
        if (what.kind === 'address') return ask(what);
        // The kind of file is the one of the place where the path really leads, as that is what the file port hands to
        // Windows: a link called "notes.txt" that leads to a PDF opens in the program for PDFs.
        const real = await files.realpath(what.path);
        return real === null ? null : ask({ kind: 'file', path: real });
      } catch {
        // A call that fails is an answer that is not known.
        return null;
      }
    },
  };
}

export interface LazyHandlerPortOptions {
  /** The disk, to tell where a file really is: the kind of file is the one of that place. */
  files: HandlerFiles;
  /** Default: this machine's. */
  platform?: string;
  /** Default: the real koffi. */
  load?: KoffiLoader;
}

/**
 * The port of this PC. The native module is loaded at the first question, and a module that is missing (or a platform
 * that is not Windows) never keeps the app from starting: such a port tells nothing, and the steps that need it ask.
 */
export function createLazyHandlerPort(options: LazyHandlerPortOptions): HandlerPort {
  const none: HandlerPort = { programFor: () => Promise.resolve(null) };
  if ((options.platform ?? process.platform) !== 'win32') return none;
  let loading: Promise<HandlerPort> | null = null;
  const port = (): Promise<HandlerPort> => {
    loading ??= (options.load ?? loadKoffi)()
      .then((koffi) => createHandlerPort(bindWin32Assoc(koffi), options.files))
      .catch(() => none);
    return loading;
  };
  return { programFor: async (what) => (await port()).programFor(what) };
}
