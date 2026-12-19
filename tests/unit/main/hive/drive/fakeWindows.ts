/**
 * The windows of a screen as a list in memory, the way the real probe tells them: the one on top first. The tests
 * change the list while a task works, as the user does, and count what they were asked.
 */
import type { PixelRect } from '@shared/hive/drive';
import { topAt, type ProbedWindow, type WindowProbe } from '@main/hive/drive/windows';

export const SCREEN_BOUNDS: PixelRect = { x: 0, y: 0, width: 1280, height: 720 };

let handles = 0;

/** One window; the id and the process are made up one after the other unless they are given. */
export function win(
  app: string | null,
  title: string,
  bounds: PixelRect = SCREEN_BOUNDS,
  extra: Partial<ProbedWindow> = {},
): ProbedWindow {
  handles += 1;
  return { id: `h${handles}`, pid: 1000 + handles, app, title, bounds, own: false, ...extra };
}

export type Asked = 'at' | 'visible' | 'foreground' | 'activate';

/**
 * A probe that shows what the fake screen shows: one window, the one in front of the picture that was taken last, the
 * very same window (the same handle) for as long as it has the same title and program.
 */
export function windowsOf(
  current: () => { activeWindow: { title: string; app: string | null } | null; bounds?: PixelRect },
): FakeWindows {
  const known = new Map<string, ProbedWindow>();
  return new FakeWindows(null, () => {
    const view = current();
    const front = view.activeWindow;
    if (front === null) return [];
    const key = `${front.app ?? ''}|${front.title}`;
    const window = known.get(key) ?? win(front.app, front.title, view.bounds ?? SCREEN_BOUNDS);
    known.set(key, window);
    return [window];
  });
}

export class FakeWindows implements WindowProbe {
  /** Null: the probe cannot tell. */
  windows: ProbedWindow[] | null;
  /** The window in front; absent: the one on top. Null: the probe cannot tell. */
  front: ProbedWindow | null | undefined;
  readonly asked: Asked[] = [];
  /** The windows that were given the keys, in order. */
  readonly activations: ProbedWindow[] = [];
  /** Whether Windows lets a window be given the keys: it does not for a process that is not the one that has them. */
  activating = true;
  /** Runs when a window is given the keys, as the screen follows what is in front. */
  whenActivated: ((window: ProbedWindow) => void) | null = null;
  /** Runs when the probe is asked, as something that happens to the user's windows meanwhile does. */
  whenAsked: ((what: Asked) => void) | null = null;

  constructor(
    windows: ProbedWindow[] | null,
    private readonly follow: (() => ProbedWindow[] | null) | null = null,
  ) {
    this.windows = windows;
  }

  private list(): ProbedWindow[] | null {
    return this.follow !== null && this.windows === null ? this.follow() : this.windows;
  }

  at(pixel: { x: number; y: number }): Promise<ProbedWindow | null> {
    this.asked.push('at');
    this.whenAsked?.('at');
    const windows = this.list();
    return Promise.resolve(windows === null ? null : topAt(windows, pixel));
  }

  visible(): Promise<readonly ProbedWindow[] | null> {
    this.asked.push('visible');
    this.whenAsked?.('visible');
    return Promise.resolve(this.list());
  }

  foreground(): Promise<ProbedWindow | null> {
    this.asked.push('foreground');
    this.whenAsked?.('foreground');
    if (this.front !== undefined) return Promise.resolve(this.front);
    return Promise.resolve(this.list()?.[0] ?? null);
  }

  activate(window: ProbedWindow): Promise<boolean> {
    this.asked.push('activate');
    this.whenAsked?.('activate');
    this.activations.push(window);
    if (!this.activating || !(this.list() ?? []).some((listed) => listed.id === window.id)) {
      return Promise.resolve(false);
    }
    this.front = window;
    this.whenActivated?.(window);
    return Promise.resolve(true);
  }
}
