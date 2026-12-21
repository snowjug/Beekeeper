/**
 * Arranging windows (TO-10): snapping a window to a place of its monitor, maximizing, minimizing, moving to another monitor, tiling several, and putting them back. It is the one place that
 * decides what may be moved and what is moved, for the bar's commands and, later, a task's tool, so that no way in can leave a rule out.
 *
 * "This window" is the window that was in front when the bar was opened (`noteForeground`, asked before the bar is shown: after it the bar itself is in front). A window that cannot be told,
 * is Beekeeper's own, is of a program that cannot be told, is the desktop or the taskbar, lets every click through, or is too small is never arranged, and nothing is put in its place: a request
 * that cannot be understood is refused and says so. What was moved is written down with how every window stood before and after, so that "put my windows back" can undo it: a window that was
 * moved by somebody else since is left alone.
 */
import { failureForLog } from '@shared/failure';
import { monitorOf, planLayout } from '@shared/hive/tools/windows/layout';
import type {
  ArrangeRequest,
  ArrangeableWindow,
  LayoutFailure,
  Monitor,
  Operation,
  Rect,
  Target,
} from '@shared/hive/tools/windows/types';
import { silentLogger, type Logger } from '@shared/logger';
import type { ProbedWindow, WindowProbe } from '../../drive/windows';
import type { MonitorsPort, Standing, WindowKey, WindowPlacerPort } from './ports';

/** How long "this window" is the window that was in front when the bar was opened. */
const NOTE_LIFETIME_MS = 10 * 60 * 1000;
/** How long, and how many, arrangements can be put back. */
const BATCH_LIFETIME_MS = 30 * 60 * 1000;
const MAX_BATCHES = 10;
/** More windows than any desktop has: the most that one request works on. */
const MAX_WINDOWS = 40;
/** The smallest window that is worth arranging: what is smaller is a tool tip, a gadget or a shell window. */
const MIN_WIDTH = 100;
const MIN_HEIGHT = 50;
/** How far a window may be from where it was put and still be where it was put, in pixels. */
const TOLERANCE = 4;

export interface WindowsPolicy {
  /** The switch of Settings > Tools. */
  enabled: boolean;
  /** Read-only mode: nothing is moved, and nothing is put back. */
  readOnly: boolean;
}

export interface WindowArrangerDeps {
  /** The windows that can be seen: the same probe as the screen tools use. */
  probe: Pick<WindowProbe, 'visible'>;
  placer: WindowPlacerPort;
  monitors: MonitorsPort;
  /** Asked again at every call, so that a switch takes effect at once. */
  policy: () => WindowsPolicy;
  /** The process of Beekeeper itself: its windows are never arranged. */
  selfPid: number;
  now: () => number;
  logger?: Logger;
}

export type ArrangeRefusal = 'off' | 'read-only';

export type ArrangeFailure =
  | ArrangeRefusal
  /** The window that was in front when the bar was opened is not known. */
  | 'unknown-window'
  /** It is one of Beekeeper's own windows. */
  | 'own-window'
  /** It cannot be arranged: the desktop, the taskbar, a window of a program that cannot be told, a window that lets clicks through, or one that is too small. */
  | 'not-arrangeable'
  /** It is not on the screen any more (it was closed or minimized). */
  | 'gone-window'
  /** The windows cannot be looked at. */
  | 'cannot-look'
  /** None of the programs that were named has a window. */
  | 'no-windows'
  | LayoutFailure
  | 'stopped';

export type WindowResult =
  'moved' | 'unchanged' | 'refused' | 'not-where-put' | 'gone' | 'failed' | 'stopped';

export interface ArrangedWindow {
  /** The program, as it is named to the user. Never the title of a window: it may hold the name of a document. */
  app: string;
  result: WindowResult;
}

export type ArrangeOutcome =
  | {
      ok: true;
      operation: Operation;
      windows: readonly ArrangedWindow[];
      /** The programs that were named and have no window. */
      missing: readonly string[];
      /** Whether something was written down that "put my windows back" can undo. */
      undoable: boolean;
      /** The switch was turned off, or read-only mode was turned on, while the windows were being moved: the ones that were not reached were left as they were. */
      halted?: ArrangeRefusal;
    }
  | { ok: false; reason: ArrangeFailure };

export type UndoResult = 'restored' | 'moved-since' | 'gone' | 'failed' | 'stopped';

export type UndoOutcome =
  | {
      ok: true;
      windows: readonly { app: string; result: UndoResult }[];
      /** The same, for the windows that were being put back. */
      halted?: ArrangeRefusal;
    }
  | { ok: false; reason: ArrangeRefusal | 'nothing' | 'stopped' };

export interface WindowArranger {
  /** Why nothing can be arranged now, or null. */
  unavailable(): ArrangeRefusal | null;
  /** Notes the window in front: asked right before the bar is shown. Never throws. */
  noteForeground(): void;
  arrange(request: ArrangeRequest, signal: AbortSignal): Promise<ArrangeOutcome>;
  /** Puts the windows of the last arrangement back as they were. */
  undo(signal: AbortSignal): Promise<UndoOutcome>;
  /** Whether there is an arrangement to put back. */
  hasUndo(): boolean;
  /** The switch or the private session changed: what was written down is let go when it must be. */
  refresh(): void;
  /** A private session ended: what it moved can no longer be put back. */
  endPrivateSession(): void;
}

interface Held {
  key: WindowKey;
  app: string;
  before: Standing;
  after: Standing;
}

interface Batch {
  at: number;
  held: Held[];
}

const noop = (): void => undefined;

const near = (a: Rect, b: Rect, tolerance: number): boolean =>
  Math.abs(a.x - b.x) <= tolerance &&
  Math.abs(a.y - b.y) <= tolerance &&
  Math.abs(a.width - b.width) <= tolerance &&
  Math.abs(a.height - b.height) <= tolerance;

/** Whether a window is as it was left: the same state and, when it is in its normal state, the same place. */
function stillThere(now: Standing, left: Standing): boolean {
  return (
    now.state === left.state && (now.state !== 'normal' || near(now.frame, left.frame, TOLERANCE))
  );
}

/** The desktop of Windows is a window of the shell with this title: it is the one window that the probe lists that is not a program's. */
const SHELL_TITLES = new Set(['program manager']);

function arrangeable(window: ProbedWindow, selfPid: number): boolean {
  return (
    !window.own &&
    window.pid !== selfPid &&
    window.app !== null &&
    window.clickThrough !== true &&
    window.topmost !== true &&
    window.title.trim() !== '' &&
    !SHELL_TITLES.has(window.title.trim().toLowerCase()) &&
    window.bounds.width >= MIN_WIDTH &&
    window.bounds.height >= MIN_HEIGHT
  );
}

/** What a name is compared as: lower case, with nothing that is not a letter or a digit. */
const squashed = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, '');

/** The program as it is said to the user: the name of its file, without ".exe". */
const programName = (app: string): string => app.replace(/\.exe$/i, '');

/**
 * Whether a name that was said is the name of a program: it is its name (without ".exe"), or, from three letters on, begins or ends it ("word" for winword.exe, "edge" for msedge.exe) or is in the title of its
 * window, or, from four letters on, is in it. Two letters are only ever the whole name: they would be in too many.
 */
function named(name: string, window: ProbedWindow): boolean {
  const wanted = squashed(programName(name));
  const app = squashed(programName(window.app ?? ''));
  if (wanted === '' || app === '') return false;
  if (app === wanted) return true;
  if (wanted.length < 3) return false;
  if (app.startsWith(wanted) || app.endsWith(wanted)) return true;
  if (wanted.length >= 4 && app.includes(wanted)) return true;
  return squashed(window.title).includes(wanted);
}

/** What ends a request that is being worked on when the switch is turned off or read-only mode is turned on: the reason is in the signal. */
class Halted extends Error {
  constructor(readonly why: ArrangeRefusal) {
    super(why === 'off' ? 'Arranging windows was turned off.' : 'Read-only mode was turned on.');
  }
}

export function createWindowArranger(deps: WindowArrangerDeps): WindowArranger {
  const logger = deps.logger ?? silentLogger;
  let noted: { key: WindowKey; at: number } | null = null;
  let batches: Batch[] = [];
  let queue: Promise<void> = Promise.resolve();
  let wasEnabled = deps.policy().enabled;
  /**
   * What was written down belongs to a stretch of time that ends when the switch is turned off or a private session ends: a request that began before it ended never writes down what it did
   * after, however late it is done.
   */
  let epoch = 0;
  /** The requests that are being worked on: each can be ended on its own by the switch or by read-only mode. */
  const running = new Set<AbortController>();

  /** One request at a time: a second is made when the first is done. */
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const turn = queue.then(work);
    queue = turn.then(noop, noop);
    return turn;
  };

  const forget = (): void => {
    noted = null;
    batches = [];
    epoch += 1;
  };

  /**
   * The policy as it is now. What was noted and what can be put back are let go the first time that it is seen off, whoever looks first, and the requests that are being worked on are ended
   * every time that it is seen to forbid them: a request was allowed when it began, and it is no excuse that it began.
   */
  const policyNow = (): WindowsPolicy => {
    const policy = deps.policy();
    if (!policy.enabled && wasEnabled) forget();
    wasEnabled = policy.enabled;
    if (!policy.enabled || policy.readOnly) {
      for (const own of running) own.abort(new Halted(policy.enabled ? 'read-only' : 'off'));
    }
    return policy;
  };

  const refusal = (): ArrangeRefusal | null => {
    const policy = policyNow();
    if (!policy.enabled) return 'off';
    return policy.readOnly ? 'read-only' : null;
  };

  /**
   * Works on a request with a signal that ends when the signal of the caller does and when the switch or read-only mode ends it, and says which of the two did (the reason of the second). A
   * request is told of the switch and of read-only mode through this signal, and looks at them again with `refusal()` right before it asks Windows to change a window.
   */
  async function supervised<T>(
    signal: AbortSignal,
    work: (signal: AbortSignal, haltedBy: () => ArrangeRefusal | null) => Promise<T>,
  ): Promise<T> {
    const own = new AbortController();
    running.add(own);
    try {
      return await work(AbortSignal.any([signal, own.signal]), () =>
        own.signal.reason instanceof Halted ? own.signal.reason.why : null,
      );
    } finally {
      running.delete(own);
    }
  }

  const prune = (): void => {
    const limit = deps.now() - BATCH_LIFETIME_MS;
    batches = batches.filter((batch) => batch.at >= limit).slice(-MAX_BATCHES);
  };

  /** The standing of a window, or null when it is gone. */
  async function standingOf(window: ProbedWindow): Promise<Standing | null> {
    return deps.placer.read({ id: window.id, pid: window.pid });
  }

  /** The windows of the request, in the order of the screen (top first), or why they cannot be told. */
  function subjects(
    request: ArrangeRequest,
    listed: readonly ProbedWindow[],
    monitors: readonly Monitor[],
  ): { windows: ProbedWindow[]; missing: string[] } | ArrangeFailure {
    const candidates = listed.filter((window) => arrangeable(window, deps.selfPid));
    const { subject, operation } = request;
    if (subject.kind === 'this') {
      if (noted === null || deps.now() - noted.at > NOTE_LIFETIME_MS) return 'unknown-window';
      const key = noted.key;
      const found = listed.find((window) => window.id === key.id && window.pid === key.pid);
      if (found === undefined) return 'gone-window';
      if (found.own) return 'own-window';
      if (!arrangeable(found, deps.selfPid)) return 'not-arrangeable';
      return { windows: [found], missing: [] };
    }
    if (subject.kind === 'apps') {
      const windows: ProbedWindow[] = [];
      const missing: string[] = [];
      for (const name of subject.names) {
        const found = candidates.find(
          (window) => named(name, window) && !windows.some((taken) => taken.id === window.id),
        );
        if (found === undefined) missing.push(name);
        else windows.push(found);
      }
      return windows.length === 0 ? 'no-windows' : { windows, missing };
    }
    // Every window: all of them for a state, and the ones of the monitor of the window in front for a place.
    if (operation.kind === 'state') {
      return candidates.length === 0
        ? 'no-windows'
        : { windows: candidates.slice(0, MAX_WINDOWS), missing: [] };
    }
    const anchor =
      candidates.find((window) => noted !== null && window.id === noted.key.id) ?? candidates[0];
    if (anchor === undefined) return 'no-windows';
    const home = monitorOf(anchor.bounds, monitors);
    const onHome = candidates.filter(
      (window) => monitorOf(window.bounds, monitors)?.id === home?.id,
    );
    return { windows: onHome.slice(0, MAX_WINDOWS), missing: [] };
  }

  async function arrange(request: ArrangeRequest, caller: AbortSignal): Promise<ArrangeOutcome> {
    const refused = refusal();
    if (refused !== null) return { ok: false, reason: refused };
    if (caller.aborted) return { ok: false, reason: 'stopped' };
    prune();
    const began = epoch;
    return supervised(caller, (signal, haltedBy) => arrangeNow(request, signal, haltedBy, began));
  }

  async function arrangeNow(
    request: ArrangeRequest,
    signal: AbortSignal,
    haltedBy: () => ArrangeRefusal | null,
    began: number,
  ): Promise<ArrangeOutcome> {
    const listed = await deps.probe.visible(signal);
    // The switch or read-only mode may have turned while the windows were being looked at: nothing is moved then.
    const blocked = refusal();
    if (blocked !== null) return { ok: false, reason: blocked };
    if (listed === null) return { ok: false, reason: 'cannot-look' };
    const monitors = deps.monitors();
    const chosen = subjects(request, listed, monitors);
    if (typeof chosen === 'string') return { ok: false, reason: chosen };

    const standings = new Map<string, Standing>();
    const windows: ArrangeableWindow[] = [];
    const probed = new Map<string, ProbedWindow>();
    for (const window of chosen.windows) {
      const standing = await standingOf(window);
      if (standing === null || window.app === null) continue;
      standings.set(window.id, standing);
      probed.set(window.id, window);
      windows.push({
        id: window.id,
        pid: window.pid,
        app: window.app,
        title: window.title,
        frame: standing.frame,
        state: standing.state,
        resizable: standing.resizable,
      });
    }
    const turned = refusal();
    if (turned !== null) return { ok: false, reason: turned };
    const plan = planLayout({ operation: request.operation, windows, monitors });
    if (!plan.ok) return { ok: false, reason: plan.reason };

    const results: ArrangedWindow[] = [];
    const held: Held[] = [];
    let stopped = false;
    for (const move of plan.moves) {
      const app = programName(move.window.app ?? 'a program');
      const before = standings.get(move.window.id);
      if (stopped || before === undefined) {
        stopped = true;
        results.push({ app, result: 'stopped' });
        continue;
      }
      if (isAlreadyThere(before, move.target)) {
        results.push({ app, result: 'unchanged' });
        continue;
      }
      // The last word before Windows is asked to change a window: the switch, read-only mode and a stop are looked at again, as any of them may have come since the request began.
      if (refusal() !== null || signal.aborted) {
        stopped = true;
        results.push({ app, result: 'stopped' });
        continue;
      }
      const key: WindowKey = { id: move.window.id, pid: move.window.pid };
      const outcome = await deps.placer.place(key, move.target, signal);
      if (outcome.ok) {
        held.push({ key, app, before, after: outcome.standing });
        results.push({ app, result: 'moved' });
      } else if (outcome.reason === 'not-where-put') {
        // It went somewhere, though not where it was asked to: that can be put back too.
        if (outcome.standing !== undefined)
          held.push({ key, app, before, after: outcome.standing });
        results.push({ app, result: 'not-where-put' });
      } else if (outcome.reason === 'stopped') {
        stopped = true;
        results.push({ app, result: 'stopped' });
      } else if (outcome.reason === 'gone' || outcome.reason === 'not-the-same') {
        results.push({ app, result: 'gone' });
      } else {
        results.push({ app, result: outcome.reason === 'refused' ? 'refused' : 'failed' });
      }
    }
    // What was written down is kept only while the stretch of time that it belongs to goes on: the switch turned off, or a private session that ended, while the windows were being moved, lets it go.
    const kept = held.length > 0 && epoch === began;
    if (kept) batches = [...batches, { at: deps.now(), held }];
    const halted = results.some((window) => window.result === 'stopped') ? haltedBy() : null;
    return {
      ok: true,
      operation: request.operation,
      windows: results,
      missing: chosen.missing,
      undoable: kept,
      ...(halted === null ? {} : { halted }),
    };
  }

  /** Whether a window is where the target says already, so that nothing has to be asked of Windows. */
  function isAlreadyThere(standing: Standing, target: Target): boolean {
    if ('state' in target) {
      if (target.state === 'restore') return standing.state === 'normal';
      return standing.state === (target.state === 'maximize' ? 'maximized' : 'minimized');
    }
    return standing.state === 'normal' && near(standing.frame, target.rect, 1);
  }

  async function undo(caller: AbortSignal): Promise<UndoOutcome> {
    const refused = refusal();
    if (refused !== null) return { ok: false, reason: refused };
    prune();
    const batch = batches.at(-1);
    if (batch === undefined) return { ok: false, reason: 'nothing' };
    if (caller.aborted) return { ok: false, reason: 'stopped' };
    // It is put back once, whatever comes of it: a window that did not go back is not tried again by the next "put my windows back". The ones that were not reached (a stop, the switch or read-only
    // mode came first) were not tried, and are put back on the list.
    batches = batches.slice(0, -1);
    const began = epoch;
    return supervised(caller, (signal, haltedBy) => undoNow(batch, signal, haltedBy, began));
  }

  async function undoNow(
    batch: Batch,
    signal: AbortSignal,
    haltedBy: () => ArrangeRefusal | null,
    began: number,
  ): Promise<UndoOutcome> {
    const windows: { app: string; result: UndoResult }[] = [];
    const notReached: Held[] = [];
    let stopped = false;
    for (const entry of [...batch.held].reverse()) {
      if (stopped) {
        notReached.push(entry);
        windows.push({ app: entry.app, result: 'stopped' });
        continue;
      }
      const now = await deps.placer.read(entry.key);
      if (now === null) {
        windows.push({ app: entry.app, result: 'gone' });
        continue;
      }
      if (!stillThere(now, entry.after)) {
        windows.push({ app: entry.app, result: 'moved-since' });
        continue;
      }
      // The last word before Windows is asked to change a window: the switch, read-only mode and a stop are looked at again.
      if (refusal() !== null || signal.aborted) {
        stopped = true;
        notReached.push(entry);
        windows.push({ app: entry.app, result: 'stopped' });
        continue;
      }
      const outcome = await deps.placer.restore(entry.key, entry.before.token, signal);
      if (outcome.ok) windows.push({ app: entry.app, result: 'restored' });
      else if (outcome.reason === 'stopped') {
        stopped = true;
        notReached.push(entry);
        windows.push({ app: entry.app, result: 'stopped' });
      } else
        windows.push({ app: entry.app, result: outcome.reason === 'gone' ? 'gone' : 'failed' });
    }
    if (notReached.length > 0 && epoch === began) {
      batches = [...batches, { at: batch.at, held: notReached.reverse() }];
    }
    const halted = stopped ? haltedBy() : null;
    return { ok: true, windows, ...(halted === null ? {} : { halted }) };
  }

  return {
    unavailable: refusal,

    noteForeground() {
      try {
        if (!policyNow().enabled) return;
        const key = deps.placer.foregroundNow();
        noted = key === null || key.pid === deps.selfPid ? null : { key, at: deps.now() };
      } catch (error) {
        noted = null;
        logger.warn('The window in front could not be noted', failureForLog(error));
      }
    },

    arrange: (request, signal) => inTurn(() => arrange(request, signal)),
    undo: (signal) => inTurn(() => undo(signal)),
    hasUndo: () => {
      policyNow();
      prune();
      return batches.length > 0;
    },

    refresh() {
      policyNow();
    },

    endPrivateSession() {
      forget();
    },
  };
}
