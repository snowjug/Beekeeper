/**
 * Workspaces (TO-11): a name for a few things that are opened together, an app, a file or a web page, each app with the place of the screen that its window goes to. This is the one place that decides
 * what is kept and what is opened, for the commands of the bar, the page of Settings and, later, a task's tool, so that no way in can leave a rule out.
 *
 * What is kept is the person's own list: it can be looked at, changed and taken away whatever the switch and read-only mode say (a Forget button works in every mode), and nothing is ever kept that is not a
 * workspace (`WorkspaceSchema`). Starting one, and making one of the windows on the screen, are held to the switch and to read-only mode: they are looked at right before each thing that is opened, as the
 * windows are (c-sec 202915 F1), and a request that is under way is ended when either turns. Nothing is ever closed, and nothing is opened in place of what was named: an app that is not found, or that
 * cannot be told from another, is said so.
 */
import {
  MAX_WORKSPACES,
  WorkspaceItemSchema,
  WorkspaceSchema,
  shownApp,
  workspaceKey,
  type Workspace,
  type WorkspaceItem,
} from '@shared/hive/tools/workspaces/model';
import { captureItems, programsLeftOut } from '@shared/hive/tools/workspaces/capture';
import { programIdentity } from '@shared/hive/tools/windows/program';
import type { Snap } from '@shared/hive/tools/windows/types';
import { failureForLog } from '@shared/failure';
import { silentLogger, type Logger } from '@shared/logger';
import { StoreLockedError } from '@shared/storeLocked';
import { parseSafeExternalUrl } from '@shared/url';
import { decideLaunch } from '../../../commands/apps-web/open-app';
import { createSupervisor } from '../supervision';
import type { WindowArranger } from '../windows/service';
import type { AppMatchRef, InstalledAppRef, OpenPorts, WorkspaceStorePort } from './ports';

/** How many apps a name is looked for among. */
const APP_LOOKUP_LIMIT = 8;
/** How long, and how often, a window that a program is opening is waited for before it is given its place. */
const WINDOW_POLL_MS = 500;
const WINDOW_WAIT_MS = 10_000;

export type WorkspaceRefusal = 'off' | 'read-only';

export interface WorkspacesPolicy {
  /** The switch of Settings > Tools that is for arranging windows and for workspaces. */
  enabled: boolean;
  /** Read-only mode of Settings > Guardian. */
  readOnly: boolean;
}

export interface WorkspacesDeps {
  store: WorkspaceStorePort;
  /** The arranging of windows, which gives the apps of a workspace their places and tells which windows are on the screen. Absent: places are not given, and a workspace cannot be made of the screen. */
  windows?: WindowArranger;
  /** Asked again at every call, so that a switch takes effect at once. */
  policy: () => WorkspacesPolicy;
  /** Whether a private session is on: a workspace is not made of the programs that are open while one is, since that would keep a record of what was done. */
  isPrivate: () => boolean;
  /** Makes the id of a workspace that is kept for the first time. */
  newId: () => string;
  /** The wait between two looks for a window. */
  sleep?: (ms: number) => Promise<void>;
  logger?: Logger;
}

export type SaveFailure = 'invalid' | 'too-many' | 'exists' | 'unknown' | 'locked';

export type SaveOutcome =
  | { ok: true; workspace: Workspace; replaced: boolean }
  | { ok: false; reason: SaveFailure; message?: string };

export type RemoveOutcome =
  { ok: true; workspace: Workspace } | { ok: false; reason: 'unknown' | 'locked' };

export type CaptureOutcome =
  | {
      ok: true;
      workspace: Workspace;
      replaced: boolean;
      /** How many programs with a window did not fit: a workspace holds at most as many as `MAX_ITEMS`. */
      left: number;
      /** Whether the file has it yet: it is written within a moment, and again later when it could not be. False: it is kept in memory only, and is gone when Beekeeper closes before the file can be written. */
      onDisk: boolean;
    }
  | CaptureFailure;

/** What was kept of the windows that are open, before the file was asked whether it has it. */
type Kept = Omit<Extract<CaptureOutcome, { ok: true }>, 'onDisk'>;

export type CaptureFailure = {
  ok: false;
  reason:
    | WorkspaceRefusal
    | SaveFailure
    /** The workspace that the person agreed to replace was changed or deleted since they were asked. */
    | 'changed'
    /** The arranging of windows, which looks at the windows, is off (it has its own switch). */
    | 'windows-off'
    /** A private session is on, or began or ended while the windows were looked at: nothing is kept of what is open. */
    | 'private'
    | 'cannot-look'
    | 'no-windows'
    | 'stopped';
};

export type ItemResultKind =
  | 'opened'
  /** Nothing that is installed comes to the name. */
  | 'not-found'
  /** The name comes to more than one app, or to none that comes close enough: nothing was opened. */
  | 'unclear'
  /** The file or the page may not be opened (the tools for files are off, the address is not https...): `why` says. */
  | 'refused'
  | 'failed'
  /** It was not reached: the switch, read-only mode or a stop came first. */
  | 'stopped';

export interface ItemResult {
  item: WorkspaceItem;
  result: ItemResultKind;
  /** For a file that the files service would not open: what it said. For an address that is not one: "address". */
  why?: string;
}

export type SlotResultKind =
  | 'placed'
  /** No window of the program was seen in time. */
  | 'no-window'
  | 'not-arranged'
  /** The arranging of windows is off (it has its own switch): the program was started and its window was left where it is. */
  | 'windows-off'
  | 'stopped';

export interface SlotResult {
  app: string;
  slot: Snap;
  result: SlotResultKind;
}

export type StartOutcome =
  | {
      ok: true;
      workspace: Workspace;
      items: readonly ItemResult[];
      slots: readonly SlotResult[];
      /** The switch was turned off, or read-only mode was turned on, while it was being started: what was not reached was left as it was. */
      halted?: WorkspaceRefusal;
    }
  | {
      ok: false;
      reason:
        | WorkspaceRefusal
        | 'unknown'
        | 'stopped'
        /** It is not what the person was asked about: the workspace was changed, or the switch or the mode turned, since. */
        | 'changed';
    };

/** What a person was asked about, which is what a yes to the question starts: the workspace as it was shown, and the stretch of time (see `Workspaces.session`) that it was shown in. */
export interface AskedAbout {
  workspace: Workspace;
  session: number;
}

export interface Workspaces {
  /** Why a workspace cannot be started or made of the screen now: the switch is off, or read-only mode is on. Null when it can. */
  unavailable(): WorkspaceRefusal | null;
  /** The file cannot be read now: nothing can be changed, and what is listed is not all that is kept. */
  ready(): boolean;
  list(): readonly Workspace[];
  /** The workspace that a name is, in any case and with any spaces between the words. */
  find(name: string): Workspace | null;
  /** Keeps a workspace: a new one, or the one that `id` names changed. */
  save(input: unknown, options?: { replace?: boolean }): SaveOutcome;
  remove(id: string): RemoveOutcome;
  /**
   * Makes a workspace of the windows that are on the screen, and keeps it. `replacing` is the workspace that a person agreed to put it in the place of: it is replaced only while it is what they were shown, when the
   * windows are kept, and nothing is kept otherwise (`changed`).
   */
  capture(
    name: string,
    ports: Pick<OpenPorts, 'findApps' | 'findAppsByProgram'>,
    signal: AbortSignal,
    options?: { replacing?: Workspace },
  ): Promise<CaptureOutcome>;
  /**
   * Starts a workspace. `asked` is what a yes is given to: the workspace is started only when it is that, as it is kept now, and when the switch and the mode have not turned off since
   * (`changed` otherwise), so that a yes to a question that is old, or to the preview of a workspace that was edited meanwhile, opens nothing.
   */
  start(
    id: string,
    ports: OpenPorts,
    signal: AbortSignal,
    asked?: AskedAbout,
  ): Promise<StartOutcome>;
  /** Counts the stretches of time in which workspaces may be started: it goes up whenever the switch or read-only mode is seen to forbid them, and when a private session begins or ends. */
  session(): number;
  /** Whether what was written is on the disk: the file follows a change within a moment, and a person who is told that it is gone should be told the truth. */
  flush(): Promise<boolean>;
  /** A private session ended. */
  endPrivateSession(): void;
  /** The switch, read-only mode or a private session may have turned: what is being started is ended when it must be. */
  refresh(): void;
}

const HALT_WORDS: Readonly<Record<WorkspaceRefusal, string>> = {
  off: 'Workspaces were turned off.',
  'read-only': 'Read-only mode was turned on.',
};

const noop = (): void => undefined;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const KEYS = new Set(['id', 'name', 'items']);

/** What a name of an app comes to among the installed apps. */
type Resolved = { kind: 'launch'; match: AppMatchRef } | { kind: 'unclear' } | { kind: 'none' };

/**
 * The app among those that start a program that is the one to open: the one whose name also fits the program clearly (the apps that a program is started by are often more than one: a browser has a shortcut for
 * each web app that it made), and the only one too, as a shortcut may start the program with arguments of its own. `unclear` when several start it and none is clearly the one, and `none` when no app starts it, or the
 * only one that does is not called for it: what is called so is then looked for.
 */
function startedBy(program: string, starting: readonly AppMatchRef[]): Resolved {
  if (starting.length === 0) return { kind: 'none' };
  const decision = decideLaunch(program, starting);
  if (decision.kind === 'launch') return { kind: 'launch', match: decision.match };
  return starting.length === 1 ? { kind: 'none' } : { kind: 'unclear' };
}

/**
 * The app that a program that was seen in a window is kept by the name of: the one that would be opened for it, else the only one that starts it, however little its name says of the program (the window was seen, and
 * the person reads the name that is kept).
 */
function seenAs(program: string, starting: readonly AppMatchRef[]): AppMatchRef | undefined {
  const chosen = startedBy(program, starting);
  if (chosen.kind === 'launch') return chosen.match;
  return chosen.kind === 'none' ? starting[0] : undefined;
}

/**
 * The app that a name of an app in a workspace is, and may be opened for it: the app that starts the program of that name (the name of a program that was seen in a window is no name of an app, and the ranking of names does
 * not find one by it), else the one that the name is clearly of (what the person calls it: "Word", "Google Chrome"), never a shortcut that only starts that program (a web app of a browser is not the browser).
 */
async function appNamed(
  name: string,
  ports: Pick<OpenPorts, 'findApps' | 'findAppsByProgram'>,
): Promise<Resolved> {
  const starting = startedBy(name, await ports.findAppsByProgram(name, APP_LOOKUP_LIMIT));
  if (starting.kind !== 'none') return starting;
  const named = (await ports.findApps(name, APP_LOOKUP_LIMIT)).filter(
    (match) => match.substitute !== true,
  );
  const decision = decideLaunch(name, named);
  if (decision.kind === 'launch') return { kind: 'launch', match: decision.match };
  return decision.kind === 'choose' ? { kind: 'unclear' } : { kind: 'none' };
}

/** Whether the app says which program its windows are found by: a shortcut by where it leads, a built-in app by its entry of the catalog. */
const tellsProgram = (app: InstalledAppRef): app is InstalledAppRef & { program: string } =>
  typeof app.program === 'string' && app.program !== '';

/** The programs in whose windows many apps show: the consoles of Windows all run in "mmc", and a window of it is not told from that of another console. */
const SHARED_BY_MANY: ReadonlySet<string> = new Set(['mmc']);

/** The shells: the window of one is drawn by another program (conhost.exe, or Windows Terminal, which shows others too), so that no window can be told to be the one that was opened. */
const SHELLS: ReadonlySet<string> = new Set(['cmd', 'powershell', 'pwsh']);

/** File Explorer draws the Control Panel too (both are explorer.exe): only a window that was not on the screen before it was opened is taken for its. */
const EXPLORER = 'explorer';

/** What the arranging of windows is to find an app that was opened by: the program (null when no window can be told to be its), and the windows that were there before it was opened. */
interface Placing {
  program: string | null;
  before?: ReadonlySet<string> | null;
}

/** Whether two apps are the same: what an app is started by (the file of a shortcut, the package of a packaged app, the file of a built-in app) names one. */
const sameApp = (one: InstalledAppRef, other: InstalledAppRef): boolean =>
  one.target === other.target;

/** Whether two workspaces are the same: the same id, name and items in the same order. */
const same = (one: Workspace, other: Workspace): boolean =>
  one.id === other.id && JSON.stringify(one) === JSON.stringify(other);

export function createWorkspaces(deps: WorkspacesDeps): Workspaces {
  const logger = deps.logger ?? silentLogger;
  const sleep =
    deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const supervisor = createSupervisor<WorkspaceRefusal>(HALT_WORDS);
  let queue: Promise<void> = Promise.resolve();
  /** What a question that was put to the person belongs to: it moves on whenever the switch or the mode forbids workspaces, and whenever a private session begins or ends. */
  let epoch = 0;
  /** Counts the private sessions that began or ended: a capture of the windows that was under way is not kept over one. */
  let privateEpoch = 0;
  let wasPrivate = deps.isPrivate();

  /** One start at a time: a second is made when the first is done. */
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const turn = queue.then(work);
    queue = turn.then(noop, noop);
    return turn;
  };

  /** The policy as it is now, and whatever is being started is ended every time that it is seen to forbid it. */
  const refusal = (): WorkspaceRefusal | null => {
    const policy = deps.policy();
    if (!policy.enabled) {
      epoch += 1;
      supervisor.halt('off');
      return 'off';
    }
    if (policy.readOnly) {
      epoch += 1;
      supervisor.halt('read-only');
      return 'read-only';
    }
    return null;
  };

  /** A private session that began or ended since it was last looked at ends a stretch of time. */
  const privateNow = (): boolean => {
    const now = deps.isPrivate();
    if (now !== wasPrivate) {
      wasPrivate = now;
      privateEpoch += 1;
    }
    return now;
  };

  const list = (): readonly Workspace[] => deps.store.read().workspaces;

  const find = (name: string): Workspace | null => {
    const key = workspaceKey(name);
    return key === '' ? null : (list().find((one) => workspaceKey(one.name) === key) ?? null);
  };

  /** Writes the document, or says that the file cannot be written now. */
  function write(workspaces: readonly Workspace[]): boolean {
    try {
      deps.store.write({ version: 1, workspaces: [...workspaces] });
      return true;
    } catch (error) {
      if (!(error instanceof StoreLockedError)) {
        logger.warn('The workspaces could not be written', failureForLog(error));
      }
      return false;
    }
  }

  function save(input: unknown, options: { replace?: boolean } = {}): SaveOutcome {
    if (!deps.store.ready()) return { ok: false, reason: 'locked' };
    if (!isRecord(input) || !Object.keys(input).every((key) => KEYS.has(key))) {
      return { ok: false, reason: 'invalid' };
    }
    const current = list();
    let target: Workspace | undefined;
    if (input['id'] !== undefined) {
      target = current.find((one) => one.id === input['id']);
      if (target === undefined) return { ok: false, reason: 'unknown' };
    }
    const parsed = WorkspaceSchema.safeParse({
      id: target?.id ?? deps.newId(),
      name: input['name'],
      items: input['items'],
    });
    if (!parsed.success) {
      return {
        ok: false,
        reason: 'invalid',
        message: parsed.error.issues[0]?.message ?? 'not a workspace',
      };
    }
    const key = workspaceKey(parsed.data.name);
    const sameName = current.find((one) => workspaceKey(one.name) === key);
    if (sameName !== undefined && sameName.id !== target?.id) {
      if (target !== undefined || options.replace !== true) return { ok: false, reason: 'exists' };
      target = sameName;
    }
    if (target === undefined && current.length >= MAX_WORKSPACES) {
      return { ok: false, reason: 'too-many' };
    }
    const workspace: Workspace = { ...parsed.data, id: target?.id ?? parsed.data.id };
    const next =
      target === undefined
        ? [...current, workspace]
        : current.map((one) => (one.id === target?.id ? workspace : one));
    if (!write(next)) return { ok: false, reason: 'locked' };
    return { ok: true, workspace, replaced: target !== undefined };
  }

  function remove(id: string): RemoveOutcome {
    if (!deps.store.ready()) return { ok: false, reason: 'locked' };
    const gone = list().find((one) => one.id === id);
    if (gone === undefined) return { ok: false, reason: 'unknown' };
    if (!write(list().filter((one) => one.id !== id))) return { ok: false, reason: 'locked' };
    return { ok: true, workspace: gone };
  }

  /**
   * The name that the person knows an app by, for a program that was seen in a window: the name of the installed app that starts that program (told by what it starts, and not by what it is called), so that what is kept
   * reads as "Word" and not as "winword". It is kept only when the app tells its own program (a shortcut by where it leads, a built-in app by its entry of the catalog), since that is what its windows are found by
   * afterwards, and only when that name comes to the same app again when it is started. Otherwise the name of the program itself, which is what a window has and what starting it looks for first.
   */
  async function knownAs(
    item: WorkspaceItem,
    ports: Pick<OpenPorts, 'findApps' | 'findAppsByProgram'>,
  ): Promise<WorkspaceItem> {
    if (item.kind !== 'app') return item;
    try {
      const match = seenAs(item.app, await ports.findAppsByProgram(item.app, APP_LOOKUP_LIMIT));
      if (match === undefined || !tellsProgram(match.app)) return item;
      const { name } = match.app;
      const renamed = WorkspaceItemSchema.safeParse({ ...item, app: name });
      if (!renamed.success) return item;
      const again = await appNamed(name, ports);
      return again.kind === 'launch' && sameApp(again.match.app, match.app) ? renamed.data : item;
    } catch {
      return item;
    }
  }

  async function capture(
    name: string,
    ports: Pick<OpenPorts, 'findApps' | 'findAppsByProgram'>,
    caller: AbortSignal,
    { replacing }: { replacing?: Workspace } = {},
  ): Promise<CaptureOutcome> {
    const refused = refusal();
    if (refused !== null) return { ok: false, reason: refused };
    // Which programs are open is a record of what was done: a private session keeps none.
    if (privateNow()) return { ok: false, reason: 'private' };
    const windows = deps.windows;
    if (windows === undefined) return { ok: false, reason: 'windows-off' };
    if (!WorkspaceSchema.shape.name.safeParse(name).success)
      return { ok: false, reason: 'invalid' };
    if (!deps.store.ready()) return { ok: false, reason: 'locked' };
    /** Whether the workspace that was to be replaced is not what the person was shown any more. A file that cannot be read says nothing of it: `save` says that. */
    const replacedIsGone = (): boolean =>
      replacing !== undefined && deps.store.ready() && !list().some((one) => same(one, replacing));
    if (replacedIsGone()) return { ok: false, reason: 'changed' };
    if (replacing === undefined && find(name) !== null) return { ok: false, reason: 'exists' };
    if (caller.aborted) return { ok: false, reason: 'stopped' };
    const began = privateEpoch;
    /**
     * Nothing is kept when the switch or the mode forbids workspaces, or when a private session is on, or began or ended, since the capture began. (A switch that went off and on is no case of its own: every
     * look that sees it off ends the request that is under way, which is stopped then.)
     */
    const unchanged = (): CaptureFailure | null => {
      const turned = refusal();
      if (turned !== null) return { ok: false, reason: turned };
      return privateNow() || privateEpoch !== began ? { ok: false, reason: 'private' } : null;
    };
    const outcome = await supervisor.run(caller, async (signal): Promise<Kept | CaptureFailure> => {
      const looked = await windows.snapshot(signal);
      const changed = unchanged();
      if (changed !== null) return changed;
      if (!looked.ok) {
        return {
          ok: false,
          reason: looked.reason === 'off' ? 'windows-off' : looked.reason,
        };
      }
      const items: WorkspaceItem[] = [];
      const captured = captureItems(looked.windows, looked.monitors);
      // Windows of programs that no workspace may name (a name with a colon or a slash) leave nothing to keep: that is no fault of the name that was given.
      if (captured.length === 0) return { ok: false, reason: 'no-windows' };
      for (const item of captured) {
        if (signal.aborted) return { ok: false, reason: 'stopped' };
        items.push(await knownAs(item, ports));
      }
      const again = unchanged();
      if (again !== null) return again;
      if (signal.aborted) return { ok: false, reason: 'stopped' };
      // Nothing is waited for between this look and the write: what is replaced is what was looked at.
      if (replacedIsGone()) return { ok: false, reason: 'changed' };
      const saved = save(
        replacing === undefined
          ? { name, items }
          : { id: replacing.id, name: replacing.name, items },
      );
      return saved.ok
        ? { ...saved, left: programsLeftOut(looked.windows, captured) }
        : { ok: false, reason: saved.reason };
    });
    // What was kept is told to be on the disk only when the file has it: the write follows a change within a moment, and this waits for it (a stop does not undo what was kept).
    return outcome.ok ? { ...outcome, onDisk: await deps.store.flush() } : outcome;
  }

  /**
   * The program by which the windows of an app that was started are found, as the name of its file: the one that the app says (where its shortcut leads, the file that a built-in app shows its windows as),
   * else the name that the workspace holds (a program that was seen in a window is kept by that name, and a name that is the name of a program is that program). A program that many apps share is no way to
   * find the window of one of them, so the name is all there is then, and no window is moved for it. Null when no window is to be looked for: a shell, and a program with a space at an end of its name
   * (" tool.exe"), which the arranging of windows, leaving the spaces around a name out, would take for another file.
   */
  const programOf = (
    app: InstalledAppRef,
    item: Extract<WorkspaceItem, { kind: 'app' }>,
  ): string | null => {
    const program =
      tellsProgram(app) && !SHARED_BY_MANY.has(app.program) ? app.program : shownApp(item.app);
    const shell =
      SHELLS.has(programIdentity(program)) ||
      (app.kind === 'builtin' && SHELLS.has(programIdentity(app.target)));
    return shell || program !== program.trim() ? null : program;
  };

  async function openItem(
    item: WorkspaceItem,
    ports: OpenPorts,
    signal: AbortSignal,
  ): Promise<ItemResult & { placing?: Placing }> {
    try {
      switch (item.kind) {
        case 'app': {
          const chosen = await appNamed(shownApp(item.app), ports);
          if (signal.aborted || refusal() !== null) return { item, result: 'stopped' };
          if (chosen.kind === 'none') return { item, result: 'not-found' };
          if (chosen.kind === 'unclear') return { item, result: 'unclear' };
          const lastLook = (): void => {
            // The last word, asked right before the program is started: the switch and the mode are looked at again.
            if (refusal() !== null || signal.aborted)
              throw new Error('It was ended before it was started.');
          };
          // The look is handed on. A guard that stands over the system calls (read-only mode) puts a look of its own in its place, and what is left of the time before the program is started is covered by the
          // signal, which is ended by the supervisor the moment the switch or the mode turns, and which `launchApp` honours until the program is started.
          const program = programOf(chosen.match.app, item);
          const before =
            item.slot !== undefined && program !== null && programIdentity(program) === EXPLORER
              ? await deps.windows?.onScreen(signal)
              : undefined;
          await ports.launchApp(chosen.match.app, signal, lastLook);
          const placing = { program, ...(before === undefined ? {} : { before }) };
          return { item, result: 'opened', placing };
        }
        case 'file': {
          const answer = await ports.openFile(item.path, signal, () =>
            Promise.resolve(refusal() === null && !signal.aborted),
          );
          if (!answer.ok) return { item, result: 'refused', why: answer.reason };
          return { item, result: answer.value ? 'opened' : 'failed' };
        }
        case 'url': {
          const url = parseSafeExternalUrl(item.url);
          if (url === null || url.protocol !== 'https:') {
            return { item, result: 'refused', why: 'address' };
          }
          return { item, result: (await ports.openUrl(url.href)) ? 'opened' : 'failed' };
        }
      }
    } catch (error) {
      logger.warn('Something of a workspace could not be opened', failureForLog(error));
      return { item, result: 'failed' };
    }
  }

  /**
   * Gives the windows of the apps that were started their places, waiting for the programs to open them. They are looked for together, every half second, and for ten seconds in all (not ten for each
   * program), and only by the name of the program that each was started as: the title of a window is not looked in, so that a window of another program is not moved for a word in its title.
   * What is done is put back by one "put my windows back".
   */
  async function placeAll(
    wanted: readonly (Placing & { app: string; slot: Snap })[],
    arranger: WindowArranger | undefined,
    signal: AbortSignal,
  ): Promise<SlotResult[]> {
    const done = new Map<number, SlotResult>();
    const settle = (index: number, kind: SlotResultKind): void => {
      const one = wanted[index];
      if (one !== undefined) done.set(index, { app: one.app, slot: one.slot, result: kind });
    };
    const ordered = (): SlotResult[] =>
      wanted.flatMap((_unused, index) => {
        const one = done.get(index);
        return one === undefined ? [] : [one];
      });
    if (wanted.length === 0) return [];
    if (arranger === undefined) {
      wanted.forEach((_unused, index) => settle(index, 'not-arranged'));
      return ordered();
    }
    const group = Symbol('workspace');
    for (let waited = 0; ; waited += WINDOW_POLL_MS) {
      for (const [index, one] of wanted.entries()) {
        if (done.has(index)) continue;
        if (refusal() !== null || signal.aborted) {
          settle(index, 'stopped');
          continue;
        }
        const { program, before } = one;
        if (program === null || before === null) {
          // No window can be told to be the one of this app: none is looked for.
          settle(index, arranger.unavailable() === 'off' ? 'windows-off' : 'not-arranged');
          continue;
        }
        const outcome = await arranger.arrange(
          {
            operation: { kind: 'snap', where: one.slot },
            subject: {
              kind: 'apps',
              names: [program],
              byProgram: true,
              ...(before === undefined ? {} : { notAmong: before }),
            },
          },
          signal,
          { group },
        );
        if (outcome.ok) {
          // A window that was not reached because the arranging was ended says so itself (the switch of the windows, the mode, a stop of the person or the switch of the workspaces ended it): none of them is Windows refusing to move it.
          const cut = outcome.windows.some(({ result }) => result === 'stopped');
          if (outcome.halted === 'off') settle(index, 'windows-off');
          else if (cut) settle(index, 'stopped');
          else {
            const there = outcome.windows.every(
              ({ result }) => result === 'moved' || result === 'unchanged',
            );
            settle(index, there ? 'placed' : 'not-arranged');
          }
        } else if (outcome.reason === 'off') settle(index, 'windows-off');
        else if (outcome.reason === 'read-only' || outcome.reason === 'stopped') {
          settle(index, 'stopped');
        } else if (outcome.reason !== 'no-windows') settle(index, 'not-arranged');
      }
      if (done.size === wanted.length) break;
      if (waited >= WINDOW_WAIT_MS) {
        wanted.forEach((_unused, index) => {
          if (!done.has(index)) settle(index, 'no-window');
        });
        break;
      }
      await sleep(WINDOW_POLL_MS);
    }
    return ordered();
  }

  async function run(
    workspace: Workspace,
    ports: OpenPorts,
    signal: AbortSignal,
    haltedBy: () => WorkspaceRefusal | null,
  ): Promise<StartOutcome> {
    const items: ItemResult[] = [];
    const opening = new Map<number, Placing>();
    let stopped = false;
    for (const [index, item] of workspace.items.entries()) {
      // The last word before something is opened: the switch, read-only mode and a stop are looked at again, as any of them may have come since the start began.
      if (stopped || refusal() !== null || signal.aborted) {
        stopped = true;
        items.push({ item, result: 'stopped' });
        continue;
      }
      const { placing, ...opened } = await openItem(item, ports, signal);
      // What came of an item after the switch, the mode or a stop took effect is not its own failure: it was not reached.
      if (opened.result !== 'opened' && (refusal() !== null || signal.aborted)) {
        stopped = true;
        items.push({ item, result: 'stopped' });
        continue;
      }
      if (placing !== undefined) opening.set(index, placing);
      items.push(opened);
    }
    const wanted: (Placing & { app: string; slot: Snap })[] = [];
    for (const [index, item] of workspace.items.entries()) {
      const placing = opening.get(index);
      if (item.kind !== 'app' || item.slot === undefined || placing === undefined) continue;
      wanted.push({ ...placing, app: shownApp(item.app), slot: item.slot });
    }
    const slots = await placeAll(wanted, deps.windows, signal);
    const ended =
      items.some(({ result }) => result === 'stopped') ||
      slots.some(({ result }) => result === 'stopped');
    const halted = ended ? haltedBy() : null;
    return { ok: true, workspace, items, slots, ...(halted === null ? {} : { halted }) };
  }

  function start(
    id: string,
    ports: OpenPorts,
    caller: AbortSignal,
    asked?: AskedAbout,
  ): Promise<StartOutcome> {
    return inTurn(async () => {
      const refused = refusal();
      if (refused !== null) return { ok: false, reason: refused };
      const workspace = list().find((one) => one.id === id);
      if (workspace === undefined) return { ok: false, reason: 'unknown' };
      if (
        asked !== undefined &&
        (asked.session !== session() || !same(workspace, asked.workspace))
      ) {
        return { ok: false, reason: 'changed' };
      }
      if (caller.aborted) return { ok: false, reason: 'stopped' };
      return supervisor.run(caller, (signal, haltedBy) => run(workspace, ports, signal, haltedBy));
    });
  }

  function session(): number {
    privateNow();
    return epoch + privateEpoch;
  }

  return {
    unavailable: refusal,
    ready: () => deps.store.ready(),
    list,
    find,
    save,
    remove,
    flush: () => deps.store.flush(),
    capture,
    start,
    session,
    endPrivateSession() {
      privateEpoch += 1;
      wasPrivate = deps.isPrivate();
    },
    refresh() {
      refusal();
      privateNow();
    },
  };
}
