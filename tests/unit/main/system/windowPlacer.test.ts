import { getEventListeners } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlaceOutcome, WindowKey, WindowPlacerPort } from '@main/hive/tools/windows/ports';
import { createWindowArranger } from '@main/hive/tools/windows/service';
import type { KoffiLike } from '@main/system/win32';
import {
  bindWin32Placer,
  createLazyWindowPlacer,
  createWindowPlacer,
  type Win32Placer,
  type WindowPlacerOptions,
} from '@main/system/windowPlacer';
import { isOffLimits } from '@shared/guardian/policy';
import type { Rect } from '@shared/hive/tools/windows/types';
import { FakeBarWindow } from '../../support/fakeBarWindow';
import { FULL, listed } from '../hive/tools/windows/support';

const barDisplay = {
  id: 1,
  bounds: { x: 0, y: 0, width: 1280, height: 720 },
  workArea: { x: 0, y: 0, width: 1280, height: 680 },
  scaleFactor: 1,
};

vi.mock('electron', () => ({
  screen: {
    getAllDisplays: () => [barDisplay],
    getCursorScreenPoint: () => ({ x: 10, y: 10 }),
    getPrimaryDisplay: () => barDisplay,
  },
}));

const { AssistantController } = await import('@main/windows/assistantController');

const SW_SHOWNORMAL = 1;
const SW_SHOWMINIMIZED = 2;
const SW_SHOWMAXIMIZED = 3;
const SW_MAXIMIZE = 3;
const SW_MINIMIZE = 6;
const SW_SHOWMINNOACTIVE = 7;
const SW_RESTORE = 9;
const WPF_RESTORETOMAXIMIZED = 2;
const SWP_NOSIZE = 0x1;
const SWP_NOZORDER = 0x4;
const SWP_NOACTIVATE = 0x10;
const SWP_ASYNCWINDOWPOS = 0x4000;

/** What a window is put with: after the request is made, in the thread of the window, and not in front of anything. */
const PUT_FLAGS = SWP_ASYNCWINDOWPOS | SWP_NOACTIVATE | SWP_NOZORDER;

/** WS_VISIBLE, WS_CLIPSIBLINGS, WS_CLIPCHILDREN, WS_CAPTION, WS_SYSMENU, WS_THICKFRAME, WS_MINIMIZEBOX and WS_MAXIMIZEBOX: the style of a window of a program. The style has the top bit set when it is a pop-up, as Windows gives it. */
const RESIZABLE_STYLE = 0x14cf0000;
const POPUP_RESIZABLE_STYLE = 0x94cf0000 | 0;
/** The same, without WS_THICKFRAME: a window that has no frame to drag. */
const FIXED_STYLE = 0x14cb0000;

const HANDLE = 1001;
const PID = 4242;
const KEY: WindowKey = { id: '1001', pid: PID };
/** The calls that ask who a window is: whether the handle names a window, and the process that it is attributed to. */
const WHO_IT_IS = ['isWindow', 'getWindowThreadProcessId', 'findWindowExW'];

interface Edges {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** The monitor is 1920 x 1040 where windows are put (the taskbar is under it). */
const WORK: Edges = { left: 0, top: 0, right: 1920, bottom: 1040 };
/** A window that is maximized is drawn on the work area, and its rectangle goes past it by this much on every side. */
const OVERHANG = 8;
/** Where a window that is minimized is: a title in the taskbar, and far away from every screen. */
const MINIMIZED: Edges = { left: -32000, top: -32000, right: -31840, bottom: -31972 };
const LEFT_HALF: Rect = { x: 0, y: 0, width: 960, height: 1040 };
/** What Windows says for a call that was given what it does not take. */
const E_INVALIDARG = -2147024809;
const DEFAULT_LATENCY_MS = 30;

interface FakeWindow {
  pid: number;
  /** The showCmd of its placement: 1 normal, 2 minimized, 3 maximized. */
  show: number;
  /** The flags of its placement. */
  flags: number;
  /** Its rectangle in its normal state, which is the rcNormalPosition of its placement too. */
  normal: Edges;
  /** What that rectangle holds around the frame that is drawn, in its normal state. */
  borders: Edges;
  style: number;
  /** The extended style (WS_EX_...): absent, none. */
  exStyle?: number;
  /** The handle of the window that owns it (a dialog has its owner): absent, none. */
  owner?: number;
  /** Its caption: absent, one that says nothing of it. */
  title?: string;
  /** The least size that it takes: it is given more than it is asked for, when it is asked for less. */
  minWidth: number;
  minHeight: number;
  /** The place that it takes when it is maximized (ptMaxPosition of its placement), which is of no concern to where it is put back: absent, the one that Windows gives most windows. */
  maxPosition?: { x: number; y: number };
  /** Its properties, by name (SetPropW): they go with the window. */
  props?: Map<string, number>;
}

/** What goes wrong or what a program does of its own, for the checks of it. */
interface Quirks {
  /** How long after a request a window does what it was asked, in milliseconds. */
  latency?: number;
  /** The window does not take what it is asked to show (maximize, minimize, restore). */
  ignoresShow?: boolean;
  /** SetWindowPos says 0, as it does for a window of a program that runs with more rights. */
  refusesPos?: boolean;
  /** SetPropW says 0, as it does for a window of a program that runs with more rights. */
  refusesProp?: boolean;
  /** SetWindowPos says 0 for every request after this many. */
  refusesAfter?: number;
  refusesPlacement?: boolean;
  noFrameBounds?: boolean;
  noWindowRect?: boolean;
  noPlacement?: boolean;
  noRoot?: boolean;
  /** The frame that is seen ends this far from where the window was put, on each side (a program that places itself). */
  drift?: Partial<Edges>;
  /** The same for each request in turn (the first of the list is for the first request): the last of the list is kept for the requests after it. */
  driftsByRequest?: Array<Partial<Edges>>;
  /** The first requests to SetWindowPos that are said to be made and have no effect: this many of them. */
  ignoresRequests?: number;
  /** When the first request to SetWindowPos is taken, the window takes the scaling of the monitor that it was moved to, and the borders that its rectangle holds become these. */
  scaledBorders?: Edges;
  /** A program that maximizes itself when it is moved: the window is maximized once a request is taken. */
  maximizesItself?: boolean;
  /** A restore turns a window that is minimized into one that is maximized, and one that is maximized into one that is minimized: it is never given its normal state. */
  restoreFlips?: boolean;
  /** How long after SetWindowPlacement the window answers, and takes the placement, in milliseconds; absent: at once. */
  placementLatency?: number;
  /** The call that sets a placement never answers: a test answers it later, or never (`hungCall`). */
  placementHangs?: boolean;
  /** The call that sets a placement ends with an error (and the window takes nothing). */
  placementRejects?: boolean;
  /** What the window does to its own place once it has taken a placement. */
  rewritesPlacement?: (window: FakeWindow) => void;
}

interface Position {
  handle: number;
  after: number;
  x: number;
  y: number;
  width: number;
  height: number;
  flags: number;
  /** The state that the window was in when it was asked to move. */
  state: 'normal' | 'minimized' | 'maximized';
}

const standardWindow = (): FakeWindow => ({
  pid: PID,
  show: SW_SHOWNORMAL,
  flags: 0,
  normal: { left: 100, top: 100, right: 900, bottom: 700 },
  borders: { left: 7, top: 0, right: 7, bottom: 7 },
  style: RESIZABLE_STYLE,
  minWidth: 0,
  minHeight: 0,
});

function writeEdges(buffer: Buffer, at: number, edges: Edges): void {
  buffer.writeInt32LE(edges.left, at);
  buffer.writeInt32LE(edges.top, at + 4);
  buffer.writeInt32LE(edges.right, at + 8);
  buffer.writeInt32LE(edges.bottom, at + 12);
}

function readEdges(buffer: Buffer, at: number): Edges {
  return {
    left: buffer.readInt32LE(at),
    top: buffer.readInt32LE(at + 4),
    right: buffer.readInt32LE(at + 8),
    bottom: buffer.readInt32LE(at + 12),
  };
}

/** A WINDOWPLACEMENT as the C structure lays it out (44 bytes), which is what a token holds. */
function placementBytes(
  show: number,
  normal: Edges,
  fields: { length?: number; flags?: number; maxPosition?: { x: number; y: number } } = {},
): Buffer {
  const bytes = Buffer.alloc(44);
  bytes.writeUInt32LE(fields.length ?? 44, 0);
  bytes.writeUInt32LE(fields.flags ?? 0, 4);
  bytes.writeUInt32LE(show, 8);
  bytes.writeInt32LE(-1, 12);
  bytes.writeInt32LE(-1, 16);
  bytes.writeInt32LE(fields.maxPosition?.x ?? -8, 20);
  bytes.writeInt32LE(fields.maxPosition?.y ?? -8, 24);
  writeEdges(bytes, 28, normal);
  return bytes;
}

/**
 * user32 and dwmapi as the placer asks them, with windows that a test makes. The structures are filled in and read like the C ones, at the offsets that Windows has. A window does what it is asked later, in its own
 * thread: time is the one that the placer spends waiting (`sleep`), and nothing happens in between.
 */
class FakeDesktop implements Win32Placer {
  readonly windows = new Map<number, FakeWindow>();
  /** The top-level window of a window that is a child. */
  readonly parents = new Map<number, number>();
  /** The window of class Windows.UI.Core.CoreWindow that a frame of the Store holds, by the handle of the frame. */
  readonly cores = new Map<number, number>();
  front = 0;
  quirks: Quirks = {};
  /** The calls that were made to Windows, by the name of the function, in order. */
  readonly calls: string[] = [];
  readonly findings: Array<{
    parent: number;
    after: number;
    className: Buffer;
    title: Buffer | null;
  }> = [];
  readonly positions: Position[] = [];
  readonly shows: number[] = [];
  readonly placementsSet: Buffer[] = [];
  readonly placementsGot: Buffer[] = [];
  readonly sleeps: number[] = [];
  /** The time of the desktop in milliseconds, which moves only when the placer waits. */
  clock = 0;
  /** The call that sets a placement while it has not answered (`placementHangs`): the test answers it. */
  hungCall: { answer: (result: number) => void; fail: (error: Error) => void } | null = null;
  /** The functions that throw when they are called. */
  readonly throwing = new Set<keyof Win32Placer>();
  /** Told the number of calls so far, at each call to Windows (the moment of a stop), and the number of waits, at each wait. */
  onCall: ((count: number) => void) | null = null;
  onWait: ((count: number) => void) | null = null;
  private readonly pending: Array<{ at: number; apply: () => void }> = [];
  private requests = 0;

  /** Every call to Windows goes through here: it is counted, it may be the moment of a stop, and it may fail. */
  private enter(name: keyof Win32Placer): void {
    this.calls.push(name);
    this.onCall?.(this.calls.length);
    if (this.throwing.has(name)) throw new Error(`${name} is not there`);
  }

  private later(afterMs: number, apply: () => void): void {
    if (afterMs <= 0) apply();
    else this.pending.push({ at: this.clock + afterMs, apply });
  }

  private latency(): number {
    return this.quirks.latency ?? DEFAULT_LATENCY_MS;
  }

  readonly sleep = (ms: number): Promise<void> => {
    this.sleeps.push(ms);
    this.clock += ms;
    const due = this.pending.filter((item) => item.at <= this.clock).sort((a, b) => a.at - b.at);
    for (const item of due) {
      this.pending.splice(this.pending.indexOf(item), 1);
      item.apply();
    }
    this.onWait?.(this.sleeps.length);
    return Promise.resolve();
  };

  /** The rectangle of a window as Windows keeps it. */
  private rectOf(window: FakeWindow): Edges {
    if (window.show === SW_SHOWMAXIMIZED) {
      return {
        left: WORK.left - OVERHANG,
        top: WORK.top - OVERHANG,
        right: WORK.right + OVERHANG,
        bottom: WORK.bottom + OVERHANG,
      };
    }
    return window.show === SW_SHOWMINIMIZED ? MINIMIZED : window.normal;
  }

  /** What DWM says is drawn: the rectangle without the borders that are not seen. */
  private frameOf(window: FakeWindow): Edges {
    if (window.show === SW_SHOWMAXIMIZED) return WORK;
    const rect = this.rectOf(window);
    const { borders } = window;
    return {
      left: rect.left + borders.left,
      top: rect.top + borders.top,
      right: rect.right - borders.right,
      bottom: rect.bottom - borders.bottom,
    };
  }

  /** The placement of a window, as GetWindowPlacement fills it in. */
  placementOf(handle: number): Buffer {
    const window = this.windows.get(handle);
    if (window === undefined) throw new Error(`There is no window ${String(handle)}`);
    return placementBytes(window.show, window.normal, {
      flags: window.flags,
      ...(window.maxPosition === undefined ? {} : { maxPosition: window.maxPosition }),
    });
  }

  getForegroundWindow = (): number => {
    this.enter('getForegroundWindow');
    return this.front;
  };

  getAncestor = (handle: number, flags: number): number => {
    this.enter('getAncestor');
    if (this.quirks.noRoot === true) return 0;
    let found = this.parents.get(handle) ?? handle;
    // GA_ROOT is 2, and GA_ROOTOWNER (3) goes on to the owners: Windows answers 0 for what it was not asked for.
    if (flags === 2) return found;
    if (flags !== 3) return 0;
    for (;;) {
      const owner = this.windows.get(found)?.owner ?? 0;
      if (owner === 0) return found;
      found = owner;
    }
  };

  /** The window after a window in the order of the screen (the order in which they were made, round again), which is not minimized. */
  private nextAfter(handle: number): number {
    const order = [...this.windows.keys()];
    const at = order.indexOf(handle);
    const after = [...order.slice(at + 1), ...order.slice(0, at)];
    return after.find((other) => this.windows.get(other)?.show !== SW_SHOWMINIMIZED) ?? 0;
  }

  isWindow = (handle: number): number => {
    this.enter('isWindow');
    return this.windows.has(handle) ? 1 : 0;
  };

  getWindowThreadProcessId = (handle: number, pid: Buffer): number => {
    this.enter('getWindowThreadProcessId');
    const window = this.windows.get(handle);
    if (window === undefined) return 0;
    pid.writeUInt32LE(window.pid, 0);
    return 77;
  };

  findWindowExW = (
    parent: number,
    after: number,
    className: Buffer,
    title: Buffer | null,
  ): number => {
    this.enter('findWindowExW');
    this.findings.push({ parent, after, className: Buffer.from(className), title });
    // Windows finds a child window of the class that is named (a UTF-16 text ended by a zero, as the call is made here), by no title, from the first one on.
    const wanted = Buffer.from('Windows.UI.Core.CoreWindow\0', 'utf16le');
    return after === 0 && title === null && className.equals(wanted)
      ? (this.cores.get(parent) ?? 0)
      : 0;
  };

  getWindowRect = (handle: number, rect: Buffer): number => {
    this.enter('getWindowRect');
    const window = this.windows.get(handle);
    if (window === undefined || this.quirks.noWindowRect === true) return 0;
    writeEdges(rect, 0, this.rectOf(window));
    return 1;
  };

  getWindowPlacement = (handle: number, placement: Buffer): number => {
    this.enter('getWindowPlacement');
    // Windows wants the size of the structure in its first field, and fails without it.
    if (
      !this.windows.has(handle) ||
      this.quirks.noPlacement === true ||
      placement.length !== 44 ||
      placement.readUInt32LE(0) !== 44
    ) {
      return 0;
    }
    this.placementOf(handle).copy(placement);
    this.placementsGot.push(Buffer.from(placement));
    return 1;
  };

  setWindowPlacement = (handle: number, placement: Buffer): Promise<number> => {
    this.enter('setWindowPlacement');
    const window = this.windows.get(handle);
    if (window === undefined || placement.length !== 44 || placement.readUInt32LE(0) !== 44) {
      return Promise.resolve(0);
    }
    const saved = Buffer.from(placement);
    this.placementsSet.push(saved);
    if (this.quirks.refusesPlacement === true) return Promise.resolve(0);
    const take = (): void => {
      window.flags = saved.readUInt32LE(4);
      window.show = saved.readUInt32LE(8);
      window.normal = readEdges(saved, 28);
      this.quirks.rewritesPlacement?.(window);
    };
    return new Promise<number>((resolve, reject) => {
      if (this.quirks.placementHangs === true) {
        this.hungCall = {
          answer: (result) => {
            take();
            resolve(result);
          },
          fail: reject,
        };
        return;
      }
      this.later(this.quirks.placementLatency ?? 0, () => {
        if (this.quirks.placementRejects === true) {
          reject(new Error('Windows could not make the call'));
        } else {
          take();
          resolve(1);
        }
      });
    });
  };

  setWindowPos = (
    handle: number,
    after: number,
    x: number,
    y: number,
    width: number,
    height: number,
    flags: number,
  ): number => {
    this.enter('setWindowPos');
    const window = this.windows.get(handle);
    if (window === undefined) return 0;
    const state =
      window.show === SW_SHOWMAXIMIZED
        ? 'maximized'
        : window.show === SW_SHOWMINIMIZED
          ? 'minimized'
          : 'normal';
    this.requests += 1;
    const request = this.requests;
    this.positions.push({ handle, after, x, y, width, height, flags, state });
    if (this.quirks.refusesPos === true || request > (this.quirks.refusesAfter ?? Infinity)) {
      return 0;
    }
    this.later((flags & SWP_ASYNCWINDOWPOS) === 0 ? 0 : this.latency(), () => {
      if (request <= (this.quirks.ignoresRequests ?? 0)) return;
      const drifts = this.quirks.driftsByRequest;
      const drift =
        drifts === undefined
          ? (this.quirks.drift ?? {})
          : (drifts[Math.min(request, drifts.length) - 1] ?? {});
      const kept = (flags & SWP_NOSIZE) !== 0;
      const wide = kept
        ? window.normal.right - window.normal.left
        : Math.max(width, window.minWidth);
      const high = kept
        ? window.normal.bottom - window.normal.top
        : Math.max(height, window.minHeight);
      window.normal = {
        left: x + (drift.left ?? 0),
        top: y + (drift.top ?? 0),
        right: x + wide + (drift.right ?? 0),
        bottom: y + high + (drift.bottom ?? 0),
      };
      if (request === 1 && this.quirks.scaledBorders !== undefined) {
        window.borders = this.quirks.scaledBorders;
      }
      if (this.quirks.maximizesItself === true) window.show = SW_SHOWMAXIMIZED;
    });
    return 1;
  };

  showWindowAsync = (handle: number, command: number): number => {
    this.enter('showWindowAsync');
    const window = this.windows.get(handle);
    if (window === undefined) return 0;
    this.shows.push(command);
    if (this.quirks.ignoresShow === true) return 1;
    this.later(this.latency(), () => {
      if (command === SW_MAXIMIZE) {
        window.show = SW_SHOWMAXIMIZED;
        window.flags = 0;
      } else if (command === SW_MINIMIZE || command === SW_SHOWMINNOACTIVE) {
        window.flags = window.show === SW_SHOWMAXIMIZED ? WPF_RESTORETOMAXIMIZED : 0;
        window.show = SW_SHOWMINIMIZED;
        // SW_MINIMIZE activates the next window in the order of the screen; SW_SHOWMINNOACTIVE leaves the keys where they are.
        if (command === SW_MINIMIZE) this.front = this.nextAfter(handle);
      } else if (command === SW_RESTORE) {
        if (this.quirks.restoreFlips === true) {
          // A program that answers a restore with the other state that is not the normal one.
          window.show = window.show === SW_SHOWMINIMIZED ? SW_SHOWMAXIMIZED : SW_SHOWMINIMIZED;
          return;
        }
        // A window that was maximized when it was minimized comes back maximized.
        const toMaximized =
          window.show === SW_SHOWMINIMIZED && (window.flags & WPF_RESTORETOMAXIMIZED) !== 0;
        window.show = toMaximized ? SW_SHOWMAXIMIZED : SW_SHOWNORMAL;
        window.flags = 0;
      }
    });
    return 1;
  };

  getWindowLongPtrW = (handle: number, index: number): number => {
    this.enter('getWindowLongPtrW');
    // GWL_STYLE is -16 and GWL_EXSTYLE is -20.
    if (index === -16) return this.windows.get(handle)?.style ?? 0;
    return index === -20 ? (this.windows.get(handle)?.exStyle ?? 0) : 0;
  };

  getWindow = (handle: number, command: number): number => {
    this.enter('getWindow');
    // GW_OWNER is 4.
    return command === 4 ? (this.windows.get(handle)?.owner ?? 0) : 0;
  };

  getPropW = (handle: number, name: Buffer): number => {
    this.enter('getPropW');
    return this.windows.get(handle)?.props?.get(name.toString('utf16le')) ?? 0;
  };

  setPropW = (handle: number, name: Buffer, data: number): number => {
    this.enter('setPropW');
    const window = this.windows.get(handle);
    if (window === undefined || this.quirks.refusesProp === true) return 0;
    window.props ??= new Map();
    window.props.set(name.toString('utf16le'), data);
    return 1;
  };

  getWindowTextW = (handle: number, text: Buffer, max: number): number => {
    this.enter('getWindowTextW');
    const window = this.windows.get(handle);
    if (window === undefined) return 0;
    const written = (window.title ?? 'A window').slice(0, max - 1);
    text.write(written, 0, 'utf16le');
    return written.length;
  };

  /** The messages that were posted to windows. */
  readonly posted: { handle: number; message: number }[] = [];

  postMessageW = (handle: number, message: number): number => {
    this.enter('postMessageW');
    if (!this.windows.has(handle)) return 0;
    this.posted.push({ handle, message });
    return 1;
  };

  removePropW = (handle: number, name: Buffer): number => {
    this.enter('removePropW');
    const props = this.windows.get(handle)?.props;
    const held = props?.get(name.toString('utf16le')) ?? 0;
    props?.delete(name.toString('utf16le'));
    return held;
  };

  dwmGetWindowAttribute = (
    handle: number,
    attribute: number,
    value: Buffer,
    size: number,
  ): number => {
    this.enter('dwmGetWindowAttribute');
    const window = this.windows.get(handle);
    // DWMWA_EXTENDED_FRAME_BOUNDS is 9, and its value is a RECT.
    if (
      window === undefined ||
      attribute !== 9 ||
      size !== 16 ||
      value.length !== 16 ||
      this.quirks.noFrameBounds === true
    ) {
      return E_INVALIDARG;
    }
    writeEdges(value, 0, this.frameOf(window));
    return 0;
  };
}

interface Setup {
  window?: Partial<FakeWindow>;
  quirks?: Quirks;
}

function scene(
  setup: Setup = {},
  options: WindowPlacerOptions = {},
): { desktop: FakeDesktop; placer: WindowPlacerPort } {
  const desktop = new FakeDesktop();
  desktop.windows.set(HANDLE, { ...standardWindow(), ...setup.window });
  desktop.quirks = { ...setup.quirks };
  return { desktop, placer: createWindowPlacer(desktop, { sleep: desktop.sleep, ...options }) };
}

const signal = new AbortController().signal;
const FAILED: PlaceOutcome = { ok: false, reason: 'failed' };
const STOPPED: PlaceOutcome = { ok: false, reason: 'stopped' };

/** What the placer says of a window that is in its normal state at the left half of the monitor. */
const LEFT_HALF_WINDOW_RECT = { left: -7, top: 0, right: 967, bottom: 1047 };

describe('closing a window', () => {
  it('posts WM_CLOSE to the window of the key, as its close button does', () => {
    const { desktop, placer } = scene();
    const key = { id: String(HANDLE), pid: PID };
    expect(placer.close(key)).toBe(true);
    expect(desktop.posted).toEqual([{ handle: HANDLE, message: 0x0010 }]);
  });

  it('posts nothing to a window that is gone, or that is of another process now', () => {
    const { desktop, placer } = scene();
    expect(placer.close({ id: String(HANDLE), pid: PID + 1 })).toBe(false);
    expect(placer.close({ id: '999999', pid: PID })).toBe(false);
    expect(desktop.posted).toEqual([]);
  });
});

describe('the window in front', () => {
  it('is the top-level window of the one that has the keys, with its process', () => {
    const desktop = new FakeDesktop();
    desktop.windows.set(1001, standardWindow());
    desktop.windows.set(2002, { ...standardWindow(), pid: 9999 });
    desktop.parents.set(2002, 1001);
    desktop.front = 2002;
    expect(createWindowPlacer(desktop).foregroundNow()).toEqual({ id: '1001', pid: PID });
  });

  it('is the window itself when Windows names no top-level window of it', () => {
    const desktop = new FakeDesktop();
    desktop.windows.set(1001, standardWindow());
    desktop.front = 1001;
    desktop.quirks = { noRoot: true };
    expect(createWindowPlacer(desktop).foregroundNow()).toEqual({ id: '1001', pid: PID });
  });

  it('is nobody when no window has the keys, and nothing else is asked then', () => {
    const desktop = new FakeDesktop();
    expect(createWindowPlacer(desktop).foregroundNow()).toBeNull();
    expect(desktop.calls).toEqual(['getForegroundWindow']);
  });

  it('is nobody when the window has no process', () => {
    const desktop = new FakeDesktop();
    desktop.windows.set(1001, { ...standardWindow(), pid: 0 });
    desktop.front = 1001;
    expect(createWindowPlacer(desktop).foregroundNow()).toBeNull();
  });

  it('is named by its handle as Windows has it, which is negative for a handle with the top bit set, and the name finds the window again', async () => {
    const desktop = new FakeDesktop();
    desktop.windows.set(-2147483000, standardWindow());
    desktop.front = -2147483000;
    const placer = createWindowPlacer(desktop);
    const key = placer.foregroundNow();
    expect(key).toEqual({ id: '-2147483000', pid: PID });
    expect(key === null ? null : (await placer.read(key))?.state).toBe('normal');
  });
});

describe('how a window stands', () => {
  it('is told with the frame that is seen and not the rectangle of the window, whether it can be sized, and a token', async () => {
    const { desktop, placer } = scene();
    expect(await placer.read(KEY)).toEqual({
      state: 'normal',
      // The rectangle of the window is 100, 100 to 900, 700: the frame is what is drawn inside it.
      frame: { x: 107, y: 100, width: 786, height: 593 },
      resizable: true,
      recoverable: true,
      token: desktop.placementOf(HANDLE).toString('base64'),
    });
  });

  it('is told by a token that is the 44 bytes of the placement as Windows filled them in, asked with the size of the structure in front', async () => {
    const { desktop, placer } = scene({
      window: { show: SW_SHOWMINIMIZED, flags: WPF_RESTORETOMAXIMIZED },
    });
    const standing = await placer.read(KEY);
    const bytes = Buffer.from(standing?.token ?? '', 'base64');
    expect(bytes).toHaveLength(44);
    expect(bytes).toEqual(desktop.placementsGot[0]);
    expect(bytes.readUInt32LE(0)).toBe(44);
    expect(bytes.readUInt32LE(4)).toBe(WPF_RESTORETOMAXIMIZED);
    expect(bytes.readUInt32LE(8)).toBe(SW_SHOWMINIMIZED);
    expect(readEdges(bytes, 28)).toEqual({ left: 100, top: 100, right: 900, bottom: 700 });
  });

  it.each([
    ['normal', SW_SHOWNORMAL],
    ['minimized', SW_SHOWMINIMIZED],
    ['maximized', SW_SHOWMAXIMIZED],
  ] as const)('is %s for a placement that shows the window so', async (state, show) => {
    const { placer } = scene({ window: { show } });
    expect((await placer.read(KEY))?.state).toBe(state);
  });

  it('is normal for a window that Windows says is hidden, or shown in a way that is none of the three', async () => {
    for (const show of [0, 4, 5, 8]) {
      const { placer } = scene({ window: { show } });
      expect((await placer.read(KEY))?.state, `showCmd ${String(show)}`).toBe('normal');
    }
  });

  it('is told with the frame of a window that fills the screen, which DWM gives and the rectangle of the window does not', async () => {
    const { placer } = scene({ window: { show: SW_SHOWMAXIMIZED } });
    expect((await placer.read(KEY))?.frame).toEqual({ x: 0, y: 0, width: 1920, height: 1040 });
  });

  it('is told by the rectangle of the window when DWM says nothing of the frame', async () => {
    const { placer } = scene({ quirks: { noFrameBounds: true } });
    expect((await placer.read(KEY))?.frame).toEqual({ x: 100, y: 100, width: 800, height: 600 });
  });

  it('is not told when neither DWM nor the rectangle of the window can be had, or when the placement cannot', async () => {
    expect(
      await scene({ quirks: { noFrameBounds: true, noWindowRect: true } }).placer.read(KEY),
    ).toBeNull();
    expect(await scene({ quirks: { noPlacement: true } }).placer.read(KEY)).toBeNull();
  });

  it('can be sized when the style has a frame to drag, whatever else it has, and cannot when it has not', async () => {
    const sizable = scene({ window: { style: POPUP_RESIZABLE_STYLE } });
    expect((await sizable.placer.read(KEY))?.resizable).toBe(true);
    const fixed = scene({ window: { style: FIXED_STYLE } });
    expect((await fixed.placer.read(KEY))?.resizable).toBe(false);
  });

  it('can be brought back from the taskbar when nothing owns it and it is no tool window, or when it asks for a button of its own, and cannot be when a dialog is owned or a tool window has no button', async () => {
    const WS_EX_TOOLWINDOW = 0x80;
    const WS_EX_APPWINDOW = 0x40000;
    const recoverable = async (window: { owner?: number; exStyle?: number }) =>
      (await scene({ window }).placer.read(KEY))?.recoverable;
    expect(await recoverable({})).toBe(true);
    // A dialog is owned by the window that it blocks: it has no button, and its owner cannot be reached while it is there.
    expect(await recoverable({ owner: 777 })).toBe(false);
    expect(await recoverable({ exStyle: WS_EX_TOOLWINDOW })).toBe(false);
    expect(await recoverable({ exStyle: WS_EX_TOOLWINDOW, owner: 777 })).toBe(false);
    // A window that asks for a button has one, owned or not (it is the rule that the taskbar keeps).
    expect(await recoverable({ exStyle: WS_EX_APPWINDOW })).toBe(true);
    expect(await recoverable({ exStyle: WS_EX_APPWINDOW | WS_EX_TOOLWINDOW, owner: 777 })).toBe(
      true,
    );
  });

  it('is not told of a window that is gone, one of another process, or a name that is no handle, and nothing more is asked of Windows then', async () => {
    const gone = scene();
    expect(await gone.placer.read({ id: '9999', pid: PID })).toBeNull();
    expect(gone.desktop.calls).toEqual(['isWindow']);
    const other = scene();
    expect(await other.placer.read({ id: '1001', pid: PID + 1 })).toBeNull();
    expect(other.desktop.calls).toEqual(['isWindow', 'getWindowThreadProcessId', 'findWindowExW']);
    for (const id of ['', '0', 'abc', '1e3', '0x3e9', ' 1001', '1001 ', '+1001', '1001.0']) {
      const nothing = scene();
      expect(await nothing.placer.read({ id, pid: PID }), `"${id}"`).toBeNull();
      expect(nothing.desktop.calls, `"${id}"`).toEqual([]);
    }
  });
});

/** c-win F2 (031159): Windows gives the handle of a closed window to a new one, of the same process too: a property that is put on a window goes with it, and tells the two apart. */
describe('the mark that tells a window from a new one that is given its handle', () => {
  const PROPERTY = 'BeekeeperWindowMark\0';
  const TOKEN = placementBytes(SW_SHOWMAXIMIZED, WORK).toString('base64');
  const NOT_THE_SAME = { ok: false, reason: 'not-the-same' };

  it('is a property of the window, by a name in UTF-16 that ends with a zero, which the key holds', () => {
    const { desktop, placer } = scene();
    const key = placer.mark(KEY);
    expect(key).toMatchObject(KEY);
    expect(key.mark).toBeGreaterThan(0);
    expect(desktop.windows.get(HANDLE)?.props).toEqual(new Map([[PROPERTY, key.mark]]));
    expect(placer.isThere(key)).toBe(true);
  });

  it('tells a new window of the same process that was given the handle: nothing is read of it, asked of it or put back on it', async () => {
    const { desktop, placer } = scene();
    const key = placer.mark(KEY);
    desktop.windows.set(HANDLE, standardWindow());
    expect(placer.isThere(key)).toBe(false);
    expect(await placer.read(key)).toBeNull();
    expect(await placer.place(key, { state: 'minimize' }, signal)).toEqual(NOT_THE_SAME);
    expect(await placer.place(key, { rect: LEFT_HALF }, signal)).toEqual(NOT_THE_SAME);
    expect(await placer.restore(key, TOKEN, signal)).toEqual(NOT_THE_SAME);
    expect([desktop.shows, desktop.positions, desktop.placementsSet]).toEqual([[], [], []]);
  });

  it('is asked again while a window is waited for, so that a new window that is given the handle meanwhile is not taken for it', async () => {
    const { desktop, placer } = scene();
    const key = placer.mark(KEY);
    desktop.onWait = (count) => {
      if (count === 1) desktop.windows.set(HANDLE, { ...standardWindow(), show: SW_SHOWMAXIMIZED });
    };
    expect(await placer.place(key, { state: 'maximize' }, signal)).toEqual(NOT_THE_SAME);
  });

  it('is one mark for all that hold it, and is taken off when the last of them lets go', () => {
    const { desktop, placer } = scene();
    const first = placer.mark(KEY);
    const second = placer.mark(first);
    expect(second).toEqual(first);
    placer.unmark(first);
    expect(placer.isThere(second)).toBe(true);
    placer.unmark(second);
    expect(desktop.windows.get(HANDLE)?.props).toEqual(new Map());
    expect(placer.isThere(KEY)).toBe(true);
    // Who lets go once more lets go of nothing.
    placer.unmark(second);
    expect(desktop.calls.filter((call) => call === 'removePropW')).toHaveLength(1);
  });

  it('is not taken off a new window that was marked since, by who held the mark of the one before', () => {
    const { desktop, placer } = scene();
    const old = placer.mark(KEY);
    desktop.windows.set(HANDLE, standardWindow());
    const fresh = placer.mark(KEY);
    expect(fresh.mark).not.toBe(old.mark);
    placer.unmark(old);
    expect(placer.isThere(fresh)).toBe(true);
  });

  it('is done without when the window refuses it (a program that runs with more rights): the key is told by its handle and process, and nothing is taken off', async () => {
    const { desktop, placer } = scene({ quirks: { refusesProp: true } });
    const key = placer.mark(KEY);
    expect(key).toEqual(KEY);
    expect(await placer.read(key)).not.toBeNull();
    expect(await placer.place(key, { rect: LEFT_HALF }, signal)).toMatchObject({ ok: true });
    placer.unmark(key);
    expect(desktop.calls).not.toContain('getPropW');
    expect(desktop.calls).not.toContain('removePropW');
  });

  it('is not put on a window that is gone or is another one, and nothing is thrown when Windows fails', () => {
    const { desktop, placer } = scene();
    for (const key of [
      { id: '1001', pid: PID + 1 },
      { id: '9999', pid: PID },
    ]) {
      expect(placer.mark(key)).toEqual(key);
    }
    expect(desktop.calls).not.toContain('setPropW');
    const marked = placer.mark(KEY);
    desktop.throwing.add('removePropW');
    expect(() => placer.unmark(marked)).not.toThrow();
    desktop.throwing.add('setPropW');
    desktop.throwing.add('getPropW');
    expect(placer.mark(KEY)).toEqual(KEY);
    expect(placer.isThere(marked)).toBe(false);
  });
});

describe('a window of a program of the Store', () => {
  /** The window of the program, inside the frame that Windows shows it in. */
  const CORE = 1002;
  /** The window probe names such a window by the process of the program, and not by the process of the frame. */
  const PROGRAM_KEY: WindowKey = { id: '1001', pid: 60 };
  const FRAME_KEY: WindowKey = { id: '1001', pid: 50 };

  /** A frame of the process 50, and the window of the program in it, which is of the process 60 unless `core` says another. */
  function store(core: Partial<FakeWindow> = { pid: 60 }): ReturnType<typeof scene> {
    const made = scene({ window: { pid: 50 } });
    made.desktop.windows.set(CORE, { ...standardWindow(), ...core });
    made.desktop.cores.set(HANDLE, CORE);
    return made;
  }

  const token = placementBytes(SW_SHOWMAXIMIZED, { left: 300, top: 150, right: 1100, bottom: 750 });

  it('is the window in front under the process of the program, whether the keys are in the frame or in the window inside it', () => {
    const { desktop, placer } = store();
    desktop.front = HANDLE;
    expect(placer.foregroundNow()).toEqual(PROGRAM_KEY);
    desktop.front = CORE;
    desktop.parents.set(CORE, HANDLE);
    expect(placer.foregroundNow()).toEqual(PROGRAM_KEY);
  });

  it('is read, put in a place and in a state, and put back, under the process of the program', async () => {
    const { desktop, placer } = store();
    expect(await placer.read(PROGRAM_KEY)).toMatchObject({ state: 'normal' });
    expect(await placer.place(PROGRAM_KEY, { rect: LEFT_HALF }, signal)).toMatchObject({
      ok: true,
      standing: { frame: LEFT_HALF },
    });
    expect(await placer.place(PROGRAM_KEY, { state: 'maximize' }, signal)).toMatchObject({
      ok: true,
      standing: { state: 'maximized' },
    });
    expect(await placer.restore(PROGRAM_KEY, token.toString('base64'), signal)).toMatchObject({
      ok: true,
      standing: { state: 'maximized' },
    });
    expect(desktop.positions).toHaveLength(1);
  });

  it('is not the same under the process of the frame, which the window probe does not name it by, and nothing is done to it', async () => {
    const { desktop, placer } = store();
    expect(await placer.read(FRAME_KEY)).toBeNull();
    const refused = { ok: false, reason: 'not-the-same' };
    expect(await placer.place(FRAME_KEY, { rect: LEFT_HALF }, signal)).toEqual(refused);
    expect(await placer.place(FRAME_KEY, { state: 'maximize' }, signal)).toEqual(refused);
    expect(await placer.restore(FRAME_KEY, token.toString('base64'), signal)).toEqual(refused);
    expect(desktop.positions).toEqual([]);
    expect(desktop.shows).toEqual([]);
    expect(desktop.placementsSet).toEqual([]);
  });

  it.each([
    ['no process', 0],
    ['the process of the frame', 50],
  ] as const)(
    'is told by the process of the frame when the window inside it has %s',
    async (_what, inside) => {
      const { desktop, placer } = store({ pid: inside });
      desktop.front = HANDLE;
      expect(placer.foregroundNow()).toEqual(FRAME_KEY);
      expect(await placer.read(FRAME_KEY)).not.toBeNull();
      expect(await placer.read(PROGRAM_KEY)).toBeNull();
      expect(await placer.place(FRAME_KEY, { state: 'maximize' }, signal)).toMatchObject({
        ok: true,
      });
    },
  );

  it('is a window like any other when it has no window of a program inside it, and the question is asked for it all the same', async () => {
    const { desktop, placer } = scene();
    expect(await placer.read(KEY)).not.toBeNull();
    expect(await placer.read({ id: '1001', pid: PID + 1 })).toBeNull();
    expect(desktop.findings).toHaveLength(2);
  });

  it('is looked for inside the frame by the name of its class in UTF-16 ended by a zero, by no title, from the first child on', async () => {
    const { desktop, placer } = store();
    await placer.read(PROGRAM_KEY);
    expect(desktop.findings).toHaveLength(1);
    const [finding] = desktop.findings;
    expect(finding?.parent).toBe(HANDLE);
    expect(finding?.after).toBe(0);
    expect(finding?.title).toBeNull();
    const name = finding?.className ?? Buffer.alloc(0);
    // 26 characters and the zero are 27 of 2 bytes each: "W", "i", "n" come first, and the last two bytes are zero.
    expect(name).toHaveLength(54);
    expect(name.subarray(0, 6).toString('hex')).toBe('570069006e00');
    expect(name.subarray(-2).toString('hex')).toBe('0000');
    expect(name.toString('utf16le')).toBe('Windows.UI.Core.CoreWindow\0');
  });

  it('is not looked into when Windows names no process for the frame', () => {
    const desktop = new FakeDesktop();
    desktop.windows.set(HANDLE, { ...standardWindow(), pid: 0 });
    desktop.windows.set(CORE, { ...standardWindow(), pid: 60 });
    desktop.cores.set(HANDLE, CORE);
    desktop.front = HANDLE;
    expect(createWindowPlacer(desktop).foregroundNow()).toBeNull();
    expect(desktop.findings).toEqual([]);
  });
});

describe('putting a window in a place', () => {
  it('lands the frame that is seen on the target, by asking for the rectangle of the window that holds the borders that are not seen around it', async () => {
    const { desktop, placer } = scene();
    const outcome = await placer.place(KEY, { rect: LEFT_HALF }, signal);
    // Borders of 7, 0, 7 and 7 (left, top, right, bottom) are added to the target: 974 wide, and 1047 high, from 7 to the left of the edge of the screen.
    // The request is made in the thread of the window, in no hurry, with no change of the order of the windows and no keys given to it.
    expect(desktop.positions).toEqual([
      {
        handle: HANDLE,
        after: 0,
        x: -7,
        y: 0,
        width: 974,
        height: 1047,
        flags: PUT_FLAGS,
        state: 'normal',
      },
    ]);
    expect(PUT_FLAGS).toBe(0x4014);
    expect(desktop.windows.get(HANDLE)?.normal).toEqual(LEFT_HALF_WINDOW_RECT);
    expect(outcome).toEqual({
      ok: true,
      standing: {
        state: 'normal',
        frame: LEFT_HALF,
        resizable: true,
        recoverable: true,
        token: desktop.placementOf(HANDLE).toString('base64'),
      },
    });
  });

  it('checks who the window is before it looks at it, and puts it once', async () => {
    const { desktop, placer } = scene();
    await placer.place(KEY, { rect: LEFT_HALF }, signal);
    expect(desktop.calls.slice(0, 3)).toEqual(WHO_IT_IS);
    expect(desktop.calls.filter((call) => call === 'setWindowPos')).toHaveLength(1);
    expect(desktop.calls).not.toContain('showWindowAsync');
    expect(desktop.calls).not.toContain('setWindowPlacement');
  });

  it('asks who the window is again just before every look at it and every call that changes it, so that a handle that was given to another window during a wait is not looked at or moved', async () => {
    const { desktop, placer } = scene({
      quirks: { ignoresRequests: 1 },
      window: { show: SW_SHOWMAXIMIZED },
    });
    await placer.place(KEY, { rect: LEFT_HALF }, signal);
    const asks = ['getWindowPlacement', 'setWindowPos', 'showWindowAsync', 'setWindowPlacement'];
    const calls = desktop.calls.flatMap((call, index) => (asks.includes(call) ? [index] : []));
    // A window that is restored, put, and put again has many looks, one restore and two moves.
    expect(calls.length).toBeGreaterThan(10);
    for (const index of calls) {
      expect(desktop.calls.slice(index - 3, index), `before the call ${String(index)}`).toEqual(
        WHO_IT_IS,
      );
    }
  });

  it('restores a window that is maximized first, and measures the borders on it once it is in its normal state', async () => {
    const { desktop, placer } = scene({ window: { show: SW_SHOWMAXIMIZED } });
    const outcome = await placer.place(KEY, { rect: LEFT_HALF }, signal);
    expect(desktop.shows).toEqual([SW_RESTORE]);
    // The borders of a window that fills the screen are 8 all round: the ones of its normal state are what the target is expanded by.
    expect(desktop.positions).toEqual([
      {
        handle: HANDLE,
        after: 0,
        x: -7,
        y: 0,
        width: 974,
        height: 1047,
        flags: PUT_FLAGS,
        state: 'normal',
      },
    ]);
    expect(outcome).toMatchObject({ ok: true, standing: { state: 'normal', frame: LEFT_HALF } });
  });

  it('is not where it was put when a restore never gives the window its normal state, and nothing is asked of its place', async () => {
    const { desktop, placer } = scene({
      window: { show: SW_SHOWMINIMIZED },
      quirks: { restoreFlips: true },
    });
    const outcome = await placer.place(KEY, { rect: LEFT_HALF }, signal);
    expect(outcome).toMatchObject({
      ok: false,
      reason: 'not-where-put',
      standing: { state: 'minimized' },
    });
    expect(desktop.shows).toEqual([SW_RESTORE, SW_RESTORE]);
    expect(desktop.positions).toEqual([]);
  });

  it('adds the border at the top as well, when the window has one, and puts the rectangle of the window that much higher', async () => {
    const { desktop, placer } = scene({
      window: { borders: { left: 7, top: 3, right: 7, bottom: 7 } },
    });
    const outcome = await placer.place(KEY, { rect: LEFT_HALF }, signal);
    expect(desktop.positions).toEqual([
      {
        handle: HANDLE,
        after: 0,
        x: -7,
        y: -3,
        width: 974,
        height: 1050,
        flags: PUT_FLAGS,
        state: 'normal',
      },
    ]);
    expect(outcome).toMatchObject({ ok: true, standing: { frame: LEFT_HALF } });
  });

  it.each([
    ['no width', { x: 0, y: 0, width: 0, height: 100 }],
    ['no height', { x: 0, y: 0, width: 100, height: 0 }],
    ['a width below nothing', { x: 0, y: 0, width: -5, height: 100 }],
    ['a height below nothing', { x: 0, y: 0, width: 100, height: -5 }],
    ['a number that is none', { x: Number.NaN, y: 0, width: 100, height: 100 }],
    ['a number that has no end', { x: 0, y: Number.POSITIVE_INFINITY, width: 100, height: 100 }],
    ['a left that is past what a call takes', { x: 2 ** 30 + 1, y: 0, width: 100, height: 100 }],
    ['a top that is past what a call takes', { x: 0, y: -(2 ** 30) - 1, width: 100, height: 100 }],
    ['a width that is past what a call takes', { x: 0, y: 0, width: 2 ** 30 + 1, height: 100 }],
    ['a height that is past what a call takes', { x: 0, y: 0, width: 100, height: 2 ** 30 + 1 }],
  ])(
    'does not ask Windows for a place that is %s, and does not say that it did',
    async (_what, rect) => {
      const { desktop, placer } = scene();
      expect(await placer.place(KEY, { rect }, signal)).toEqual(FAILED);
      expect(desktop.positions).toEqual([]);
    },
  );

  it('asks for the farthest place that a call takes as it is', async () => {
    const { desktop, placer } = scene();
    const farthest = { x: 2 ** 30, y: 0, width: 100, height: 100 };
    expect(await placer.place(KEY, { rect: farthest }, signal)).toMatchObject({ ok: true });
    expect(desktop.positions).toHaveLength(1);
  });

  it('restores a window that is minimized first, and a window that comes back maximized from it (it was maximized before) once more', async () => {
    const minimized = scene({ window: { show: SW_SHOWMINIMIZED } });
    expect(await minimized.placer.place(KEY, { rect: LEFT_HALF }, signal)).toMatchObject({
      ok: true,
      standing: { state: 'normal', frame: LEFT_HALF },
    });
    expect(minimized.desktop.shows).toEqual([SW_RESTORE]);

    const wasMaximized = scene({
      window: { show: SW_SHOWMINIMIZED, flags: WPF_RESTORETOMAXIMIZED },
    });
    expect(await wasMaximized.placer.place(KEY, { rect: LEFT_HALF }, signal)).toMatchObject({
      ok: true,
      standing: { state: 'normal', frame: LEFT_HALF },
    });
    expect(wasMaximized.desktop.shows).toEqual([SW_RESTORE, SW_RESTORE]);
    expect(wasMaximized.desktop.positions).toHaveLength(1);
    expect(wasMaximized.desktop.positions[0]?.state).toBe('normal');
  });

  it('puts nothing and says where the window is, when it does not leave its state in 400 ms, which it is looked at every 25 ms for', async () => {
    const { desktop, placer } = scene({
      window: { show: SW_SHOWMAXIMIZED },
      quirks: { ignoresShow: true },
    });
    const outcome = await placer.place(KEY, { rect: LEFT_HALF }, signal);
    expect(outcome).toEqual({
      ok: false,
      reason: 'not-where-put',
      standing: {
        state: 'maximized',
        frame: { x: 0, y: 0, width: 1920, height: 1040 },
        resizable: true,
        recoverable: true,
        token: desktop.placementOf(HANDLE).toString('base64'),
      },
    });
    expect(desktop.positions).toEqual([]);
    expect(desktop.sleeps).toEqual(Array<number>(16).fill(25));
    expect(desktop.clock).toBe(400);
  });

  it('gives a window that cannot be sized the position only, and asks where it starts and not where it ends', async () => {
    const { desktop, placer } = scene({ window: { style: FIXED_STYLE } });
    const outcome = await placer.place(
      KEY,
      { rect: { x: 50, y: 60, width: 300, height: 200 } },
      signal,
    );
    expect(desktop.positions).toEqual([
      {
        handle: HANDLE,
        after: 0,
        x: 43,
        y: 60,
        width: 0,
        height: 0,
        flags: PUT_FLAGS | SWP_NOSIZE,
        state: 'normal',
      },
    ]);
    // It keeps its size of 786 x 593, which is not the size of the target, and that is no failure.
    expect(outcome).toMatchObject({
      ok: true,
      standing: { frame: { x: 50, y: 60, width: 786, height: 593 }, resizable: false },
    });
  });

  it('says that a window that cannot be sized is not where it was put when it ends away from where it starts', async () => {
    const { placer } = scene({ window: { style: FIXED_STYLE }, quirks: { drift: { left: 3 } } });
    expect(
      await placer.place(KEY, { rect: { x: 50, y: 60, width: 300, height: 200 } }, signal),
    ).toMatchObject({ ok: false, reason: 'not-where-put', standing: { frame: { x: 53 } } });
  });

  it('is refused by Windows when the request is, and does not wait for a window that was not asked', async () => {
    const { desktop, placer } = scene({ quirks: { refusesPos: true } });
    expect(await placer.place(KEY, { rect: LEFT_HALF }, signal)).toEqual({
      ok: false,
      reason: 'refused',
    });
    expect(desktop.positions).toHaveLength(1);
    expect(desktop.sleeps).toEqual([]);
  });

  it('says where the window is, and that it is not where it was put, when it keeps a size of its own: the least that it takes', async () => {
    const { desktop, placer } = scene({ window: { minWidth: 500 } });
    const outcome = await placer.place(
      KEY,
      { rect: { x: 10, y: 20, width: 300, height: 200 } },
      signal,
    );
    // It was asked for 314 and takes 500: with the borders of 7 on both sides the frame is 486 wide, and it starts where it was put.
    expect(outcome).toEqual({
      ok: false,
      reason: 'not-where-put',
      standing: {
        state: 'normal',
        frame: { x: 10, y: 20, width: 486, height: 200 },
        resizable: true,
        recoverable: true,
        token: desktop.placementOf(HANDLE).toString('base64'),
      },
    });
    expect(desktop.clock).toBe(1000);
    expect(desktop.sleeps).toEqual(Array<number>(40).fill(25));
    // It was asked twice, since it did not land, and not a third time: the same again, the borders being what they were.
    expect(desktop.positions).toHaveLength(2);
    expect(desktop.positions[1]).toEqual(desktop.positions[0]);
  });

  it('waits 500 ms for a window that settles late, and asks once more and waits 500 ms again when it has not, and not longer', async () => {
    const early = scene({ quirks: { latency: 475 } });
    expect(await early.placer.place(KEY, { rect: LEFT_HALF }, signal)).toMatchObject({
      ok: true,
      standing: { frame: LEFT_HALF },
    });
    expect(early.desktop.clock).toBe(475);
    expect(early.desktop.positions).toHaveLength(1);

    // Taken at 700 ms, in the second wait: the first request is what lands, and the second is taken later still.
    const late = scene({ quirks: { latency: 700 } });
    expect(await late.placer.place(KEY, { rect: LEFT_HALF }, signal)).toMatchObject({
      ok: true,
      standing: { frame: LEFT_HALF },
    });
    expect(late.desktop.clock).toBe(700);
    expect(late.desktop.positions).toHaveLength(2);

    const never = scene({ quirks: { latency: 1100 } });
    expect(await never.placer.place(KEY, { rect: LEFT_HALF }, signal)).toMatchObject({
      ok: false,
      reason: 'not-where-put',
    });
    expect(never.desktop.clock).toBe(1000);
    expect(never.desktop.positions).toHaveLength(2);
  });

  it.each(['left', 'top', 'right', 'bottom'] as const)(
    'takes the frame to be where it was put when its %s edge is 2 pixels off, either way, and not when it is 3',
    async (edge) => {
      for (const [off, ok] of [
        [2, true],
        [-2, true],
        [3, false],
        [-3, false],
      ] as const) {
        const drift: Partial<Edges> = {};
        drift[edge] = off;
        const { placer } = scene({ quirks: { drift } });
        const outcome = await placer.place(KEY, { rect: LEFT_HALF }, signal);
        expect(outcome.ok, `${edge} off by ${String(off)}`).toBe(ok);
        if (!ok) expect(outcome).toMatchObject({ reason: 'not-where-put' });
      }
    },
  );

  it('puts the frame that is seen on the target as it is when DWM says nothing of the borders, and reads the rectangle of the window then', async () => {
    const { desktop, placer } = scene({ quirks: { noFrameBounds: true } });
    const outcome = await placer.place(KEY, { rect: LEFT_HALF }, signal);
    expect(desktop.positions).toEqual([
      {
        handle: HANDLE,
        after: 0,
        x: 0,
        y: 0,
        width: 960,
        height: 1040,
        flags: PUT_FLAGS,
        state: 'normal',
      },
    ]);
    expect(outcome).toMatchObject({ ok: true, standing: { frame: LEFT_HALF } });
  });

  it('does not put a window whose rectangle it cannot measure, or whose placement it cannot read', async () => {
    const unmeasured = scene({ quirks: { noWindowRect: true } });
    expect(await unmeasured.placer.place(KEY, { rect: LEFT_HALF }, signal)).toEqual(FAILED);
    expect(unmeasured.desktop.positions).toEqual([]);
    const unread = scene({ quirks: { noPlacement: true } });
    expect(await unread.placer.place(KEY, { rect: LEFT_HALF }, signal)).toEqual(FAILED);
    expect(unread.desktop.positions).toEqual([]);
  });

  const badPlaces: Array<[string, Rect]> = [
    ['is not a number', { x: Number.NaN, y: 0, width: 960, height: 1040 }],
    ['is not finite', { x: 0, y: 0, width: Number.POSITIVE_INFINITY, height: 1040 }],
    ['has no width', { x: 0, y: 0, width: 0, height: 1040 }],
    ['has a height that is below nothing', { x: 0, y: 0, width: 960, height: -5 }],
    ['is further than a call to Windows takes', { x: 1e12, y: 0, width: 960, height: 1040 }],
  ];

  it.each(badPlaces)(
    'puts nothing in a place that %s, which would send a window where no screen is',
    async (_why, rect) => {
      const { desktop, placer } = scene({ window: { show: SW_SHOWMAXIMIZED } });
      expect(await placer.place(KEY, { rect }, signal)).toEqual(FAILED);
      expect(desktop.shows).toEqual([]);
      expect(desktop.positions).toEqual([]);
    },
  );
});

describe('asking again, when a window that was put in a place did not land', () => {
  const REQUEST = {
    handle: HANDLE,
    after: 0,
    x: -7,
    y: 0,
    width: 974,
    height: 1047,
    flags: PUT_FLAGS,
    state: 'normal',
  } as const;

  it('is asked once more when the window lands only at the second request, and is then where it was put', async () => {
    const { desktop, placer } = scene({ quirks: { ignoresRequests: 1 } });
    const outcome = await placer.place(KEY, { rect: LEFT_HALF }, signal);
    expect(desktop.positions).toEqual([REQUEST, REQUEST]);
    expect(outcome).toEqual({
      ok: true,
      standing: {
        state: 'normal',
        frame: LEFT_HALF,
        resizable: true,
        recoverable: true,
        token: desktop.placementOf(HANDLE).toString('base64'),
      },
    });
    // The first wait is spent (500 ms), and the window lands 30 ms after the second request.
    expect(desktop.clock).toBe(550);
  });

  it('has the borders measured again before it is asked once more: a window that took the scaling of another monitor has others', async () => {
    const { desktop, placer } = scene({
      quirks: { scaledBorders: { left: 10, top: 0, right: 10, bottom: 10 } },
    });
    const outcome = await placer.place(KEY, { rect: LEFT_HALF }, signal);
    // The window is 974 wide for a frame of 960 at the first request; with borders of 10 all round (but the top) it is 980 wide at the second.
    expect(desktop.positions).toEqual([REQUEST, { ...REQUEST, x: -10, width: 980, height: 1050 }]);
    expect(outcome).toMatchObject({ ok: true, standing: { state: 'normal', frame: LEFT_HALF } });
  });

  it('is asked once more and no more when the window does not land the second time either, and the last look at it is what is told', async () => {
    const { desktop, placer } = scene({
      quirks: { driftsByRequest: [{ left: 30 }, { left: 50 }] },
    });
    const outcome = await placer.place(KEY, { rect: LEFT_HALF }, signal);
    expect(desktop.positions).toEqual([REQUEST, REQUEST]);
    // At the end of the first wait the frame started 30 pixels from where it was asked, and it starts 50 at the end of the second.
    expect(outcome).toEqual({
      ok: false,
      reason: 'not-where-put',
      standing: {
        state: 'normal',
        frame: { x: 50, y: 0, width: 910, height: 1040 },
        resizable: true,
        recoverable: true,
        token: desktop.placementOf(HANDLE).toString('base64'),
      },
    });
    expect(desktop.clock).toBe(1000);
  });

  it('is asked once when the window lands at once', async () => {
    const { desktop, placer } = scene();
    expect(await placer.place(KEY, { rect: LEFT_HALF }, signal)).toMatchObject({ ok: true });
    expect(desktop.positions).toEqual([REQUEST]);
  });

  it('is not asked again when the request was refused: that is the answer', async () => {
    const { desktop, placer } = scene({ quirks: { refusesPos: true } });
    expect(await placer.place(KEY, { rect: LEFT_HALF }, signal)).toEqual({
      ok: false,
      reason: 'refused',
    });
    expect(desktop.positions).toEqual([REQUEST]);
    expect(desktop.sleeps).toEqual([]);
  });

  it('is not asked again when the window is not in its normal state after the first wait', async () => {
    const { desktop, placer } = scene({ quirks: { maximizesItself: true, drift: { left: 40 } } });
    expect(await placer.place(KEY, { rect: LEFT_HALF }, signal)).toMatchObject({
      ok: false,
      reason: 'not-where-put',
      standing: { state: 'maximized' },
    });
    expect(desktop.positions).toEqual([REQUEST]);
    expect(desktop.clock).toBe(500);
  });

  it('is not asked again when a stop comes between the two waits', async () => {
    const whole = scene({ quirks: { ignoresRequests: 1 } });
    await whole.placer.place(KEY, { rect: LEFT_HALF }, signal);
    // The first call of the second request measures the window: the call before it is the last look of the first wait.
    const first = whole.desktop.calls.indexOf('setWindowPos');
    const measuring = whole.desktop.calls.indexOf('getWindowRect', first);
    expect(measuring).toBeGreaterThan(first);

    const { desktop, placer } = scene({ quirks: { ignoresRequests: 1 } });
    const controller = new AbortController();
    desktop.onCall = (count) => {
      if (count === measuring) controller.abort();
    };
    expect(await placer.place(KEY, { rect: LEFT_HALF }, controller.signal)).toEqual(STOPPED);
    expect(desktop.positions).toEqual([REQUEST]);
    expect(desktop.calls).toHaveLength(measuring);
  });

  it('is asked once more for a window that cannot be sized as well, with the same flags', async () => {
    const { desktop, placer } = scene({
      window: { style: FIXED_STYLE },
      quirks: { ignoresRequests: 1 },
    });
    const outcome = await placer.place(
      KEY,
      { rect: { x: 50, y: 60, width: 300, height: 200 } },
      signal,
    );
    const request = {
      handle: HANDLE,
      after: 0,
      x: 43,
      y: 60,
      width: 0,
      height: 0,
      flags: PUT_FLAGS | SWP_NOSIZE,
      state: 'normal',
    };
    expect(desktop.positions).toEqual([request, request]);
    expect(outcome).toMatchObject({ ok: true, standing: { resizable: false } });
  });

  it('is told as it stands when the second request cannot be made: the window is no longer measured, or it refuses now', async () => {
    // The window is measured by its rectangle: it cannot be after the first wait.
    const unmeasured = scene({ quirks: { ignoresRequests: 1 } });
    unmeasured.desktop.onCall = (count) => {
      if (unmeasured.desktop.calls[count - 1] === 'setWindowPos') {
        unmeasured.desktop.quirks = { ...unmeasured.desktop.quirks, noWindowRect: true };
      }
    };
    expect(await unmeasured.placer.place(KEY, { rect: LEFT_HALF }, signal)).toMatchObject({
      ok: false,
      reason: 'not-where-put',
      standing: { frame: { x: 107, y: 100, width: 786, height: 593 } },
    });
    expect(unmeasured.desktop.positions).toEqual([REQUEST]);

    // The second request is the one that Windows says no to.
    const refusing = scene({ quirks: { ignoresRequests: 1, refusesAfter: 1 } });
    expect(await refusing.placer.place(KEY, { rect: LEFT_HALF }, signal)).toMatchObject({
      ok: false,
      reason: 'not-where-put',
      standing: { frame: { x: 107, y: 100, width: 786, height: 593 } },
    });
    expect(refusing.desktop.positions).toEqual([REQUEST, REQUEST]);
  });
});

describe('putting a window in a state', () => {
  it.each([
    ['maximize', SW_MAXIMIZE, 'maximized'],
    ['minimize', SW_MINIMIZE, 'minimized'],
  ] as const)(
    'asks Windows to %s the window and says how it stands once it does',
    async (state, command, standing) => {
      const { desktop, placer } = scene();
      const outcome = await placer.place(KEY, { state }, signal);
      expect(desktop.shows).toEqual([command]);
      expect(outcome).toMatchObject({ ok: true, standing: { state: standing } });
      // The window is not given another place, and the look at it waited for the change: 30 ms, which is two waits.
      expect(desktop.positions).toEqual([]);
      expect(desktop.sleeps).toEqual([25, 25]);
    },
  );

  const froms: Array<[string, Partial<FakeWindow>]> = [
    ['maximized', { show: SW_SHOWMAXIMIZED }],
    ['minimized', { show: SW_SHOWMINIMIZED }],
  ];

  it.each(froms)('restores a window that is %s to its normal state', async (_from, window) => {
    const { desktop, placer } = scene({ window });
    const outcome = await placer.place(KEY, { state: 'restore' }, signal);
    expect(desktop.shows).toEqual([SW_RESTORE]);
    expect(outcome).toMatchObject({
      ok: true,
      standing: { state: 'normal', frame: { x: 107, y: 100, width: 786, height: 593 } },
    });
  });

  it('restores a window that was maximized before it was minimized twice: the first restore gives it back as it was, and the state that is asked is the normal one', async () => {
    const { desktop, placer } = scene({
      window: { show: SW_SHOWMINIMIZED, flags: WPF_RESTORETOMAXIMIZED },
    });
    const outcome = await placer.place(KEY, { state: 'restore' }, signal);
    expect(desktop.shows).toEqual([SW_RESTORE, SW_RESTORE]);
    expect(outcome).toMatchObject({ ok: true, standing: { state: 'normal' } });
  });

  it('brings a minimized window back as it was, maximized, with one restore (unminimize)', async () => {
    const { desktop, placer } = scene({
      window: { show: SW_SHOWMINIMIZED, flags: WPF_RESTORETOMAXIMIZED },
    });
    const outcome = await placer.place(KEY, { state: 'unminimize' }, signal);
    expect(desktop.shows).toEqual([SW_RESTORE]);
    expect(outcome).toMatchObject({ ok: true, standing: { state: 'maximized' } });
  });

  it('asks a window that is normal to restore all the same, and has it at once', async () => {
    const { desktop, placer } = scene();
    expect(await placer.place(KEY, { state: 'restore' }, signal)).toMatchObject({
      ok: true,
      standing: { state: 'normal' },
    });
    expect(desktop.shows).toEqual([SW_RESTORE]);
    expect(desktop.sleeps).toEqual([]);
  });

  it.each(['maximize', 'minimize', 'restore'] as const)(
    'says that a window is not where it was put, with how it stands, when it never takes %s (looked at every 25 ms for 400 ms)',
    async (state) => {
      const { desktop, placer } = scene({
        window: { show: state === 'restore' ? SW_SHOWMAXIMIZED : SW_SHOWNORMAL },
        quirks: { ignoresShow: true },
      });
      const outcome = await placer.place(KEY, { state }, signal);
      expect(outcome).toMatchObject({
        ok: false,
        reason: 'not-where-put',
        standing: { state: state === 'restore' ? 'maximized' : 'normal' },
      });
      expect(desktop.sleeps).toEqual(Array<number>(16).fill(25));
      expect(desktop.clock).toBe(400);
    },
  );

  it('waits for a window that takes its state late, as long as 400 ms after it was asked, and not longer', async () => {
    const early = scene({ quirks: { latency: 375 } });
    expect(await early.placer.place(KEY, { state: 'maximize' }, signal)).toMatchObject({
      ok: true,
      standing: { state: 'maximized' },
    });
    const late = scene({ quirks: { latency: 425 } });
    expect(await late.placer.place(KEY, { state: 'maximize' }, signal)).toMatchObject({
      ok: false,
      reason: 'not-where-put',
      standing: { state: 'normal' },
    });
    expect(late.desktop.clock).toBe(400);
  });

  it('maximizes a window that is minimized, and minimizes one that is maximized', async () => {
    const minimized = scene({ window: { show: SW_SHOWMINIMIZED } });
    expect(await minimized.placer.place(KEY, { state: 'maximize' }, signal)).toMatchObject({
      ok: true,
      standing: { state: 'maximized' },
    });
    expect(minimized.desktop.shows).toEqual([SW_MAXIMIZE]);
    const maximized = scene({ window: { show: SW_SHOWMAXIMIZED } });
    expect(await maximized.placer.place(KEY, { state: 'minimize' }, signal)).toMatchObject({
      ok: true,
      standing: { state: 'minimized' },
    });
    expect(maximized.desktop.shows).toEqual([SW_MINIMIZE]);
  });
});

describe('a window that is minimized quietly, as focus keeps one out of the way', () => {
  /** The window after it in the order of the screen, the window that the person types in, and a dialog of the window that is kept out of the way. */
  const NEXT = 2002;
  const TYPING = 3003;
  const DIALOG = 4004;

  function desk(front: number): ReturnType<typeof scene> {
    const made = scene();
    made.desktop.windows.set(NEXT, standardWindow());
    made.desktop.windows.set(TYPING, standardWindow());
    made.desktop.windows.set(DIALOG, { ...standardWindow(), owner: HANDLE });
    made.desktop.front = front;
    return made;
  }

  // c-win F1 (031159): SW_MINIMIZE activates the next window, which pulled the keys from the window that the person was typing in.
  it('leaves the keys with the window that has them', async () => {
    const { desktop, placer } = desk(TYPING);
    expect(await placer.place(KEY, { state: 'minimize', quietly: true }, signal)).toMatchObject({
      ok: true,
      standing: { state: 'minimized' },
    });
    expect(desktop.shows).toEqual([SW_SHOWMINNOACTIVE]);
    expect(desktop.front).toBe(TYPING);
  });

  it.each([
    ['it has the keys itself', HANDLE],
    ['a dialog that it owns has them', DIALOG],
  ])('hands the keys to the next window when %s', async (_what, front) => {
    const { desktop, placer } = desk(front);
    expect(await placer.place(KEY, { state: 'minimize', quietly: true }, signal)).toMatchObject({
      ok: true,
      standing: { state: 'minimized' },
    });
    expect(desktop.shows).toEqual([SW_MINIMIZE]);
    expect(desktop.front).toBe(NEXT);
  });

  it('is minimized as the person minimizes a window when it is not asked for quietly, which activates the next one', async () => {
    const { desktop, placer } = desk(TYPING);
    await placer.place(KEY, { state: 'minimize' }, signal);
    expect(desktop.shows).toEqual([SW_MINIMIZE]);
    expect(desktop.front).toBe(NEXT);
  });

  it('asks no other state quietly', async () => {
    const { desktop, placer } = desk(TYPING);
    await placer.place(KEY, { state: 'maximize', quietly: true }, signal);
    expect(desktop.shows).toEqual([SW_MAXIMIZE]);
  });
});

describe('putting a window back', () => {
  const NORMAL_AT = { left: 300, top: 150, right: 1100, bottom: 750 };

  it('takes a window to be as the token says when only what is not its state and its place is other: where it goes when it is maximized', async () => {
    const { placer } = scene({ window: { maxPosition: { x: -100, y: -300 } } });
    const token = placementBytes(SW_SHOWNORMAL, NORMAL_AT).toString('base64');
    expect(await placer.restore(KEY, token, signal)).toMatchObject({
      ok: true,
      standing: { state: 'normal' },
    });
  });

  it('puts the 44 bytes of the token to Windows as they are, and says how the window stands after', async () => {
    const { desktop, placer } = scene();
    const before = await placer.read(KEY);
    if (before === null) throw new Error('The window can be read.');
    await placer.place(KEY, { rect: LEFT_HALF }, signal);
    expect(desktop.windows.get(HANDLE)?.normal).toEqual(LEFT_HALF_WINDOW_RECT);
    const outcome = await placer.restore(KEY, before.token, signal);
    expect(desktop.placementsSet).toEqual([Buffer.from(before.token, 'base64')]);
    expect(outcome).toEqual({ ok: true, standing: before });
  });

  it('puts a window that was maximized back maximized, and the place that it has in its normal state is the one that it had', async () => {
    const { placer } = scene({ window: { show: SW_SHOWMAXIMIZED } });
    const before = await placer.read(KEY);
    if (before === null) throw new Error('The window can be read.');
    await placer.place(KEY, { state: 'restore' }, signal);
    await placer.place(KEY, { rect: LEFT_HALF }, signal);
    const outcome = await placer.restore(KEY, before.token, signal);
    expect(outcome).toMatchObject({ ok: true, standing: { state: 'maximized' } });
    // Restored by hand, the window goes to the place that it had before it was moved.
    expect(await placer.place(KEY, { state: 'restore' }, signal)).toMatchObject({
      ok: true,
      standing: { state: 'normal', frame: { x: 107, y: 100, width: 786, height: 593 } },
    });
  });

  it.each([
    ['normal', SW_SHOWNORMAL, 'normal'],
    ['minimized', SW_SHOWMINIMIZED, 'minimized'],
    ['maximized', SW_SHOWMAXIMIZED, 'maximized'],
  ] as const)('takes a token of a window that was %s', async (_name, show, state) => {
    const { desktop, placer } = scene({ window: { show: SW_SHOWNORMAL } });
    const token = placementBytes(show, NORMAL_AT).toString('base64');
    expect(await placer.restore(KEY, token, signal)).toMatchObject({
      ok: true,
      standing: { state },
    });
    expect(desktop.windows.get(HANDLE)?.normal).toEqual(NORMAL_AT);
  });

  it('is refused by Windows when the call says no, and the window is not looked at after', async () => {
    const { desktop, placer } = scene({ quirks: { refusesPlacement: true } });
    const token = placementBytes(SW_SHOWMAXIMIZED, NORMAL_AT).toString('base64');
    expect(await placer.restore(KEY, token, signal)).toEqual({ ok: false, reason: 'refused' });
    expect(desktop.calls.at(-1)).toBe('setWindowPlacement');
  });

  it('says where the window is, and that it is not where it was put, when it does not stay in the place that it was given (500 ms, every 25 ms)', async () => {
    const { desktop, placer } = scene({
      quirks: {
        rewritesPlacement: (window) => {
          window.normal = { ...window.normal, right: window.normal.right - 40 };
        },
      },
    });
    const token = placementBytes(SW_SHOWNORMAL, NORMAL_AT).toString('base64');
    const outcome = await placer.restore(KEY, token, signal);
    expect(outcome).toMatchObject({
      ok: false,
      reason: 'not-where-put',
      standing: { state: 'normal', frame: { x: 307, y: 150, width: 746, height: 593 } },
    });
    // The wait for the call, which answered at once, and then 500 ms of looks every 25 ms.
    expect(desktop.sleeps).toEqual([1500, ...Array<number>(20).fill(25)]);
  });

  it('says that it is not where it was put when it is in another state than the one that the token has', async () => {
    const { placer } = scene({
      quirks: {
        rewritesPlacement: (window) => {
          window.show = SW_SHOWNORMAL;
        },
      },
    });
    const token = placementBytes(SW_SHOWMAXIMIZED, NORMAL_AT).toString('base64');
    expect(await placer.restore(KEY, token, signal)).toMatchObject({
      ok: false,
      reason: 'not-where-put',
      standing: { state: 'normal' },
    });
  });

  describe('does not use a token that is none that was made here', () => {
    const good = placementBytes(SW_SHOWMAXIMIZED, NORMAL_AT);
    const noRoom = Buffer.concat([good, Buffer.alloc(1)]);
    const tokens: Array<[string, string]> = [
      ['no text at all', ''],
      ['a text that is not base64', 'this is not a token!'],
      ['a token that has a line break after it', `${good.toString('base64')}\n`],
      ['a token that is cut short', good.toString('base64').slice(0, -4)],
      ['43 bytes', good.subarray(0, 43).toString('base64')],
      ['45 bytes', noRoom.toString('base64')],
      [
        'a structure that says it is 40 bytes',
        placementBytes(1, NORMAL_AT, { length: 40 }).toString('base64'),
      ],
      [
        'a structure that says it is 48 bytes',
        placementBytes(1, NORMAL_AT, { length: 48 }).toString('base64'),
      ],
      ['a window that is hidden (showCmd 0)', placementBytes(0, NORMAL_AT).toString('base64')],
      ['a showCmd that no window is given (4)', placementBytes(4, NORMAL_AT).toString('base64')],
      ['a showCmd that no window is given (9)', placementBytes(9, NORMAL_AT).toString('base64')],
    ];
    it.each(tokens)('%s', async (_what, token) => {
      const { desktop, placer } = scene();
      expect(await placer.restore(KEY, token, signal)).toEqual(FAILED);
      expect(desktop.calls).not.toContain('setWindowPlacement');
      expect(desktop.placementsSet).toEqual([]);
    });
  });
});

describe('putting a window back, by a call that is made on a worker thread', () => {
  const token = placementBytes(SW_SHOWMAXIMIZED, {
    left: 300,
    top: 150,
    right: 1100,
    bottom: 750,
  }).toString('base64');

  /** What was left unhandled (a rejection that nobody was waiting for) while `run` ran, and after it, once the event loop had turned. */
  async function unhandledDuring(run: () => Promise<void>): Promise<unknown[]> {
    const unhandled: unknown[] = [];
    const hear = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', hear);
    try {
      await run();
      await new Promise<void>((resolve) => {
        setImmediate(resolve);
      });
    } finally {
      process.off('unhandledRejection', hear);
    }
    return unhandled;
  }

  it('waits for the call, 1500 ms at most, and looks at the window as soon as it has answered', async () => {
    const { desktop, placer } = scene();
    expect(await placer.restore(KEY, token, signal)).toMatchObject({
      ok: true,
      standing: { state: 'maximized' },
    });
    expect(desktop.sleeps).toEqual([1500]);
    // Who the window is is asked as the call is made, again just before the placement is set, and again before the first look after the answer.
    expect(desktop.calls).toEqual([
      ...WHO_IT_IS,
      ...WHO_IT_IS,
      'setWindowPlacement',
      ...WHO_IT_IS,
      'getWindowPlacement',
      'dwmGetWindowAttribute',
      'getWindowLongPtrW',
      'getWindowLongPtrW',
      'getWindow',
    ]);
  });

  it('takes an answer that comes within 1500 ms, and gives up one that comes later, leaving the call to go on', async () => {
    const within = scene({ quirks: { placementLatency: 1400 } });
    expect(await within.placer.restore(KEY, token, signal)).toMatchObject({
      ok: true,
      standing: { state: 'maximized' },
    });

    const beyond = scene({ quirks: { placementLatency: 1600 } });
    expect(await beyond.placer.restore(KEY, token, signal)).toEqual(FAILED);
    // Nothing is asked of Windows after the call was given up, and the call goes on: the window takes the placement when it answers.
    expect(beyond.desktop.calls.at(-1)).toBe('setWindowPlacement');
    expect(beyond.desktop.windows.get(HANDLE)?.show).toBe(SW_SHOWNORMAL);
    await beyond.desktop.sleep(200);
    expect(beyond.desktop.windows.get(HANDLE)?.show).toBe(SW_SHOWMAXIMIZED);
  });

  it('gives up a call that never answers, and asks Windows nothing after it', async () => {
    const { desktop, placer } = scene({ quirks: { placementHangs: true } });
    expect(await placer.restore(KEY, token, signal)).toEqual(FAILED);
    expect(desktop.sleeps).toEqual([1500]);
    expect(desktop.calls.at(-1)).toBe('setWindowPlacement');
    expect(desktop.windows.get(HANDLE)?.show).toBe(SW_SHOWNORMAL);
  });

  it('raises no unhandled rejection when a call that was given up fails later', async () => {
    const unhandled = await unhandledDuring(async () => {
      const { desktop, placer } = scene({ quirks: { placementHangs: true } });
      expect(await placer.restore(KEY, token, signal)).toEqual(FAILED);
      desktop.hungCall?.fail(new Error('The window woke up and refused'));
    });
    expect(unhandled).toEqual([]);
  });

  it('raises none either when the call was given up at a stop, and fails later', async () => {
    const unhandled = await unhandledDuring(async () => {
      const { desktop, placer } = scene({ quirks: { placementHangs: true } });
      const controller = new AbortController();
      // The stop comes with the call itself, so that there is nothing to wait for.
      desktop.onCall = () => {
        if (desktop.calls.at(-1) === 'setWindowPlacement') controller.abort();
      };
      expect(await placer.restore(KEY, token, controller.signal)).toEqual(STOPPED);
      desktop.hungCall?.fail(new Error('The window woke up and refused'));
    });
    expect(unhandled).toEqual([]);
  });

  it('is failed when the call ends with an error, and nothing is asked of Windows after it', async () => {
    const { desktop, placer } = scene({ quirks: { placementRejects: true } });
    expect(await placer.restore(KEY, token, signal)).toEqual(FAILED);
    expect(desktop.calls.at(-1)).toBe('setWindowPlacement');
  });

  it('is refused when the call answers that Windows would not, without waiting longer', async () => {
    const { desktop, placer } = scene({ quirks: { refusesPlacement: true } });
    expect(await placer.restore(KEY, token, signal)).toEqual({ ok: false, reason: 'refused' });
    expect(desktop.calls.at(-1)).toBe('setWindowPlacement');
  });

  it('is stopped at once when a stop comes while the call is waited for, and the call is left to go on', async () => {
    const { desktop } = scene({ quirks: { placementHangs: true } });
    // A wait that does not end by itself: only the call or the stop can end it.
    const placer = createWindowPlacer(desktop, { sleep: () => new Promise<void>(() => undefined) });
    const controller = new AbortController();
    const pending = placer.restore(KEY, token, controller.signal);
    controller.abort();
    expect(await pending).toEqual(STOPPED);
    expect(desktop.calls.at(-1)).toBe('setWindowPlacement');
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
    // The call goes on, and the window takes the placement when it answers.
    desktop.hungCall?.answer(1);
    expect(desktop.windows.get(HANDLE)?.show).toBe(SW_SHOWMAXIMIZED);
  });

  it('is stopped when the signal was aborted before the call was made, and the call is not made', async () => {
    const { desktop, placer } = scene();
    const controller = new AbortController();
    controller.abort();
    expect(await placer.restore(KEY, token, controller.signal)).toEqual(STOPPED);
    expect(desktop.calls).toEqual([]);
  });

  it('leaves no listener on the signal once it has waited', async () => {
    const controller = new AbortController();
    const { placer } = scene();
    await placer.restore(KEY, token, controller.signal);
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
  });
});

/**
 * A bar that says when it is held back from hiding and when it is let go, among the calls that are made to Windows that change a window and the waits for the window to stand as it was asked to: the call must come
 * between the two, and so must the waits while the window is being changed.
 */
function barScene(setup: Setup = {}, options: WindowPlacerOptions = {}) {
  const log: string[] = [];
  let holding = false;
  const made = scene(setup, {
    holdBar: () => {
      holding = true;
      log.push('held');
      return () => {
        holding = false;
        log.push('let go');
      };
    },
    ...options,
  });
  made.desktop.onCall = () => {
    const last = made.desktop.calls.at(-1);
    if (last === 'showWindowAsync' || last === 'setWindowPlacement' || last === 'setWindowPos') {
      log.push(last);
    }
  };
  made.desktop.onWait = () => {
    if (holding) log.push('waited');
  };
  return { ...made, log };
}

describe('the assistant bar, while a window is changed in a way that gives it the focus', () => {
  it.each([
    ['maximizes', { state: 'maximize' }, {}],
    ['minimizes', { state: 'minimize' }, {}],
    ['restores', { state: 'restore' }, { window: { show: SW_SHOWMAXIMIZED } }],
  ] as const)(
    'is held before the call that %s a window, and let go once the window stands so',
    async (_what, target, setup) => {
      const { placer, log } = barScene(setup);
      expect(await placer.place(KEY, target, signal)).toMatchObject({ ok: true });
      // The window answers 30 ms after it is asked, which is two waits of 25 ms.
      expect(log).toEqual(['held', 'showWindowAsync', 'waited', 'waited', 'let go']);
    },
  );

  it('is held once for the two restores that a window takes that was maximized before it was minimized', async () => {
    const { placer, log } = barScene({
      window: { show: SW_SHOWMINIMIZED, flags: WPF_RESTORETOMAXIMIZED },
    });
    expect(await placer.place(KEY, { state: 'restore' }, signal)).toMatchObject({ ok: true });
    expect(log).toEqual([
      'held',
      'showWindowAsync',
      'waited',
      'waited',
      'showWindowAsync',
      'waited',
      'waited',
      'let go',
    ]);
  });

  // "Switch to" goes to the window: a bar that was held would take the keys back a moment later (c-cor 133119 F1).
  it('is not held for a window that is unminimized to be gone to', async () => {
    const { placer, log } = barScene({ window: { show: SW_SHOWMINIMIZED } });
    expect(await placer.place(KEY, { state: 'unminimize' }, signal)).toMatchObject({ ok: true });
    expect(log).toEqual(['showWindowAsync']);
  });

  it('is held for the restore of a window that is put in a place, and not for the putting of it', async () => {
    const { placer, log } = barScene({ window: { show: SW_SHOWMAXIMIZED } });
    expect(await placer.place(KEY, { rect: LEFT_HALF }, signal)).toMatchObject({ ok: true });
    expect(log).toEqual(['held', 'showWindowAsync', 'waited', 'waited', 'let go', 'setWindowPos']);
  });

  it('is not held for a window that is put in a place, which does not give it the focus', async () => {
    const { placer, log } = barScene();
    expect(await placer.place(KEY, { rect: LEFT_HALF }, signal)).toMatchObject({ ok: true });
    expect(log).toEqual(['setWindowPos']);
  });

  it('is not held for a window that is minimized quietly, which takes the keys from nobody: a click elsewhere meanwhile is the person leaving the bar', async () => {
    const { placer, log } = barScene();
    expect(await placer.place(KEY, { state: 'minimize', quietly: true }, signal)).toMatchObject({
      ok: true,
    });
    expect(log).toEqual(['showWindowAsync']);
  });

  it('is held for the call that puts a window back by its token', async () => {
    const { placer, log } = barScene();
    const token = placementBytes(SW_SHOWMAXIMIZED, WORK).toString('base64');
    expect(await placer.restore(KEY, token, signal)).toMatchObject({ ok: true });
    // The wait is the one for the call itself to answer, which a window that is hung keeps for 1500 ms.
    expect(log).toEqual(['held', 'setWindowPlacement', 'waited', 'let go']);
  });

  it('is not held when the window is not one that was looked at, or when no call is made to change it', async () => {
    const { placer, log } = barScene();
    expect(await placer.place({ id: '9999', pid: PID }, { state: 'maximize' }, signal)).toEqual({
      ok: false,
      reason: 'gone',
    });
    expect(await placer.place({ id: '1001', pid: 1 }, { state: 'maximize' }, signal)).toEqual({
      ok: false,
      reason: 'not-the-same',
    });
    expect(await placer.restore(KEY, 'not a token', signal)).toEqual(FAILED);
    expect(log).toEqual([]);
  });

  it('is held for as long as the window is waited for, though it never takes its state, and let go then', async () => {
    const { placer, log } = barScene({ quirks: { ignoresShow: true } });
    expect(await placer.place(KEY, { state: 'maximize' }, signal)).toMatchObject({
      ok: false,
      reason: 'not-where-put',
    });
    expect(log).toEqual(['held', 'showWindowAsync', ...Array<string>(16).fill('waited'), 'let go']);
  });

  it('is let go when a call to Windows fails', async () => {
    const { desktop, placer, log } = barScene();
    desktop.throwing.add('showWindowAsync');
    expect(await placer.place(KEY, { state: 'maximize' }, signal)).toEqual(FAILED);
    expect(log).toEqual(['held', 'showWindowAsync', 'let go']);
  });

  it('is let go when the window is gone while it is waited for', async () => {
    const { desktop, placer, log } = barScene();
    const logged = desktop.onWait;
    desktop.onWait = (count) => {
      logged?.(count);
      desktop.windows.delete(HANDLE);
    };
    // The window that was asked about is not there any more: that is said as it is (it is gone), and the bar is let go all the same.
    expect(await placer.place(KEY, { state: 'maximize' }, signal)).toEqual({
      ok: false,
      reason: 'gone',
    });
    expect(log).toEqual(['held', 'showWindowAsync', 'waited', 'let go']);
  });

  it('is let go when a stop comes while the window is waited for, and when it comes as a window is put back', async () => {
    const waiting = barScene();
    const stop = new AbortController();
    const waited = waiting.desktop.onWait;
    waiting.desktop.onWait = (count) => {
      waited?.(count);
      stop.abort();
    };
    expect(await waiting.placer.place(KEY, { state: 'maximize' }, stop.signal)).toEqual(STOPPED);
    expect(waiting.log).toEqual(['held', 'showWindowAsync', 'waited', 'let go']);
    const back = barScene({ quirks: { placementHangs: true } });
    const halt = new AbortController();
    const logged = back.desktop.onCall;
    back.desktop.onCall = (count) => {
      logged?.(count);
      if (back.desktop.calls.at(-1) === 'setWindowPlacement') halt.abort();
    };
    const token = placementBytes(SW_SHOWMAXIMIZED, WORK).toString('base64');
    expect(await back.placer.restore(KEY, token, halt.signal)).toEqual(STOPPED);
    expect(back.log).toEqual(['held', 'setWindowPlacement', 'let go']);
  });

  it('changes the window as it does when the bar cannot be held, or let go', async () => {
    const refusing = scene(
      {},
      {
        holdBar: () => {
          throw new Error('The bar is not there.');
        },
      },
    );
    expect(await refusing.placer.place(KEY, { state: 'maximize' }, signal)).toMatchObject({
      ok: true,
      standing: { state: 'maximized' },
    });
    const clinging = scene(
      {},
      {
        holdBar: () => () => {
          throw new Error('The bar cannot be let go.');
        },
      },
    );
    expect(await clinging.placer.place(KEY, { state: 'maximize' }, signal)).toMatchObject({
      ok: true,
      standing: { state: 'maximized' },
    });
  });
});

describe('the assistant bar that hides when it loses the focus, while a window is maximized, restored or put back', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T10:00:00Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** The bar on the screen for longer than the moment in which it does not hide, and a desktop that tells the bar that it lost the focus when Windows is asked to show a window, and once more a moment later. */
  function barOnScreen(setup: Setup = {}, held = true) {
    const win = new FakeBarWindow();
    const send = vi.fn();
    const controller = new AssistantController({
      windows: { ensure: () => win, get: () => win, send } as never,
      logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });
    controller.preload();
    controller.show({ listen: false, source: 'api' });
    vi.advanceTimersByTime(400);
    const made = scene(setup, held ? { holdBar: () => controller.holdBlur() } : {});
    made.desktop.onCall = () => {
      const last = made.desktop.calls.at(-1);
      if (last === 'showWindowAsync' || last === 'setWindowPlacement') win.loseFocus();
    };
    made.desktop.onWait = (count) => {
      if (count === 1) win.loseFocus();
    };
    return { ...made, controller, win, send };
  }

  const hid = (send: ReturnType<typeof vi.fn>): boolean =>
    send.mock.calls.some((call) => call[1] === 'assistant:hide');

  it.each([
    ['maximized', { state: 'maximize' }, {}],
    ['restored', { state: 'restore' }, { window: { show: SW_SHOWMAXIMIZED } }],
  ] as const)(
    'stays up, with its answer, when the window that is %s takes the focus from it',
    async (_what, target, setup) => {
      const { placer, controller, win, send } = barOnScreen(setup);
      expect(await placer.place(KEY, target, signal)).toMatchObject({ ok: true });
      // Windows tells the bar of its loss a moment after the window is shown, too.
      vi.advanceTimersByTime(399);
      win.loseFocus();
      expect(hid(send)).toBe(false);
      expect(controller.isVisible()).toBe(true);
      // The bar has the focus again after that, and is hidden by the user leaving it, as it is.
      vi.advanceTimersByTime(1);
      expect(win.focused).toBe(true);
      win.loseFocus();
      expect(send).toHaveBeenLastCalledWith('assistant', 'assistant:hide', { reason: 'blur' });
    },
  );

  it('stays up when a window that is put in a place has to be restored first', async () => {
    const { placer, controller, send } = barOnScreen({ window: { show: SW_SHOWMAXIMIZED } });
    expect(await placer.place(KEY, { rect: LEFT_HALF }, signal)).toMatchObject({ ok: true });
    expect(hid(send)).toBe(false);
    expect(controller.isVisible()).toBe(true);
  });

  it('stays up when a window is put back by its token, which shows it as it was', async () => {
    const { placer, controller, send } = barOnScreen();
    const token = placementBytes(SW_SHOWMAXIMIZED, WORK).toString('base64');
    expect(await placer.restore(KEY, token, signal)).toMatchObject({ ok: true });
    expect(hid(send)).toBe(false);
    expect(controller.isVisible()).toBe(true);
  });

  it('is hidden by the same change when it is not held, which is what happened', async () => {
    const { placer, controller, send } = barOnScreen({}, false);
    expect(await placer.place(KEY, { state: 'maximize' }, signal)).toMatchObject({ ok: true });
    expect(hid(send)).toBe(true);
    expect(controller.isVisible()).toBe(false);
  });
});

describe('a window that is not the one that was looked at', () => {
  const operations: Array<
    [string, (placer: WindowPlacerPort, key: WindowKey) => Promise<PlaceOutcome>]
  > = [
    ['put in a place', (placer, key) => placer.place(key, { rect: LEFT_HALF }, signal)],
    ['put in a state', (placer, key) => placer.place(key, { state: 'maximize' }, signal)],
    [
      'put back',
      (placer, key) =>
        placer.restore(key, placementBytes(SW_SHOWMAXIMIZED, WORK).toString('base64'), signal),
    ],
  ];

  describe.each(operations)('%s', (_name, operate) => {
    it('is gone when the handle names no window, and nothing is asked of Windows after that', async () => {
      const { desktop, placer } = scene();
      expect(await operate(placer, { id: '9999', pid: PID })).toEqual({
        ok: false,
        reason: 'gone',
      });
      expect(desktop.calls).toEqual(['isWindow']);
    });

    it('is not the same when the handle belongs to another process now, and nothing is asked of Windows after that', async () => {
      const { desktop, placer } = scene();
      expect(await operate(placer, { id: '1001', pid: PID + 1 })).toEqual({
        ok: false,
        reason: 'not-the-same',
      });
      expect(desktop.calls).toEqual(['isWindow', 'getWindowThreadProcessId', 'findWindowExW']);
    });

    it('is gone when what names it is no handle, and Windows is not asked', async () => {
      const { desktop, placer } = scene();
      for (const id of ['', '0', 'abc', '1e3', '0x3e9', 'NaN', 'Infinity', '9007199254740992']) {
        expect(await operate(placer, { id, pid: PID }), `"${id}"`).toEqual({
          ok: false,
          reason: 'gone',
        });
      }
      expect(desktop.calls).toEqual([]);
    });
  });

  describe('whose handle is given to a window of another program while it is worked on', () => {
    /** The window of the key is closed, and Windows gives its handle to a window of another program. */
    const takenOver = (desktop: FakeDesktop, window: Partial<FakeWindow> = {}): void => {
      desktop.windows.set(HANDLE, { ...standardWindow(), pid: PID + 1, ...window });
    };

    it('is not moved: who it is is asked again just before the call that moves it', async () => {
      const { desktop, placer } = scene();
      desktop.onCall = (count) => {
        // The borders are measured as the last thing before the window is asked to move.
        if (desktop.calls[count - 1] === 'dwmGetWindowAttribute') takenOver(desktop);
      };
      expect(await placer.place(KEY, { rect: LEFT_HALF }, signal)).toEqual({
        ok: false,
        reason: 'not-the-same',
      });
      expect(desktop.positions).toEqual([]);
    });

    it('is not put back: who it is is asked again just before the call that sets its placement', async () => {
      const { desktop, placer } = scene();
      let asked = 0;
      desktop.onCall = (count) => {
        // Who it is is asked when the call is made, and again just before the placement is set.
        if (desktop.calls[count - 1] === 'isWindow' && (asked += 1) === 2) takenOver(desktop);
      };
      const token = placementBytes(SW_SHOWMAXIMIZED, WORK).toString('base64');
      expect(await placer.restore(KEY, token, signal)).toEqual({
        ok: false,
        reason: 'not-the-same',
      });
      expect(desktop.placementsSet).toEqual([]);
    });

    it('is not asked to show itself again: a window that is restored once more is asked when it is the one that was asked about', async () => {
      const { desktop, placer } = scene({
        window: { show: SW_SHOWMINIMIZED, flags: WPF_RESTORETOMAXIMIZED },
      });
      desktop.onWait = (count) => {
        if (count === 1) takenOver(desktop, { show: SW_SHOWMAXIMIZED });
      };
      expect(await placer.place(KEY, { rect: LEFT_HALF }, signal)).toEqual({
        ok: false,
        reason: 'not-the-same',
      });
      expect(desktop.shows).toEqual([SW_RESTORE]);
      expect(desktop.positions).toEqual([]);
    });

    it('is not asked to move again after the first request did not land, and the wait for it went on while the handle changed hands', async () => {
      const { desktop, placer } = scene({ quirks: { ignoresRequests: 1 } });
      desktop.onWait = (count) => {
        if (count === 10) takenOver(desktop);
      };
      expect(await placer.place(KEY, { rect: LEFT_HALF }, signal)).toEqual({
        ok: false,
        reason: 'not-the-same',
      });
      expect(desktop.positions).toHaveLength(1);
    });

    it('is not taken for the window that was asked about because it stands as that window was asked to stand', async () => {
      const { desktop, placer } = scene();
      desktop.onWait = (count) => {
        if (count === 1) takenOver(desktop, { show: SW_SHOWMAXIMIZED });
      };
      expect(await placer.place(KEY, { state: 'maximize' }, signal)).toEqual({
        ok: false,
        reason: 'not-the-same',
      });
    });

    it('is gone, and no more is asked of Windows, when the window is closed while it is waited for', async () => {
      const { desktop, placer } = scene();
      desktop.onWait = (count) => {
        if (count === 1) desktop.windows.delete(HANDLE);
      };
      expect(await placer.place(KEY, { state: 'maximize' }, signal)).toEqual({
        ok: false,
        reason: 'gone',
      });
      expect(desktop.calls.at(-1)).toBe('isWindow');
    });
  });
});

interface Operation {
  setup: Setup;
  run: (placer: WindowPlacerPort, signal: AbortSignal) => Promise<PlaceOutcome>;
}

const STOP_OPERATIONS: Record<string, Operation> = {
  'is put in a place': {
    setup: { window: { show: SW_SHOWMAXIMIZED } },
    run: (placer, stop) => placer.place(KEY, { rect: LEFT_HALF }, stop),
  },
  'is put in a place that it takes at the second request': {
    setup: { quirks: { ignoresRequests: 1 } },
    run: (placer, stop) => placer.place(KEY, { rect: LEFT_HALF }, stop),
  },
  'is put in a state': {
    setup: {},
    run: (placer, stop) => placer.place(KEY, { state: 'maximize' }, stop),
  },
  'is put back': {
    setup: { quirks: { placementLatency: 30 } },
    run: (placer, stop) =>
      placer.restore(
        KEY,
        placementBytes(SW_SHOWMAXIMIZED, {
          left: 300,
          top: 150,
          right: 1100,
          bottom: 750,
        }).toString('base64'),
        stop,
      ),
  },
};

/** Runs an operation with a stop that comes after the n-th call to Windows (0: before the first), or during the n-th wait. */
async function runWithStop(
  operation: Operation,
  stopAt: { call?: number; wait?: number } = {},
): Promise<{ outcome: PlaceOutcome; calls: number; waits: number; callsBeforeWait: number[] }> {
  const { desktop, placer } = scene(operation.setup);
  const controller = new AbortController();
  const callsBeforeWait: number[] = [];
  desktop.onCall = (count) => {
    if (count === stopAt.call) controller.abort();
  };
  desktop.onWait = (count) => {
    callsBeforeWait.push(desktop.calls.length);
    if (count === stopAt.wait) controller.abort();
  };
  if (stopAt.call === 0) controller.abort();
  const outcome = await operation.run(placer, controller.signal);
  return { outcome, calls: desktop.calls.length, waits: desktop.sleeps.length, callsBeforeWait };
}

describe.each(Object.entries(STOP_OPERATIONS))('a stop, while a window %s', (_name, operation) => {
  it('comes before every call to Windows and after every wait: it is told as stopped, and nothing is asked of Windows after it', async () => {
    const whole = await runWithStop(operation);
    // The operation goes through, with waits: otherwise what follows proves little.
    expect(whole.outcome.ok).toBe(true);
    expect(whole.calls).toBeGreaterThan(5);
    for (let call = 0; call < whole.calls; call += 1) {
      const cut = await runWithStop(operation, { call });
      expect(cut.outcome, `a stop at the call ${String(call)}`).toEqual(STOPPED);
      expect(cut.calls, `a stop at the call ${String(call)}`).toBe(call);
    }
    for (let wait = 1; wait <= whole.waits; wait += 1) {
      const cut = await runWithStop(operation, { wait });
      expect(cut.outcome, `a stop at the wait ${String(wait)}`).toEqual(STOPPED);
      expect(cut.calls, `a stop at the wait ${String(wait)}`).toBe(whole.callsBeforeWait[wait - 1]);
    }
  });
});

describe('a call to Windows that fails', () => {
  interface Attempt {
    setup?: Setup;
    uses: ReadonlyArray<keyof Win32Placer>;
    run: (placer: WindowPlacerPort, desktop: FakeDesktop) => Promise<unknown>;
    failure: unknown;
  }
  const identity = ['isWindow', 'getWindowThreadProcessId', 'findWindowExW'] as const;
  const look = [
    'getWindowPlacement',
    'dwmGetWindowAttribute',
    'getWindowLongPtrW',
    'getWindow',
  ] as const;
  const maximized: Setup = { window: { show: SW_SHOWMAXIMIZED } };
  const attempts: Record<string, Attempt> = {
    'tells the window in front': {
      uses: ['getForegroundWindow', 'getAncestor', 'getWindowThreadProcessId', 'findWindowExW'],
      run: (placer, desktop) => {
        desktop.front = HANDLE;
        return Promise.resolve(placer.foregroundNow());
      },
      failure: null,
    },
    'reads how a window stands': {
      uses: [...identity, ...look],
      run: (placer) => placer.read(KEY),
      failure: null,
    },
    'reads how a window stands when DWM says nothing': {
      setup: { quirks: { noFrameBounds: true } },
      uses: ['getWindowRect'],
      run: (placer) => placer.read(KEY),
      failure: null,
    },
    'puts a window in a place': {
      uses: [...identity, ...look, 'getWindowRect', 'setWindowPos'],
      run: (placer) => placer.place(KEY, { rect: LEFT_HALF }, signal),
      failure: FAILED,
    },
    'puts a window that is maximized in a place': {
      setup: maximized,
      uses: [...identity, ...look, 'getWindowRect', 'showWindowAsync', 'setWindowPos'],
      run: (placer) => placer.place(KEY, { rect: LEFT_HALF }, signal),
      failure: FAILED,
    },
    'puts a window in a state': {
      uses: [...identity, ...look, 'showWindowAsync'],
      run: (placer) => placer.place(KEY, { state: 'maximize' }, signal),
      failure: FAILED,
    },
    'restores a window': {
      setup: maximized,
      uses: [...identity, ...look, 'showWindowAsync'],
      run: (placer) => placer.place(KEY, { state: 'restore' }, signal),
      failure: FAILED,
    },
    'puts a window back': {
      uses: [...identity, ...look, 'setWindowPlacement'],
      run: (placer) =>
        placer.restore(KEY, placementBytes(SW_SHOWMAXIMIZED, WORK).toString('base64'), signal),
      failure: FAILED,
    },
  };

  describe.each(Object.entries(attempts))('when it %s', (_name, attempt) => {
    it.each(attempt.uses)(
      'does not throw, and says that it could not, when %s throws',
      async (name) => {
        const { desktop, placer } = scene(attempt.setup);
        desktop.throwing.add(name);
        expect(await attempt.run(placer, desktop)).toEqual(attempt.failure);
      },
    );
  });

  it('says that it could not when the window cannot be looked at after it was asked, whatever it was asked', async () => {
    const { placer } = scene({ quirks: { noPlacement: true } });
    expect(await placer.read(KEY)).toBeNull();
    expect(await placer.place(KEY, { state: 'maximize' }, signal)).toEqual(FAILED);
    expect(await placer.restore(KEY, placementBytes(1, WORK).toString('base64'), signal)).toEqual(
      FAILED,
    );
  });
});

/** What koffi gives for SetWindowPlacement: a function with an `async` member, which makes the call and says `(error, result)` when it is done. */
function asyncPlacementOf(desktop: FakeDesktop): unknown {
  return Object.assign(
    () => {
      throw new Error('SetWindowPlacement was called on the main thread.');
    },
    {
      async: (
        handle: number,
        placement: Buffer,
        done: (error: unknown, result?: unknown) => void,
      ): void => {
        desktop.setWindowPlacement(handle, placement).then(
          (result) => {
            done(null, result);
          },
          (error: unknown) => {
            done(error);
          },
        );
      },
    },
  );
}

/** user32 and dwmapi by the names of their functions, as koffi hands them out. */
function koffiOf(desktop: FakeDesktop): KoffiLike {
  const functions: Record<string, unknown> = {
    GetForegroundWindow: desktop.getForegroundWindow,
    GetAncestor: desktop.getAncestor,
    IsWindow: desktop.isWindow,
    GetWindowThreadProcessId: desktop.getWindowThreadProcessId,
    FindWindowExW: desktop.findWindowExW,
    GetWindowRect: desktop.getWindowRect,
    GetWindowPlacement: desktop.getWindowPlacement,
    SetWindowPlacement: asyncPlacementOf(desktop),
    SetWindowPos: desktop.setWindowPos,
    ShowWindowAsync: desktop.showWindowAsync,
    GetWindowLongPtrW: desktop.getWindowLongPtrW,
    GetWindow: desktop.getWindow,
    GetPropW: desktop.getPropW,
    SetPropW: desktop.setPropW,
    RemovePropW: desktop.removePropW,
    DwmGetWindowAttribute: desktop.dwmGetWindowAttribute,
  };
  return {
    load: () => ({
      func: (definition) => functions[/\b(\w+)\(/.exec(definition)?.[1] ?? ''],
    }),
  };
}

describe('the placer of this PC', () => {
  it('tells nothing off Windows, does nothing, and loads nothing', async () => {
    const load = vi.fn(() => Promise.reject(new Error('never')));
    const placer = createLazyWindowPlacer({ platform: 'linux', load });
    expect(placer.foregroundNow()).toBeNull();
    expect(await placer.read(KEY)).toBeNull();
    expect(await placer.place(KEY, { rect: LEFT_HALF }, signal)).toEqual(FAILED);
    expect(await placer.restore(KEY, 'AAAA', signal)).toEqual(FAILED);
    expect(placer.mark(KEY)).toEqual(KEY);
    expect(placer.isThere(KEY)).toBe(false);
    expect(() => placer.unmark(KEY)).not.toThrow();
    await expect(placer.warm()).resolves.toBeUndefined();
    expect(load).not.toHaveBeenCalled();
  });

  it('loads the native module at the first call, which is told nothing, and answers from then on', async () => {
    const { desktop } = scene();
    desktop.front = HANDLE;
    const load = vi.fn(() => Promise.resolve(koffiOf(desktop)));
    const placer = createLazyWindowPlacer({ platform: 'win32', load, sleep: desktop.sleep });
    expect(load).not.toHaveBeenCalled();
    // Everything that is asked before the module is there is told as nothing: the window in front cannot wait for it.
    const asked = [
      placer.foregroundNow(),
      placer.read(KEY),
      placer.place(KEY, { state: 'maximize' }, signal),
      placer.restore(KEY, placementBytes(1, WORK).toString('base64'), signal),
    ];
    expect(load).toHaveBeenCalledTimes(1);
    expect(asked[0]).toBeNull();
    expect(await asked[1]).toBeNull();
    expect(await asked[2]).toEqual(FAILED);
    expect(await asked[3]).toEqual(FAILED);
    await placer.warm();
    expect(placer.foregroundNow()).toEqual(KEY);
    expect(await placer.read(KEY)).toMatchObject({ state: 'normal', resizable: true });
    const marked = placer.mark(KEY);
    expect(marked.mark).toBeGreaterThan(0);
    expect(placer.isThere(marked)).toBe(true);
    placer.unmark(marked);
    expect(placer.isThere(marked)).toBe(false);
    // The sleep that the placer was given is the one that the waits are made with.
    expect(await placer.place(KEY, { state: 'maximize' }, signal)).toMatchObject({
      ok: true,
      standing: { state: 'maximized' },
    });
    expect(desktop.sleeps.length).toBeGreaterThan(0);
    // A window is put back through the asynchronous call that koffi gives, whatever way it is bound.
    expect(
      await placer.restore(KEY, placementBytes(SW_SHOWNORMAL, WORK).toString('base64'), signal),
    ).toMatchObject({ ok: true, standing: { state: 'normal' } });
    expect(desktop.placementsSet).toHaveLength(1);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('hands the bar that it is to hold on to the placer that it makes', async () => {
    const { desktop } = scene();
    const log: string[] = [];
    const placer = createLazyWindowPlacer({
      platform: 'win32',
      load: () => Promise.resolve(koffiOf(desktop)),
      sleep: desktop.sleep,
      holdBar: () => {
        log.push('held');
        return () => {
          log.push('let go');
        };
      },
    });
    await placer.warm();
    expect(await placer.place(KEY, { state: 'maximize' }, signal)).toMatchObject({ ok: true });
    expect(log).toEqual(['held', 'let go']);
  });

  it('hands the rules that a caller carries on to the placer that it makes', async () => {
    const { desktop } = scene();
    const placer = createLazyWindowPlacer({
      platform: 'win32',
      load: () => Promise.resolve(koffiOf(desktop)),
      sleep: desktop.sleep,
    });
    await placer.warm();
    expect(await placer.place(KEY, { state: 'maximize' }, signal, () => false)).toEqual({
      ok: false,
      reason: 'blocked',
    });
    expect(desktop.shows).toEqual([]);
  });

  it('is warmed by a call that waits for the module, once, and then tells the window in front at once', async () => {
    const { desktop } = scene();
    desktop.front = HANDLE;
    const load = vi.fn(() => Promise.resolve(koffiOf(desktop)));
    const placer = createLazyWindowPlacer({ platform: 'win32', load });
    await Promise.all([placer.warm(), placer.warm()]);
    await placer.warm();
    expect(load).toHaveBeenCalledTimes(1);
    expect(placer.foregroundNow()).toEqual(KEY);
  });

  it('tells nothing for good when the native module cannot be loaded, never throws, and does not try again', async () => {
    const load = vi.fn(() => Promise.reject(new Error('koffi is not there')));
    const placer = createLazyWindowPlacer({ platform: 'win32', load });
    expect(placer.foregroundNow()).toBeNull();
    await expect(placer.warm()).resolves.toBeUndefined();
    expect(placer.foregroundNow()).toBeNull();
    expect(await placer.read(KEY)).toBeNull();
    expect(await placer.place(KEY, { rect: LEFT_HALF }, signal)).toEqual(FAILED);
    expect(await placer.restore(KEY, 'AAAA', signal)).toEqual(FAILED);
    await placer.warm();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('tells nothing, and does not throw, when the loader itself throws or the functions cannot be bound', async () => {
    const throwing = createLazyWindowPlacer({
      platform: 'win32',
      load: () => {
        throw new Error('the loader is broken');
      },
    });
    expect(throwing.foregroundNow()).toBeNull();
    await expect(throwing.warm()).resolves.toBeUndefined();
    expect(throwing.foregroundNow()).toBeNull();

    const missing = createLazyWindowPlacer({
      platform: 'win32',
      load: () =>
        Promise.resolve({
          load: () => ({
            func: () => {
              throw new Error('Cannot find function');
            },
          }),
        }),
    });
    await expect(missing.warm()).resolves.toBeUndefined();
    expect(missing.foregroundNow()).toBeNull();
    expect(await missing.read(KEY)).toBeNull();
  });

  it('binds the functions of user32 and dwmapi that it needs and no others, with the types that Windows has for them', () => {
    const bound: Array<[string, string]> = [];
    const koffi: KoffiLike = {
      load: (library) => ({
        func(definition) {
          bound.push([library, definition]);
          return () => 0;
        },
      }),
    };
    const functions = bindWin32Placer(koffi);
    expect(bound).toEqual([
      ['user32.dll', 'intptr_t GetForegroundWindow()'],
      ['user32.dll', 'intptr_t GetAncestor(intptr_t hwnd, uint32 gaFlags)'],
      ['user32.dll', 'int IsWindow(intptr_t hWnd)'],
      ['user32.dll', 'uint32 GetWindowThreadProcessId(intptr_t hWnd, void *lpdwProcessId)'],
      [
        'user32.dll',
        'intptr_t FindWindowExW(intptr_t hWndParent, intptr_t hWndChildAfter, void *lpszClass, void *lpszWindow)',
      ],
      ['user32.dll', 'int GetWindowRect(intptr_t hWnd, void *lpRect)'],
      ['user32.dll', 'int GetWindowPlacement(intptr_t hWnd, void *lpwndpl)'],
      ['user32.dll', 'int SetWindowPlacement(intptr_t hWnd, void *lpwndpl)'],
      [
        'user32.dll',
        'int SetWindowPos(intptr_t hWnd, intptr_t hWndInsertAfter, int X, int Y, int cx, int cy, uint32 uFlags)',
      ],
      ['user32.dll', 'int ShowWindowAsync(intptr_t hWnd, int nCmdShow)'],
      ['user32.dll', 'intptr_t GetWindowLongPtrW(intptr_t hWnd, int nIndex)'],
      ['user32.dll', 'intptr_t GetWindow(intptr_t hWnd, uint32 uCmd)'],
      ['user32.dll', 'intptr_t GetPropW(intptr_t hWnd, void *lpString)'],
      ['user32.dll', 'int SetPropW(intptr_t hWnd, void *lpString, intptr_t hData)'],
      ['user32.dll', 'intptr_t RemovePropW(intptr_t hWnd, void *lpString)'],
      ['user32.dll', 'int GetWindowTextW(intptr_t hWnd, void *lpString, int nMaxCount)'],
      [
        'dwmapi.dll',
        'int32 DwmGetWindowAttribute(intptr_t hwnd, uint32 dwAttribute, void *pvAttribute, uint32 cbAttribute)',
      ],
      [
        'user32.dll',
        'int PostMessageW(intptr_t hWnd, uint32 Msg, uintptr_t wParam, intptr_t lParam)',
      ],
    ]);
    expect(Object.keys(functions)).toHaveLength(18);
  });
});

describe('SetWindowPlacement through the asynchronous call of koffi', () => {
  type Done = (error: unknown, result?: unknown) => void;

  /** The functions as koffi hands them out; SetWindowPlacement has an `async` member that is told what it is called with, and ends when a test says so (or throws, as koffi does when it cannot start). */
  function bound(refuses?: Error): {
    native: Win32Placer;
    started: Array<{ handle: number; placement: Buffer; done: Done }>;
  } {
    const started: Array<{ handle: number; placement: Buffer; done: Done }> = [];
    const setPlacement = Object.assign(
      () => {
        throw new Error('SetWindowPlacement was called on the main thread.');
      },
      {
        async: (handle: number, placement: Buffer, done: Done): void => {
          if (refuses !== undefined) throw refuses;
          started.push({ handle, placement, done });
        },
      },
    );
    const koffi: KoffiLike = {
      load: () => ({
        func: (definition) => (definition.includes('SetWindowPlacement') ? setPlacement : () => 0),
      }),
    };
    return { native: bindWin32Placer(koffi), started };
  }

  it('makes the call through the async member with the handle and the buffer as they are, and says what the call says when it is done', async () => {
    const { native, started } = bound();
    const placement = Buffer.alloc(44);
    const result = native.setWindowPlacement(1001, placement);
    expect(started).toHaveLength(1);
    expect(started[0]?.handle).toBe(1001);
    expect(started[0]?.placement).toBe(placement);
    // Nothing is said before the call ends.
    expect(await Promise.race([result, Promise.resolve('waiting')])).toBe('waiting');
    started[0]?.done(null, 1);
    await expect(result).resolves.toBe(1);
  });

  it('says 0 when Windows says 0, which is a refusal and no failure', async () => {
    const { native, started } = bound();
    const result = native.setWindowPlacement(1001, Buffer.alloc(44));
    started[0]?.done(null, 0);
    await expect(result).resolves.toBe(0);
  });

  it('rejects with the error that koffi gives, and with an error for what is none', async () => {
    const failing = bound();
    const first = failing.native.setWindowPlacement(1001, Buffer.alloc(44));
    failing.started[0]?.done(new Error('The call failed'));
    await expect(first).rejects.toThrow('The call failed');

    const odd = bound();
    const second = odd.native.setWindowPlacement(1001, Buffer.alloc(44));
    odd.started[0]?.done('a text');
    await expect(second).rejects.toThrow('a text');
  });

  it('rejects when koffi cannot start the call (too many calls are running on worker threads)', async () => {
    const { native, started } = bound(new Error('Too many asynchronous calls are running'));
    await expect(native.setWindowPlacement(1001, Buffer.alloc(44))).rejects.toThrow(
      'Too many asynchronous calls are running',
    );
    expect(started).toEqual([]);
  });

  it('does not count the calls that koffi could not start among the ones that wait', async () => {
    const { native } = bound(new Error('Too many asynchronous calls are running'));
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await expect(native.setWindowPlacement(1001, Buffer.alloc(44))).rejects.toThrow(
        'Too many asynchronous calls are running',
      );
    }
  });

  it('makes no more calls while three have not been answered, which would keep the threads that Node shares, and makes them again once one is', async () => {
    const { native, started } = bound();
    const waiting = [1, 2, 3].map((handle) => native.setWindowPlacement(handle, Buffer.alloc(44)));
    expect(started).toHaveLength(3);
    // The fourth is turned down at once, and koffi is not asked.
    await expect(native.setWindowPlacement(4, Buffer.alloc(44))).rejects.toThrow(
      'no more are made',
    );
    expect(started).toHaveLength(3);
    started[0]?.done(null, 1);
    await expect(waiting[0]).resolves.toBe(1);
    const again = native.setWindowPlacement(5, Buffer.alloc(44));
    expect(started).toHaveLength(4);
    for (const call of started.slice(1)) call.done(null, 1);
    await expect(Promise.all([...waiting.slice(1), again])).resolves.toEqual([1, 1, 1]);
  });
});

describe('a rule that comes while a window is being moved (c-wire 115906 F1)', () => {
  it('ends the move before the next call that changes the window: one that was restored is not put in its place', async () => {
    const { desktop, placer } = scene({ window: { show: SW_SHOWMAXIMIZED } });
    let allowed = true;
    desktop.onWait = () => {
      allowed = false;
    };
    expect(await placer.place(KEY, { rect: LEFT_HALF }, signal, () => allowed)).toEqual({
      ok: false,
      reason: 'blocked',
    });
    expect(desktop.shows).toEqual([SW_RESTORE]);
    expect(desktop.positions).toEqual([]);
  });

  it('asks for no second restore of a window that comes back maximized', async () => {
    const { desktop, placer } = scene({
      window: { show: SW_SHOWMINIMIZED, flags: WPF_RESTORETOMAXIMIZED },
    });
    let allowed = true;
    desktop.onWait = () => {
      allowed = false;
    };
    expect(await placer.place(KEY, { state: 'restore' }, signal, () => allowed)).toEqual({
      ok: false,
      reason: 'blocked',
    });
    expect(desktop.shows).toEqual([SW_RESTORE]);
  });

  it('is asked through the arranging of windows of a task, which writes down what it had done so that it can be put back', async () => {
    const { desktop, placer } = scene({ window: { show: SW_SHOWMAXIMIZED } });
    const arranger = createWindowArranger({
      probe: {
        visible: () => Promise.resolve([listed(KEY.id, 'notepad.exe', undefined, { pid: PID })]),
      },
      placer,
      monitors: () => [FULL],
      policy: () => ({ enabled: true, readOnly: false }),
      selfPid: 1,
      now: () => 0,
    });
    let allowed = true;
    desktop.onWait = () => {
      allowed = false;
    };
    const outcome = await arranger.arrange(
      {
        operation: { kind: 'snap', where: 'left' },
        subject: { kind: 'apps', names: ['notepad'], byProgram: true },
      },
      signal,
      { mayTouch: () => allowed },
    );
    expect(outcome).toMatchObject({
      ok: true,
      windows: [{ app: 'notepad', result: 'blocked' }],
      undoable: true,
    });
    expect(desktop.positions).toEqual([]);
    // What had been done by then, the restore, is put back by "put my windows back".
    expect(await arranger.undo(signal)).toMatchObject({
      ok: true,
      windows: [{ result: 'restored' }],
    });
    expect((await placer.read(KEY))?.state).toBe('maximized');
    arranger.dispose();
  });

  it('tells the caption of a window as it is, cut where the probe cuts it, and nothing that it cannot read', () => {
    const { desktop, placer } = scene({ window: { title: 'x'.repeat(301) } });
    expect(placer.titleOf(KEY)).toEqual({ title: 'x'.repeat(300), titleCut: true });
    const window = desktop.windows.get(HANDLE);
    Object.assign(window ?? {}, { title: '' });
    expect(placer.titleOf(KEY)).toBeNull();
    expect(placer.titleOf({ ...KEY, pid: PID + 1 })).toBeNull();
  });

  it('holds a rule for a title to the title that the window has when it is changed (c-adv 125109 F1)', async () => {
    const { desktop, placer } = scene({
      window: { show: SW_SHOWMAXIMIZED, title: 'Chrome - lunch' },
    });
    const arranger = createWindowArranger({
      probe: {
        visible: () =>
          Promise.resolve([
            listed(KEY.id, 'chrome.exe', undefined, { pid: PID, title: 'Chrome - lunch' }),
          ]),
      },
      placer,
      monitors: () => [FULL],
      policy: () => ({ enabled: true, readOnly: false }),
      selfPid: 1,
      now: () => 0,
    });
    // The tab changes while the window is restored.
    desktop.onWait = () => {
      Object.assign(desktop.windows.get(HANDLE) ?? {}, { title: 'Chrome - payroll' });
    };
    const rules = [{ app: 'chrome', title: 'payroll', access: 'never' as const }];
    const outcome = await arranger.arrange(
      {
        operation: { kind: 'snap', where: 'left' },
        subject: { kind: 'apps', names: ['chrome'], byProgram: true },
      },
      signal,
      { mayTouch: (window) => !isOffLimits({ appRules: rules }, window) },
    );
    expect(outcome).toMatchObject({ ok: true, windows: [{ result: 'blocked' }] });
    expect(desktop.positions).toEqual([]);
    arranger.dispose();
  });
});
