import { release } from 'node:os';
import { join } from 'node:path';
import {
  BrowserWindow,
  nativeTheme,
  type BrowserWindowConstructorOptions,
  type WebContents,
} from 'electron';
import { failureForLog, listed } from '@shared/failure';
import { canReceive, type EventChannel } from '@shared/ipc/channels';
import type { EventPayload } from '@shared/ipc/schemas';
import type { Logger } from '@shared/logger';
import { APP_ORIGIN, ROLE_PAGE, WINDOW_ROLES, type WindowRole } from '@shared/windows';
import { payloadFor } from '../ipc/settingsViewFor';
import type { AppPaths } from '../paths';
import { backdropFor, parseWindowsBuild, type BackdropMaterial } from './material';

export interface WindowManagerDeps {
  paths: AppPaths;
  logger: Logger;
  dev: boolean;
  /** Vite dev server origin, e.g. http://localhost:5173 */
  devOrigin: string | null;
}

type Pending = Array<() => void>;

/** A window that is one of many of its role (a pinned screenshot): `pending` holds what waits for its page to load, and is null once it has. */
interface Extra {
  role: WindowRole;
  pending: Pending | null;
}

/**
 * A see-through window that shows only what its page paints. Windows 11 would otherwise draw a
 * shadow (thick frame), rounded corners and the user's accent colour as a border round it, which
 * shows as a box.
 */
const SEE_THROUGH: BrowserWindowConstructorOptions = {
  frame: false,
  transparent: true,
  backgroundColor: '#00000000',
  hasShadow: false,
  thickFrame: false,
  roundedCorners: false,
  accentColor: false,
};

/** What Electron says when the process of a page is gone: the log is given one of these, never a word that was made up. */
const RENDERER_GONE_REASONS = [
  'clean-exit',
  'abnormal-exit',
  'killed',
  'crashed',
  'oom',
  'launch-failed',
  'integrity-failure',
  'memory-eviction',
] as const;

/**
 * Owns every BrowserWindow. Windows are created lazily (or pre-created hidden for instant show),
 * always with the hardened webPreferences, and are looked up by role. Messages sent before a page
 * finished loading are queued and flushed on `did-finish-load`.
 */
export class WindowManager {
  private readonly windows = new Map<WindowRole, BrowserWindow>();
  private readonly loaded = new Set<WindowRole>();
  private readonly queues = new Map<WindowRole, Pending>();
  private readonly roleByContents = new Map<number, WindowRole>();
  private readonly extras = new Map<BrowserWindow, Extra>();
  private readonly goneListeners = new Set<(role: WindowRole) => void>();
  readonly osBuild = parseWindowsBuild(release());

  constructor(private readonly deps: WindowManagerDeps) {}

  /** Calls `listener` when the page of a window is gone (its process died or it closed): what is sent to it goes nowhere. */
  onGone(listener: (role: WindowRole) => void): () => void {
    this.goneListeners.add(listener);
    return () => {
      this.goneListeners.delete(listener);
    };
  }

  private gone(role: WindowRole): void {
    for (const listener of this.goneListeners) listener(role);
  }

  materialFor(role: WindowRole): BackdropMaterial {
    return backdropFor(role, this.osBuild);
  }

  urlFor(role: WindowRole, query = ''): string {
    const base = this.deps.devOrigin ?? APP_ORIGIN;
    return `${base}/${ROLE_PAGE[role]}/index.html${query ? `?${query}` : ''}`;
  }

  get(role: WindowRole): BrowserWindow | undefined {
    const win = this.windows.get(role);
    return win && !win.isDestroyed() ? win : undefined;
  }

  roleOf(contents: WebContents): WindowRole | null {
    return this.roleByContents.get(contents.id) ?? null;
  }

  isLoaded(role: WindowRole): boolean {
    return this.loaded.has(role);
  }

  /** Returns the window for `role`, creating (hidden) and loading it when needed. */
  ensure(role: WindowRole, query = ''): BrowserWindow {
    const existing = this.get(role);
    if (existing) return existing;

    const win = new BrowserWindow(this.optionsFor(role));
    // Making a window can run other events before it returns (a nested message loop), and one of them may have asked for
    // this role: that window is the one that stays, or what is sent would go to a second one that nobody sees.
    const meanwhile = this.get(role);
    if (meanwhile) {
      win.destroy();
      return meanwhile;
    }
    this.windows.set(role, win);
    this.roleByContents.set(win.webContents.id, role);
    // A new window has loaded nothing, also when the one before it was destroyed and its `closed` has not been told yet.
    this.loaded.delete(role);
    const contentsId = win.webContents.id;

    // What a window that was replaced says afterwards (its process ending, a late load) is not of the one that took its place.
    const current = (): boolean => this.windows.get(role) === win;
    win.webContents.on('did-finish-load', () => {
      if (!current()) return;
      this.loaded.add(role);
      const queue = this.queues.get(role) ?? [];
      this.queues.delete(role);
      for (const flush of queue) flush();
    });
    win.webContents.on('render-process-gone', (_event, details) => {
      if (!current()) return;
      this.deps.logger.error(
        `Renderer for ${role} gone`,
        listed(details.reason, RENDERER_GONE_REASONS),
      );
      this.loaded.delete(role);
      this.gone(role);
    });
    win.on('unresponsive', () => this.deps.logger.warn(`Window ${role} is unresponsive`));
    win.on('closed', () => {
      this.roleByContents.delete(contentsId);
      if (!current()) return;
      this.windows.delete(role);
      this.loaded.delete(role);
      this.queues.delete(role);
      this.gone(role);
    });

    void win.loadURL(this.urlFor(role, query)).catch((error: unknown) => {
      this.deps.logger.error(`Failed to load the ${role} window`, failureForLog(error));
    });
    return win;
  }

  /**
   * Sends an event to one window (queued while its page is still loading). The settings view goes as the part of it that the
   * window is given, whoever sends it: this is the one place that every event passes.
   */
  send<C extends EventChannel>(role: WindowRole, channel: C, payload: EventPayload<C>): void {
    if (!canReceive(role, channel)) return;
    const win = this.get(role);
    if (!win) return;
    const deliver = this.delivery(win, role, channel, payload);
    if (deliver === null) return;
    if (this.loaded.has(role)) {
      deliver();
      return;
    }
    const queue = this.queues.get(role) ?? [];
    queue.push(deliver);
    this.queues.set(role, queue);
  }

  /** Sends an event to every existing window that is allowed to receive it, the windows of a role that exists many times among them. */
  broadcast<C extends EventChannel>(channel: C, payload: EventPayload<C>): void {
    for (const role of WINDOW_ROLES) this.send(role, channel, payload);
    for (const [win, extra] of this.extras) {
      if (!canReceive(extra.role, channel)) continue;
      const deliver = this.delivery(win, extra.role, channel, payload);
      if (deliver === null) continue;
      if (extra.pending === null) deliver();
      else extra.pending.push(deliver);
    }
  }

  /** What sends an event to one window, with the part of it that the role is given; null when that part cannot be made. */
  private delivery<C extends EventChannel>(
    win: BrowserWindow,
    role: WindowRole,
    channel: C,
    payload: EventPayload<C>,
  ): (() => void) | null {
    let given: unknown;
    try {
      given = payloadFor(channel, role, payload);
    } catch (error) {
      this.deps.logger.error(
        `Refused to send ${channel} to the ${role} window`,
        failureForLog(error),
      );
      return null;
    }
    return () => {
      if (!win.isDestroyed()) win.webContents.send(channel, given);
    };
  }

  destroy(role: WindowRole): void {
    const win = this.get(role);
    if (win) win.destroy();
  }

  /**
   * Creates one more window of a role that may exist many times (pinned screenshots). It gets the
   * hardened webPreferences and the role's preload; its events are sent with `webContents.send`.
   */
  createExtra(
    role: WindowRole,
    options: BrowserWindowConstructorOptions = {},
    query = '',
  ): BrowserWindow {
    const base = this.optionsFor(role);
    const win = new BrowserWindow({
      ...base,
      ...options,
      webPreferences: base.webPreferences ?? {},
    });
    const contentsId = win.webContents.id;
    this.roleByContents.set(contentsId, role);
    const extra: Extra = { role, pending: [] };
    this.extras.set(win, extra);
    win.webContents.on('did-finish-load', () => {
      const pending = extra.pending ?? [];
      extra.pending = null;
      for (const flush of pending) flush();
    });
    win.on('closed', () => {
      this.extras.delete(win);
      this.roleByContents.delete(contentsId);
    });
    win.on('unresponsive', () => this.deps.logger.warn(`Window ${role} is unresponsive`));
    void win.loadURL(this.urlFor(role, query)).catch((error: unknown) => {
      this.deps.logger.error(`Failed to load an extra ${role} window`, failureForLog(error));
    });
    return win;
  }

  destroyAll(): void {
    for (const role of WINDOW_ROLES) this.destroy(role);
    for (const win of [...this.extras.keys()]) if (!win.isDestroyed()) win.destroy();
  }

  /** Resolves once the role's page has loaded (immediately when it already did). */
  whenLoaded(role: WindowRole): Promise<void> {
    if (this.loaded.has(role)) return Promise.resolve();
    return new Promise((resolve) => {
      const queue = this.queues.get(role) ?? [];
      queue.push(resolve);
      this.queues.set(role, queue);
    });
  }

  private optionsFor(role: WindowRole): BrowserWindowConstructorOptions {
    const dark = nativeTheme.shouldUseDarkColors;
    const common: BrowserWindowConstructorOptions = {
      show: false,
      title: 'Beekeeper',
      autoHideMenuBar: true,
      webPreferences: {
        preload: join(this.deps.paths.preloadDir, `${role}.js`),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false,
        spellcheck: false,
        devTools: this.deps.dev,
        // Only the wake-word worker must keep running while hidden.
        backgroundThrottling: role !== 'worker',
      },
    };

    switch (role) {
      case 'assistant':
        return {
          ...common,
          ...SEE_THROUGH,
          width: 784,
          height: 600,
          resizable: false,
          minimizable: false,
          maximizable: false,
          fullscreenable: false,
          skipTaskbar: true,
          alwaysOnTop: true,
        };
      case 'circle':
        return {
          ...common,
          frame: false,
          transparent: true,
          backgroundColor: '#00000000',
          resizable: false,
          movable: false,
          minimizable: false,
          maximizable: false,
          fullscreenable: false,
          skipTaskbar: true,
          alwaysOnTop: true,
          hasShadow: false,
        };
      case 'edgeGlow':
        return {
          ...common,
          ...SEE_THROUGH,
          resizable: false,
          movable: false,
          minimizable: false,
          maximizable: false,
          fullscreenable: false,
          focusable: false,
          skipTaskbar: true,
          alwaysOnTop: true,
        };
      case 'settings':
        return {
          ...common,
          title: 'Beekeeper Settings',
          width: 1020,
          height: 720,
          minWidth: 780,
          minHeight: 560,
          ...this.framedOptions(role, dark),
        };
      case 'onboarding':
        return {
          ...common,
          title: 'Welcome to Beekeeper',
          width: 900,
          height: 660,
          resizable: false,
          maximizable: false,
          fullscreenable: false,
          ...this.framedOptions(role, dark),
        };
      case 'worker':
        return { ...common, width: 320, height: 240, focusable: false, skipTaskbar: true };
      case 'studio':
        // Sized and placed over the capture's display by the Studio controller.
        return {
          ...common,
          title: 'Beekeeper Capture Studio',
          frame: false,
          transparent: true,
          backgroundColor: '#00000000',
          resizable: false,
          movable: false,
          minimizable: false,
          maximizable: false,
          fullscreenable: false,
          skipTaskbar: true,
          alwaysOnTop: true,
          hasShadow: false,
        };
      case 'pin':
        // One window per pinned screenshot (see createExtra); sized to the image by the controller.
        return {
          ...common,
          title: 'Pinned screenshot',
          width: 320,
          height: 240,
          frame: false,
          transparent: true,
          backgroundColor: '#00000000',
          resizable: false,
          minimizable: false,
          maximizable: false,
          fullscreenable: false,
          skipTaskbar: true,
          alwaysOnTop: true,
          hasShadow: false,
        };
      case 'dictation':
        // A small pill that never takes the keyboard focus away from the app being dictated into.
        return {
          ...common,
          ...SEE_THROUGH,
          title: 'Beekeeper Dictation',
          width: 360,
          height: 84,
          resizable: false,
          movable: false,
          minimizable: false,
          maximizable: false,
          fullscreenable: false,
          focusable: false,
          skipTaskbar: true,
          alwaysOnTop: true,
          // The microphone is read here while the window is not in front.
          webPreferences: { ...common.webPreferences, backgroundThrottling: false },
        };
    }
  }

  /** Hidden title bar with native caption buttons drawn over the page, Mica when supported. */
  private framedOptions(role: WindowRole, dark: boolean): BrowserWindowConstructorOptions {
    const material = this.materialFor(role);
    return {
      titleBarStyle: 'hidden',
      titleBarOverlay: {
        color: '#00000000',
        symbolColor: dark ? '#f5f5f7' : '#1b1b1f',
        height: 40,
      },
      backgroundColor: material === 'none' ? (dark ? '#1b1b21' : '#fafafc') : '#00000000',
      ...(material === 'none' ? {} : { backgroundMaterial: material }),
    };
  }

  /** Keeps native caption button colours in sync with the theme. */
  updateTitleBarOverlays(): void {
    const dark = nativeTheme.shouldUseDarkColors;
    for (const role of ['settings', 'onboarding'] as const) {
      this.get(role)?.setTitleBarOverlay({
        color: '#00000000',
        symbolColor: dark ? '#f5f5f7' : '#1b1b1f',
        height: 40,
      });
    }
  }
}
