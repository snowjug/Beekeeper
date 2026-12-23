/**
 * What the arrangement of windows (TO-10) speaks in: rectangles in the physical pixels of the virtual screen, the monitors, the windows that can be arranged and what is asked of them. Pure data: nothing
 * here reads the screen, the windows or the clock.
 */

/** A rectangle in physical pixels of the virtual screen (the origin is the top-left of the primary monitor; a monitor to its left or above has a negative origin). */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Monitor {
  /** Names the monitor for as long as it is connected. */
  id: string;
  primary: boolean;
  /** The whole monitor. */
  bounds: Rect;
  /** The part that is free of the taskbar: where windows are arranged. */
  work: Rect;
  /** The scale of the monitor, in dots per inch (96 is 100%). */
  dpi: number;
}

export type WindowState = 'normal' | 'minimized' | 'maximized';

/** A window that was looked at: where it is, and enough to tell that it is still the same one later. */
export interface ArrangeableWindow {
  /** Its handle, as text: names the window for as long as it exists. */
  id: string;
  /** The process that it belongs to. */
  pid: number;
  /** The program, as the name of its file in lower case without ".exe"; null when it cannot be told (such a window is never arranged). */
  app: string | null;
  title: string;
  /** The frame that is seen, in physical pixels (without the borders that Windows keeps around a window that are not seen). */
  frame: Rect;
  state: WindowState;
  /** The window can be given another size (it has a frame that can be dragged). A window that cannot is moved and not sized. */
  resizable: boolean;
}

/**
 * What is asked of one window, after it was worked out from a request and the monitors. A minimize that is asked `quietly` (what focus mode does on its own) takes the keys from nobody: the window in front stays in
 * front, unless the one that is minimized has the keys, which then go to the next window as they would. `unminimize` brings a minimized window back as it was, maximized if it was (`restore` makes it normal).
 */
export type Target =
  { rect: Rect } | { state: 'maximize' | 'minimize' | 'restore' | 'unminimize'; quietly?: true };

/** The places of a monitor that a window can be snapped to. */
export const SNAPS = [
  'left',
  'right',
  'top',
  'bottom',
  'top-left',
  'top-right',
  'bottom-left',
  'bottom-right',
  'left-third',
  'middle-third',
  'right-third',
  'left-two-thirds',
  'right-two-thirds',
  'center',
] as const;
export type Snap = (typeof SNAPS)[number];

export const TILES = ['side-by-side', 'stacked', 'grid', 'cascade'] as const;
export type Tile = (typeof TILES)[number];

/**
 * The monitor that a window is moved to, in the order of the monitors from the left, then from the top: the one after it or before it (round again at the end), the one on its left or on its right
 * (none when there is none on that side: it never goes round), the second of all, or the last of all.
 */
export type MonitorTarget = 'next' | 'previous' | 'left' | 'right' | 'second' | 'last';

/** What is to be done to the windows that were named (or to the one that is meant). */
export type Operation =
  | { kind: 'snap'; where: Snap }
  | { kind: 'state'; state: 'maximize' | 'minimize' | 'restore' }
  | { kind: 'monitor'; to: MonitorTarget }
  | { kind: 'tile'; how: Tile };

/** Which windows the request is about. */
export type Subject =
  /** The window that was in front when the bar was opened. */
  | { kind: 'this' }
  /**
   * The windows of programs that were named, the one on top of each. `byProgram`: the names are those of programs, and a window is the window of a program only when the name of its file is that name (case, a ".exe"
   * and the spaces around it aside, and nothing else left out: "word" is not "winword", "notepad" is not "notepad++"); a title is not looked in. Without it the names are words that a person said: the app that a word is
   * the known name of comes first ("file explorer" is explorer), and the rest are looked for more loosely. `notAmong`: windows (by their ids) that are not to be taken, as they were there already.
   */
  | { kind: 'apps'; names: readonly string[]; byProgram?: boolean; notAmong?: ReadonlySet<string> }
  /** Every window that can be arranged on the monitor of the one in front, up to a limit. */
  | { kind: 'all' };

export interface ArrangeRequest {
  operation: Operation;
  subject: Subject;
}

/** One window that is to go somewhere. */
export interface Move {
  window: ArrangeableWindow;
  target: Target;
  /** The window is where it was asked to be already (on the monitor that it was asked to go to): nothing is asked of Windows for it, so that its state and its place stay as they are. */
  stays?: true;
}

export type LayoutFailure =
  /** There is no monitor to put a window on. */
  | 'no-monitor'
  /** There is no window to arrange. */
  | 'no-windows'
  /** More windows than this layout can give a place that is useful. */
  | 'too-many'
  /** The layout needs another monitor and there is none. */
  | 'one-monitor'
  /** A window is to go to the monitor on its left or on its right, and none is on that side of the monitor that it is on. */
  | 'no-monitor-that-way';

export type LayoutPlan =
  { ok: true; moves: readonly Move[] } | { ok: false; reason: LayoutFailure };
