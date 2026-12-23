/**
 * Which window is where, asked of Windows (user32, dwmapi and kernel32 through koffi): the window that gets a click at
 * a pixel, the windows that can be seen from the top down, and the window in front. Only handles, process ids, titles
 * and rectangles are read, and the name of the file of a program. Off Windows, or where the native module cannot be
 * loaded, it tells nothing: the screen tools do nothing on a screen they cannot read.
 */
import { win32 as winPath } from 'node:path';
import type { ProbedWindow, WindowProbe } from '../hive/drive/windows';
import { loadKoffi, type KoffiLike, type KoffiLoader } from './win32';

/** The raw Win32 functions the probe uses. Buffers are filled in place, exactly like the C structures. */
export interface Win32Probe {
  /** The window at a physical pixel; the point is a POINT packed in 64 bits (x in the low half, y in the high). */
  windowFromPhysicalPoint: (point: bigint) => number;
  getAncestor: (handle: number, flags: number) => number;
  getForegroundWindow: () => number;
  /** Gives the keys to a window; 0 when Windows would not. */
  setForegroundWindow: (handle: number) => number;
  getTopWindow: (parent: number) => number;
  getWindow: (handle: number, command: number) => number;
  isWindowVisible: (handle: number) => number;
  isIconic: (handle: number) => number;
  getWindowRect: (handle: number, rect: Buffer) => number;
  /** Returns the thread id and writes the process id into the 4-byte `pid` buffer. */
  getWindowThreadProcessId: (handle: number, pid: Buffer) => number;
  /** Writes the title as UTF-16 into the buffer and returns how many characters it holds. */
  getWindowTextW: (handle: number, text: Buffer, max: number) => number;
  getWindowLongPtrW: (handle: number, index: number) => number;
  /** A child window of a class (a UTF-16 name, ended by a zero), after another; 0 when there is none. */
  findWindowExW: (parent: number, after: number, className: Buffer, title: Buffer | null) => number;
  /** Writes the name of the class of a window as UTF-16 and returns how many characters it holds; 0 when Windows would not say. */
  getClassNameW: (handle: number, name: Buffer, max: number) => number;
  /** An attribute of a window by DWM; 0 is success. */
  dwmGetWindowAttribute: (handle: number, attribute: number, value: Buffer, size: number) => number;
  openProcess: (access: number, inherit: number, pid: number) => number;
  /** Writes the path as UTF-16 into `name`; `size` (4 bytes) holds its room in characters and gets the length. */
  queryFullProcessImageNameW: (
    process: number,
    flags: number,
    name: Buffer,
    size: Buffer,
  ) => number;
  /**
   * When a process began, as a FILETIME (8 bytes, a count of 100 nanoseconds from 1601) in `creation`; the other three buffers
   * are filled in as well, and not read. 0 when Windows would not say.
   */
  getProcessTimes: (
    process: number,
    creation: Buffer,
    exit: Buffer,
    kernel: Buffer,
    user: Buffer,
  ) => number;
  closeHandle: (handle: number) => number;
}

/** Binds the functions through koffi. */
export function bindWin32Probe(koffi: KoffiLike): Win32Probe {
  const user32 = koffi.load('user32.dll');
  const kernel32 = koffi.load('kernel32.dll');
  const dwmapi = koffi.load('dwmapi.dll');
  return {
    // A POINT is eight bytes, which Windows passes in one register as if it were a 64-bit number.
    windowFromPhysicalPoint: user32.func(
      'intptr_t WindowFromPhysicalPoint(int64 point)',
    ) as Win32Probe['windowFromPhysicalPoint'],
    getAncestor: user32.func(
      'intptr_t GetAncestor(intptr_t hwnd, uint32 gaFlags)',
    ) as Win32Probe['getAncestor'],
    getForegroundWindow: user32.func(
      'intptr_t GetForegroundWindow()',
    ) as Win32Probe['getForegroundWindow'],
    setForegroundWindow: user32.func(
      'int SetForegroundWindow(intptr_t hWnd)',
    ) as Win32Probe['setForegroundWindow'],
    getTopWindow: user32.func('intptr_t GetTopWindow(intptr_t hWnd)') as Win32Probe['getTopWindow'],
    getWindow: user32.func(
      'intptr_t GetWindow(intptr_t hWnd, uint32 uCmd)',
    ) as Win32Probe['getWindow'],
    isWindowVisible: user32.func(
      'int IsWindowVisible(intptr_t hWnd)',
    ) as Win32Probe['isWindowVisible'],
    isIconic: user32.func('int IsIconic(intptr_t hWnd)') as Win32Probe['isIconic'],
    getWindowRect: user32.func(
      'int GetWindowRect(intptr_t hWnd, void *lpRect)',
    ) as Win32Probe['getWindowRect'],
    getWindowThreadProcessId: user32.func(
      'uint32 GetWindowThreadProcessId(intptr_t hWnd, void *lpdwProcessId)',
    ) as Win32Probe['getWindowThreadProcessId'],
    getWindowTextW: user32.func(
      'int GetWindowTextW(intptr_t hWnd, void *lpString, int nMaxCount)',
    ) as Win32Probe['getWindowTextW'],
    getWindowLongPtrW: user32.func(
      'intptr_t GetWindowLongPtrW(intptr_t hWnd, int nIndex)',
    ) as Win32Probe['getWindowLongPtrW'],
    findWindowExW: user32.func(
      'intptr_t FindWindowExW(intptr_t hWndParent, intptr_t hWndChildAfter, void *lpszClass, void *lpszWindow)',
    ) as Win32Probe['findWindowExW'],
    getClassNameW: user32.func(
      'int GetClassNameW(intptr_t hWnd, void *lpClassName, int nMaxCount)',
    ) as Win32Probe['getClassNameW'],
    dwmGetWindowAttribute: dwmapi.func(
      'int32 DwmGetWindowAttribute(intptr_t hwnd, uint32 dwAttribute, void *pvAttribute, uint32 cbAttribute)',
    ) as Win32Probe['dwmGetWindowAttribute'],
    openProcess: kernel32.func(
      'intptr_t OpenProcess(uint32 dwDesiredAccess, int bInheritHandle, uint32 dwProcessId)',
    ) as Win32Probe['openProcess'],
    queryFullProcessImageNameW: kernel32.func(
      'int QueryFullProcessImageNameW(intptr_t hProcess, uint32 dwFlags, void *lpExeName, void *lpdwSize)',
    ) as Win32Probe['queryFullProcessImageNameW'],
    getProcessTimes: kernel32.func(
      'int GetProcessTimes(intptr_t hProcess, void *lpCreationTime, void *lpExitTime, void *lpKernelTime, void *lpUserTime)',
    ) as Win32Probe['getProcessTimes'],
    closeHandle: kernel32.func('int CloseHandle(intptr_t hObject)') as Win32Probe['closeHandle'],
  };
}

const GA_ROOT = 2;
const GW_HWNDNEXT = 2;
const GWL_EXSTYLE = -20;
/** A window that lets every click through to what is behind it (an overlay, a mark): layered, and transparent. */
const WS_EX_TRANSPARENT = 0x20;
const WS_EX_LAYERED = 0x80000;
/** A window that is always on top: it lies over the windows that are not, whichever of them was in front last. */
const WS_EX_TOPMOST = 0x8;
const DWMWA_EXTENDED_FRAME_BOUNDS = 9;
const DWMWA_CLOAKED = 14;
/** What DWMWA_CLOAKED says of a window that the shell hides, as it hides the windows of another virtual desktop. */
const DWM_CLOAKED_SHELL = 2;
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
export const MAX_TITLE_CHARS = 300;
const MAX_PATH_CHARS = 1024;
/** The number of a process is a 32-bit number that is not zero. */
const MAX_PID = 0xffff_ffff;
/** A FILETIME counts steps of 100 nanoseconds from 1601 and a JavaScript time counts milliseconds from 1970: 11,644,473,600 seconds apart. */
const FILETIME_AT_UNIX_EPOCH = 116_444_736_000_000_000n;
const FILETIME_STEPS_PER_MS = 10_000n;
/** More windows than any desktop has: the walk down the stack of windows ends here, whatever it finds. */
const MAX_WINDOWS = 1024;
/** Windows 10 and 11 show a program in a frame of this program: what is in it belongs to another. */
const UWP_FRAME = 'applicationframehost.exe';
const UWP_CORE_CLASS = 'Windows.UI.Core.CoreWindow';
/** The process of File Explorer runs the desktop and the taskbars as well: only a window of one of these classes shows a folder. */
const EXPLORER = 'explorer.exe';
const FOLDER_CLASSES: ReadonlySet<string> = new Set(['CabinetWClass', 'ExploreWClass']);
/** The name of a class of windows is at most 256 characters. */
const MAX_CLASS_CHARS = 256;

/** A pixel as the 64-bit number Windows takes a POINT for: x in the low half, y in the high half. */
export function packPoint(x: number, y: number): bigint {
  const low = BigInt(Math.trunc(x)) & 0xffff_ffffn;
  const high = BigInt(Math.trunc(y)) & 0xffff_ffffn;
  return BigInt.asIntN(64, (high << 32n) | low);
}

export interface WindowProbeOptions {
  /** The process of Beekeeper itself: its windows are its own. */
  selfPid: number;
  /** The files of the programs that are Beekeeper's own (itself, the screen engine): their windows are its own too. */
  ownImages: () => readonly (string | null)[];
}

const utf16 = (text: string): Buffer => Buffer.from(`${text}\0`, 'utf16le');

/** A time of JavaScript (milliseconds from 1970) as a FILETIME (steps of 100 nanoseconds from 1601), to the millisecond below it. */
const filetimeAt = (milliseconds: number): bigint =>
  BigInt(Math.floor(milliseconds)) * FILETIME_STEPS_PER_MS + FILETIME_AT_UNIX_EPOCH;

export function createWindowProbe(win32: Win32Probe, options: WindowProbeOptions): WindowProbe {
  const sameImage = (a: string, b: string): boolean =>
    winPath.normalize(a).toLowerCase() === winPath.normalize(b).toLowerCase();

  /** Asks about a process through one handle, which is closed after; null when Windows will not open the process. */
  const throughHandle = <T>(pid: number, ask: (process: number) => T): T | null => {
    const process = win32.openProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
    if (process === 0) return null;
    try {
      return ask(process);
    } finally {
      win32.closeHandle(process);
    }
  };

  /** The file of the program that the process of a handle runs, or null when Windows will not say. */
  const imageOfHandle = (process: number): string | null => {
    const name = Buffer.alloc(MAX_PATH_CHARS * 2);
    const size = Buffer.alloc(4);
    size.writeUInt32LE(MAX_PATH_CHARS, 0);
    if (win32.queryFullProcessImageNameW(process, 0, name, size) === 0) return null;
    const length = Math.min(size.readUInt32LE(0), MAX_PATH_CHARS);
    return length > 0 ? name.toString('utf16le', 0, length * 2) : null;
  };

  /** When the process of a handle began, as a FILETIME, or null when Windows will not say. */
  const beganOfHandle = (process: number): bigint | null => {
    const creation = Buffer.alloc(8);
    const done = win32.getProcessTimes(
      process,
      creation,
      Buffer.alloc(8),
      Buffer.alloc(8),
      Buffer.alloc(8),
    );
    return done === 0 ? null : creation.readBigUInt64LE(0);
  };

  /** The file of the program a process runs, or null when Windows will not say. */
  const imageOf = (pid: number, known: Map<number, string | null>): string | null => {
    if (known.has(pid)) return known.get(pid) ?? null;
    const path = throughHandle(pid, imageOfHandle);
    known.set(pid, path);
    return path;
  };

  const processOf = (handle: number): number => {
    const pid = Buffer.alloc(4);
    win32.getWindowThreadProcessId(handle, pid);
    return pid.readUInt32LE(0);
  };

  /**
   * Where a window is: the frame that is drawn, which holds no border that is not seen; null when Windows would not say,
   * and `'none'` when it was measured and holds no pixel (nothing of it is on the screen).
   */
  const boundsOf = (handle: number): ProbedWindow['bounds'] | 'none' | null => {
    // The frame that is drawn, when Windows says it: the rectangle of a window also holds borders that are not seen.
    let rect: Buffer | null = Buffer.alloc(16);
    if (win32.dwmGetWindowAttribute(handle, DWMWA_EXTENDED_FRAME_BOUNDS, rect, 16) !== 0) {
      rect = Buffer.alloc(16);
      if (win32.getWindowRect(handle, rect) === 0) rect = null;
    }
    if (rect === null) return null;
    const left = rect.readInt32LE(0);
    const top = rect.readInt32LE(4);
    const width = rect.readInt32LE(8) - left;
    const height = rect.readInt32LE(12) - top;
    return width > 0 && height > 0 ? { x: left, y: top, width, height } : 'none';
  };

  /**
   * The caption as far as it is kept, and whether there was more of it. A caption that is cut cannot be held to a rule that
   * names a word of a title, since the word may be in what was left off.
   */
  const titleOf = (handle: number): { title: string; cut: boolean } => {
    const text = Buffer.alloc((MAX_TITLE_CHARS + 2) * 2);
    // Windows copies one character less than the room it is given: a caption that comes back longer than the cap is longer.
    const length = win32.getWindowTextW(handle, text, MAX_TITLE_CHARS + 2);
    return {
      title: length > 0 ? text.toString('utf16le', 0, Math.min(length, MAX_TITLE_CHARS) * 2) : '',
      cut: length > MAX_TITLE_CHARS,
    };
  };

  /** Whether a window of File Explorer shows a folder, as its class tells it. */
  const showsFolder = (handle: number, image: string): boolean => {
    if (winPath.basename(image).toLowerCase() !== EXPLORER) return false;
    const name = Buffer.alloc((MAX_CLASS_CHARS + 1) * 2);
    const length = win32.getClassNameW(handle, name, MAX_CLASS_CHARS + 1);
    return (
      length > 0 &&
      FOLDER_CLASSES.has(name.toString('utf16le', 0, Math.min(length, MAX_CLASS_CHARS) * 2))
    );
  };

  /**
   * The programs of its own, asked for the first time that they are needed and not again in the survey that this is made
   * for: the list is of files that may be big and may be checked, and a survey asks about every window there is.
   */
  const ownOnce = (): (() => readonly (string | null)[]) => {
    let own: readonly (string | null)[] | null = null;
    return () => (own ??= options.ownImages());
  };

  /**
   * What is known of one top-level window: null when it cannot be told who owns it or where it is, and `'none'` for one
   * that holds no pixel.
   */
  const inspect = (
    handle: number,
    known: Map<number, string | null>,
    ownImages: () => readonly (string | null)[],
    wanted?: (app: string) => boolean,
  ): ProbedWindow | 'none' | null => {
    let pid = processOf(handle);
    if (pid === 0) return null;
    let image = imageOf(pid, known);
    // A program of the store is shown in a frame of Windows: what it is, is told by the window inside the frame.
    if (image !== null && winPath.basename(image).toLowerCase() === UWP_FRAME) {
      const core = win32.findWindowExW(handle, 0, utf16(UWP_CORE_CLASS), null);
      const corePid = core === 0 ? 0 : processOf(core);
      if (corePid !== 0 && corePid !== pid) {
        pid = corePid;
        image = imageOf(pid, known);
      }
    }
    // A question that is only about some programs looks no further into a window of another: it holds no pixel that matters.
    if (
      wanted !== undefined &&
      (image === null || !wanted(winPath.basename(image).toLowerCase()))
    ) {
      return 'none';
    }
    const bounds = boundsOf(handle);
    if (bounds === null || bounds === 'none') return bounds;
    const own =
      pid === options.selfPid ||
      (image !== null &&
        ownImages().some((candidate) => candidate !== null && sameImage(candidate, image)));
    // A window that lets every click through is a layered one with the transparent style: Microsoft documents that the
    // mouse is passed to the windows beneath only for a layered window that has WS_EX_TRANSPARENT (Window Features, Layered
    // Windows). The transparent style alone is about the order of painting among the windows of one thread, and a hit that a
    // window answers as transparent goes only to the windows of the same thread (WM_NCHITTEST), so its pixels are still where
    // the mouse lands. Where that is wrong a press is refused and never sent to the wrong window: it is checked again with
    // the window that Windows says is under the pointer.
    const style = win32.getWindowLongPtrW(handle, GWL_EXSTYLE);
    const clickThrough =
      (style & (WS_EX_LAYERED | WS_EX_TRANSPARENT)) === (WS_EX_LAYERED | WS_EX_TRANSPARENT);
    const { title, cut } = titleOf(handle);
    return {
      id: String(handle),
      pid,
      app: image === null ? null : winPath.basename(image).toLowerCase(),
      title,
      ...(cut ? { titleCut: true } : {}),
      bounds,
      own,
      ...(clickThrough ? { clickThrough: true } : {}),
      ...((style & WS_EX_TOPMOST) !== 0 ? { topmost: true } : {}),
      ...(image !== null && showsFolder(handle, image) ? { folder: true } : {}),
    };
  };

  const topLevel = (handle: number): number => {
    const root = win32.getAncestor(handle, GA_ROOT);
    return root === 0 ? handle : root;
  };

  /** One window that is asked about by itself: it has to be there to be told, so one that holds no pixel is not. */
  const describe = (handle: number, known: Map<number, string | null>): ProbedWindow | null => {
    const window = inspect(handle, known, ownOnce());
    return window === 'none' ? null : window;
  };

  /** Whether a window is drawn on the screen: not hidden, not minimised, not on another desktop. */
  const shown = (handle: number): boolean => {
    if (win32.isWindowVisible(handle) === 0 || win32.isIconic(handle) !== 0) return false;
    // A window of the store that is on another desktop is "visible" but not there.
    const cloaked = Buffer.alloc(4);
    if (win32.dwmGetWindowAttribute(handle, DWMWA_CLOAKED, cloaked, 4) === 0) {
      if (cloaked.readUInt32LE(0) !== 0) return false;
    }
    // One that lets every click through is drawn all the same: a picture shows it, so it is listed (marked as such).
    return true;
  };

  /** Whether the shell hides a window: it is on another virtual desktop. */
  const onAnotherDesktop = (handle: number): boolean => {
    const cloaked = Buffer.alloc(4);
    return (
      win32.dwmGetWindowAttribute(handle, DWMWA_CLOAKED, cloaked, 4) === 0 &&
      (cloaked.readUInt32LE(0) & DWM_CLOAKED_SHELL) !== 0
    );
  };

  /** The window in front, as the keys have it now: null when none has them or when it cannot be told. The calls of Windows are made at once, with nothing awaited. */
  const frontNow = (): ProbedWindow | null => {
    try {
      const handle = win32.getForegroundWindow();
      return handle === 0 ? null : describe(topLevel(handle), new Map());
    } catch {
      return null;
    }
  };

  return {
    at(pixel) {
      try {
        const hit = win32.windowFromPhysicalPoint(packPoint(pixel.x, pixel.y));
        return Promise.resolve(hit === 0 ? null : describe(topLevel(hit), new Map()));
      } catch {
        return Promise.resolve(null);
      }
    },

    visible() {
      try {
        const known = new Map<number, string | null>();
        const ownImages = ownOnce();
        const found: ProbedWindow[] = [];
        let handle = win32.getTopWindow(0);
        for (let walked = 0; handle !== 0 && walked < MAX_WINDOWS; walked += 1) {
          if (shown(handle)) {
            const window = inspect(handle, known, ownImages);
            // A window that is drawn and cannot be told is left out of the list, though a picture shows it all the same:
            // that is not a list to trust.
            if (window === null) return Promise.resolve(null);
            if (window !== 'none') found.push(window);
          }
          handle = win32.getWindow(handle, GW_HWNDNEXT);
        }
        // A walk that never reached the bottom of the stack has not seen every window: that is not a list to trust.
        return Promise.resolve(handle === 0 ? found : null);
      } catch {
        return Promise.resolve(null);
      }
    },

    notShown(_signal, wanted) {
      try {
        const known = new Map<number, string | null>();
        const ownImages = ownOnce();
        const found: ProbedWindow[] = [];
        let handle = win32.getTopWindow(0);
        for (let walked = 0; handle !== 0 && walked < MAX_WINDOWS; walked += 1) {
          if (!shown(handle)) {
            // One that cannot be told is left out: unlike a list of what is on the screen, this is no list to trust or to distrust, it only tells what a program put away.
            const window = inspect(handle, known, ownImages, wanted);
            if (window !== null && window !== 'none') {
              found.push(onAnotherDesktop(handle) ? { ...window, otherDesktop: true } : window);
            }
          }
          handle = win32.getWindow(handle, GW_HWNDNEXT);
        }
        // A walk that never reached the bottom of the stack has not seen every window.
        return Promise.resolve(handle === 0 ? found : null);
      } catch {
        return Promise.resolve(null);
      }
    },

    foreground() {
      return Promise.resolve(frontNow());
    },

    foregroundNow: frontNow,

    activate(window, signal, stillThere) {
      try {
        // A task that was stopped gives the keys to no window, however late the question reaches Windows.
        if (signal.aborted) return Promise.resolve(false);
        const handle = Number(window.id);
        if (!Number.isSafeInteger(handle) || handle === 0) return Promise.resolve(false);
        // A handle may be given to another window when the one that had it is closed: the keys go only to a window of the
        // same process and the same program as the one that was listed.
        const now = describe(handle, new Map());
        if (now === null || now.pid !== window.pid || now.app !== window.app) {
          return Promise.resolve(false);
        }
        // What else tells the caller's window from another is asked last, after every wait.
        if (stillThere !== undefined && !stillThere()) return Promise.resolve(false);
        win32.setForegroundWindow(handle);
        // Windows may say yes and leave the keys where they were (the process that asks is not the one that has them):
        // what counts is the window that has them now.
        return Promise.resolve(topLevel(win32.getForegroundWindow()) === handle);
      } catch {
        return Promise.resolve(false);
      }
    },

    program(pid, _signal, since) {
      try {
        if (!Number.isSafeInteger(pid) || pid <= 0 || pid > MAX_PID) return Promise.resolve(null);
        // A moment that is no time cannot be compared with: nothing is told of the process then.
        if (since !== undefined && !Number.isFinite(since)) return Promise.resolve(null);
        // Asked each time: the number of a process that ended may be another program's by the next question. The file and the
        // start of the process are asked through one handle, so that both are of the process that the handle was opened for.
        const found = throughHandle(pid, (process) => ({
          image: imageOfHandle(process),
          began: since === undefined ? null : beganOfHandle(process),
        }));
        if (found === null || found.image === null) return Promise.resolve(null);
        // A process that began at or after the read did is not the one that the read saw: its number was given to it since. A
        // start that Windows will not say is no leave to take it for one that began before.
        if (since !== undefined && (found.began === null || found.began >= filetimeAt(since))) {
          return Promise.resolve(null);
        }
        return Promise.resolve(winPath.basename(found.image).toLowerCase());
      } catch {
        return Promise.resolve(null);
      }
    },
  };
}

export interface LazyWindowProbeOptions extends WindowProbeOptions {
  platform?: NodeJS.Platform;
  load?: KoffiLoader;
}

/**
 * The probe of this PC. The native module is loaded at the first question, so that one that cannot be loaded (or a PC
 * that is not Windows) never keeps the app from starting: such a probe tells nothing, and nothing is done on the screen.
 */
export function createLazyWindowProbe(options: LazyWindowProbeOptions): WindowProbe {
  const none: WindowProbe = {
    at: () => Promise.resolve(null),
    visible: () => Promise.resolve(null),
    notShown: () => Promise.resolve(null),
    foreground: () => Promise.resolve(null),
    foregroundNow: () => null,
    activate: () => Promise.resolve(false),
    program: () => Promise.resolve(null),
  };
  if ((options.platform ?? process.platform) !== 'win32') return none;
  let loading: Promise<WindowProbe> | null = null;
  // The probe once it is loaded: what is asked for at once (`foregroundNow`) cannot wait for the load.
  let loaded: WindowProbe | null = null;
  const probe = (): Promise<WindowProbe> => {
    loading ??= (options.load ?? loadKoffi)()
      .then((koffi) => createWindowProbe(bindWin32Probe(koffi), options))
      .catch(() => none)
      .then((made) => {
        loaded = made;
        return made;
      });
    return loading;
  };
  return {
    at: async (pixel, signal) => (await probe()).at(pixel, signal),
    visible: async (signal) => (await probe()).visible(signal),
    notShown: async (signal, wanted) => (await probe()).notShown?.(signal, wanted) ?? null,
    foreground: async (signal) => (await probe()).foreground(signal),
    foregroundNow: () => {
      if (loaded === null) {
        // The first read starts the load and tells nothing: the ones after it tell.
        void probe();
        return null;
      }
      return loaded.foregroundNow?.() ?? null;
    },
    activate: async (window, signal, stillThere) =>
      (await probe()).activate(window, signal, stillThere),
    program: async (pid, signal, since) => (await probe()).program?.(pid, signal, since) ?? null,
  };
}
