import type { ProbedWindow } from '@main/hive/drive/windows';
import type {
  PlaceOutcome,
  Standing,
  WindowKey,
  WindowPlacerPort,
} from '@main/hive/tools/windows/ports';
import {
  createWindowArranger,
  type WindowArranger,
  type WindowsPolicy,
} from '@main/hive/tools/windows/service';
import type { Monitor, Rect, Target } from '@shared/hive/tools/windows/types';

export const SELF_PID = 4242;
export const NOW = Date.UTC(2026, 11, 21, 12, 0, 0);
export const MINUTE = 60_000;

export const FULL: Monitor = {
  id: 'm1',
  primary: true,
  bounds: { x: 0, y: 0, width: 1920, height: 1080 },
  work: { x: 0, y: 0, width: 1920, height: 1040 },
  dpi: 96,
};

export const RIGHT: Monitor = {
  id: 'm2',
  primary: false,
  bounds: { x: 1920, y: 0, width: 1920, height: 1080 },
  work: { x: 1920, y: 0, width: 1920, height: 1040 },
  dpi: 96,
};

/** A window that the probe lists, with the bounds that it stands at. */
export function listed(
  id: string,
  app: string | null,
  bounds: Rect = { x: 100, y: 100, width: 800, height: 600 },
  extra: Partial<ProbedWindow> = {},
): ProbedWindow {
  return {
    id,
    pid: 1000 + Number(id),
    app,
    title: `${app ?? 'unknown'} - a document that is private`,
    bounds,
    own: false,
    ...extra,
  };
}

const tokenOf = (standing: Omit<Standing, 'token'>): string =>
  JSON.stringify({ state: standing.state, frame: standing.frame });

/** The windows of a PC, which a test places: how each stands, what was asked of it, and what Windows says to it. */
export class FakePlacer implements WindowPlacerPort {
  readonly standings = new Map<string, Standing>();
  foreground: WindowKey | null = null;
  foregroundAsked = 0;
  readonly placed: { id: string; target: Target }[] = [];
  readonly restored: { id: string; token: string }[] = [];
  /** What Windows says to a window instead of doing what was asked. */
  readonly answers = new Map<string, PlaceOutcome>();
  /** Holds every `place` until it is released: a request that is made while another is being worked on. */
  gate: Promise<void> | null = null;
  /** Run in the middle of a `place`: a stop that comes while a window is being moved. */
  during: (() => void) | null = null;
  /** How many times Windows was asked to place a window, whatever came of it, and how many of those were being worked on at once at most. */
  placeCalls = 0;
  maxActive = 0;
  /** The signal that each request to place a window was given, in order: what the placer would look at before it asks Windows for anything. */
  readonly signals: AbortSignal[] = [];
  /** How many times Windows was asked how a window stands. */
  readCalls = 0;
  private active = 0;

  add(id: string, frame: Rect, extra: Partial<Standing> = {}): void {
    const base = { state: 'normal' as const, frame, resizable: true, ...extra };
    this.standings.set(id, { ...base, token: tokenOf(base) });
  }

  foregroundNow(): WindowKey | null {
    this.foregroundAsked += 1;
    return this.foreground;
  }

  read(window: WindowKey): Promise<Standing | null> {
    this.readCalls += 1;
    return Promise.resolve(this.standings.get(window.id) ?? null);
  }

  async place(window: WindowKey, target: Target, signal: AbortSignal): Promise<PlaceOutcome> {
    this.placeCalls += 1;
    this.active += 1;
    this.maxActive = Math.max(this.maxActive, this.active);
    try {
      if (this.gate !== null) await this.gate;
      return this.placeNow(window, target, signal);
    } finally {
      this.active -= 1;
    }
  }

  private placeNow(window: WindowKey, target: Target, signal: AbortSignal): PlaceOutcome {
    this.signals.push(signal);
    this.during?.();
    if (signal.aborted) return { ok: false, reason: 'stopped' };
    this.placed.push({ id: window.id, target });
    const answer = this.answers.get(window.id);
    if (answer !== undefined) {
      // A window that was not put where it was asked is where Windows left it, and is read so afterwards.
      if (!answer.ok && answer.standing !== undefined)
        this.standings.set(window.id, answer.standing);
      return answer;
    }
    const current = this.standings.get(window.id);
    if (current === undefined) return { ok: false, reason: 'gone' };
    const next =
      'rect' in target
        ? { ...current, state: 'normal' as const, frame: target.rect }
        : {
            ...current,
            state:
              target.state === 'maximize'
                ? ('maximized' as const)
                : target.state === 'minimize'
                  ? ('minimized' as const)
                  : ('normal' as const),
          };
    const standing = { ...next, token: tokenOf(next) };
    this.standings.set(window.id, standing);
    return { ok: true, standing };
  }

  restore(window: WindowKey, token: string, _signal?: AbortSignal): Promise<PlaceOutcome> {
    this.restored.push({ id: window.id, token });
    const current = this.standings.get(window.id);
    if (current === undefined) return Promise.resolve({ ok: false, reason: 'gone' });
    const saved = JSON.parse(token) as { state: Standing['state']; frame: Rect };
    const standing = { ...current, state: saved.state, frame: saved.frame, token };
    this.standings.set(window.id, standing);
    return Promise.resolve({ ok: true, standing });
  }
}

export interface WindowsWorld {
  arranger: WindowArranger;
  placer: FakePlacer;
  policy: WindowsPolicy;
  clock: { now: number };
  /** What the probe lists, the window on top first. */
  screen: { windows: ProbedWindow[] | null };
  /** Holds the answer of the probe until it is released: a request whose look at the windows is slow. */
  probe: { gate: Promise<void> | null };
  monitors: { list: Monitor[] };
  signal: AbortSignal;
}

/** Windows on one monitor (or the monitors that are given), each standing where the probe says. */
export function windowsWorld(
  windows: readonly ProbedWindow[],
  options: { monitors?: Monitor[]; policy?: Partial<WindowsPolicy> } = {},
): WindowsWorld {
  const placer = new FakePlacer();
  const screen = { windows: [...windows] as ProbedWindow[] | null };
  const probe = { gate: null as Promise<void> | null };
  for (const window of windows) placer.add(window.id, window.bounds);
  const policy: WindowsPolicy = { enabled: true, readOnly: false, ...options.policy };
  const clock = { now: NOW };
  const monitors = { list: options.monitors ?? [FULL] };
  const arranger = createWindowArranger({
    probe: {
      visible: async () => {
        if (probe.gate !== null) await probe.gate;
        return screen.windows;
      },
    },
    placer,
    monitors: () => monitors.list,
    policy: () => policy,
    selfPid: SELF_PID,
    now: () => clock.now,
  });
  return {
    arranger,
    placer,
    policy,
    clock,
    screen,
    probe,
    monitors,
    signal: new AbortController().signal,
  };
}
