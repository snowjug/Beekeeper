/**
 * What the tools that work the screen need of the engine that does it, as a port: the real one is a sidecar program
 * (DeskDive) behind a JSON-RPC pipe, the tests' one is a few lines of fake. Nothing in `src/main/hive` starts a
 * process or touches the screen: it asks the port, after the gate has allowed it.
 */
import type { DesktopAction, EngineState, ScreenView, Shape } from '@shared/hive/drive';

/** Why the engine could not do what it was asked. */
export type DesktopFailure =
  /** The engine is not installed, not started or gone. */
  | 'unavailable'
  /** The user took over (moved the mouse, pressed a key) and the engine paused itself. */
  | 'paused'
  /** The user stopped it (Esc twice, Stop). */
  | 'stopped'
  /** The engine holds a step until the user confirms it on the screen. */
  | 'reviewing'
  /** The engine refused the request. */
  | 'rejected'
  /** It did not answer in time. */
  | 'timeout'
  /** It died while it was asked. */
  | 'crashed';

export class DesktopError extends Error {
  constructor(
    readonly code: DesktopFailure,
    message: string,
  ) {
    super(message);
    this.name = 'DesktopError';
  }
}

export interface ObserveOptions {
  /** Only which window is in front: the picture may be as small as the engine can make it. */
  small?: boolean;
  /**
   * Which monitor to look at, by a name a look listed: the picture shows that monitor alone, and what is done
   * afterwards lands on it. Absent: the whole screen, every monitor together in one picture.
   */
  monitor?: string;
}

/**
 * What came of an action: it was done, or the engine holds it until the user confirms it on the screen themselves
 * (a step that looks destructive to the engine), which nothing here can do for them.
 */
export type ActResult = 'done' | 'held';

/**
 * Where the engine's session stood when a task began, as far as the user's stops and takeovers go: its state, and which
 * stop or takeover of it that was (`DesktopPort.interruptions`; null when that could not be told).
 */
export interface EngineStart {
  state: EngineState;
  interruptions: string | null;
}

export interface DesktopPort {
  /** Looks at the screen. Throws a `DesktopError`. */
  observe(signal: AbortSignal, options?: ObserveOptions): Promise<ScreenView>;
  /** Does one thing on the screen. Throws a `DesktopError`. */
  act(action: DesktopAction, signal: AbortSignal): Promise<ActResult>;
  /** Draws marks over the screen, replacing the ones that were there; an empty list clears them. */
  show(shapes: readonly Shape[], signal: AbortSignal): Promise<void>;
  /** What state the engine's session is in. */
  state(signal: AbortSignal): Promise<EngineState>;
  /**
   * What state the session is in, without starting anything: null when the engine is not running or does not
   * answer. For watching while a task works: a probe that fails is no news, and counts as nothing.
   */
  peek?: (signal: AbortSignal) => Promise<EngineState | null>;
  /**
   * Which stop or takeover of the session it is in, as of what was last heard of it: a value that is only compared. It
   * is the same for as long as the user has not stopped or taken over the session again, and another once they have, even
   * when the state is the same again (a session that was stopped is stopped once more by a second double Escape). Null
   * when it cannot be told: nothing was heard of the session, or the program that said it is gone.
   */
  interruptions?: () => string | null;
  /**
   * Ends the engine's program while nothing needs it, and starts nothing: the next call starts it afresh. A program
   * that is started afresh has not looked at anything, so this is for when no task works the screen.
   */
  release?: () => void;
  /**
   * Lets a session that was stopped or paused (the user took over) go on. With `only`, the value that `interruptions` said
   * when the stop or takeover to be undone was seen: a session that is in another one, or that the user stops or takes over
   * again while the program is asked, is left stopped (or put back to stopped), and the call fails as stopped.
   */
  resume(signal: AbortSignal, only?: string): Promise<void>;
  /** Stops everything the engine does and lets go of every key and button it holds. Never throws. */
  stop(): Promise<void>;
}

/** One word that OCR read on a picture, and where it is in that picture, in the pixels of the picture. */
export interface ScreenWord {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Which line of the picture it was read on, when the reading tells. */
  line?: number;
}

/** A place of a picture, in its pixels. */
export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Paints the boxes over a picture (a PNG in base64) of the size that its words were read at, opaque: null when the picture is not of that size or cannot be painted, and then it goes to no model.
 * Handed in by `app.ts` (it needs Electron).
 */
export type PictureCover = (
  png: string,
  size: { width: number; height: number },
  boxes: readonly Box[],
) => Promise<string | null>;

/** The words of a picture where they are, and how big the picture is, in pixels. */
export interface ScreenReading {
  width: number;
  height: number;
  /** In reading order. */
  words: readonly ScreenWord[];
}

/** Text that is on the screen, read from a picture of it. */
export interface ScreenTextPort {
  read(png: string, signal: AbortSignal): Promise<string>;
  /**
   * The same words with where each of them is: what a step is judged by besides what the model says it does. The
   * reading of one picture is the one `read` made; null when the words could not be read. Absent: they cannot be told.
   */
  find?(png: string, signal: AbortSignal): Promise<ScreenReading | null>;
  /**
   * Lets go of the last picture that was read and of what was read from it: they are kept only to serve the two questions
   * about one picture with one reading, and not a moment longer than the task they belong to.
   */
  release?(): void;
}
