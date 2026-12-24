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
import { programsOfKnownApp } from '@main/system/appAliases';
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
  /** The title that each window has now, as a test says it; null when it cannot be read. */
  titleSource: (id: string) => { title: string; titleCut?: boolean } | null = () => null;
  private active = 0;
  /** The marks on the windows, by id: the value of each and how many hold it. A mark goes with its window (see `reuse`). */
  readonly marks = new Map<string, { value: number; holders: number }>();
  private lastMark = 0;

  add(id: string, frame: Rect, extra: Partial<Standing> = {}): void {
    const base = { state: 'normal' as const, frame, resizable: true, recoverable: true, ...extra };
    this.standings.set(id, { ...base, token: tokenOf(base) });
  }

  /** The window is closed, and Windows gives its handle to a new window of the same process: it has no mark of ours. */
  reuse(id: string, frame: Rect): void {
    this.marks.delete(id);
    this.add(id, frame);
  }

  mark(window: WindowKey): WindowKey {
    if (!this.isThere(window)) return { id: window.id, pid: window.pid };
    const held = this.marks.get(window.id) ?? { value: (this.lastMark += 1), holders: 0 };
    this.marks.set(window.id, { ...held, holders: held.holders + 1 });
    return { id: window.id, pid: window.pid, mark: held.value };
  }

  unmark(window: WindowKey): void {
    const held = this.marks.get(window.id);
    if (held === undefined || held.value !== window.mark) return;
    if (held.holders > 1) this.marks.set(window.id, { ...held, holders: held.holders - 1 });
    else this.marks.delete(window.id);
  }

  isThere(window: WindowKey): boolean {
    return (
      this.standings.has(window.id) &&
      (window.mark === undefined || this.marks.get(window.id)?.value === window.mark)
    );
  }

  titleOf(window: WindowKey): { title: string; titleCut: boolean } | null {
    const caption = this.isThere(window) ? this.titleSource(window.id) : null;
    return caption === null ? null : { title: caption.title, titleCut: caption.titleCut === true };
  }

  foregroundNow(): WindowKey | null {
    this.foregroundAsked += 1;
    return this.foreground;
  }

  read(window: WindowKey): Promise<Standing | null> {
    this.readCalls += 1;
    return Promise.resolve(this.isThere(window) ? (this.standings.get(window.id) ?? null) : null);
  }

  async place(
    window: WindowKey,
    target: Target,
    signal: AbortSignal,
    mayChange?: () => boolean,
  ): Promise<PlaceOutcome> {
    this.placeCalls += 1;
    this.active += 1;
    this.maxActive = Math.max(this.maxActive, this.active);
    try {
      if (this.gate !== null) await this.gate;
      // As the placer of this PC does: asked right before the window would be changed, after any wait.
      if (mayChange !== undefined && !mayChange()) return { ok: false, reason: 'blocked' };
      return this.placeNow(window, target, signal);
    } finally {
      this.active -= 1;
    }
  }

  private placeNow(window: WindowKey, target: Target, signal: AbortSignal): PlaceOutcome {
    this.signals.push(signal);
    this.during?.();
    if (signal.aborted) return { ok: false, reason: 'stopped' };
    if (window.mark !== undefined && this.marks.get(window.id)?.value !== window.mark) {
      return { ok: false, reason: 'not-the-same' };
    }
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

  /** The windows that were asked to close; a window that `answers` refuses is not asked. */
  readonly closed: string[] = [];

  close(window: WindowKey): boolean {
    const answer = this.answers.get(window.id);
    if (!this.isThere(window) || answer?.ok === false) return false;
    this.closed.push(window.id);
    return true;
  }

  restore(window: WindowKey, token: string, _signal?: AbortSignal): Promise<PlaceOutcome> {
    if (!this.isThere(window)) return Promise.resolve({ ok: false, reason: 'gone' });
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
  /** What the probe lists, the window on top first, and the windows that exist and are not shown (hidden by their program, on another desktop): minimized ones are told by the placer. */
  screen: { windows: ProbedWindow[] | null; hidden: ProbedWindow[] };
  /** Holds the answer of the probe until it is released: a request whose look at the windows is slow. */
  probe: {
    gate: Promise<void> | null;
    notShownAsked: number;
    /** The probe cannot tell which windows are not shown, for as long as this is set. */
    notShownFails: boolean;
    /** The probe tells of every window that is not shown, whatever program was asked for. */
    ignoresWanted: boolean;
    /** The question that was asked last of the windows that are not shown: which programs it wants to hear of. */
    lastWanted: ((app: string) => boolean) | undefined;
    /** The windows that were brought to the front, and whether Windows lets one come there. */
    activated: string[];
    activates: boolean;
  };
  monitors: { list: Monitor[] };
  signal: AbortSignal;
}

/**
 * Windows on one monitor (or the monitors that are given), each standing where the probe says. `hideMinimized`: the probe lists a window only while the placer has it on the screen, as the real one does, and
 * tells the windows that are minimized, and those of `screen.hidden`, as the ones that exist and are not shown. `notShown: false`: a probe that cannot tell which windows are not shown.
 */
export function windowsWorld(
  windows: readonly ProbedWindow[],
  options: {
    monitors?: Monitor[];
    policy?: Partial<WindowsPolicy>;
    hideMinimized?: boolean;
    notShown?: boolean;
    /** The table of the names that people know apps by: the PC's own by default; `null`: none. */
    knownPrograms?: ((name: string) => readonly string[]) | null;
  } = {},
): WindowsWorld {
  const placer = new FakePlacer();
  const screen = { windows: [...windows] as ProbedWindow[] | null, hidden: [] as ProbedWindow[] };
  const probe = {
    gate: null as Promise<void> | null,
    notShownAsked: 0,
    notShownFails: false,
    ignoresWanted: false,
    lastWanted: undefined as ((app: string) => boolean) | undefined,
    activated: [] as string[],
    activates: true,
  };
  for (const window of windows) placer.add(window.id, window.bounds);
  placer.titleSource = (id) =>
    [...(screen.windows ?? []), ...screen.hidden].find((window) => window.id === id) ?? null;
  const policy: WindowsPolicy = { enabled: true, readOnly: false, ...options.policy };
  const clock = { now: NOW };
  const monitors = { list: options.monitors ?? [FULL] };
  const arranger = createWindowArranger({
    probe: {
      visible: async () => {
        if (probe.gate !== null) await probe.gate;
        if (screen.windows === null || options.hideMinimized !== true) return screen.windows;
        return screen.windows.filter(
          (window) => placer.standings.get(window.id)?.state !== 'minimized',
        );
      },
      ...(options.hideMinimized === true && options.notShown !== false
        ? {
            notShown: (_signal: AbortSignal, wanted?: (app: string) => boolean) => {
              probe.notShownAsked += 1;
              probe.lastWanted = wanted;
              if (probe.notShownFails) return Promise.resolve(null);
              const minimized = (screen.windows ?? []).filter(
                (window) => placer.standings.get(window.id)?.state === 'minimized',
              );
              const away = [...minimized, ...screen.hidden];
              return Promise.resolve(
                wanted === undefined || probe.ignoresWanted
                  ? away
                  : away.filter((window) => window.app !== null && wanted(window.app)),
              );
            },
          }
        : {}),
      activate: (window, _signal, stillThere) => {
        if (stillThere?.() === false) return Promise.resolve(false);
        probe.activated.push(window.id);
        return Promise.resolve(probe.activates);
      },
    },
    placer,
    monitors: () => monitors.list,
    policy: () => policy,
    selfPid: SELF_PID,
    ...(options.knownPrograms === null
      ? {}
      : { knownPrograms: options.knownPrograms ?? programsOfKnownApp }),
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
