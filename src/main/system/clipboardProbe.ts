/**
 * What Windows says of the clipboard without opening it (user32 and kernel32 through koffi), for the smart clipboard history: the number that it counts the changes of the clipboard with, which
 * window owns it and so which program put the copy there, and whether the copy carries one of the formats that a program sets to say "do not record this" (password managers do). None of the
 * calls opens the clipboard, so a program that has it open is not disturbed by the question, and nothing of what is on it is read here. Where Windows cannot say, off Windows, or where the native
 * module cannot be loaded, nothing is known: the history records nothing then.
 */
import { win32 as winPath } from 'node:path';
import type { AppRef } from '@shared/hive/tools/clipboard/capture';
import type { ClipboardProbe } from '../hive/tools/clipboard/ports';
import { loadKoffi, type KoffiLike, type KoffiLoader } from './win32';

/** The raw functions. Buffers are filled in place, exactly like the C structures. */
export interface Win32Clipboard {
  getClipboardSequenceNumber: () => number;
  /** The window that owns the clipboard; 0 when none does (the copy was put there with no owner, or the owner is gone). */
  getClipboardOwner: () => number;
  /** Returns the thread id and writes the process id into the 4-byte `pid` buffer. */
  getWindowThreadProcessId: (handle: number, pid: Buffer) => number;
  /** The number of a format of the clipboard by its name (a UTF-16 text ended by a zero); 0 when Windows would not make one. */
  registerClipboardFormatW: (name: Buffer) => number;
  isClipboardFormatAvailable: (format: number) => number;
  openProcess: (access: number, inherit: number, pid: number) => number;
  /** Writes the path as UTF-16 into `name`; `size` (4 bytes) holds its room in characters and gets the length. */
  queryFullProcessImageNameW: (
    process: number,
    flags: number,
    name: Buffer,
    size: Buffer,
  ) => number;
  closeHandle: (handle: number) => number;
}

/** Binds the functions through koffi. */
export function bindWin32Clipboard(koffi: KoffiLike): Win32Clipboard {
  const user32 = koffi.load('user32.dll');
  const kernel32 = koffi.load('kernel32.dll');
  return {
    getClipboardSequenceNumber: user32.func(
      'uint32 GetClipboardSequenceNumber()',
    ) as Win32Clipboard['getClipboardSequenceNumber'],
    getClipboardOwner: user32.func(
      'intptr_t GetClipboardOwner()',
    ) as Win32Clipboard['getClipboardOwner'],
    getWindowThreadProcessId: user32.func(
      'uint32 GetWindowThreadProcessId(intptr_t hWnd, void *lpdwProcessId)',
    ) as Win32Clipboard['getWindowThreadProcessId'],
    registerClipboardFormatW: user32.func(
      'uint32 RegisterClipboardFormatW(void *lpszFormat)',
    ) as Win32Clipboard['registerClipboardFormatW'],
    isClipboardFormatAvailable: user32.func(
      'int IsClipboardFormatAvailable(uint32 format)',
    ) as Win32Clipboard['isClipboardFormatAvailable'],
    openProcess: kernel32.func(
      'intptr_t OpenProcess(uint32 dwDesiredAccess, int bInheritHandle, uint32 dwProcessId)',
    ) as Win32Clipboard['openProcess'],
    queryFullProcessImageNameW: kernel32.func(
      'int QueryFullProcessImageNameW(intptr_t hProcess, uint32 dwFlags, void *lpExeName, void *lpdwSize)',
    ) as Win32Clipboard['queryFullProcessImageNameW'],
    closeHandle: kernel32.func(
      'int CloseHandle(intptr_t hObject)',
    ) as Win32Clipboard['closeHandle'],
  };
}

const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
const MAX_PATH_CHARS = 1024;
/**
 * The formats that a program sets on a copy to say that it is not to be recorded: `ExcludeClipboardContentFromMonitorProcessing` (what password managers set), and the two that keep a copy out of
 * Windows' own history and its cloud clipboard when they hold 0. They are taken to mean "do not record" by being there, whatever they hold: a copy that names one of them is left alone.
 */
export const EXCLUDING_FORMATS = [
  'ExcludeClipboardContentFromMonitorProcessing',
  'CanIncludeInClipboardHistory',
  'CanUploadToCloudClipboard',
] as const;

const utf16 = (text: string): Buffer => Buffer.from(`${text}\0`, 'utf16le');

export function createClipboardProbe(native: Win32Clipboard): ClipboardProbe {
  /** The number of each of the formats, made once: Windows keeps the number of a name for as long as the session lasts. */
  let formats: readonly number[] | null = null;

  const formatNumbers = (): readonly number[] | null => {
    if (formats !== null) return formats;
    const numbers = EXCLUDING_FORMATS.map((name) => native.registerClipboardFormatW(utf16(name)));
    // A name that Windows would not make a number of is a format that cannot be asked about: nothing can be said of the copy.
    if (numbers.some((number) => number === 0)) return null;
    formats = numbers;
    return formats;
  };

  /** The file of the program that a process runs, or null when Windows will not say. */
  const imageOf = (pid: number): string | null => {
    const process = native.openProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
    if (process === 0) return null;
    try {
      const name = Buffer.alloc(MAX_PATH_CHARS * 2);
      const size = Buffer.alloc(4);
      size.writeUInt32LE(MAX_PATH_CHARS, 0);
      if (native.queryFullProcessImageNameW(process, 0, name, size) === 0) return null;
      const length = Math.min(size.readUInt32LE(0), MAX_PATH_CHARS);
      return length > 0 ? name.toString('utf16le', 0, length * 2) : null;
    } finally {
      native.closeHandle(process);
    }
  };

  return {
    sequence() {
      try {
        // Windows answers 0 when it will not tell: a number that never changes says nothing of what was copied since.
        const number = native.getClipboardSequenceNumber();
        return Number.isSafeInteger(number) && number > 0 ? number : null;
      } catch {
        return null;
      }
    },

    owner(): AppRef | null {
      try {
        const handle = native.getClipboardOwner();
        if (handle === 0) return null;
        const buffer = Buffer.alloc(4);
        native.getWindowThreadProcessId(handle, buffer);
        const pid = buffer.readUInt32LE(0);
        if (pid === 0) return null;
        const image = imageOf(pid);
        return { pid, app: image === null ? null : winPath.basename(image).toLowerCase() };
      } catch {
        return null;
      }
    },

    excluded() {
      try {
        const numbers = formatNumbers();
        if (numbers === null) return null;
        return numbers.some((number) => native.isClipboardFormatAvailable(number) !== 0);
      } catch {
        return null;
      }
    },
  };
}

export interface LazyClipboardProbeOptions {
  /** Default: this machine's. */
  platform?: string;
  /** Default: the real koffi. */
  load?: KoffiLoader;
}

/**
 * The probe of this PC. The native module is loaded at the first question, which is told nothing: the history looks again a moment later, and then it is. A module that is missing, or a platform that
 * is not Windows, never keeps the app from starting: nothing is known then.
 */
export function createLazyClipboardProbe(options: LazyClipboardProbeOptions = {}): ClipboardProbe {
  const none: ClipboardProbe = { sequence: () => null, owner: () => null, excluded: () => null };
  if ((options.platform ?? process.platform) !== 'win32') return none;
  let probe: ClipboardProbe | null = null;
  let loading: Promise<void> | null = null;
  const load = (): Promise<void> =>
    (loading ??= (options.load ?? loadKoffi)()
      .then((koffi) => {
        probe = createClipboardProbe(bindWin32Clipboard(koffi));
      })
      .catch(() => {
        probe = none;
      }));
  const ready = (): ClipboardProbe => {
    void load();
    return probe ?? none;
  };
  return {
    sequence: () => ready().sequence(),
    owner: () => ready().owner(),
    excluded: () => ready().excluded(),
    ready: load,
  };
}
