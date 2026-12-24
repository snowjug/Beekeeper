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
import { decideKeeping } from '@shared/hive/tools/focus/keep';
import { monitorOf, planLayout } from '@shared/hive/tools/windows/layout';
import { sameProgram } from '@shared/hive/tools/windows/program';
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
import { createSupervisor } from '../supervision';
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
/** How many times a window that could not be minimized is tried before it is left alone. */
const MAX_KEEP_TRIES = 3;
/** The most windows that one look of a keeper minimizes: a look is short, and the rest is for the next. */
const MAX_MINIMIZED_PER_LOOK = 5;
/** How far a window may be from where it was put and still be where it was put, in pixels. */
const TOLERANCE = 4;

export interface WindowsPolicy {
  /** The switch of Settings > Tools. */
  enabled: boolean;
  /** Read-only mode: nothing is moved, and nothing is put back. */
  readOnly: boolean;
}

export interface WindowArrangerDeps {
  /** The windows that can be seen: the same probe as the screen tools use. And, where it can tell, the windows that exist and are not on the screen, so that one that was put away is not taken for a new one; and bringing one to the front. */
  probe: Pick<WindowProbe, 'visible' | 'notShown'> & Partial<Pick<WindowProbe, 'activate'>>;
  placer: WindowPlacerPort;
  monitors: MonitorsPort;
  /** Asked again at every call, so that a switch takes effect at once. */
  policy: () => WindowsPolicy;
  /** The process of Beekeeper itself: its windows are never arranged. */
  selfPid: number;
  /**
   * The programs (names of files, without ".exe") of the app that a word is the name of in the table of apps that people know by name ("file explorer" is explorer, "word" is winword): asked when a person says the
   * name of an app, so that the window of its programs is found before a title is looked in (a folder window is titled by its folder). The table is the PC's (`src/main/system/appAliases.ts`: the hive does not
   * import the adapters). Default: no table, and the looser words only.
   */
  knownPrograms?: (name: string) => readonly string[];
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
  | 'moved'
  | 'unchanged'
  | 'refused'
  | 'not-where-put'
  | 'gone'
  | 'failed'
  | 'stopped'
  /** A task's request, and the rules for apps keep a task from the program now. */
  | 'blocked';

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

export type SnapshotOutcome =
  | {
      ok: true;
      /** The program of each window (the name of its file) and where its frame is, the one on top first. */
      windows: readonly { app: string; frame: Rect }[];
      monitors: readonly Monitor[];
    }
  | { ok: false; reason: ArrangeRefusal | 'cannot-look' | 'no-windows' | 'stopped' };

/** A window as the rules for apps of Guardian are asked about it. */
export interface RuledWindow {
  app: string;
  /** Undefined when the caption cannot be read: a rule for a title then holds. */
  title: string | undefined;
  titleCut?: boolean | undefined;
}

/**
 * Whether a task may still change a window: Guardian's rules for apps as they stand now. What a task asks for carries it, so that a program that is set to Never touch after the question was asked is left alone
 * from then on. A command of the person's own is not held to those rules, and carries none.
 */
export type MayTouch = (window: RuledWindow) => boolean;

/** What a request may say of itself besides what it asks for. */
export interface ArrangeOptions {
  /**
   * The requests that carry the same group, one after another, are put back as one: what a workspace does to the windows of its programs is undone by one "put my windows back", and not by one for each
   * program. A request of another group, or of none, that came between them starts a batch of its own.
   */
  group?: symbol;
  /** Asked right before each window is changed. */
  mayTouch?: MayTouch;
}

/** What one look of a keeper came to. `ok: false`: it was ended (the switch, read-only mode, a stop) or could not look; what it had done before that stands. */
export type KeeperOutcome =
  | {
      ok: true;
      /** The windows that were minimized by this look. */
      minimized: number;
      /** The windows that were brought back since the last look, and are left alone from now on. */
      letGo: number;
    }
  | { ok: false; reason: ArrangeRefusal | 'cannot-look' | 'stopped' };

/**
 * Keeps the windows of some programs minimized (focus mode, TO-16), one look at a time: it minimizes a window that it has not seen before, and leaves alone for good one that it minimized and that is on the
 * screen again. It writes nothing down to put back, and never looks at a title.
 */
export interface WindowKeeper {
  tick(signal: AbortSignal): Promise<KeeperOutcome>;
  /** The keeper is done with: once a look that is under way has ended, the marks on the windows that it remembers are let go. It is not asked to look again. */
  end(): void;
}

export type ControlRefusal =
  | 'read-only'
  | 'stopped'
  | 'cannot-look'
  | 'unknown-window'
  | 'gone-window'
  | 'own-window'
  | 'no-window'
  | 'refused';

/** What came of closing a window or bringing one to the front, told by the name of its program. */
export type ControlOutcome = { ok: true; app: string } | { ok: false; reason: ControlRefusal };

export interface WindowArranger {
  /** Why nothing can be arranged now, or null. */
  unavailable(): ArrangeRefusal | null;
  /** Notes the window in front: asked right before the bar is shown. Never throws. */
  noteForeground(): void;
  /** Asks the window that was in front when the bar was opened to close, as its close button does. Like closing an app by name, it needs no switch of Settings; read-only mode keeps it. */
  close(signal: AbortSignal): Promise<ControlOutcome>;
  /** Brings the window of the program that a person named to the front, restoring it first when it is minimized. */
  switchTo(name: string, signal: AbortSignal): Promise<ControlOutcome>;
  arrange(
    request: ArrangeRequest,
    signal: AbortSignal,
    options?: ArrangeOptions,
  ): Promise<ArrangeOutcome>;
  /** A keeper of the windows of these programs, with nothing remembered yet. A task's keeper carries what the rules for apps let it touch. */
  keeper(programs: readonly string[], mayTouch?: MayTouch): WindowKeeper;
  /** The ids of the windows that are on the screen now, so that one that comes later can be told from them; null when they cannot be told. */
  onScreen(signal: AbortSignal): Promise<ReadonlySet<string> | null>;
  /**
   * The windows that can be arranged as they stand, the one on top first, with the monitors that they are on: what a workspace is made of ("save my windows as writing"). It changes nothing, and tells
   * the program and the frame of each window and nothing else: a title is not carried out of the service.
   */
  snapshot(signal: AbortSignal): Promise<SnapshotOutcome>;
  /** Puts the windows of the last arrangement back as they were. */
  undo(signal: AbortSignal): Promise<UndoOutcome>;
  /** Whether there is an arrangement to put back. */
  hasUndo(): boolean;
  /** The switch or the private session changed: what was written down is let go when it must be. */
  refresh(): void;
  /** A private session ended: what it moved can no longer be put back. */
  endPrivateSession(): void;
  /** The app is quitting: what was written down is let go, and the marks on its windows with it. */
  dispose(): void;
}

interface Held {
  /** The window, with its mark, which is held for as long as the batch is, so that a new window that is given its handle is not put back in its place. */
  key: WindowKey;
  app: string;
  before: Standing;
  after: Standing;
}

interface Batch {
  at: number;
  held: Held[];
  /** What the requests that put it back as one are told to be by (see `ArrangeOptions`). */
  group?: symbol;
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

/** What a word that a person said is compared as: lower case, with nothing that is not a letter or a digit (of any alphabet: a program that is called by letters that are not Latin is a program, and two names that differ by an accent are two). A program that a machine names is compared as `sameProgram` has it, and not so loosely. */
const squashed = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** The program as it is said to the user: the name of its file, without ".exe". */
const programName = (app: string): string => app.replace(/\.exe$/i, '');

/** Whether the rules that a request carries keep it from this window. */
const keptFrom = (mayTouch: MayTouch | undefined, window: ProbedWindow | undefined): boolean =>
  mayTouch !== undefined &&
  window !== undefined &&
  window.app !== null &&
  !mayTouch({ app: window.app, title: window.title, titleCut: window.titleCut });

/**
 * Whether a word that a person said is the name of the program of a window, by the looser words: it is its name (without ".exe"), or, from three letters on, begins or ends it ("word" for winword.exe, "edge" for msedge.exe),
 * or, from four letters on, is in it. Two letters are only ever the whole name: they would be in too many.
 */
function namesProgram(name: string, window: ProbedWindow): boolean {
  const wanted = squashed(programName(name));
  const app = squashed(programName(window.app ?? ''));
  if (wanted === '' || app === '') return false;
  if (app === wanted) return true;
  if (wanted.length < 3) return false;
  if (app.startsWith(wanted) || app.endsWith(wanted)) return true;
  return wanted.length >= 4 && app.includes(wanted);
}

/** Whether the word names the program (`namesProgram`), or, from three letters on, is in the title of its window. */
function named(name: string, window: ProbedWindow): boolean {
  if (namesProgram(name, window)) return true;
  const wanted = squashed(programName(name));
  return wanted.length >= 3 && window.app !== null && squashed(window.title).includes(wanted);
}

/**
 * The window that a name names, the one on top of the windows that were given. A name that a program was given (`byProgram`) is the whole name of the program of the window, as `sameProgram` has it, and a title is not
 * looked in ("code" is no "Code - Insiders" and no "vscode"). A word that a person said is first the name of an app that people know by name ("file explorer" is explorer, whose windows are titled by the folder that
 * they show): the window of one of its programs (`known`, the programs that the table of those names gives for it) is taken before any other that the words find, one whose title holds the name among them. Only when
 * there is none, the looser words find it (`named`).
 */
function findNamed(
  name: string,
  windows: readonly ProbedWindow[],
  byProgram: boolean,
  known: readonly string[],
): ProbedWindow | undefined {
  if (byProgram) return windows.find((window) => isProgram(name, window));
  const ofKnown = windows.find((window) =>
    known.some((program) => sameProgram(program, window.app)),
  );
  return ofKnown ?? windows.find((window) => named(name, window));
}

/** What a request that was ended says to the calls underneath it. */
const HALT_WORDS: Readonly<Record<ArrangeRefusal, string>> = {
  off: 'Arranging windows was turned off.',
  'read-only': 'Read-only mode was turned on.',
};

/**
 * Whether a name is the name of the program of a window, and no other: the whole name of its file, as a machine names a program (`sameProgram`): case, a ".exe" after it and the spaces around it do not
 * count, and nothing else is left out. A program that is kept out of the way by a standing list is the one that was named: "word" is not "winword", nor "1password", "notepad" is not "notepad++", and a
 * title is never looked in.
 */
function isProgram(name: string, window: ProbedWindow): boolean {
  return sameProgram(name, window.app);
}

export function createWindowArranger(deps: WindowArrangerDeps): WindowArranger {
  const logger = deps.logger ?? silentLogger;
  /** The programs of the app that a word is the known name of: none when there is no table, and none from a table that fails (it is no table then). */
  const knownPrograms = (name: string): readonly string[] => {
    try {
      return deps.knownPrograms?.(name) ?? [];
    } catch (error) {
      logger.warn('The table of the names that apps are known by failed', failureForLog(error));
      return [];
    }
  };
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
  const supervisor = createSupervisor<ArrangeRefusal>(HALT_WORDS);
  const supervised = supervisor.run;

  /** One request at a time: a second is made when the first is done. */
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const turn = queue.then(work);
    queue = turn.then(noop, noop);
    return turn;
  };

  /** Lets go of the marks of the windows that are not to be put back any more. */
  const letGo = (held: readonly Held[]): void => {
    for (const { key } of held) deps.placer.unmark(key);
  };

  /** Lets go of the window that was noted in front, and of its mark. */
  const forgetNoted = (): void => {
    if (noted !== null) deps.placer.unmark(noted.key);
    noted = null;
  };

  const forget = (): void => {
    forgetNoted();
    for (const batch of batches) letGo(batch.held);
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
    if (!policy.enabled) supervisor.halt('off');
    else if (policy.readOnly) supervisor.halt('read-only');
    return policy;
  };

  const refusal = (): ArrangeRefusal | null => {
    const policy = policyNow();
    if (!policy.enabled) return 'off';
    return policy.readOnly ? 'read-only' : null;
  };

  const prune = (): void => {
    if (noted !== null && deps.now() - noted.at > NOTE_LIFETIME_MS) forgetNoted();
    const limit = deps.now() - BATCH_LIFETIME_MS;
    const kept = batches.filter((batch) => batch.at >= limit).slice(-MAX_BATCHES);
    for (const batch of batches) if (!kept.includes(batch)) letGo(batch.held);
    batches = kept;
  };

  /** Whether the rules that a request carries keep it from this window as it is titled now, right before it is changed: a title can change after the window was listed (a tab of a browser), and one that cannot be read is not known. */
  const keptNow = (
    mayTouch: MayTouch | undefined,
    key: WindowKey,
    app: string | null | undefined,
  ): boolean => {
    if (mayTouch === undefined || app === null || app === undefined) return false;
    const caption = deps.placer.titleOf(key);
    return !mayTouch({ app, title: caption?.title, titleCut: caption?.titleCut });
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
      // Not a new window that was given the handle of the noted one since (the mark tells).
      if (found === undefined || !deps.placer.isThere(key)) return 'gone-window';
      if (found.own) return 'own-window';
      if (!arrangeable(found, deps.selfPid)) return 'not-arrangeable';
      return { windows: [found], missing: [] };
    }
    if (subject.kind === 'apps') {
      const windows: ProbedWindow[] = [];
      const missing: string[] = [];
      for (const name of subject.names) {
        const untaken = candidates.filter(
          (window) =>
            subject.notAmong?.has(window.id) !== true &&
            !windows.some((taken) => taken.id === window.id),
        );
        const found = findNamed(
          name,
          untaken,
          subject.byProgram === true,
          subject.byProgram === true ? [] : knownPrograms(name),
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
      candidates.find(
        (window) => noted !== null && window.id === noted.key.id && deps.placer.isThere(noted.key),
      ) ?? candidates[0];
    if (anchor === undefined) return 'no-windows';
    const home = monitorOf(anchor.bounds, monitors);
    const onHome = candidates.filter(
      (window) => monitorOf(window.bounds, monitors)?.id === home?.id,
    );
    return { windows: onHome.slice(0, MAX_WINDOWS), missing: [] };
  }

  async function closeThis(signal: AbortSignal): Promise<ControlOutcome> {
    if (policyNow().readOnly) return { ok: false, reason: 'read-only' };
    // Only the window that had the keys when the bar was opened: nothing else is taken for it.
    if (noted === null || deps.now() - noted.at > NOTE_LIFETIME_MS) {
      return { ok: false, reason: 'unknown-window' };
    }
    const { key } = noted;
    // Without a mark it cannot be told from a new window with its handle (Windows refuses a mark to a program that runs as administrator, as it would refuse to close it).
    if (key.mark === undefined) return { ok: false, reason: 'refused' };
    const listed = await deps.probe.visible(signal);
    if (signal.aborted) return { ok: false, reason: 'stopped' };
    if (listed === null) return { ok: false, reason: 'cannot-look' };
    let found = listed.find((window) => window.id === key.id && window.pid === key.pid);
    let minimized = false;
    if (found === undefined) {
      // A window that was minimized as the bar came (a game that fills the screen is, when it loses the keys) still had them.
      const away = (await deps.probe.notShown?.(signal)) ?? [];
      const hidden = away.find((window) => window.id === key.id && window.pid === key.pid);
      if (hidden !== undefined && (await deps.placer.read(key))?.state === 'minimized') {
        found = hidden;
        minimized = true;
      }
    }
    if (found === undefined || !deps.placer.isThere(key))
      return { ok: false, reason: 'gone-window' };
    if (found.own) return { ok: false, reason: 'own-window' };
    // Always on top or not, as it had the keys; never the desktop or the taskbar. A minimized window has no size of its own on the screen.
    const bounds = minimized ? { x: 0, y: 0, width: MIN_WIDTH, height: MIN_HEIGHT } : found.bounds;
    if (!arrangeable({ ...found, topmost: false, bounds }, deps.selfPid)) {
      return { ok: false, reason: 'no-window' };
    }
    if (signal.aborted) return { ok: false, reason: 'stopped' };
    // Read-only mode may have been switched on while the windows were looked at.
    if (policyNow().readOnly) return { ok: false, reason: 'read-only' };
    return deps.placer.close(key)
      ? { ok: true, app: programName(found.app ?? 'it') }
      : { ok: false, reason: 'refused' };
  }

  /** The first window that fits, of those on the screen or else of those that are minimized, for each way of fitting in turn. */
  async function pickToSwitchTo(
    fits: readonly ((window: ProbedWindow) => boolean)[],
    shown: readonly ProbedWindow[],
    away: readonly ProbedWindow[],
  ): Promise<{ window: ProbedWindow; minimized: boolean } | undefined> {
    for (const fit of fits) {
      const visible = shown.find(fit);
      if (visible !== undefined) return { window: visible, minimized: false };
      for (const window of away.filter(fit)) {
        // One that its program hides (in the tray) or that is on another desktop is not minimized, and is left there.
        const standing = await deps.placer.read({ id: window.id, pid: window.pid });
        if (standing?.state === 'minimized') return { window, minimized: true };
      }
    }
    return undefined;
  }

  async function switchTo(name: string, signal: AbortSignal): Promise<ControlOutcome> {
    if (policyNow().readOnly) return { ok: false, reason: 'read-only' };
    const listed = await deps.probe.visible(signal);
    if (signal.aborted) return { ok: false, reason: 'stopped' };
    if (listed === null) return { ok: false, reason: 'cannot-look' };
    const away = (await deps.probe.notShown?.(signal)) ?? [];
    const known = knownPrograms(name);
    // A program's own name before the words of a title: "notepad" is the minimized Notepad, not a page about it.
    const picked = await pickToSwitchTo(
      [
        (window) => known.some((program) => sameProgram(program, window.app)),
        (window) => namesProgram(name, window),
        (window) => named(name, window),
      ],
      // Always on top or not: it is the user who names it. Never the desktop, the taskbar or a window of Beekeeper's.
      listed.filter((window) => arrangeable({ ...window, topmost: false }, deps.selfPid)),
      away.filter(
        (window) =>
          !window.own &&
          window.app !== null &&
          window.title.trim() !== '' &&
          // Restoring a window of another virtual desktop would take the user there.
          window.otherDesktop !== true,
      ),
    );
    if (signal.aborted) return { ok: false, reason: 'stopped' };
    if (picked === undefined) return { ok: false, reason: 'no-window' };
    // Read-only mode may have been switched on while the windows were looked for.
    if (policyNow().readOnly) return { ok: false, reason: 'read-only' };
    const { window, minimized } = picked;
    // Marked, so that a new window that is given its handle meanwhile is not taken for it. One that takes no mark (run as administrator) is known by its title, and is still gone to, as that closes nothing.
    const key = deps.placer.mark({ id: window.id, pid: window.pid });
    const { title } = window;
    const sameTitle = (): boolean => (deps.placer.titleOf(key)?.title ?? '') === title;
    const stillPicked = (): boolean =>
      deps.placer.isThere(key) && (key.mark !== undefined || sameTitle());
    try {
      // The mark is of whatever has the handle now: a window that was given it since it was picked is told by its title.
      if (!sameTitle()) return { ok: false, reason: 'gone-window' };
      if (minimized) {
        // Read-only mode is asked of the placer too, right before it changes the window.
        const restored = await deps.placer.place(
          key,
          { state: 'unminimize' },
          signal,
          () => !policyNow().readOnly && stillPicked(),
        );
        if (signal.aborted) return { ok: false, reason: 'stopped' };
        if (policyNow().readOnly) return { ok: false, reason: 'read-only' };
        if (!restored.ok) return { ok: false, reason: 'refused' };
      }
      if (!stillPicked()) return { ok: false, reason: 'gone-window' };
      const front = (await deps.probe.activate?.(window, signal, stillPicked)) ?? false;
      return front
        ? { ok: true, app: programName(window.app ?? name) }
        : { ok: false, reason: 'refused' };
    } finally {
      deps.placer.unmark(key);
    }
  }

  async function arrange(
    request: ArrangeRequest,
    caller: AbortSignal,
    options: ArrangeOptions = {},
  ): Promise<ArrangeOutcome> {
    const refused = refusal();
    if (refused !== null) return { ok: false, reason: refused };
    if (caller.aborted) return { ok: false, reason: 'stopped' };
    prune();
    const began = epoch;
    return supervised(caller, async (signal, haltedBy) => {
      /** The keys that were marked for this request, and are let go when it ends, but for those that a batch holds. */
      const marked = new Set<WindowKey>();
      try {
        return await arrangeNow(request, signal, haltedBy, began, options, marked);
      } finally {
        for (const key of marked) deps.placer.unmark(key);
      }
    });
  }

  async function arrangeNow(
    request: ArrangeRequest,
    signal: AbortSignal,
    haltedBy: () => ArrangeRefusal | null,
    began: number,
    { group, mayTouch }: ArrangeOptions,
    marked: Set<WindowKey>,
  ): Promise<ArrangeOutcome> {
    const listed = await deps.probe.visible(signal);
    // The switch or read-only mode may have turned while the windows were being looked at: nothing is moved then.
    const blocked = refusal();
    if (blocked !== null) return { ok: false, reason: blocked };
    if (listed === null) return { ok: false, reason: 'cannot-look' };
    const monitors = deps.monitors();
    const chosen = subjects(request, listed, monitors);
    if (typeof chosen === 'string') return { ok: false, reason: chosen };

    /** How each window stood when it was looked at, and the key with its mark by which it is moved and written down. */
    const standings = new Map<string, { key: WindowKey; before: Standing }>();
    const windows: ArrangeableWindow[] = [];
    const probed = new Map<string, ProbedWindow>();
    const results: ArrangedWindow[] = [];
    for (const window of chosen.windows) {
      // A program that the rules keep a task from now is not even marked.
      if (keptFrom(mayTouch, window)) {
        results.push({ app: programName(window.app ?? 'a program'), result: 'blocked' });
        continue;
      }
      // "This window" that could not be marked when it was noted (Windows refuses a mark, as it refuses a move, to a window of a program that runs as administrator) cannot be told from a new one with its handle.
      if (request.subject.kind === 'this' && noted?.key.mark === undefined) {
        results.push({ app: programName(window.app ?? 'a program'), result: 'refused' });
        continue;
      }
      // Marked before it is looked at, so that what is planned, moved and written down is this window, and not a new one that is given its handle meanwhile.
      const key = deps.placer.mark({ id: window.id, pid: window.pid });
      marked.add(key);
      const standing = await deps.placer.read(key);
      if (standing === null || window.app === null) continue;
      standings.set(window.id, { key, before: standing });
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
    // Every window is one that the task may not change: that is said, and not that there is no window.
    if (windows.length === 0 && results.length > 0) {
      return {
        ok: true,
        operation: request.operation,
        windows: results,
        missing: chosen.missing,
        undoable: false,
      };
    }
    const plan = planLayout({ operation: request.operation, windows, monitors });
    if (!plan.ok) return { ok: false, reason: plan.reason };

    const held: Held[] = [];
    let stopped = false;
    for (const move of plan.moves) {
      const app = programName(move.window.app ?? 'a program');
      const seen = standings.get(move.window.id);
      if (stopped || seen === undefined) {
        stopped = true;
        results.push({ app, result: 'stopped' });
        continue;
      }
      const { key, before } = seen;
      if (move.stays === true || isAlreadyThere(before, move.target)) {
        results.push({ app, result: 'unchanged' });
        continue;
      }
      // The last word before Windows is asked to change a window: the switch, read-only mode and a stop are looked at again, as any of them may have come since the request began.
      if (refusal() !== null || signal.aborted) {
        stopped = true;
        results.push({ app, result: 'stopped' });
        continue;
      }
      // And the rules for apps, which may have changed while the windows before this one were moved, and the title of the window with them; the placer asks again after every wait of its own.
      const mayChange = (): boolean => !keptNow(mayTouch, key, probed.get(move.window.id)?.app);
      if (!mayChange()) {
        results.push({ app, result: 'blocked' });
        continue;
      }
      const outcome = await deps.placer.place(key, move.target, signal, mayChange);
      if (outcome.ok) {
        held.push({ key, app, before, after: outcome.standing });
        results.push({ app, result: 'moved' });
      } else if (outcome.reason === 'blocked') {
        // A rule came while Windows was waited for: what had been done by then (a window that was restored first) is written down, so that it can be put back.
        const left = await deps.placer.read(key);
        if (left !== null && !stillThere(left, before))
          held.push({ key, app, before, after: left });
        results.push({ app, result: 'blocked' });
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
    if (kept) {
      // The batch holds the marks of its windows from here on.
      for (const { key } of held) marked.delete(key);
      const last = batches.at(-1);
      batches =
        group !== undefined && last?.group === group
          ? [...batches.slice(0, -1), { at: deps.now(), held: [...last.held, ...held], group }]
          : [...batches, { at: deps.now(), held, ...(group === undefined ? {} : { group }) }];
    }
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

  async function snapshot(signal: AbortSignal): Promise<SnapshotOutcome> {
    if (!policyNow().enabled) return { ok: false, reason: 'off' };
    if (signal.aborted) return { ok: false, reason: 'stopped' };
    const listed = await deps.probe.visible(signal);
    // The switch may have been turned off while the windows were being looked at: nothing is told then.
    if (!policyNow().enabled) return { ok: false, reason: 'off' };
    if (listed === null) return { ok: false, reason: 'cannot-look' };
    const windows: { app: string; frame: Rect }[] = [];
    for (const window of listed
      .filter((one) => arrangeable(one, deps.selfPid))
      .slice(0, MAX_WINDOWS)) {
      if (signal.aborted) return { ok: false, reason: 'stopped' };
      const standing = await standingOf(window);
      if (standing === null || window.app === null) continue;
      windows.push({ app: window.app, frame: standing.frame });
    }
    if (!policyNow().enabled) return { ok: false, reason: 'off' };
    return windows.length === 0
      ? { ok: false, reason: 'no-windows' }
      : { ok: true, windows, monitors: deps.monitors() };
  }

  async function onScreen(signal: AbortSignal): Promise<ReadonlySet<string> | null> {
    if (refusal() !== null || signal.aborted) return null;
    const listed = await deps.probe.visible(signal);
    // The switch or read-only mode may have turned while the windows were being looked at: nothing is told then.
    return listed === null || refusal() !== null ? null : new Set(listed.map(({ id }) => id));
  }

  /**
   * A keeper of the windows of some programs (focus mode). It remembers which windows it has minimized and which it leaves alone by their handles, with a mark on each, so that a new window that is given
   * the handle of one that was closed (of the same program too) is not taken for it, and forgets a window that is gone.
   */
  function keeper(programs: readonly string[], mayTouch?: MayTouch): WindowKeeper {
    const names = [...programs];
    const handled = new Map<string, WindowKey>();
    const released = new Map<string, WindowKey>();
    const tries = new Map<string, number>();
    /** Whether the windows that were put away when focus began have been told: a look that could not tell them is not the first. */
    let toldAway = false;

    const forget = (id: string): void => {
      const key = handled.get(id) ?? released.get(id);
      if (key !== undefined) deps.placer.unmark(key);
      handled.delete(id);
      released.delete(id);
      tries.delete(id);
    };

    /**
     * Forgets the windows that were remembered and are nowhere: not on the screen and not among the windows that exist and are not shown. A window that is only minimized by somebody is still there, and is remembered.
     */
    async function forgetGone(known: ReadonlySet<string>, signal: AbortSignal): Promise<void> {
      for (const [id, key] of [...handled, ...released]) {
        if (known.has(id) || signal.aborted) continue;
        if ((await deps.placer.read(key)) === null) forget(id);
      }
    }

    async function look(signal: AbortSignal): Promise<KeeperOutcome> {
      if (names.length === 0) return { ok: true, minimized: 0, letGo: 0 };
      const refused = refusal();
      if (refused !== null) return { ok: false, reason: refused };
      if (signal.aborted) return { ok: false, reason: 'stopped' };
      const listed = await deps.probe.visible(signal);
      // The windows of these programs that exist and are not on the screen (minimized, hidden by their program, on another desktop).
      const away =
        listed === null || deps.probe.notShown === undefined
          ? null
          : await deps.probe.notShown(signal, (app) =>
              names.some((name) => sameProgram(name, app)),
            );
      // The switch or read-only mode may have turned while the windows were being looked at: nothing is touched then.
      const turned = refusal();
      if (turned !== null) return { ok: false, reason: turned };
      if (signal.aborted) return { ok: false, reason: 'stopped' };
      if (listed === null) return { ok: false, reason: 'cannot-look' };

      const mine = listed
        .filter(
          (window) =>
            arrangeable(window, deps.selfPid) &&
            names.some((name) => isProgram(name, window)) &&
            !keptFrom(mayTouch, window),
        )
        .slice(0, MAX_WINDOWS);
      const awayIds = new Set<string>();
      for (const window of away ?? []) {
        if (!names.some((name) => isProgram(name, window))) continue;
        awayIds.add(window.id);
        // What was put away when focus began, by the person or by its program, is theirs, and is left alone when it comes back. A window that is not shown at a later look is one that its program has not shown yet: it is new when it is.
        if (
          !toldAway &&
          !handled.has(window.id) &&
          !released.has(window.id) &&
          !keptFrom(mayTouch, window)
        ) {
          released.set(window.id, deps.placer.mark({ id: window.id, pid: window.pid }));
        }
      }
      if (away !== null) toldAway = true;
      await forgetGone(new Set([...listed.map((window) => window.id), ...awayIds]), signal);
      // A window that has the handle of one that is remembered and not its mark is another one: Windows gives the handle of a closed window to a new one, and that is new.
      for (const window of mine) {
        const key = handled.get(window.id) ?? released.get(window.id);
        if (key !== undefined && !deps.placer.isThere(key)) forget(window.id);
      }
      const byId = new Map(mine.map((window) => [window.id, window]));
      const decision = decideKeeping(
        mine.map((window) => ({ id: window.id, app: programName(window.app ?? '') })),
        { handled: new Set(handled.keys()), released: new Set(released.keys()) },
      );
      for (const id of decision.release) {
        const key = handled.get(id);
        handled.delete(id);
        if (key !== undefined) released.set(id, key);
      }

      let minimized = 0;
      let tried = 0;
      for (const target of decision.minimize) {
        const window = byId.get(target.id);
        if (window === undefined) continue;
        // Marked before it is looked at and minimized, so that nothing is done to a window that is given its handle meanwhile. The mark stays for as long as the window is remembered.
        const key = deps.placer.mark({ id: window.id, pid: window.pid });
        let remembered = false;
        const remember = (among: Map<string, WindowKey>): void => {
          among.set(window.id, key);
          remembered = true;
        };
        try {
          const standing = await deps.placer.read(key);
          if (standing === null) continue;
          if (standing.state === 'minimized') {
            remember(handled);
            continue;
          }
          // A window that has no button in the taskbar (a dialog that its program owns) is left as it is: nobody could bring it back, and its owner is blocked while it is there.
          if (!standing.recoverable) continue;
          // A look is short: what is left is for the next one, so that a request of the person is not kept waiting behind a long row of windows.
          if (tried >= MAX_MINIMIZED_PER_LOOK) break;
          // The last word before Windows is asked to change a window: the switch, read-only mode and a stop are looked at again.
          const stopped = refusal() ?? (signal.aborted ? 'stopped' : null);
          if (stopped !== null) return { ok: false, reason: stopped };
          // And the rules for apps, which may have changed while the windows before this one were minimized, and the title of the window with them.
          const mayChange = (): boolean => !keptNow(mayTouch, key, window.app);
          if (!mayChange()) continue;
          tried += 1;
          // Quietly: what focus does on its own takes the keys from nobody.
          const outcome = await deps.placer.place(
            key,
            { state: 'minimize', quietly: true },
            signal,
            mayChange,
          );
          if (outcome.ok) {
            remember(handled);
            tries.delete(window.id);
            minimized += 1;
          } else if (outcome.reason === 'stopped') {
            return { ok: false, reason: refusal() ?? 'stopped' };
          } else if (outcome.reason === 'refused') {
            // A program with more rights than Beekeeper: it is not tried again.
            remember(released);
          } else if (!['gone', 'not-the-same', 'blocked'].includes(outcome.reason)) {
            const failures = (tries.get(window.id) ?? 0) + 1;
            tries.set(window.id, failures);
            if (failures >= MAX_KEEP_TRIES) remember(released);
          }
        } finally {
          if (!remembered) deps.placer.unmark(key);
        }
      }
      return { ok: true, minimized, letGo: decision.release.length };
    }

    return {
      tick: (caller) =>
        inTurn(() =>
          supervised(caller, async (signal) => {
            try {
              return await look(signal);
            } catch (error) {
              logger.warn(
                'A look at the windows to keep out of the way failed',
                failureForLog(error),
              );
              return { ok: false, reason: 'cannot-look' } as const;
            }
          }),
        ),
      end() {
        // After the look that is under way, which may still remember a window.
        void inTurn(() => {
          for (const id of [...handled.keys(), ...released.keys()]) forget(id);
          return Promise.resolve();
        });
      },
    };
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
    const back = notReached.length > 0 && epoch === began ? notReached.reverse() : [];
    if (back.length > 0) batches = [...batches, { at: batch.at, held: back }];
    letGo(batch.held.filter((entry) => !back.includes(entry)));
    const halted = stopped ? haltedBy() : null;
    return { ok: true, windows, ...(halted === null ? {} : { halted }) };
  }

  return {
    unavailable: refusal,

    noteForeground() {
      try {
        policyNow();
        const key = deps.placer.foregroundNow();
        forgetNoted();
        // "This window" is the window that has the keys now, before the bar takes them, whether arranging is on or not, as "close this window" needs no switch. It is marked at once, so that a new window that
        // is given its handle later is not taken for it.
        if (key !== null && key.pid !== deps.selfPid) {
          noted = { key: deps.placer.mark(key), at: deps.now() };
        }
      } catch (error) {
        forgetNoted();
        logger.warn('The window in front could not be noted', failureForLog(error));
      }
    },

    close: (signal) => inTurn(() => closeThis(signal)),
    switchTo: (name, signal) => inTurn(() => switchTo(name, signal)),
    arrange: (request, signal, options) => inTurn(() => arrange(request, signal, options)),
    keeper,
    onScreen,
    snapshot,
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

    dispose() {
      forget();
    },
  };
}
