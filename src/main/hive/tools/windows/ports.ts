/**
 * What the arrangement of windows (TO-10) asks of the PC, as ports, so that all of it is tested against fakes that can fail at every step. The windows that can be seen, and which of them is in front,
 * are the window probe's (`WindowProbe`, shared with the screen tools); where a window is put, and how it was, is this one: a thin layer over user32 and dwmapi (`src/main/system/windowPlacer.ts`),
 * and the monitors are Electron's (`src/main/system/monitors.electron.ts`).
 */
import type { Monitor, Rect, Target, WindowState } from '@shared/hive/tools/windows/types';

/** A window as it is named to the PC: its handle (as text) and the process that it belongs to. A handle that has gone to another process since is not the window that was meant. */
export interface WindowKey {
  id: string;
  pid: number;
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
  /** The handle belongs to another process than the one that was meant: it is not the window that was looked at. */
  | 'not-the-same'
  /** Windows refused (a program that runs with more rights than Beekeeper, or a window that does not take a place). */
  | 'refused'
  /** The window did not end up where it was put (a minimum or maximum size, or a program that places itself): `standing` says where it is. */
  | 'not-where-put'
  /** A stop came between two steps: what was done is left as it is. */
  | 'stopped'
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
  /** How a window stands; null when it is gone, is not of that process, or cannot be asked about. Never rejects. */
  read(window: WindowKey): Promise<Standing | null>;
  /**
   * Puts a window where `target` says and says how it stands after. A window that is minimized or maximized is restored first when it is given a place. Nothing is asked of Windows
   * after the signal is aborted. Never rejects.
   */
  place(window: WindowKey, target: Target, signal: AbortSignal): Promise<PlaceOutcome>;
  /** Puts a window as it was when `token` was made (its state and its place). Never rejects. */
  restore(window: WindowKey, token: string, signal: AbortSignal): Promise<PlaceOutcome>;
}

/** The monitors that are connected, with the part of each that is free of the taskbar. Empty when they cannot be told. Never throws. */
export type MonitorsPort = () => readonly Monitor[];
