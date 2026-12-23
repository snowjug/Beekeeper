/**
 * Which window is where, as a port. A click goes to the window under the pointer and not to the one in front, and
 * the picture of a screen shows every window that is on it, so the tools ask the probe about the windows themselves
 * and never take the word of a model, or of a picture, for it. The real probe is a few calls to Windows
 * (`src/main/system/windowProbe.ts`); the tests' one is a list. Nothing here touches the screen or the windows.
 */
import type { Point, PixelRect } from '@shared/hive/drive';

export interface ProbedWindow {
  /** Names this window for as long as it exists (its handle, as text): two windows with one title are two. */
  id: string;
  /** The process the window belongs to. */
  pid: number;
  /**
   * The program the window belongs to, as the name of its file; null when that cannot be told (a window whose
   * program is not to be asked about). A window whose program is not known is never worked: nothing can be decided
   * for it.
   */
  app: string | null;
  title: string;
  /**
   * The caption was longer than the title that is kept: what is left off may hold a word that a rule for a title names,
   * so the title is not one to hold such a rule to. Absent when the whole caption is in the title.
   */
  titleCut?: boolean;
  /** Where the window is, in the pixels of the screen. */
  bounds: PixelRect;
  /** The window is one of Beekeeper's own (the bar, the settings, a question), which a task never works. */
  own: boolean;
  /**
   * The window lets every click through to what is behind it (an overlay, a mark): a click never lands in it, but it is
   * drawn all the same, so a picture of the screen shows it. Absent for a window that takes the clicks that reach it.
   */
  clickThrough?: boolean;
  /**
   * The window is always on top (the taskbar, a bar like Beekeeper's own): it lies over every window that is not, however
   * recently that one was in front. Absent for a window that is not.
   */
  topmost?: boolean;
  /**
   * A window of File Explorer that shows a folder. The process of File Explorer (`explorer.exe`) runs the desktop and the taskbars of Windows as well, which show no folder and are no program that
   * the user opened. Absent for every other window.
   */
  folder?: boolean;
  /** A window that is not shown because it is on another virtual desktop (the shell hides it). Absent for every other window. */
  otherDesktop?: boolean;
}

export interface WindowProbe {
  /** The window that gets a click at a pixel of the screen; null when that cannot be told. Never throws. */
  at(pixel: { x: number; y: number }, signal: AbortSignal): Promise<ProbedWindow | null>;
  /**
   * The windows that can be seen, the one on top first (a window that is hidden, minimised or off every screen is not
   * one; one that lets every click through is, marked as such: it is drawn, and a picture shows it); null when the
   * probe cannot tell. Never throws.
   */
  visible(signal: AbortSignal): Promise<readonly ProbedWindow[] | null>;
  /**
   * The windows that exist and are not drawn on the screen now (the opposite of `visible`): minimised, hidden by their program (one that sits in the tray) or on another desktop. It is for a program that has to tell a
   * window that was put away from one that is new, when it comes back; `wanted` says, by the name of the file of a program (lower case, as `app` tells it), which programs it wants to hear of, so that no other window
   * is looked into. A window whose place cannot be measured is left out. Null when the probe cannot tell. Absent: it cannot be told. Never throws.
   */
  notShown?(
    signal: AbortSignal,
    wanted?: (app: string) => boolean,
  ): Promise<readonly ProbedWindow[] | null>;
  /** The window in front, the one that gets the keys; null when that cannot be told. Never throws. */
  foreground(signal: AbortSignal): Promise<ProbedWindow | null>;
  /**
   * The window in front, read at once and not asked for: what a key that shows a window of Beekeeper's own has to see before that window takes the keys (a question that is waited for is answered after the window was shown). Null when
   * it cannot be told, or while the native library of the probe is not loaded (the first read starts the load). Absent: there is no such read. Never throws.
   */
  foregroundNow?(): ProbedWindow | null;
  /**
   * Gives the keys to a window that was listed, as the user does by clicking it, and says whether it is the window in
   * front afterwards. A handle that does not belong to the window that was listed any more (another process or another
   * program has it now) is left alone, as is one that `stillThere` says no to (asked right before the keys are given), and
   * so is every window once the signal is aborted: nothing is asked of Windows after a stop. Never throws.
   */
  activate(window: ProbedWindow, signal: AbortSignal, stillThere?: () => boolean): Promise<boolean>;
  /**
   * The program that a process runs, as the name of its file in lower case, the same name that a window of it is told by in
   * `app`; null when Windows will not say. It is for a process that has no window on the list: what a window shows that belongs
   * to another process than its own (a frame, a web view, a window that was put inside another) is told by the process, and the
   * rules for programs are held to that one too. Absent: no process can be told. Never throws.
   *
   * `since` is when the read that saw the process began, in milliseconds since 1970. The number of a process that ended goes to the
   * next program that starts, so that a process that began at or after `since` is not the one that was seen: it is told as nothing,
   * and so is one whose start Windows will not say. Absent: the process is told whenever it began.
   */
  program?(pid: number, signal: AbortSignal, since?: number): Promise<string | null>;
}

/** Where a place of a picture (a fraction of it) is on the screen, in pixels. */
export function pixelAt(at: Point, bounds: PixelRect): { x: number; y: number } {
  return {
    x: bounds.x + Math.round(at.x * Math.max(0, bounds.width - 1)),
    y: bounds.y + Math.round(at.y * Math.max(0, bounds.height - 1)),
  };
}

export function contains(bounds: PixelRect, pixel: { x: number; y: number }): boolean {
  return (
    pixel.x >= bounds.x &&
    pixel.y >= bounds.y &&
    pixel.x < bounds.x + bounds.width &&
    pixel.y < bounds.y + bounds.height
  );
}

/** Whether two rectangles share any pixel. */
export function overlaps(a: PixelRect, b: PixelRect): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

/**
 * The window on top at a pixel, from a list that has the one on top first; null when none covers it. A window that lets
 * every click through is passed over, as a click passes through it: the window beneath is the one that gets it.
 */
export function topAt(
  windows: readonly ProbedWindow[],
  pixel: { x: number; y: number },
): ProbedWindow | null {
  return (
    windows.find((window) => window.clickThrough !== true && contains(window.bounds, pixel)) ?? null
  );
}

/**
 * Whether it is the very same window, and not one that looks like it: the same handle of the same process, of the
 * same program, under the same title (a title that changed may fall under another rule).
 */
export function sameProbed(a: ProbedWindow, b: ProbedWindow): boolean {
  return (
    a.id === b.id &&
    a.pid === b.pid &&
    a.app === b.app &&
    a.title === b.title &&
    a.titleCut === b.titleCut &&
    a.own === b.own
  );
}
