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
   * it leads to a folder or a document); absent where shortcuts are not looked into, and for the other kinds, whose
   * program the name tells.
   */
  program?: string | null;
}

export interface AppMatch {
  app: InstalledApp;
  /** 0..1 */
  score: number;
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

export type SettingsPage = 'wifi' | 'bluetooth' | 'display' | 'sound';

export interface VolumeState {
  /** 0-100 */
  percent: number;
  muted: boolean;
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
}

export interface SystemApi {
  // --- apps -----------------------------------------------------------------
  /** Fuzzy-matches installed apps (Start Menu shortcuts, UWP apps) plus built-in aliases. Best first. */
  findApps(query: string, limit?: number): Promise<AppMatch[]>;
  /**
   * Launches an app previously returned by findApps. Arbitrary paths are never launched. A `signal` that aborts
   * before the program is started stops the call, which then rejects with the reason and starts nothing.
   */
  launchApp(app: InstalledApp, signal?: AbortSignal): Promise<void>;
  /**
   * Gracefully closes windows of apps matching `query`. With `force`, kills what remains. A `signal` that aborts
   * before a window is asked to close, or before a program is ended, stops the call: it rejects with the reason and
   * closes or ends nothing more.
   */
  closeApp(
    query: string,
    options?: { force?: boolean; signal?: AbortSignal },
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
  /** A stop that comes while the screen is being captured saves nothing. */
  takeScreenshot(signal?: AbortSignal): Promise<ScreenshotResult>;

  // --- audio / display ------------------------------------------------------
  getVolume(): Promise<VolumeState>;
  setVolume(percent: number, signal?: AbortSignal): Promise<VolumeState>;
  /** Positive or negative percentage-point change, clamped to 0-100. */
  adjustVolume(deltaPercent: number, signal?: AbortSignal): Promise<VolumeState>;
  setMuted(muted: boolean, signal?: AbortSignal): Promise<VolumeState>;
  /** null when the display does not support software brightness (desktop monitors). */
  getBrightness(): Promise<number | null>;
  /** Throws SystemError('unsupported') on displays without brightness control. */
  setBrightness(percent: number, signal?: AbortSignal): Promise<number>;

  // --- info -----------------------------------------------------------------
  getBattery(): Promise<BatteryInfo>;
  getSystemInfo(): Promise<SystemInfoData>;
}
