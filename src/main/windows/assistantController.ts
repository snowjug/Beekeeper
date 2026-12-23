import { screen, type Display } from 'electron';
import { failureForLog } from '@shared/failure';
import type { Logger } from '@shared/logger';
import type { AssistantShowEvent } from '@shared/ipc/types';
import { computeAssistantBounds, pickDisplay, type DisplayLike } from './placement';
import type { WindowManager } from './manager';

export function toDisplayLike(display: Display): DisplayLike {
  return {
    id: display.id,
    bounds: display.bounds,
    workArea: display.workArea,
    scaleFactor: display.scaleFactor,
  };
}

/** The display the user is working on: the one under the mouse cursor. */
export function displayUnderCursor(): Display {
  const displays = screen.getAllDisplays();
  const like = pickDisplay(displays.map(toDisplayLike), screen.getCursorScreenPoint());
  return displays.find((display) => display.id === like.id) ?? screen.getPrimaryDisplay();
}

const HIDE_FALLBACK_MS = 700;
const BLUR_GRACE_MS = 350;
/** How long after a hold ends a loss of focus is still taken for the doing of the window that was changed: Windows tells the bar of it a moment after that window took the focus. */
const HOLD_TAIL_MS = 400;
/** The longest that a hold lasts when it is never ended (a call to Windows that does not return), so that the bar is never kept up for ever. */
const HOLD_MAX_MS = 10_000;

export interface AssistantControllerDeps {
  windows: WindowManager;
  logger: Logger;
  /** Hide the bar when it loses focus. Automated tests turn this off (other windows steal focus). */
  hideOnBlur?: boolean;
  /**
   * Called when the bar is about to be shown (not when it is shown again while it is up), before it takes its place: the last moment at which the window in front is the one that the user
   * was in, which "this window" means. A failure of it is logged and changes nothing.
   */
  beforeShow?: () => void;
}

/**
 * Shows / hides the assistant bar. The window is pre-created hidden so the hotkey only has to
 * move + show it (spec 7: hotkey to bar visible < 150 ms). Hiding is a two-step handshake: the
 * renderer plays its reverse animation, then acknowledges; a timer hides the window anyway.
 */
export class AssistantController {
  private visible = false;
  private pinned = false;
  private woken = false;
  private suspended = false;
  private shownAt = 0;
  private hideTimer: NodeJS.Timeout | null = null;
  private readonly visibilityListeners = new Set<(visible: boolean) => void>();
  private readonly placedListeners = new Set<(display: Display) => void>();
  /** The holds of the blur that have not ended. */
  private holds = 0;
  /** Until when a loss of focus is still taken for the doing of a window that was changed, after the last hold ended. */
  private heldUntil = 0;
  /** The bar lost the focus while it held its blur, and has not had it back since. */
  private lostFocusHeld = false;
  private afterHoldTimer: NodeJS.Timeout | null = null;

  constructor(private readonly deps: AssistantControllerDeps) {}

  /** Calls `listener` whenever the bar appears or disappears. Returns the unsubscribe function. */
  onVisibility(listener: (visible: boolean) => void): () => void {
    this.visibilityListeners.add(listener);
    return () => {
      this.visibilityListeners.delete(listener);
    };
  }

  private notifyVisibility(visible: boolean): void {
    for (const listener of this.visibilityListeners) listener(visible);
  }

  /** Calls `listener` with the bar's screen each time the bar is put on one or moved (the listening glow goes with it). */
  onPlaced(listener: (display: Display) => void): void {
    this.placedListeners.add(listener);
  }

  private notifyPlaced(): void {
    if (this.placedListeners.size === 0) return;
    const display = this.display();
    if (display) for (const listener of this.placedListeners) listener(display);
  }

  /** Creates the hidden window early. Safe to call repeatedly. */
  preload(): void {
    const win = this.deps.windows.ensure('assistant');
    // Also a move that is not Beekeeper's (Windows moves the window in front with Win+Shift+arrow).
    if (win.listenerCount('move') === 0) win.on('move', () => this.notifyPlaced());
    if (win.listenerCount('blur') === 0) {
      win.on('blur', () => {
        if (this.deps.hideOnBlur === false) return;
        if (!this.visible || this.suspended) return;
        // The loss of focus of a window that the bar changes is remembered, so that the focus is taken back, whatever else is true of the bar: in the moment after it is shown and while it is pinned too.
        if (this.blurHeld()) {
          this.lostFocusHeld = true;
          return;
        }
        if (this.pinned || Date.now() - this.shownAt < BLUR_GRACE_MS) return;
        this.hide('blur');
      });
    }
  }

  /** Whether a loss of focus is the doing of a window that the bar changed (a hold is on, or ended a moment ago), and not the user leaving it. */
  private blurHeld(): boolean {
    return this.holds > 0 || Date.now() < this.heldUntil;
  }

  /**
   * Keeps the bar up while a window is changed in a way that gives that window the focus (Windows activates a window that is maximized or restored): the loss of focus that follows is not the user leaving the bar,
   * and the bar must stay for its answer to be read and its button to be used. The hold lasts until the function that is returned is called, and a moment longer, as Windows tells the bar a little after the other
   * window took the focus; a hold that is never ended is let go after a few seconds. When the bar lost the focus meanwhile and is still up, it takes the focus back, so that a click elsewhere hides it as it does.
   */
  holdBlur(): () => void {
    this.holds += 1;
    let ended = false;
    const end = (): void => {
      if (ended) return;
      ended = true;
      clearTimeout(cap);
      this.holds -= 1;
      this.heldUntil = Date.now() + HOLD_TAIL_MS;
      if (this.afterHoldTimer !== null) clearTimeout(this.afterHoldTimer);
      this.afterHoldTimer = setTimeout(() => this.afterHold(), HOLD_TAIL_MS);
    };
    const cap = setTimeout(end, HOLD_MAX_MS);
    return end;
  }

  private afterHold(): void {
    this.afterHoldTimer = null;
    if (this.holds > 0 || !this.lostFocusHeld) return;
    this.lostFocusHeld = false;
    const win = this.deps.windows.get('assistant');
    if (win && this.visible && !this.suspended && !win.isFocused()) win.focus();
  }

  isVisible(): boolean {
    return this.visible;
  }

  /** The screen that the bar is on while it is up, for what goes with it (the listening glow). */
  display(): Display | null {
    const win = this.deps.windows.get('assistant');
    return this.visible && win ? screen.getDisplayMatching(win.getBounds()) : null;
  }

  isPinned(): boolean {
    return this.pinned;
  }

  setPinned(pinned: boolean): void {
    this.pinned = pinned;
  }

  show(event: AssistantShowEvent): void {
    // Before anything is moved or shown: after this the bar is the window in front.
    if (!this.visible) this.beforeShow();
    this.preload();
    const win = this.deps.windows.ensure('assistant');
    const display = displayUnderCursor();
    const bounds = computeAssistantBounds(toDisplayLike(display));
    // Moving between monitors with different scaling needs two passes on Windows.
    win.setBounds(bounds);
    win.setBounds(bounds);
    win.setAlwaysOnTop(true, 'pop-up-menu');

    this.clearHideTimer();
    this.visible = true;
    this.pinned = false;
    this.woken = event.source === 'wake';
    this.shownAt = Date.now();
    win.show();
    win.focus();
    this.deps.windows.send('assistant', 'assistant:show', event);
    this.notifyVisibility(true);
    this.notifyPlaced();
  }

  /** Whether the wake word opened the bar and no request has been made since: true once, for the request that asks. */
  takeWake(): boolean {
    const woken = this.woken;
    this.woken = false;
    return woken;
  }

  private beforeShow(): void {
    try {
      this.deps.beforeShow?.();
    } catch (error) {
      this.deps.logger.warn(
        'Something that is asked before the bar is shown failed',
        failureForLog(error),
      );
    }
  }

  toggle(source: AssistantShowEvent['source']): void {
    if (this.visible) this.hide('hotkey');
    else this.show({ listen: true, source });
  }

  hide(reason: 'blur' | 'hotkey' | 'escape' | 'api' = 'api'): void {
    if (!this.visible) return;
    this.visible = false;
    this.pinned = false;
    this.deps.windows.send('assistant', 'assistant:hide', { reason });
    this.notifyVisibility(false);
    this.clearHideTimer();
    this.hideTimer = setTimeout(() => this.finishHide(), HIDE_FALLBACK_MS);
  }

  /** The renderer finished its exit animation. */
  acknowledgeHidden(): void {
    if (!this.visible) this.finishHide();
  }

  /**
   * Hides the bar at once, without its exit animation (e.g. before a screenshot must not contain
   * it). Returns true when the bar was on screen.
   */
  hideImmediately(): boolean {
    const win = this.deps.windows.get('assistant');
    const wasShown = this.visible || Boolean(win?.isVisible());
    if (!wasShown) return false;
    this.visible = false;
    this.pinned = false;
    this.clearHideTimer();
    this.deps.windows.send('assistant', 'assistant:hide', { reason: 'api' });
    win?.hide();
    this.notifyVisibility(false);
    return true;
  }

  /**
   * Takes the bar off the screen without ending the session (a screenshot must not contain it);
   * resume() brings it back. Returns true when the bar was on screen.
   */
  suspend(): boolean {
    const win = this.deps.windows.get('assistant');
    if (!this.visible || !win?.isVisible()) return false;
    this.suspended = true;
    win.hide();
    return true;
  }

  resume(): void {
    if (!this.suspended) return;
    this.suspended = false;
    const win = this.deps.windows.get('assistant');
    if (!this.visible || !win) return;
    win.show();
    win.focus();
  }

  /** Re-centres the bar after display changes (monitor plugged/unplugged, DPI change). */
  reposition(): void {
    if (!this.visible) return;
    const win = this.deps.windows.get('assistant');
    if (!win) return;
    const bounds = computeAssistantBounds(toDisplayLike(displayUnderCursor()));
    win.setBounds(bounds);
    win.setBounds(bounds);
    this.notifyPlaced();
  }

  private finishHide(): void {
    this.clearHideTimer();
    if (this.visible) return;
    const win = this.deps.windows.get('assistant');
    if (win?.isVisible()) win.hide();
  }

  private clearHideTimer(): void {
    if (this.hideTimer) {
      clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }
  }
}
