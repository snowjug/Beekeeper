import { execFile } from 'node:child_process';
import { basename, join } from 'node:path';
import {
  Menu,
  nativeImage,
  Tray,
  type MenuItemConstructorOptions,
  type NativeImage,
} from 'electron';
import { failureForLog } from '@shared/failure';
import type { FocusView } from '@shared/hive/tools/focus/ipc';
import type { Logger } from '@shared/logger';
import { namedWakePhrase } from '@shared/wake/phrase';
import { formatClock } from './commands/timeparse';
import { parseTaskbarTheme, TASKBAR_THEME_QUERY_ARGS } from './taskbarTheme';
import { withDot } from './trayDot';

export type TrayState = 'idle' | 'listening' | 'armed';

export interface TrayActions {
  toggleAssistant(): void;
  openCircle(): void;
  captureScreen(): void;
  startDictation(): void;
  openNotes(): void;
  openTimers(): void;
  openSettings(): void;
  setStartWithWindows(enabled: boolean): void;
  checkForUpdates(): void;
  /** Ends focus mode (TO-16): the menu has the item while it is on, and only where there is a way to end it. */
  endFocus?(): void;
  /** Stops the task that works the screen (GU-02): the menu has the item while one does, and only where there is a way to stop it. */
  stopScreen?(): void;
  /** Ends the watching of a recording (LE-02): the menu has the item while one is on. */
  stopRecording?(): void;
  quit(): void;
}

export interface TrayDeps {
  assetsDir: string;
  actions: TrayActions;
  startWithWindows: () => boolean;
  assistantHotkey: () => string;
  /**
   * The phrase that the user chose for the wake word, as the settings keep it; empty is the built-in one. It is read every time
   * the tooltip is made, since a change of the settings rebuilds it (`refresh`). Missing: the built-in one.
   */
  wakePhrase?: () => string;
  /** Where focus mode stands (TO-16), asked every time the menu and the tooltip are made: while it is on they say when it ends. Missing: the tray knows of no focus mode. */
  focus?: () => FocusView;
  /** The time, for the hour at which focus ends. Default: `Date.now`. */
  now?: () => number;
  version: string;
  logger: Logger;
}

const LISTENING_FRAMES = 8;
const FRAME_INTERVAL_MS = 110;
/** What Windows shows of the hover text of a tray icon (its buffer holds 128 characters, one of them the end): the rest is cut off. */
const TOOLTIP_MAX = 127;

/** Reads the Windows *taskbar* theme (not the app theme): it decides which icon is legible. */
export function readTaskbarTheme(): Promise<'light' | 'dark'> {
  return new Promise((resolve) => {
    execFile(
      'reg.exe',
      [...TASKBAR_THEME_QUERY_ARGS],
      { windowsHide: true, timeout: 4000 },
      (error, stdout) => resolve(error ? 'dark' : parseTaskbarTheme(stdout)),
    );
  });
}

/**
 * Tray icon with three animated states (idle / listening / wake-word armed), light + dark taskbar
 * variants and the context menu from spec 4.8.
 */
export class TrayController {
  private tray: Tray | null = null;
  private state: TrayState = 'idle';
  private screen = false;
  private command = false;
  private recording = false;
  private theme: 'light' | 'dark' = 'dark';
  private frame = 0;
  private timer: NodeJS.Timeout | null = null;
  private readonly cache = new Map<string, NativeImage>();

  constructor(private readonly deps: TrayDeps) {}

  create(): void {
    this.tray = new Tray(this.icon());
    this.tray.on('click', () => this.deps.actions.toggleAssistant());
    this.tray.on('right-click', () => this.tray?.popUpContextMenu(this.buildMenu()));
    this.refresh();
  }

  setState(state: TrayState): void {
    if (state === this.state) return;
    this.state = state;
    this.stopAnimation();
    if (state === 'listening') this.startAnimation();
    this.refresh();
  }

  /** A task works the screen, or no longer does (GU-02): the icon carries a dot, and the hover text and the menu say so. It goes with whatever the icon shows of the microphone. */
  setScreenInUse(inUse: boolean): void {
    if (inUse === this.screen) return;
    this.screen = inUse;
    this.refresh();
  }

  /** A task runs the command of a project, or no longer does (AG-07c): the icon carries the dot, and the hover text and the menu say so and let the user stop it from anywhere. */
  setCommandRunning(running: boolean): void {
    if (running === this.command) return;
    this.command = running;
    this.refresh();
  }

  /** A recording is watching what the user does, or no longer is (LE-02): the icon carries the dot, and the hover text and the menu say so. */
  setRecording(recording: boolean): void {
    if (recording === this.recording) return;
    this.recording = recording;
    this.refresh();
  }

  setTaskbarTheme(theme: 'light' | 'dark'): void {
    if (theme === this.theme) return;
    this.theme = theme;
    this.refresh();
  }

  /** Rebuilds menu, tooltip and icon (hotkey, start-with-windows or theme changed). */
  refresh(): void {
    if (!this.tray) return;
    this.tray.setImage(this.icon());
    this.tray.setToolTip(this.tooltip());
    this.tray.setContextMenu(this.buildMenu());
  }

  /** What the tray currently shows (used by automated tests and diagnostics). */
  snapshot(): { created: boolean; state: TrayState; tooltip: string; iconMissing: boolean } {
    return {
      created: this.tray !== null && !this.tray.isDestroyed(),
      state: this.state,
      tooltip: this.tooltip(),
      iconMissing: this.icon().isEmpty(),
    };
  }

  destroy(): void {
    this.stopAnimation();
    this.tray?.destroy();
    this.tray = null;
  }

  private tooltip(): string {
    const suffix =
      this.state === 'listening'
        ? ' - listening'
        : this.state === 'armed'
          ? ` - listening for ${this.armedPhrase()}`
          : '';
    const until = this.focusUntil();
    const focus = until === null ? '' : ` - focus ${until}`;
    const screen = this.screen ? ' - using your screen' : '';
    const command = this.command ? ' - running a command' : '';
    const recording = this.recording ? ' - recording what you do' : '';
    const text = `Beekeeper ${this.deps.version} (${this.deps.assistantHotkey()})${suffix}${screen}${command}${recording}${focus}`;
    // The longest phrase beside a long hotkey does not fit: it is cut here, with a sign that it was, and not by Windows without one.
    return text.length <= TOOLTIP_MAX ? text : `${text.slice(0, TOOLTIP_MAX - 1)}\u2026`;
  }

  /** "until 4:20 PM" while focus mode is on (the hour is of the day, so that it stays right with no tick), or null. */
  private focusUntil(): string | null {
    const view = this.deps.focus?.();
    if (view === undefined || !view.active) return null;
    return `until ${formatClock(new Date(view.endsAt), new Date(this.deps.now?.() ?? Date.now()))}`;
  }

  /** What is listened for, in quotes. A phrase that cannot be one is not written: the tooltip takes no other text. */
  private armedPhrase(): string {
    const named = namedWakePhrase(this.deps.wakePhrase?.() ?? '');
    return named === null ? 'the wake phrase' : `"${named}"`;
  }

  private startAnimation(): void {
    this.timer = setInterval(() => {
      this.frame = (this.frame + 1) % LISTENING_FRAMES;
      this.tray?.setImage(this.icon());
    }, FRAME_INTERVAL_MS);
  }

  private stopAnimation(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.frame = 0;
  }

  private icon(): NativeImage {
    const name = this.state === 'listening' ? `listening-${this.frame}` : this.state;
    const file = join(this.deps.assetsDir, 'tray', `tray-${name}-${this.theme}.ico`);
    const plain = this.load(file);
    return this.screen || this.command || this.recording ? this.marked(file, plain) : plain;
  }

  private load(file: string): NativeImage {
    const cached = this.cache.get(file);
    if (cached) return cached;
    const image = nativeImage.createFromPath(file);
    // The name of the icon only: the folder of a per-user installation holds the Windows user name.
    if (image.isEmpty()) this.deps.logger.warn(`Tray icon missing: ${basename(file)}`);
    this.cache.set(file, image);
    return image;
  }

  /** The icon with the dot of a task that works the screen; a missing icon stays as it is. */
  private marked(file: string, plain: NativeImage): NativeImage {
    const key = `${file}+screen`;
    const cached = this.cache.get(key);
    if (cached) return cached;
    if (plain.isEmpty()) return plain;
    const { width, height } = plain.getSize();
    const image = nativeImage.createFromBitmap(withDot(plain.toBitmap(), width, height), {
      width,
      height,
    });
    this.cache.set(key, image);
    return image;
  }

  private buildMenu(): Menu {
    const { actions } = this.deps;
    const until = this.focusUntil();
    const focus: MenuItemConstructorOptions[] =
      until === null
        ? []
        : [
            { label: `Focus ${until}`, enabled: false },
            ...(actions.endFocus === undefined
              ? []
              : [{ label: 'End focus', click: () => actions.endFocus?.() }]),
            { type: 'separator' },
          ];
    const screen: MenuItemConstructorOptions[] =
      this.screen && actions.stopScreen !== undefined
        ? [
            {
              label: 'Stop the task that is using your screen',
              click: () => actions.stopScreen?.(),
            },
            { type: 'separator' },
          ]
        : [];
    const command: MenuItemConstructorOptions[] =
      this.command && actions.stopScreen !== undefined
        ? [
            { label: 'Stop the command that is running', click: () => actions.stopScreen?.() },
            { type: 'separator' },
          ]
        : [];
    const recording: MenuItemConstructorOptions[] =
      this.recording && actions.stopRecording !== undefined
        ? [
            { label: 'Stop recording what you do', click: () => actions.stopRecording?.() },
            { type: 'separator' },
          ]
        : [];
    return Menu.buildFromTemplate([
      ...screen,
      ...command,
      ...recording,
      { label: 'Open Beekeeper', click: () => actions.toggleAssistant() },
      { label: 'Circle to Search', click: () => actions.openCircle() },
      { label: 'Capture screen', click: () => actions.captureScreen() },
      { label: 'Dictate (type with your voice)', click: () => actions.startDictation() },
      { type: 'separator' },
      ...focus,
      { label: 'Notes', click: () => actions.openNotes() },
      { label: 'Timers', click: () => actions.openTimers() },
      { label: 'Settings', click: () => actions.openSettings() },
      { type: 'separator' },
      {
        label: 'Start with Windows',
        type: 'checkbox',
        checked: this.deps.startWithWindows(),
        click: (item) => this.chooseStartWithWindows(item.checked),
      },
      { label: 'Check for updates', click: () => actions.checkForUpdates() },
      { type: 'separator' },
      { label: 'Quit', click: () => actions.quit() },
    ]);
  }

  /**
   * The choice is kept when it can be. A settings file that another program has open cannot be written (`StoreLockedError`): the tray is not made to fail for it, and the menu is made
   * again from what is kept, so that the box is not left ticked for a choice that was not saved.
   */
  private chooseStartWithWindows(enabled: boolean): void {
    try {
      this.deps.actions.setStartWithWindows(enabled);
    } catch (error) {
      this.deps.logger.warn('The setting could not be saved', failureForLog(error));
      this.refresh();
    }
  }
}
