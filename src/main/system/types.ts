/**
 * Windows integration surface used by commands. The real implementation lives in
 * src/main/system and talks to PowerShell / WMI / the shell through execFile with
 * argument arrays only. Tests inject fakes.
 */

export type SystemErrorCode =
  'unsupported' | 'failed' | 'not-found' | 'timeout' | 'invalid-argument';

export class SystemError extends Error {
  constructor(
    readonly code: SystemErrorCode,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'SystemError';
  }
}

/**
 * A screenshot was written for a request that ended (it was stopped, or the write failed half way) and could not be
 * taken away again: it is on the disk, at `path`, and the user is told so, whatever else a stopped request says.
 */
export class ScreenshotLeftBehind extends SystemError {
  constructor(
    readonly path: string,
    cause: unknown,
  ) {
    super('failed', `The picture could not be taken away again, so it is still at ${path}.`, {
      cause,
    });
    this.name = 'ScreenshotLeftBehind';
  }
}

export interface InstalledApp {
  /** Display name, e.g. "Visual Studio Code". */
  name: string;
  /** Normalised lower-case name used for matching. */
  key: string;
  kind: 'shortcut' | 'uwp' | 'builtin';
  /** .lnk path (shortcut), AppUserModelID (uwp) or a fixed whitelisted target (builtin). */
  target: string;
  /**
   * For a shortcut: the program that it starts, as the rules for apps name programs (no folder, no ".exe", lower case),
   * told from where it leads and not from what it is called. Null when that is not known (the shortcut cannot be read, or
   * it leads to a folder or a document); absent where shortcuts are not looked into. For a built-in app: the program whose
   * windows it shows, as its entry of the catalog says it (absent where another program draws them, a console). Absent for
   * a packaged app, whose program is not read.
   */
  program?: string | null;
  /**
   * For a shortcut: true when it opens something in the program that it starts (a document, a folder, a web app of a
   * browser) and not the program itself. Absent otherwise.
   */
  opensContent?: boolean;
  /**
   * For a shortcut: true when where it leads does not tell what it runs: the program takes it from its arguments (File
   * Explorer itself, a script host, a shell), or a shell runs the file that it leads to (a batch file). Absent otherwise.
   */
  opaque?: boolean;
  /**
   * True when the list of apps left out another of the same name and kind that leads elsewhere (the same shortcut in the
   * user's Start menu and in the one of all users): what was decided about the name cannot tell the two apart.
   */
  twin?: boolean;
}

export interface AppMatch {
  app: InstalledApp;
  /** 0..1 */
  score: number;
  /**
   * Set by `findApps` for a shortcut that starts a program that the name stands for and is not that app (a web app of a
   * browser for "chrome"): it is not to be taken in the place of the app.
   */
  substitute?: boolean;
}

export interface RunningProcess {
  pid: number;
  /** Process image name without extension, e.g. "notepad". */
  name: string;
  /** Main window title (may be empty). */
  title: string;
}

export interface CloseAppResult {
  /** needs-force: windows were asked to close but are still running. */
  status: 'closed' | 'not-running' | 'needs-force';
  processes: RunningProcess[];
}

/** A process as it is told from another: its id alone is not enough, since an id is used again for another program. */
export interface ProcessIdentity {
  pid: number;
  /** Process image name without extension, as in `RunningProcess`. */
  name: string;
}

export interface OpenApps {
  /** The running processes that closing the name would close; empty when none runs, or the only one is part of Windows. */
  processes: RunningProcess[];
}

export type SettingsPage = 'wifi' | 'bluetooth' | 'display' | 'sound';

export interface VolumeState {
  /** 0-100 */
  percent: number;
  muted: boolean;
  /** The playback device that it was read from, as Windows names it; a volume is its own on each. */
  device?: string;
}

export interface BatteryInfo {
  hasBattery: boolean;
  /** 0-100, undefined without a battery. */
  percent?: number;
  charging: boolean;
  onAc: boolean;
  minutesRemaining?: number;
}

export interface SystemInfoData {
  os: string;
  cpu: { name: string; cores: number; usagePercent: number };
  memory: { totalBytes: number; usedBytes: number; usagePercent: number };
  disk: { drive: string; totalBytes: number; freeBytes: number; usagePercent: number };
  uptimeSeconds: number;
}

export interface ScreenshotResult {
  /** Absolute path of the PNG in Pictures\Beekeeper. */
  path: string;
  width: number;
  height: number;
  /** The display that it was taken of, when it is told. */
  display?: number;
}

/**
 * The caller's last look before something is done on this PC (a file is written, a program is started or ended): it throws
 * to say no, and nothing is done then. `changedAlready` is true when the call has already changed something before this
 * look (a program was ended, a kept picture was taken away), so that a no after that is told as the refusal that it is and
 * not as a call that changed nothing.
 */
export type LastLook = (changedAlready: boolean) => void;

/** What can be asked of what plays. */
export type MediaAction = 'play' | 'pause' | 'stop' | 'next' | 'previous';

/** What came of it: done, nothing there to play or pause, or the player did not take it. */
export type MediaOutcome = 'done' | 'nothing' | 'refused';

export interface SystemApi {
  // --- media ------------------------------------------------------------------
  /**
   * Plays, pauses, stops or skips what has the media session of Windows. Stop, next and previous are keys, which tell
   * nothing: they are done once they are pressed.
   */
  controlMedia(action: MediaAction, signal?: AbortSignal): Promise<MediaOutcome>;

  // --- apps -----------------------------------------------------------------
  /**
   * Fuzzy-matches installed apps (Start Menu shortcuts, UWP apps) plus built-in aliases. Best first. `indexedOnly` answers from what is listed by now, without waiting for the packaged
   * apps (which are listed after the others).
   */
  findApps(query: string, limit?: number, options?: { indexedOnly?: boolean }): Promise<AppMatch[]>;
  /** Waits (at most `waitMs`) until the packaged apps are part of what `findApps` looks in; false when they are not yet. */
  packagedAppsListed?(waitMs: number): Promise<boolean>;
  /**
   * The installed apps that start a program, told by what each starts and never by what it is called: a shortcut of the Start menu by where it leads, a built-in app by the program that shows its windows, a packaged app by the
   * programs that its name stands for. `program` is the name of the program's file ("winword", and "WINWORD.EXE" is the same), as a window of it has: it is no name of an app, and `findApps` does not find an app by it. The one
   * whose own name fits the program best first (a browser has a shortcut for each web app that it made, and all of them start the browser); none when no app is told to start it.
   */
  findAppsByProgram(program: string, limit?: number): Promise<AppMatch[]>;
  /**
   * Launches an app previously returned by findApps. Arbitrary paths are never launched. A `signal` that aborts
   * before the program is started stops the call, which then rejects with the reason and starts nothing; one that aborts
   * while the launcher that hands the program to Windows is still waited for ends that launcher, with the same result.
   * `lastLook` is the caller's last look, asked right before the program is started (after what was checked of it): it
   * throws to say no, and the call then rejects with what it threw, and starts nothing.
   */
  launchApp(app: InstalledApp, signal?: AbortSignal, lastLook?: LastLook): Promise<void>;
  /**
   * The running processes that `closeApp(query)` would close, found as it finds them (the same windows and the same
   * choice) and closing nothing. A task is held to the rules for these programs, and not for the name that was said: a
   * name that comes close to a password manager, or that ends the title of its window, is a request to close that
   * program (a terminal, a browser or Explorer is never taken by a title). A `signal` that aborts stops the call.
   */
  findOpenApps(query: string, signal?: AbortSignal): Promise<OpenApps>;
  /**
   * Gracefully closes windows of apps matching `query`. With `force`, kills what remains. A `signal` that aborts
   * before a window is asked to close, or before a program is ended, stops the call: it rejects with the reason and
   * closes or ends nothing more. With `only`, nothing is closed or ended that is not one of those processes (the same
   * id and the same name): when the name has come to mean another one by now, nothing is closed and the call rejects.
   * `lastLook` is the caller's last look, asked after the windows were listed and as the last thing before windows are
   * asked to close, and before each program that is ended: it throws to say no, and the call then rejects with what it
   * threw and closes or ends nothing more (`changedAlready` says that a program was ended before). With `exact`, only a
   * program that has the name as it is given is meant, not one whose name is like it (what was said aloud).
   */
  closeApp(
    query: string,
    options?: {
      force?: boolean;
      signal?: AbortSignal;
      only?: readonly ProcessIdentity[];
      lastLook?: LastLook;
      exact?: boolean;
    },
  ): Promise<CloseAppResult>;

  // --- shell ----------------------------------------------------------------
  // Every call below that changes something or starts something takes a `signal` as its last argument. It is looked at
  // again right before the program or the helper is started, and it ends the helper or the program when it aborts
  // (PowerShell takes a while to start, and what is changed comes at the end of that): the call then rejects with the
  // reason and has changed nothing more.
  openSettingsPage(page: SettingsPage, signal?: AbortSignal): Promise<void>;
  lockWorkstation(signal?: AbortSignal): Promise<void>;
  emptyRecycleBin(signal?: AbortSignal): Promise<void>;
  power(action: 'shutdown' | 'restart' | 'sleep', signal?: AbortSignal): Promise<void>;
  /** Returns the theme that is active after the change. */
  setDarkMode(mode: 'dark' | 'light' | 'toggle', signal?: AbortSignal): Promise<'dark' | 'light'>;
  /**
   * A stop that comes while the screen is being captured saves nothing. `lastLook` is the caller's last look, asked after
   * the capture and as the last thing before the folder is made and before each write: it throws to say no, and then
   * nothing is written and the call fails as it threw (a request held to read-only mode, which can be switched on while
   * the screen is captured). A picture of an earlier request that could not be taken away then is taken away only after
   * this request has written its own, and the look is asked before each (told that something was changed already): a no
   * there only leaves it kept, and the picture that was written stands.
   */
  takeScreenshot(signal?: AbortSignal, lastLook?: LastLook): Promise<ScreenshotResult>;

  // --- audio / display ------------------------------------------------------
  getVolume(): Promise<VolumeState>;
  setVolume(percent: number, signal?: AbortSignal): Promise<VolumeState>;
  /** Positive or negative percentage-point change, clamped to 0-100. */
  adjustVolume(deltaPercent: number, signal?: AbortSignal): Promise<VolumeState>;
  setMuted(muted: boolean, signal?: AbortSignal): Promise<VolumeState>;
  /** Puts the level and the mute back as they were, on the device that they were read from, in one call that lets nothing be heard in between. */
  restoreVolume(state: VolumeState, signal?: AbortSignal): Promise<VolumeState>;
  /** null when the display does not support software brightness (desktop monitors). */
  getBrightness(): Promise<number | null>;
  /** Throws SystemError('unsupported') on displays without brightness control. */
  setBrightness(percent: number, signal?: AbortSignal): Promise<number>;

  // --- info -----------------------------------------------------------------
  getBattery(): Promise<BatteryInfo>;
  getSystemInfo(): Promise<SystemInfoData>;
}
