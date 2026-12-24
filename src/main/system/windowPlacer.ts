/**
 * Where a window stands and putting it somewhere else (user32 and dwmapi through koffi), for the arrangement of windows (TO-10), and the window that is in front. A window is moved and changed in its state with the calls that do not wait for it
 * (SWP_ASYNCWINDOWPOS and ShowWindowAsync): one that does not answer must never hold up the main thread, which runs the emergency stop. Putting a window back by its token has no such flag (SetWindowPlacement waits for the window), so
 * it is made through koffi's own asynchronous call, on a worker thread, and is waited for a moment at most: a window that has not answered by then is given up, and the call is left running, so that the window may still be put back
 * when its program wakes up. A call that is left running keeps a thread that Node shares, so that no more than three are made while they are not answered. What a call says is not taken for what was done: the window is looked at again
 * until it stands as it was asked to, for a short while, and then it is told as it stands; a window that does not land is asked once more, with its borders measured again (a monitor with another scaling has others). A window is named as
 * the window probe names it: a program of the Store, which Windows shows in a frame of its own, is the process of the window inside the frame. A window that is held across time is marked with a property (SetPropW), which goes with it,
 * so that a new window that is given its handle is told from it. Nothing is asked of Windows after a stop. Off Windows, or where the native module cannot be loaded, nothing is known and nothing is done.
 */
import { setTimeout as sleepFor } from 'node:timers/promises';
import type { Rect, Target, WindowState } from '@shared/hive/tools/windows/types';
import type {
  PlaceFailure,
  PlaceOutcome,
  Standing,
  WindowKey,
  WindowPlacerPort,
} from '../hive/tools/windows/ports';
import { loadKoffi, type KoffiLike, type KoffiLoader } from './win32';
import { MAX_TITLE_CHARS } from './windowProbe';

/** The raw Win32 functions the placer uses. Buffers are filled in place, exactly like the C structures (little endian). */
export interface Win32Placer {
  /** The window that has the keys; 0 when none has. */
  getForegroundWindow: () => number;
  getAncestor: (handle: number, flags: number) => number;
  /** 0 when the handle names no window. */
  isWindow: (handle: number) => number;
  /** Returns the thread id and writes the process id into the 4-byte `pid` buffer. */
  getWindowThreadProcessId: (handle: number, pid: Buffer) => number;
  /** A child window of a class (a UTF-16 name, ended by a zero), after another; 0 when there is none. */
  findWindowExW: (parent: number, after: number, className: Buffer, title: Buffer | null) => number;
  /** Writes a RECT (16 bytes: left, top, right and bottom as 32-bit numbers) into `rect`; 0 when Windows would not. */
  getWindowRect: (handle: number, rect: Buffer) => number;
  /** Writes a WINDOWPLACEMENT (44 bytes) into `placement`, whose `length` (the first 4 bytes) must hold 44 before the call; 0 when Windows would not. */
  getWindowPlacement: (handle: number, placement: Buffer) => number;
  /**
   * Does what the 44 bytes of a WINDOWPLACEMENT say, on a worker thread: the promise is kept when Windows has answered (with 0 when it refuses), and rejected when the call could not be made. A window that does not answer
   * keeps the call running, and the promise waiting, for as long as it does not.
   */
  setWindowPlacement: (handle: number, placement: Buffer) => Promise<number>;
  /** 0 when Windows refuses. With SWP_ASYNCWINDOWPOS it says that the request was made, and not that the window has moved. */
  setWindowPos: (
    handle: number,
    after: number,
    x: number,
    y: number,
    width: number,
    height: number,
    flags: number,
  ) => number;
  /** Asks the thread of the window to show it so, and does not wait for it. What it returns is whether the window was visible before, and not whether the request was taken: only the window says that. */
  showWindowAsync: (handle: number, command: number) => number;
  getWindowLongPtrW: (handle: number, index: number) => number;
  /** The window that is related to a window as the command says (GW_OWNER: the one that owns it); 0 when there is none. */
  getWindow: (handle: number, command: number) => number;
  /** What a property of a window holds (by a UTF-16 name, ended by a zero); 0 when it has none of that name. */
  getPropW: (handle: number, name: Buffer) => number;
  /** Puts a property on a window, which goes with it; 0 when Windows refuses (a window of a program that runs with more rights). */
  setPropW: (handle: number, name: Buffer, data: number) => number;
  /** Takes a property off a window, and gives what it held. */
  removePropW: (handle: number, name: Buffer) => number;
  /** Writes the caption of a window as UTF-16 into `text`, at most `max` - 1 characters, and gives how many it wrote; 0 for no caption or one that cannot be read. It does not wait for the program of the window. */
  getWindowTextW: (handle: number, text: Buffer, max: number) => number;
  /** An attribute of a window by DWM; 0 is success. */
  dwmGetWindowAttribute: (handle: number, attribute: number, value: Buffer, size: number) => number;
  /** Puts a message in the queue of a window without waiting for it; 0 when Windows refuses. */
  postMessageW: (handle: number, message: number, wParam: number, lParam: number) => number;
}

/** What koffi gives for a function besides calling it: `async` makes the call on a worker thread, and `(error, result)` is called on the main thread when it is done. */
interface AsyncCallable {
  async(...args: unknown[]): void;
}

const asError = (error: unknown): Error =>
  error instanceof Error ? error : new Error(String(error));

type Library = ReturnType<KoffiLike['load']>;

/**
 * How many calls that Windows has not answered may be waiting at once. koffi runs them on the threads that Node shares with its file system, crypto and name lookups (four, unless it is told otherwise), and a window that does not
 * answer keeps its thread for as long as it does not: with one thread left Node goes on, and with none it stops. No more calls are made when this many are waiting.
 */
const MAX_CALLS_WAITING = 3;

/** SetWindowPlacement through koffi's asynchronous call. */
function bindSetWindowPlacement(library: Library): Win32Placer['setWindowPlacement'] {
  const call = library.func(
    'int SetWindowPlacement(intptr_t hWnd, void *lpwndpl)',
  ) as AsyncCallable;
  /** The buffers that calls on worker threads are still using: koffi passes the memory of a buffer to the thread and keeps no reference to it, so it is held here until the call is done. */
  const inFlight = new Set<object>();
  return (handle, placement) =>
    new Promise<number>((resolve, reject) => {
      if (inFlight.size >= MAX_CALLS_WAITING) {
        reject(
          new Error('Windows has not answered the calls that are waiting, so no more are made.'),
        );
        return;
      }
      const held = { placement };
      inFlight.add(held);
      const done = (error: unknown, result: unknown): void => {
        inFlight.delete(held);
        if (error === null || error === undefined) resolve(result as number);
        else reject(asError(error));
      };
      try {
        call.async(handle, placement, done);
      } catch (error) {
        // koffi throws at once when it cannot start the call (too many calls are running on worker threads).
        done(error, undefined);
      }
    });
}

/** Binds the functions through koffi. */
export function bindWin32Placer(koffi: KoffiLike): Win32Placer {
  const user32 = koffi.load('user32.dll');
  const dwmapi = koffi.load('dwmapi.dll');
  return {
    getForegroundWindow: user32.func(
      'intptr_t GetForegroundWindow()',
    ) as Win32Placer['getForegroundWindow'],
    getAncestor: user32.func(
      'intptr_t GetAncestor(intptr_t hwnd, uint32 gaFlags)',
    ) as Win32Placer['getAncestor'],
    isWindow: user32.func('int IsWindow(intptr_t hWnd)') as Win32Placer['isWindow'],
    getWindowThreadProcessId: user32.func(
      'uint32 GetWindowThreadProcessId(intptr_t hWnd, void *lpdwProcessId)',
    ) as Win32Placer['getWindowThreadProcessId'],
    findWindowExW: user32.func(
      'intptr_t FindWindowExW(intptr_t hWndParent, intptr_t hWndChildAfter, void *lpszClass, void *lpszWindow)',
    ) as Win32Placer['findWindowExW'],
    getWindowRect: user32.func(
      'int GetWindowRect(intptr_t hWnd, void *lpRect)',
    ) as Win32Placer['getWindowRect'],
    getWindowPlacement: user32.func(
      'int GetWindowPlacement(intptr_t hWnd, void *lpwndpl)',
    ) as Win32Placer['getWindowPlacement'],
    setWindowPlacement: bindSetWindowPlacement(user32),
    setWindowPos: user32.func(
      'int SetWindowPos(intptr_t hWnd, intptr_t hWndInsertAfter, int X, int Y, int cx, int cy, uint32 uFlags)',
    ) as Win32Placer['setWindowPos'],
    showWindowAsync: user32.func(
      'int ShowWindowAsync(intptr_t hWnd, int nCmdShow)',
    ) as Win32Placer['showWindowAsync'],
    getWindowLongPtrW: user32.func(
      'intptr_t GetWindowLongPtrW(intptr_t hWnd, int nIndex)',
    ) as Win32Placer['getWindowLongPtrW'],
    getWindow: user32.func(
      'intptr_t GetWindow(intptr_t hWnd, uint32 uCmd)',
    ) as Win32Placer['getWindow'],
    getPropW: user32.func(
      'intptr_t GetPropW(intptr_t hWnd, void *lpString)',
    ) as Win32Placer['getPropW'],
    setPropW: user32.func(
      'int SetPropW(intptr_t hWnd, void *lpString, intptr_t hData)',
    ) as Win32Placer['setPropW'],
    removePropW: user32.func(
      'intptr_t RemovePropW(intptr_t hWnd, void *lpString)',
    ) as Win32Placer['removePropW'],
    getWindowTextW: user32.func(
      'int GetWindowTextW(intptr_t hWnd, void *lpString, int nMaxCount)',
    ) as Win32Placer['getWindowTextW'],
    dwmGetWindowAttribute: dwmapi.func(
      'int32 DwmGetWindowAttribute(intptr_t hwnd, uint32 dwAttribute, void *pvAttribute, uint32 cbAttribute)',
    ) as Win32Placer['dwmGetWindowAttribute'],
    postMessageW: user32.func(
      'int PostMessageW(intptr_t hWnd, uint32 Msg, uintptr_t wParam, intptr_t lParam)',
    ) as Win32Placer['postMessageW'],
  };
}

const GA_ROOT = 2;
const WM_CLOSE = 0x0010;
/** GetAncestor: the window that owns it, and the one that owns that one, to the end. */
const GA_ROOTOWNER = 3;
const GWL_STYLE = -16;
const GWL_EXSTYLE = -20;
/** The style of a window that has a frame that can be dragged to give it another size. */
const WS_THICKFRAME = 0x40000;
/** A tool window (a floating bar, a palette) has no button in the taskbar, unless it asks for one. */
const WS_EX_TOOLWINDOW = 0x80;
const WS_EX_APPWINDOW = 0x40000;
/** GetWindow: the window that owns this one. */
const GW_OWNER = 4;
const DWMWA_EXTENDED_FRAME_BOUNDS = 9;
/** The class of the window inside the frame that Windows shows a program of the Store in. */
const UWP_CORE_CLASS = 'Windows.UI.Core.CoreWindow';

const SW_SHOWNORMAL = 1;
const SW_SHOWMINIMIZED = 2;
const SW_SHOWMAXIMIZED = 3;
const SW_MAXIMIZE = 3;
/** Minimizes and activates the next window in the order of the screen. */
const SW_MINIMIZE = 6;
/** Minimizes and activates nothing. */
const SW_SHOWMINNOACTIVE = 7;
const SW_RESTORE = 9;

const SWP_NOSIZE = 0x1;
const SWP_NOZORDER = 0x4;
const SWP_NOACTIVATE = 0x10;
const SWP_ASYNCWINDOWPOS = 0x4000;

const RECT_BYTES = 16;
/** A WINDOWPLACEMENT: length, flags, showCmd, two points and the rectangle of the normal state, 11 numbers of 4 bytes. */
const PLACEMENT_BYTES = 44;
const SHOW_COMMAND_AT = 8;
const NORMAL_POSITION_AT = 28;

/** A window does what it is asked later, in its own thread: it is looked at again after this long, until it stands as it was asked to. */
const POLL_MS = 25;
/** How long a change of state is waited for, and how long a change of place. The number of looks is what is bounded (the wait over the interval), and not the time that they take. */
const STATE_WAIT_MS = 400;
const PLACE_WAIT_MS = 500;
/** How long a call on a worker thread is waited for. A window that has not answered by then is given up: it may be hung, and the call is left running. */
const CALL_WAIT_MS = 1500;
/** How far the frame that is seen may be from where it was asked, on each side: Windows keeps whole pixels, and a program may round the scaling to its own. */
const TOLERANCE_PX = 2;
/** More than any screen holds, and far less than a number that a call to Windows takes as it is (an `int`), with room for the borders that are added. */
const MAX_PIXELS = 2 ** 30;

/** What a stop that comes between two calls to Windows unwinds with. It never leaves this module. */
class Stopped extends Error {
  constructor() {
    super('The task was stopped.');
  }
}

/** What a window that is no longer the one that was asked about unwinds with: it was closed, or its handle was given to a window of another program. It never leaves this module. */
class Changed extends Error {
  constructor(readonly reason: 'gone' | 'not-the-same') {
    super('The window is not the one that was asked about.');
  }
}

/** What a window that the caller's rules keep it from unwinds with: a rule came while it waited. It never leaves this module. */
class Barred extends Error {
  constructor() {
    super('The window is not to be changed.');
  }
}

/** The calls of a placement that change a window, each of which first asks whether the caller may still change it: there are waits between them, during which a rule may come. */
function allowedOnly(api: Win32Placer, mayChange: () => boolean): Win32Placer {
  const gate =
    <Args extends unknown[], Result>(call: (...args: Args) => Result) =>
    (...args: Args): Result => {
      if (!mayChange()) throw new Barred();
      return call(...args);
    };
  return {
    ...api,
    setWindowPos: gate(api.setWindowPos),
    showWindowAsync: gate(api.showWindowAsync),
  };
}

/** The same calls, each of which looks first whether a stop has come: nothing is asked of Windows after it. */
function stoppable(native: Win32Placer, signal: AbortSignal): Win32Placer {
  const gate =
    <Args extends unknown[], Result>(call: (...args: Args) => Result) =>
    (...args: Args): Result => {
      if (signal.aborted) throw new Stopped();
      return call(...args);
    };
  return {
    getForegroundWindow: gate(native.getForegroundWindow),
    getAncestor: gate(native.getAncestor),
    isWindow: gate(native.isWindow),
    getWindowThreadProcessId: gate(native.getWindowThreadProcessId),
    findWindowExW: gate(native.findWindowExW),
    getWindowRect: gate(native.getWindowRect),
    getWindowPlacement: gate(native.getWindowPlacement),
    setWindowPlacement: gate(native.setWindowPlacement),
    setWindowPos: gate(native.setWindowPos),
    showWindowAsync: gate(native.showWindowAsync),
    getWindowLongPtrW: gate(native.getWindowLongPtrW),
    getWindow: gate(native.getWindow),
    getPropW: gate(native.getPropW),
    setPropW: gate(native.setPropW),
    removePropW: gate(native.removePropW),
    getWindowTextW: gate(native.getWindowTextW),
    dwmGetWindowAttribute: gate(native.dwmGetWindowAttribute),
    postMessageW: gate(native.postMessageW),
  };
}

const fail = (reason: PlaceFailure, standing?: Standing): PlaceOutcome =>
  standing === undefined ? { ok: false, reason } : { ok: false, reason, standing };

/** A RECT, as the position and the size that the rest of the app speaks in. */
function rectAt(bytes: Buffer, at: number): Rect {
  const left = bytes.readInt32LE(at);
  const top = bytes.readInt32LE(at + 4);
  return {
    x: left,
    y: top,
    width: bytes.readInt32LE(at + 8) - left,
    height: bytes.readInt32LE(at + 12) - top,
  };
}

const rightOf = (rect: Rect): number => rect.x + rect.width;
const bottomOf = (rect: Rect): number => rect.y + rect.height;

/** A rectangle that a window can be put in: numbers that a call takes as they are (not so large that they are cut, which NaN and the infinities are not either), with room for a window. */
const isPlace = (rect: Rect): boolean =>
  [rect.x, rect.y, rect.width, rect.height].every((pixels) => Math.abs(pixels) <= MAX_PIXELS) &&
  rect.width > 0 &&
  rect.height > 0;

const near = (a: number, b: number): boolean => Math.abs(a - b) <= TOLERANCE_PX;

/** Whether the frame that is seen is where it was asked, on every side; a window that cannot be sized keeps its size, and only where it starts is asked. */
const landed = (frame: Rect, target: Rect, resizable: boolean): boolean =>
  near(frame.x, target.x) &&
  near(frame.y, target.y) &&
  (!resizable ||
    (near(rightOf(frame), rightOf(target)) && near(bottomOf(frame), bottomOf(target))));

/** What the rectangle of a window holds around the frame that is seen, on each side: the borders that Windows keeps and does not draw. */
interface Borders {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** The borders, and none when DWM would not say where the frame is. */
const bordersOf = (window: Rect, frame: Rect | null): Borders =>
  frame === null
    ? { left: 0, top: 0, right: 0, bottom: 0 }
    : {
        left: frame.x - window.x,
        top: frame.y - window.y,
        right: rightOf(window) - rightOf(frame),
        bottom: bottomOf(window) - bottomOf(frame),
      };

function stateOf(placement: Buffer): WindowState {
  switch (placement.readUInt32LE(SHOW_COMMAND_AT)) {
    case SW_SHOWMINIMIZED:
      return 'minimized';
    case SW_SHOWMAXIMIZED:
      return 'maximized';
    default:
      return 'normal';
  }
}

/** Whether a window stands as a placement says: the same kind of state, and the same place that it has in its normal state. */
const agrees = (placement: Buffer, saved: Buffer): boolean =>
  stateOf(placement) === stateOf(saved) &&
  placement
    .subarray(NORMAL_POSITION_AT, PLACEMENT_BYTES)
    .equals(saved.subarray(NORMAL_POSITION_AT, PLACEMENT_BYTES));

/** The placement that a token holds, or null when it is not one that `read` made: not the 44 bytes of a placement, or one that no window is given (a state that is none of the three). */
function placementOfToken(token: string): Buffer | null {
  const bytes = Buffer.from(token, 'base64');
  // Node reads a text that is not base64 as far as it can: only a text that is what its bytes make is a token.
  if (bytes.length !== PLACEMENT_BYTES || bytes.toString('base64') !== token) return null;
  if (bytes.readUInt32LE(0) !== PLACEMENT_BYTES) return null;
  const command = bytes.readUInt32LE(SHOW_COMMAND_AT);
  return command === SW_SHOWNORMAL || command === SW_SHOWMINIMIZED || command === SW_SHOWMAXIMIZED
    ? bytes
    : null;
}

/** The process that a window belongs to; 0 when Windows says none. */
function processOf(api: Win32Placer, handle: number): number {
  const pid = Buffer.alloc(4);
  api.getWindowThreadProcessId(handle, pid);
  return pid.readUInt32LE(0);
}

const utf16 = (text: string): Buffer => Buffer.from(`${text}\0`, 'utf16le');

/** The property that marks a window (see `WindowPlacerPort.mark`): one name for every mark, so that there is one atom of it however many windows are marked. */
const MARK_PROPERTY = utf16('BeekeeperWindowMark');

/**
 * The process that a window is attributed to, as the window probe attributes it, so that the keys of the two speak the same: the process of the window itself, but for a program of the Store, which Windows shows in a frame of its
 * own (ApplicationFrameHost), where it is the process of the window inside the frame. Only such a frame has a child of that class that belongs to another process, so the program of the frame need not be known. 0 when Windows says none.
 */
function attributedPidOf(api: Win32Placer, handle: number): number {
  const frame = processOf(api, handle);
  if (frame === 0) return 0;
  const core = api.findWindowExW(handle, 0, utf16(UWP_CORE_CLASS), null);
  const inside = core === 0 ? 0 : processOf(api, core);
  return inside !== 0 ? inside : frame;
}

/** The rectangle of a window, with the borders that are not seen; null when Windows would not say. */
function windowRectOf(api: Win32Placer, handle: number): Rect | null {
  const rect = Buffer.alloc(RECT_BYTES);
  return api.getWindowRect(handle, rect) === 0 ? null : rectAt(rect, 0);
}

/** The frame that is drawn, as DWM says it; null when it would not. */
function drawnFrameOf(api: Win32Placer, handle: number): Rect | null {
  const rect = Buffer.alloc(RECT_BYTES);
  const said = api.dwmGetWindowAttribute(handle, DWMWA_EXTENDED_FRAME_BOUNDS, rect, RECT_BYTES);
  return said === 0 ? rectAt(rect, 0) : null;
}

function placementOf(api: Win32Placer, handle: number): Buffer | null {
  const placement = Buffer.alloc(PLACEMENT_BYTES);
  placement.writeUInt32LE(PLACEMENT_BYTES, 0);
  return api.getWindowPlacement(handle, placement) === 0 ? null : placement;
}

/** One look at a window: how it stands, and the placement that its token is made of. */
interface Look {
  standing: Standing;
  placement: Buffer;
}

/** Null when the window cannot be looked at. */
function look(api: Win32Placer, handle: number): Look | null {
  const placement = placementOf(api, handle);
  if (placement === null) return null;
  // The frame that is drawn, when DWM says it: the rectangle of a window also holds borders that are not seen.
  const frame = drawnFrameOf(api, handle) ?? windowRectOf(api, handle);
  if (frame === null) return null;
  const resizable = (api.getWindowLongPtrW(handle, GWL_STYLE) & WS_THICKFRAME) !== 0;
  // A window has a button in the taskbar when it is a tool window that asks for one, or when nothing owns it and it is no tool window: the rule that Windows keeps.
  const extended = api.getWindowLongPtrW(handle, GWL_EXSTYLE);
  const recoverable =
    (extended & WS_EX_APPWINDOW) !== 0 ||
    (api.getWindow(handle, GW_OWNER) === 0 && (extended & WS_EX_TOOLWINDOW) === 0);
  return {
    standing: {
      state: stateOf(placement),
      frame,
      resizable,
      recoverable,
      token: placement.toString('base64'),
    },
    placement,
  };
}

type Identified = { ok: true; handle: number } | { ok: false; reason: 'gone' | 'not-the-same' };

/**
 * The window that a key names, when it is still there and still attributed to the process that it was looked at in: a handle may be given to another window once the first is closed, one of the same process
 * too, which only the mark of the key tells (a property goes with its window).
 */
function identify(api: Win32Placer, window: WindowKey): Identified {
  const handle = Number(window.id);
  // A handle is written in decimal, as `String` writes it: no other text names a window.
  if (!Number.isSafeInteger(handle) || handle === 0 || String(handle) !== window.id) {
    return { ok: false, reason: 'gone' };
  }
  if (api.isWindow(handle) === 0) return { ok: false, reason: 'gone' };
  return attributedPidOf(api, handle) === window.pid &&
    (window.mark === undefined || api.getPropW(handle, MARK_PROPERTY) === window.mark)
    ? { ok: true, handle }
    : { ok: false, reason: 'not-the-same' };
}

/**
 * The same calls, of which the ones that begin a look at a window and the ones that change it first ask who the window is again: there are waits between the calls (for a window to settle, for a program to answer), and a window
 * that is closed during one may have its handle given to another window. Nothing is looked at or done to a window that is not the one that was asked about.
 */
function ofWindow(api: Win32Placer, window: WindowKey): Win32Placer {
  const gate =
    <Args extends unknown[], Result>(call: (...args: Args) => Result) =>
    (...args: Args): Result => {
      const found = identify(api, window);
      if (!found.ok) throw new Changed(found.reason);
      return call(...args);
    };
  return {
    ...api,
    getWindowPlacement: gate(api.getWindowPlacement),
    setWindowPlacement: gate(api.setWindowPlacement),
    setWindowPos: gate(api.setWindowPos),
    showWindowAsync: gate(api.showWindowAsync),
  };
}

/** How a wait ended: the last look at the window, and whether it stood as it was asked to by then. */
interface Settled {
  look: Look;
  reached: boolean;
}

const outcomeOf = (settled: Settled | null): PlaceOutcome => {
  if (settled === null) return fail('failed');
  const { standing } = settled.look;
  return settled.reached ? { ok: true, standing } : fail('not-where-put', standing);
};

export interface WindowPlacerOptions {
  /** What the waits between two looks at a window are made with. Default: a timer that does not keep the process alive. */
  sleep?: (ms: number) => Promise<void>;
  /**
   * Asked right before a call to Windows that gives the window that it is made on the focus (Windows activates a window that is maximized, minimized or restored, and the assistant bar, which hides when it loses
   * the focus, would be gone before its answer could be read or its button used): the bar holds its hiding back until the function that is returned is called, which is when the window has settled. Putting a window
   * in a place never activates it (SWP_NOACTIVATE), and is never held for. Default: nothing is held, as it was.
   */
  holdBar?: () => () => void;
}

export function createWindowPlacer(
  native: Win32Placer,
  options: WindowPlacerOptions = {},
): WindowPlacerPort {
  const sleep = options.sleep ?? ((ms: number) => sleepFor(ms, undefined, { ref: false }));
  /** The marks that are on windows, by handle: the value of each, and how many hold it. A mark is taken off when nobody does. */
  const marks = new Map<number, { value: number; holders: number }>();
  let lastMark = 0;

  /** The mark of a window, put on it when it has none of ours; null when the window takes none. */
  function markOf(handle: number): number | null {
    const held = marks.get(handle);
    // A handle that was given to another window has no mark of ours on it: that window is marked anew.
    if (held !== undefined && native.getPropW(handle, MARK_PROPERTY) === held.value) {
      held.holders += 1;
      return held.value;
    }
    const value = lastMark + 1;
    if (native.setPropW(handle, MARK_PROPERTY, value) === 0) return null;
    lastMark = value;
    marks.set(handle, { value, holders: 1 });
    return value;
  }

  /** Does `work`, which asks Windows to change a window in a way that gives it the focus, with the bar held back from hiding for as long as it takes, however it ends. A hold that cannot be had or let go is no reason to leave the window as it is. */
  async function whileActivating<T>(work: () => Promise<T>): Promise<T> {
    let release: (() => void) | undefined;
    try {
      release = options.holdBar?.();
    } catch {
      release = undefined;
    }
    try {
      return await work();
    } finally {
      try {
        release?.();
      } catch {
        // Letting the bar go is no concern of the window.
      }
    }
  }

  /** Looks at a window until `reached` says that it stands as it was asked to, and again after each wait, until `waitMs` is spent. Null when the window cannot be looked at. */
  async function settle(
    api: Win32Placer,
    handle: number,
    reached: (seen: Look) => boolean,
    waitMs: number,
  ): Promise<Settled | null> {
    for (let waited = 0; ; waited += POLL_MS) {
      const seen = look(api, handle);
      if (seen === null) return null;
      if (reached(seen)) return { look: seen, reached: true };
      if (waited >= waitMs) return { look: seen, reached: false };
      await sleep(POLL_MS);
    }
  }

  /** Asks for a restore, and waits until the window has changed its state. */
  async function restoreOnce(
    api: Win32Placer,
    handle: number,
    from: WindowState,
  ): Promise<Settled | null> {
    api.showWindowAsync(handle, SW_RESTORE);
    return await settle(
      api,
      handle,
      ({ standing }) => standing.state === 'normal' || standing.state !== from,
      STATE_WAIT_MS,
    );
  }

  /**
   * Brings a window to its normal state. One that was maximized before it was minimized comes back maximized from the first restore, which is the state that it was in: it is restored once more, as it is the normal state that
   * is wanted. A window that comes back in any other state after that is not where it was asked to be.
   */
  async function restoreToNormal(
    api: Win32Placer,
    handle: number,
    from: WindowState,
  ): Promise<Settled | null> {
    return await whileActivating(async () => {
      const first = await restoreOnce(api, handle, from);
      if (first === null || !first.reached || first.look.standing.state === 'normal') return first;
      const second = await restoreOnce(api, handle, first.look.standing.state);
      return second === null
        ? null
        : { ...second, reached: second.look.standing.state === 'normal' };
    });
  }

  /** Whether the keys are with this window or with one that it owns (a dialog of it). */
  function hasKeys(api: Win32Placer, handle: number): boolean {
    const front = api.getForegroundWindow();
    return front !== 0 && (front === handle || api.getAncestor(front, GA_ROOTOWNER) === handle);
  }

  async function showAs(
    api: Win32Placer,
    handle: number,
    target: Extract<Target, { state: unknown }>,
  ): Promise<PlaceOutcome> {
    const { state: asked } = target;
    if (asked === 'unminimize') {
      // One restore brings a minimized window back as it was: maximized, if it was. The bar is not held up for it, unlike for arranging: the user is going to that window and the bar lets go.
      const before = look(api, handle);
      if (before === null) return fail('failed');
      if (before.standing.state !== 'minimized') return { ok: true, standing: before.standing };
      return outcomeOf(await restoreOnce(api, handle, 'minimized'));
    }
    if (asked === 'restore') {
      const before = look(api, handle);
      if (before === null) return fail('failed');
      return outcomeOf(await restoreToNormal(api, handle, before.standing.state));
    }
    const wanted: WindowState = asked === 'maximize' ? 'maximized' : 'minimized';
    const show = async (command: number): Promise<PlaceOutcome> => {
      api.showWindowAsync(handle, command);
      return outcomeOf(
        await settle(api, handle, ({ standing }) => standing.state === wanted, STATE_WAIT_MS),
      );
    };
    // A minimize that is asked quietly activates nothing, so that the person is not pulled out of what they are doing, and the bar is not held for it. A window that has the keys itself (one that popped up
    // and took them) hands them to the next one, as SW_MINIMIZE does.
    if (asked === 'minimize' && target.quietly === true && !hasKeys(api, handle)) {
      return await show(SW_SHOWMINNOACTIVE);
    }
    return await whileActivating(() => show(asked === 'maximize' ? SW_MAXIMIZE : SW_MINIMIZE));
  }

  async function putInRect(api: Win32Placer, handle: number, target: Rect): Promise<PlaceOutcome> {
    if (!isPlace(target)) return fail('failed');
    let seen = look(api, handle);
    if (seen === null) return fail('failed');
    if (seen.standing.state !== 'normal') {
      const restored = await restoreToNormal(api, handle, seen.standing.state);
      if (restored === null) return fail('failed');
      if (!restored.reached) return fail('not-where-put', restored.look.standing);
      seen = restored.look;
    }
    const { resizable } = seen.standing;
    const { outcome } = await putOnce(api, handle, target, resizable);
    // A window that is moved to a monitor with another scaling is resized by its program once it takes the scaling of that monitor, and the borders that were measured were those of the monitor that it came from: a window in its
    // normal state that did not land is asked once more, with the borders measured again. Once, and not after a refusal, a stop or a failure: those have no place that the window is in, and that is the answer.
    if (outcome.ok || outcome.standing?.state !== 'normal') return outcome;
    const second = await putOnce(api, handle, target, resizable);
    // When the second time cannot be asked, what the first time left is what there is to tell.
    return second.asked ? second.outcome : outcome;
  }

  /**
   * Puts a window that is in its normal state in a place by its rectangle, once, and waits for it to land. `asked` is false when Windows was not asked (the window could not be measured, or it refused), and there is no wait to tell
   * of then.
   */
  async function putOnce(
    api: Win32Placer,
    handle: number,
    target: Rect,
    resizable: boolean,
  ): Promise<{ outcome: PlaceOutcome; asked: boolean }> {
    // A window is put by its rectangle, and what is asked is where the frame that is seen goes: the borders that are not seen are measured on the window as it is now, in its normal state, and added around the target.
    const windowRect = windowRectOf(api, handle);
    if (windowRect === null) return { outcome: fail('failed'), asked: false };
    const borders = bordersOf(windowRect, drawnFrameOf(api, handle));
    const x = target.x - borders.left;
    const y = target.y - borders.top;
    const flags = SWP_ASYNCWINDOWPOS | SWP_NOACTIVATE | SWP_NOZORDER;
    const done = resizable
      ? api.setWindowPos(
          handle,
          0,
          x,
          y,
          target.width + borders.left + borders.right,
          target.height + borders.top + borders.bottom,
          flags,
        )
      : api.setWindowPos(handle, 0, x, y, 0, 0, flags | SWP_NOSIZE);
    if (done === 0) return { outcome: fail('refused'), asked: false };
    const settled = await settle(
      api,
      handle,
      ({ standing }) => landed(standing.frame, target, resizable),
      PLACE_WAIT_MS,
    );
    return { outcome: outcomeOf(settled), asked: true };
  }

  /**
   * Waits for a call on a worker thread to answer, for `CALL_WAIT_MS` at most, and not after a stop. A call that has not answered by then is left running: its answer, if it comes, is no concern of this one, and the window may
   * still be put back when its program wakes up.
   */
  async function answered(
    call: Promise<number>,
    signal: AbortSignal,
  ): Promise<number | 'late' | 'stopped'> {
    if (signal.aborted) return 'stopped';
    const unhook = new AbortController();
    const stopped = new Promise<'stopped'>((resolve) => {
      signal.addEventListener(
        'abort',
        () => {
          resolve('stopped');
        },
        { once: true, signal: unhook.signal },
      );
    });
    try {
      return await Promise.race([call, sleep(CALL_WAIT_MS).then((): 'late' => 'late'), stopped]);
    } finally {
      unhook.abort();
    }
  }

  /**
   * Does what `work` does with the calls to Windows that a stop can come between, and that a change of the window cannot, nor a rule that keeps the caller from the window (`mayChange`); a stop, a window that is not the one
   * that was asked about, a rule that came, or a call that fails, is an outcome and never a throw.
   */
  async function operate(
    window: WindowKey,
    signal: AbortSignal,
    work: (api: Win32Placer) => Promise<PlaceOutcome>,
    mayChange?: () => boolean,
  ): Promise<PlaceOutcome> {
    try {
      const api = ofWindow(stoppable(native, signal), window);
      return await work(mayChange === undefined ? api : allowedOnly(api, mayChange));
    } catch (error) {
      if (error instanceof Changed) return fail(error.reason);
      if (error instanceof Barred) return fail('blocked');
      return fail(error instanceof Stopped ? 'stopped' : 'failed');
    }
  }

  return {
    foregroundNow() {
      try {
        const front = native.getForegroundWindow();
        if (front === 0) return null;
        const root = native.getAncestor(front, GA_ROOT);
        const handle = root === 0 ? front : root;
        const pid = attributedPidOf(native, handle);
        return pid === 0 ? null : { id: String(handle), pid };
      } catch {
        return null;
      }
    },

    read(window) {
      try {
        const found = identify(native, window);
        return Promise.resolve(found.ok ? (look(native, found.handle)?.standing ?? null) : null);
      } catch {
        return Promise.resolve(null);
      }
    },

    mark(window) {
      const bare: WindowKey = { id: window.id, pid: window.pid };
      try {
        const found = identify(native, window);
        const value = found.ok ? markOf(found.handle) : null;
        return value === null ? bare : { ...bare, mark: value };
      } catch {
        return bare;
      }
    },

    unmark(window) {
      const handle = Number(window.id);
      const held = marks.get(handle);
      if (held === undefined || held.value !== window.mark) return;
      held.holders -= 1;
      if (held.holders > 0) return;
      marks.delete(handle);
      try {
        // Only our own property is taken off, and a window that is given the handle since has none.
        native.removePropW(handle, MARK_PROPERTY);
      } catch {
        // A mark that cannot be taken off goes with its window.
      }
    },

    isThere(window) {
      try {
        return identify(native, window).ok;
      } catch {
        return false;
      }
    },

    titleOf(window) {
      try {
        const found = identify(native, window);
        if (!found.ok) return null;
        const text = Buffer.alloc((MAX_TITLE_CHARS + 2) * 2);
        // Room for one more than the cap, as the probe reads it: a caption that comes back longer than the cap was cut.
        const length = native.getWindowTextW(found.handle, text, MAX_TITLE_CHARS + 2);
        // An empty answer is also what a caption that cannot be read gives: it is not known, so a rule for a title holds.
        if (length <= 0) return null;
        return {
          title: text.toString('utf16le', 0, Math.min(length, MAX_TITLE_CHARS) * 2),
          titleCut: length > MAX_TITLE_CHARS,
        };
      } catch {
        return null;
      }
    },

    close(window) {
      try {
        const found = identify(native, window);
        // Posted, as the close button does: a program that has unsaved work asks about it, and one that does not answer is not waited for.
        return found.ok && native.postMessageW(found.handle, WM_CLOSE, 0, 0) !== 0;
      } catch {
        return false;
      }
    },

    place(window, target, signal, mayChange) {
      return operate(
        window,
        signal,
        async (api) => {
          const found = identify(api, window);
          if (!found.ok) return found;
          return 'rect' in target
            ? await putInRect(api, found.handle, target.rect)
            : await showAs(api, found.handle, target);
        },
        mayChange,
      );
    },

    restore(window, token, signal) {
      return operate(window, signal, async (api) => {
        const found = identify(api, window);
        if (!found.ok) return found;
        const saved = placementOfToken(token);
        if (saved === null) return fail('failed');
        // A placement carries a show command (normal, minimized or maximized), which Windows may take as it takes a call to show the window: by activating it.
        return await whileActivating(async () => {
          const call = api.setWindowPlacement(found.handle, saved);
          // The call goes on when it is given up, and nobody is left to hear of it if it fails then.
          call.catch(() => undefined);
          const said = await answered(call, signal);
          if (said === 'stopped') return fail('stopped');
          if (said === 'late') return fail('failed');
          if (said === 0) return fail('refused');
          return outcomeOf(
            await settle(
              api,
              found.handle,
              ({ placement }) => agrees(placement, saved),
              PLACE_WAIT_MS,
            ),
          );
        });
      });
    },
  };
}

export interface LazyWindowPlacerOptions extends WindowPlacerOptions {
  /** Default: this machine's. */
  platform?: string;
  /** Default: the real koffi. */
  load?: KoffiLoader;
}

export interface LazyWindowPlacer extends WindowPlacerPort {
  /** Loads the native module now, so that it is there when the first window is asked about. It never rejects: a module that cannot be loaded leaves the placer telling nothing. */
  warm(): Promise<void>;
}

/**
 * The placer of this PC. The native module is loaded at the first call, which is told nothing: the window in front is asked of Windows at once and cannot wait for a module, so the app warms the placer when it starts. A module that is
 * missing, or a platform that is not Windows, never keeps the app from starting: nothing is known then, and nothing is moved.
 */
export function createLazyWindowPlacer(options: LazyWindowPlacerOptions = {}): LazyWindowPlacer {
  const none: WindowPlacerPort = {
    foregroundNow: () => null,
    read: () => Promise.resolve(null),
    mark: (window) => window,
    unmark: () => undefined,
    isThere: () => false,
    titleOf: () => null,
    place: () => Promise.resolve(fail('failed')),
    restore: () => Promise.resolve(fail('failed')),
    close: () => false,
  };
  if ((options.platform ?? process.platform) !== 'win32') {
    return { ...none, warm: () => Promise.resolve() };
  }
  let placer: WindowPlacerPort | null = null;
  let loading: Promise<void> | null = null;
  const load = async (): Promise<void> => {
    try {
      placer = createWindowPlacer(bindWin32Placer(await (options.load ?? loadKoffi)()), options);
    } catch {
      placer = none;
    }
  };
  const warm = (): Promise<void> => (loading ??= load());
  const ready = (): WindowPlacerPort => {
    void warm();
    return placer ?? none;
  };
  return {
    warm,
    foregroundNow: () => ready().foregroundNow(),
    read: (window) => ready().read(window),
    mark: (window) => ready().mark(window),
    unmark: (window) => ready().unmark(window),
    isThere: (window) => ready().isThere(window),
    titleOf: (window) => ready().titleOf(window),
    place: (window, target, signal, mayChange) => ready().place(window, target, signal, mayChange),
    restore: (window, token, signal) => ready().restore(window, token, signal),
    close: (window) => ready().close(window),
  };
}
