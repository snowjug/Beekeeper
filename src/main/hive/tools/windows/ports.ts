/**
 * What the arrangement of windows (TO-10) asks of the PC, as ports, so that all of it is tested against fakes that can fail at every step. The windows that can be seen, and which of them is in front,
 * are the window probe's (`WindowProbe`, shared with the screen tools); where a window is put, and how it was, is this one: a thin layer over user32 and dwmapi (`src/main/system/windowPlacer.ts`),
 * and the monitors are Electron's (`src/main/system/monitors.electron.ts`).
 */
import type { Monitor, Rect, Target, WindowState } from '@shared/hive/tools/windows/types';

/**
 * A window as it is named to the PC: its handle (as text) and the process that it belongs to. A handle that has gone to another process since is not the window that was meant, and neither is a window of the
 * same process that was given the handle since, which only its mark tells (see `WindowPlacerPort.mark`).
 */
export interface WindowKey {
  id: string;
  pid: number;
  /** The mark that `mark` put on the window. Absent for a window that was not marked, or takes no mark (one of a program that runs with more rights): it is told by its handle and process then. */
  mark?: number;
}

/** How a window stands. */
export interface Standing {
  state: WindowState;
  /**
   * The frame that is seen, in physical pixels. Only a window that is in its normal state has one that means something: for a window that is minimized or maximized it is
   * what Windows says and is not to be relied on.
   */
  frame: Rect;
  /** The window has a frame that can be dragged to give it another size. */
  resizable: boolean;
  /**
   * The window has a button in the taskbar, which is where a person brings a minimized window back from. A window that is owned by another (a dialog, which blocks its owner while it is open) or is a tool window has none:
   * minimizing it would hide what a person has to answer, with no way back that they can see. Focus mode never minimizes such a window.
   */
  recoverable: boolean;
  /** What puts the window back as it is (its state and its place), opaque to everybody but the port that made it. */
  token: string;
}

export type PlaceFailure =
  /** The window is gone. */
  | 'gone'
  /** The handle belongs to another process than the one that was meant, or to another window of it that has not the mark: it is not the window that was looked at. */
  | 'not-the-same'
  /** Windows refused (a program that runs with more rights than Beekeeper, or a window that does not take a place). */
  | 'refused'
  /** The window did not end up where it was put (a minimum or maximum size, or a program that places itself): `standing` says where it is. */
  | 'not-where-put'
  /** A stop came between two steps: what was done is left as it is. */
  | 'stopped'
  /** The caller's rules keep it from the window now (`mayChange` said no): nothing more was asked of Windows, and what was done is left as it is. */
  | 'blocked'
  /** The PC could not be asked. */
  | 'failed';

export type PlaceOutcome =
  { ok: true; standing: Standing } | { ok: false; reason: PlaceFailure; standing?: Standing };

export interface WindowPlacerPort {
  /**
   * The window in front right now, asked of Windows at once and not later: it is asked before the bar is shown, which is the last moment at which what was in front is the window that the user
   * means by "this window". Null when none can be told, and until the native module is loaded. It is not filtered: Beekeeper's own windows are told as they are.
   */
  foregroundNow(): WindowKey | null;
  /** How a window stands; null when it is gone, is not of that process (or has not the mark of the key), or cannot be asked about. Never rejects. */
  read(window: WindowKey): Promise<Standing | null>;
  /**
   * Puts a mark on a window, so that a window that is given its handle later is not taken for it, and gives the key with the mark; the key without one when the window is gone, is another one or takes no
   * mark. Everybody that holds a window shares its mark, and each mark that is given is to be let go with `unmark`. Never throws.
   */
  mark(window: WindowKey): WindowKey;
  /** Lets go of the mark of a key: it is taken off the window when nobody holds it any more. Never throws. */
  unmark(window: WindowKey): void;
  /** Whether the window of a key is there and is the one that it names (its process, and its mark when it has one). Never throws. */
  isThere(window: WindowKey): boolean;
  /** The caption of the window of a key as it is now, and whether it was cut; null when it cannot be told (the window is gone or another one, or has no caption that can be read). Never throws. */
  titleOf(window: WindowKey): { title: string; titleCut: boolean } | null;
  /**
   * Puts a window where `target` says and says how it stands after. A window that is minimized or maximized is restored first when it is given a place. Nothing is asked of Windows
   * after the signal is aborted. `mayChange`, when it is given, is asked right before each call that changes the window, after any wait that came before it, and no such call is made once it says no. Never rejects.
   */
  place(
    window: WindowKey,
    target: Target,
    signal: AbortSignal,
    mayChange?: () => boolean,
  ): Promise<PlaceOutcome>;
  /** Puts a window as it was when `token` was made (its state and its place). Never rejects. */
  restore(window: WindowKey, token: string, signal: AbortSignal): Promise<PlaceOutcome>;
  /**
   * Asks the window of a key to close, as its close button does (a program with unsaved work asks about it), without waiting for it; false when the window is gone, is another one, or Windows refuses (a program that
   * runs with more rights). Never throws.
   */
  close(window: WindowKey): boolean;
}

/** The monitors that are connected, with the part of each that is free of the taskbar. Empty when they cannot be told. Never throws. */
export type MonitorsPort = () => readonly Monitor[];
