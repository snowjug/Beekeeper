/**
 * The everyday tools of this PC (HiveTools), put together: the services that the commands of the bar use, and the family of tools that the Queen is
 * given. Each feature has its own switch in Settings > Tools (all off), which its service looks at for every call, and which decides whether its
 * tools are offered to a task at all. Nothing here reaches past a port: `app.ts` hands in the ports that touch the PC.
 */
import { isOffLimits } from '@shared/guardian/policy';
import type { Settings } from '@shared/settings';
import type { Logger } from '@shared/logger';
import type { ToolsSwitch } from '@shared/hive/tools/settings';
import { decide } from '../../guardian/policy';
import type { IpcRouter } from '../../ipc/router';
import type { Notifier } from '../../notifier';
import { createFileChanges, type AuditNote, type HoldReason } from './files/changes/engine';
import { createUndoJournal, type JournalStorage } from './files/changes/journal';
import type { FileOpsPort } from './files/changes/ports';
import { createPlanStore } from './files/changes/store';
import { createFileChangeTools } from './files/changeTools';
import type { TrashPort } from './files/duplicates/apply';
import { createDuplicates } from './files/duplicates/engine';
import type { HashPort } from './files/duplicates/group';
import { createOneAtATime } from './files/oneAtATime';
import { createFileSearchTools } from './files/tools';
import { createFileToolsService } from './files/service';
import { createSummaries, type SummariesDeps } from './files/summaries/engine';
import { createPalette, type PaletteDeps } from './palette/service';
import { registerPaletteHandlers } from './palette/handlers';
import { createUniversalSearch } from './search/service';
import type { ToolFamily } from './family';
import { createClipboard, type ClipboardDeps } from './clipboard/compose';
import { createClipboardTools } from './clipboard/queenTools';
import { createClipboardTransfer, type TransferDeps } from './clipboard/transfer';
import { createClipboardWriting, type WritingDeps } from './clipboard/writing';
import { registerClipboardHandlers } from './clipboard/handlers';
import type { FileSearchPort } from './ports';
import { createFocus } from './focus/service';
import { createRoutines } from './routines/service';
import { registerFocusHandlers } from './focus/handlers';
import { createPcTools } from './pcTools';
import type { DuplicatesService, FileChangesService, ToolsServices } from './services';
import { directoryNameOf, folderNamed, foldersOf } from './userFolders';
import type { MonitorsPort, WindowPlacerPort } from './windows/ports';
import { createWindowArranger, type WindowArrangerDeps } from './windows/service';
import { registerWorkspacesHandlers } from './workspaces/handlers';
import type { WorkspaceStorePort } from './workspaces/ports';
import { createWorkspaces } from './workspaces/service';

/** What the engine that changes files needs from the PC: the disk, the places that are protected, where its record is kept, and whether a private session is on. */
export interface ChangesDeps {
  ops: FileOpsPort;
  protectedPaths: () => readonly string[];
  /** The record of what was moved, which lets it be put back: a document of the user data folder. */
  storage: JournalStorage;
  /** A private session keeps no record on the disk. */
  isPrivate: () => boolean;
  /** The audit log: what is about to be done and what was done, in numbers and the name of the folder. `false` for a `begin` that could not be written: nothing is changed then. */
  audit?: (note: AuditNote) => boolean;
  now?: () => number;
  newId: () => string;
  /** Runs `run` every `ms` milliseconds until the function that it returns is called: what clears the record of what was moved of what is older than it is kept, since nothing else would while no file is changed. */
  every?: (ms: number, run: () => void) => () => void;
  /** What finding and removing copies needs from the PC (TO-08): hashes of files, the Recycle Bin and what a drive is. Without it nothing is looked for. */
  copies?: {
    hashes: HashPort;
    trash: TrashPort;
    isFixed: (path: string) => Promise<boolean>;
  };
}

export interface HiveToolsDeps {
  files: FileSearchPort;
  /** The settings as they are right now: asked at every look, so that a switch takes effect on the very next call. */
  settings: () => Settings;
  /** What the engine that changes files needs from the PC. Without it nothing here changes a file, and the commands that would say that organizing files is off. */
  changes?: ChangesDeps;
  /** What the smart clipboard history needs from the PC (TO-04). Without it nothing is recorded, and the commands that would say that the history is off. */
  clipboard?: ClipboardDeps;
  /** What arranging windows needs from the PC (TO-10). Without it no window is moved, and the commands that would say that arranging windows is off. */
  windows?: WindowsDeps;
  /** What workspaces need from the PC (TO-11): where they are kept. Without it none is kept, and the commands that would say that workspaces are off. */
  workspaces?: WorkspacesDeps;
  /** What focus mode needs (TO-16): the notifier that holds back what arrives by itself. Without it there is no focus mode, and the commands that would say that it is off. */
  focus?: FocusDeps;
  /** What summarizing a document needs (TO-13): a disk to read through, the models and the audit log. Without it the command says that summarizing is off. */
  summaries?: SummariesPorts;
  /** What the palette of the bar needs (TO-01): the commands, how words would be read, the apps of the PC. Without it nothing is listed while the person types. */
  palette?: PalettePorts;
  /** What rewriting and translating what was copied needs (TO-05) besides the clipboard's own ports: the models and the audit log. Without it the command says that it is off. */
  writing?: Pick<WritingDeps, 'models' | 'audit'>;
  /** What pasting what was copied into another app needs (TO-18) besides the clipboard's own ports: the windows, the keys, Guardian's rules and the audit log. Without it the command says that it is off. */
  transfer?: Pick<
    TransferDeps,
    'windows' | 'pasteKeys' | 'copyKeys' | 'holdBar' | 'programsOfName' | 'mayPaste' | 'audit'
  >;
}

/** Whether a model in the cloud may be given the words of the user's documents or clipboard: the switch of Settings > Tools, and not "Keep questions on this PC". */
const cloudTextAllowed = (settings: Settings): boolean =>
  settings.tools.cloudText && !settings.ai.localOnly;

/** What the palette needs of the program besides the files and workspaces of these tools, and the way to tell the bar to forget what it lists. */
export type PalettePorts = Pick<
  PaletteDeps,
  'commands' | 'routes' | 'apps' | 'newId' | 'isPrivate'
> & { forget: () => void };

/** What summarizing a document needs of the PC; what may be read and sent is decided by the settings, here. */
export type SummariesPorts = Pick<
  SummariesDeps,
  'disk' | 'protectedPaths' | 'isLocal' | 'resolve' | 'models' | 'isPrivate' | 'nonce' | 'audit'
>;

/** Summarizing with its switch, Guardian's permission to read files, the cloud switch and "Keep questions on this PC", and read-only mode, looked at for every call. */
function createDocumentSummaries(deps: HiveToolsDeps, ports: SummariesPorts) {
  return createSummaries({
    ...ports,
    search: deps.files,
    roots: () => deps.files.roots(),
    hold: () => {
      const settings = deps.settings();
      if (!settings.tools.summaries) return 'off';
      return settings.guardian.fileAccess === 'deny' ? 'denied' : null;
    },
    cloudAllowed: () => cloudTextAllowed(deps.settings()),
    readOnly: () => deps.settings().guardian.readOnly,
  });
}

/** What focus mode needs of the PC: the one way to tell the user of something (which can hold back the notices that arrive by themselves), whether a private session is on, the time, and a way to run something later. */
export interface FocusDeps {
  notifier: Pick<Notifier, 'notify' | 'hold'>;
  /** Whether a private session is on: focus that was on while it was makes no notice of the PC. */
  isPrivate?: () => boolean;
  now?: () => number;
  /** A clock that only goes forward. */
  monotonic?: () => number;
  schedule?: (run: () => void, ms: number) => () => void;
  logger?: Logger;
}

/** Runs something after a time, with the way to take it back. */
const realSchedule = (run: () => void, ms: number): (() => void) => {
  const timer = setTimeout(run, ms);
  return () => clearTimeout(timer);
};

/** What workspaces need of the PC: a document of the user data folder, the id of a new workspace and whether a private session is on. The windows that a workspace arranges are the ones of `windows`. */
export interface WorkspacesDeps {
  store: WorkspaceStorePort;
  isPrivate: () => boolean;
  newId: () => string;
  logger?: Logger;
}

/** What arranging windows needs of the PC: the windows that can be seen, where they are put, the monitors, and Beekeeper's own process. */
export interface WindowsDeps {
  probe: WindowArrangerDeps['probe'];
  placer: WindowPlacerPort;
  monitors: MonitorsPort;
  selfPid: number;
  /** The programs of the app that a word is the known name of ("file explorer" is explorer): the table of the PC. Without it a name is looked for by the looser words only. */
  knownPrograms?: WindowArrangerDeps['knownPrograms'];
  /** The programs that the name of an app stands for, as Guardian resolves it: the rules for apps may call an app as Windows shows it. */
  programsOf?: (app: string) => readonly string[];
  now?: () => number;
  logger?: Logger;
}

export interface HiveTools {
  /** What the commands of the bar use: `CommandServices.tools`. */
  services: ToolsServices;
  /** What the Queen is given: `QueenDeps.families`. */
  family: ToolFamily;
  /**
   * A private session ended: what it kept in memory (the record of what it moved, the plans that waited, the windows that were arranged) is gone with it, and a task that is private at this moment
   * (`QueenManager.overview`, so that one that has not looked at its tools yet counts) does nothing more with the clipboard.
   */
  endPrivateSession(tasks?: ReadonlyArray<{ view: { id: string }; isPrivate: boolean }>): void;
  /** The window in front is noted: asked right before the bar is shown, so that "this window" means the window that the user was in. */
  noteForeground(): void;
  /** The settings or the private session changed: what runs by itself (the clipboard history) starts, stops or deletes what it has to. */
  refresh(): void;
  /** The bar went away: what the palette looked for is stopped and the files that it listed are forgotten. */
  barHidden(): void;
  /** A stop: what the palette is opening is not opened. Returns how many there were. */
  stopPalette(): number;
  /** Whether the palette is opening a file, so that a stop has something of it to end. */
  paletteOpening(): boolean;
  /** The channels of the settings window that belong to these tools (the clipboard history's status and "Clear now"). */
  handle(router: Pick<IpcRouter, 'handle'>): void;
  /** The program ends: what runs by itself stops. */
  dispose(): void;
}

interface Changes {
  service: FileChangesService;
  /** Finding and removing copies; absent where the PC gives no hashes and no Recycle Bin. */
  duplicates?: DuplicatesService;
  /** A switch or a permission turned: what is under way and may not go on is ended. */
  refresh(): void;
  endPrivateSession(): void;
  dispose(): void;
}

/** How often the record of what was moved is cleared of what is older than it is kept, while the program runs. */
export const EXPIRE_EVERY_MS = 6 * 60 * 60 * 1000;

/** Why a feature that changes files may not now: its switch first, then Guardian's permission to use the files, then read-only mode. */
const holdOf =
  (deps: HiveToolsDeps, feature: 'fileChanges' | 'duplicates') => (): HoldReason | null => {
    const settings = deps.settings();
    if (!settings.tools[feature]) return 'off';
    if (settings.guardian.fileAccess === 'deny') return 'denied';
    return settings.guardian.readOnly ? 'read-only' : null;
  };

/** The engines that change files, each with its switch, Guardian's permission and read-only mode looked at for it. */
function createChanges(deps: HiveToolsDeps, ports: ChangesDeps): Changes {
  const hold = holdOf(deps, 'fileChanges');
  const now = ports.now ?? Date.now;
  const plans = createPlanStore({ now });
  const journal = createUndoJournal({ storage: ports.storage, isPrivate: ports.isPrivate, now });
  // Sorting, renaming, undoing and removing copies are one at a time, whichever engine does them.
  const oneAtATime = createOneAtATime();
  const userFolders = () => foldersOf(deps.files);
  const engine = createFileChanges({
    ops: ports.ops,
    roots: () => deps.files.roots(),
    protectedPaths: ports.protectedPaths,
    plans,
    journal,
    now,
    newId: ports.newId,
    hold,
    rules: () => deps.settings().tools.downloadRules,
    // The rules are for the folder that Windows calls Downloads, whatever its directory is called.
    isDownloads: (root) =>
      folderNamed(userFolders(), 'Downloads')?.path.toLowerCase() === root.toLowerCase(),
    ...(ports.audit === undefined ? {} : { audit: ports.audit }),
    oneAtATime,
  });
  const folders = (): string[] => userFolders().map((folder) => folder.name);
  // The engines find a folder by the name of its directory, which for a folder that was moved is not the name that a request says.
  const onDisk = <R extends { folder: string }>(request: R): R => ({
    ...request,
    folder: directoryNameOf(userFolders(), request.folder),
  });
  const holdCopies = holdOf(deps, 'duplicates');
  const copies =
    ports.copies === undefined
      ? undefined
      : createDuplicates({
          ops: ports.ops,
          ...ports.copies,
          roots: () => deps.files.roots(),
          protectedPaths: ports.protectedPaths,
          now,
          newId: ports.newId,
          hold: holdCopies,
          isPrivate: ports.isPrivate,
          audit: ports.audit ?? (() => true),
          oneAtATime,
        });
  // What is kept for longer than it is kept (a record of what was moved: old and new paths) goes when the program begins and every few hours after, and not only when the next change is written.
  const expire = (): void => {
    void journal.expire();
  };
  expire();
  const stopExpiring = ports.every?.(EXPIRE_EVERY_MS, expire);
  return {
    service: {
      ...engine,
      plan: (request, owner, signal, asker) => engine.plan(onDisk(request), owner, signal, asker),
      planRename: (request, owner, signal, asker) =>
        engine.planRename(onDisk(request), owner, signal, asker),
      survey: (folder, signal) => engine.survey(directoryNameOf(userFolders(), folder), signal),
      unavailable: hold,
      folders,
      hasRules: () => deps.settings().tools.downloadRules.length > 0,
    },
    ...(copies === undefined
      ? {}
      : {
          duplicates: {
            ...copies,
            find: (request, owner, signal, asked) =>
              copies.find(onDisk(request), owner, signal, asked),
            unavailable: holdCopies,
            folders,
          },
        }),
    refresh() {
      copies?.recheck();
    },
    endPrivateSession() {
      journal.endPrivateSession();
      plans.clear();
      copies?.endPrivateSession();
    },
    dispose() {
      stopExpiring?.();
    },
  };
}

export function createHiveTools(deps: HiveToolsDeps): HiveTools {
  const files = createFileToolsService({
    files: deps.files,
    enabled: () => deps.settings().tools.files,
    fileAccess: () => deps.settings().guardian.fileAccess,
    readOnly: () => deps.settings().guardian.readOnly,
  });
  const fileTools = createFileSearchTools(files);
  const changes = deps.changes === undefined ? undefined : createChanges(deps, deps.changes);
  const summaries =
    deps.summaries === undefined ? undefined : createDocumentSummaries(deps, deps.summaries);
  const clipboard =
    deps.clipboard === undefined ? undefined : createClipboard(deps.settings, deps.clipboard);
  // What was copied is read only when the user asks (its own switch), whether or not the history keeps anything.
  const writing =
    deps.writing === undefined || deps.clipboard === undefined
      ? undefined
      : createClipboardWriting({
          ...deps.writing,
          probe: deps.clipboard.probe,
          text: deps.clipboard.text,
          selfPid: deps.clipboard.selfPid,
          ...(clipboard === undefined ? {} : { history: clipboard }),
          enabled: () => deps.settings().tools.clipboardAi,
          cloudAllowed: () => cloudTextAllowed(deps.settings()),
          readOnly: () => deps.settings().guardian.readOnly,
          isPrivate: deps.clipboard.isPrivate,
        });
  const transfer =
    deps.transfer === undefined || deps.clipboard === undefined
      ? undefined
      : createClipboardTransfer({
          ...deps.transfer,
          probe: deps.clipboard.probe,
          text: deps.clipboard.text,
          selfPid: deps.clipboard.selfPid,
          ...(clipboard === undefined ? {} : { history: clipboard }),
          enabled: () => deps.settings().tools.transfer,
          isPrivate: deps.clipboard.isPrivate,
        });
  const windows =
    deps.windows === undefined
      ? undefined
      : createWindowArranger({
          probe: deps.windows.probe,
          placer: deps.windows.placer,
          monitors: deps.windows.monitors,
          policy: () => {
            const settings = deps.settings();
            return { enabled: settings.tools.windows, readOnly: settings.guardian.readOnly };
          },
          selfPid: deps.windows.selfPid,
          ...(deps.windows.knownPrograms === undefined
            ? {}
            : { knownPrograms: deps.windows.knownPrograms }),
          now: deps.windows.now ?? Date.now,
          ...(deps.windows.logger === undefined ? {} : { logger: deps.windows.logger }),
        });
  // Workspaces have their own switch. The windows that they give their places are those of the arranging of windows, which looks at its own switch.
  const workspaces =
    deps.workspaces === undefined
      ? undefined
      : createWorkspaces({
          store: deps.workspaces.store,
          ...(windows === undefined ? {} : { windows }),
          policy: () => {
            const settings = deps.settings();
            return { enabled: settings.tools.workspaces, readOnly: settings.guardian.readOnly };
          },
          isPrivate: deps.workspaces.isPrivate,
          newId: deps.workspaces.newId,
          ...(deps.workspaces.logger === undefined ? {} : { logger: deps.workspaces.logger }),
        });
  // Focus mode has its own switch too, and keeps the windows of its programs minimized only while arranging windows is on as well.
  const focus =
    deps.focus === undefined
      ? undefined
      : createFocus({
          policy: () => {
            const settings = deps.settings();
            return {
              enabled: settings.tools.focus,
              readOnly: settings.guardian.readOnly,
              apps: settings.tools.focusApps,
            };
          },
          now: deps.focus.now ?? Date.now,
          ...(deps.focus.monotonic === undefined ? {} : { monotonic: deps.focus.monotonic }),
          schedule: deps.focus.schedule ?? realSchedule,
          notifier: deps.focus.notifier,
          ...(deps.focus.isPrivate === undefined ? {} : { isPrivate: deps.focus.isPrivate }),
          ...(windows === undefined ? {} : { windows }),
          ...(deps.focus.logger === undefined ? {} : { logger: deps.focus.logger }),
        });

  // The tools that change the files of the user: always made (the kits of the bees name them, and a test names every tool that there is), offered only when the engine is there and the switch is on.
  const changeTools = createFileChangeTools(changes?.service, () => foldersOf(deps.files));
  // The tools for windows, focus mode and workspaces, made and offered as those are.
  const pcTools = createPcTools({
    focusActive: () => focus?.status().active === true,
    focusPrograms: () => {
      const { tools } = deps.settings();
      return tools.windows ? tools.focusApps : [];
    },
    // Guardian's rules for apps as they stand at the window that a task is about to change (they may have changed since the question was asked).
    mayTouch: ({ app, title, titleCut }) =>
      !isOffLimits(deps.settings().guardian, { app, title, titleCut }, deps.windows?.programsOf),
  });

  // The tools of the Queen for what was copied (TO-04, TO-05, TO-18), made and offered as those are: no word of the clipboard reaches the model that plans.
  const copied = deps.clipboard;
  const clipboardTools = createClipboardTools({
    ...(clipboard === undefined ? {} : { history: clipboard }),
    ...(copied === undefined
      ? {}
      : { probe: copied.probe, write: (text: string) => copied.text.write(text) }),
    // What Guardian refuses now (the permission of the clipboard, read-only mode) is not done, whatever it allowed when the step began.
    allowed: (kind) => decide({ kind }, { settings: deps.settings().guardian }).verdict !== 'deny',
    isPrivate: deps.clipboard?.isPrivate ?? (() => false),
    now: copied?.now ?? Date.now,
  });

  // The switch that decides whether a tool is offered: a tool that is on no list is never offered.
  const switchOf = new Map<string, ToolsSwitch>([
    ...fileTools.tools.map((tool): [string, ToolsSwitch] => [tool.name, 'files']),
    ...changeTools.tools.map((tool): [string, ToolsSwitch] => [tool.name, 'fileChanges']),
    ['focus_status', 'focus'],
    ['focus_start', 'focus'],
    ['list_workspaces', 'workspaces'],
    ['arrange_windows', 'windows'],
    ['list_clipboard_history', 'clipboardHistory'],
    ['copy_clipboard_item', 'clipboardHistory'],
    ['paste_clipboard', 'transfer'],
    ['rewrite_clipboard', 'clipboardAi'],
  ]);
  /** The service that the tools of a switch work through: a tool is offered only where there is one. */
  const serviceOf: Partial<Record<ToolsSwitch, unknown>> = {
    fileChanges: changes,
    focus,
    workspaces,
    windows,
    clipboardHistory: clipboard,
    transfer,
    clipboardAi: writing,
  };

  const palette =
    deps.palette === undefined
      ? undefined
      : createPalette({
          ...deps.palette,
          settings: deps.settings,
          files,
          ...(workspaces === undefined ? {} : { workspaces }),
        });

  return {
    services: {
      files,
      ...(changes === undefined ? {} : { changes: changes.service }),
      ...(changes?.duplicates === undefined ? {} : { duplicates: changes.duplicates }),
      ...(summaries === undefined ? {} : { summaries }),
      search: createUniversalSearch({
        settings: deps.settings,
        files,
        ...(workspaces === undefined ? {} : { workspaces }),
        ...(clipboard === undefined ? {} : { clipboard }),
      }),
      ...(clipboard === undefined ? {} : { clipboard }),
      ...(writing === undefined ? {} : { writing }),
      ...(transfer === undefined ? {} : { transfer }),
      ...(windows === undefined ? {} : { windows }),
      ...(workspaces === undefined ? {} : { workspaces }),
      ...(focus === undefined ? {} : { focus }),
      routines: createRoutines(() => deps.settings().tools.routines),
    },
    family: {
      id: 'tools',
      tools: [...fileTools.tools, ...changeTools.tools, ...pcTools.tools, ...clipboardTools.tools],
      modules: [
        ...fileTools.modules,
        ...changeTools.modules,
        ...pcTools.modules,
        ...clipboardTools.modules,
      ],
      visible: (tool) => {
        const feature = switchOf.get(tool.name);
        if (feature === undefined) return false;
        if (feature in serviceOf && serviceOf[feature] === undefined) return false;
        return deps.settings().tools[feature];
      },
    },
    endPrivateSession(tasks = []) {
      changes?.endPrivateSession();
      summaries?.endPrivateSession();
      writing?.endPrivateSession();
      transfer?.endPrivateSession();
      clipboardTools.endPrivateSession(
        tasks.filter((task) => task.isPrivate).map((task) => task.view.id),
      );
      windows?.endPrivateSession();
      workspaces?.endPrivateSession();
      palette?.end();
      deps.palette?.forget();
    },
    noteForeground() {
      windows?.noteForeground();
      transfer?.noteForeground();
    },
    refresh() {
      changes?.refresh();
      summaries?.refresh();
      clipboard?.refresh();
      windows?.refresh();
      workspaces?.refresh();
      focus?.refresh();
      palette?.end();
      deps.palette?.forget();
    },
    barHidden() {
      palette?.hide();
    },
    stopPalette() {
      return palette?.end() ?? 0;
    },
    paletteOpening() {
      return palette?.opening() ?? false;
    },
    handle(router) {
      if (clipboard !== undefined) registerClipboardHandlers({ router, history: clipboard });
      if (workspaces !== undefined) registerWorkspacesHandlers({ router, workspaces });
      if (focus !== undefined) registerFocusHandlers({ router, focus });
      if (palette !== undefined) registerPaletteHandlers({ router, palette });
    },
    dispose() {
      clipboard?.dispose();
      changes?.dispose();
      focus?.dispose();
      windows?.dispose();
    },
  };
}
