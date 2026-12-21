/**
 * The everyday tools of this PC (HiveTools), put together: the services that the commands of the bar use, and the family of tools that the Queen is
 * given. Each feature has its own switch in Settings > Tools (all off), which its service looks at for every call, and which decides whether its
 * tools are offered to a task at all. Nothing here reaches past a port: `app.ts` hands in the ports that touch the PC.
 */
import { win32 } from 'node:path';
import type { Settings } from '@shared/settings';
import type { ToolsSwitch } from '@shared/hive/tools/settings';
import type { IpcRouter } from '../../ipc/router';
import { createFileChanges, type AuditNote, type HoldReason } from './files/changes/engine';
import { createUndoJournal, type JournalStorage } from './files/changes/journal';
import type { FileOpsPort } from './files/changes/ports';
import { createPlanStore } from './files/changes/store';
import { createFileSearchTools } from './files/tools';
import { createFileToolsService } from './files/service';
import type { ToolFamily } from './family';
import { createClipboard, type ClipboardDeps } from './clipboard/compose';
import { registerClipboardHandlers } from './clipboard/handlers';
import type { FileSearchPort } from './ports';
import type { FileChangesService, ToolsServices } from './services';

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
}

export interface HiveToolsDeps {
  files: FileSearchPort;
  /** The settings as they are right now: asked at every look, so that a switch takes effect on the very next call. */
  settings: () => Settings;
  /** What the engine that changes files needs from the PC. Without it nothing here changes a file, and the commands that would say that organizing files is off. */
  changes?: ChangesDeps;
  /** What the smart clipboard history needs from the PC (TO-04). Without it nothing is recorded, and the commands that would say that the history is off. */
  clipboard?: ClipboardDeps;
}

export interface HiveTools {
  /** What the commands of the bar use: `CommandServices.tools`. */
  services: ToolsServices;
  /** What the Queen is given: `QueenDeps.families`. */
  family: ToolFamily;
  /** A private session ended: what it kept in memory (the record of what it moved, the plans that waited) is gone with it. */
  endPrivateSession(): void;
  /** The settings or the private session changed: what runs by itself (the clipboard history) starts, stops or deletes what it has to. */
  refresh(): void;
  /** The channels of the settings window that belong to these tools (the clipboard history's status and "Clear now"). */
  handle(router: Pick<IpcRouter, 'handle'>): void;
  /** The program ends: what runs by itself stops. */
  dispose(): void;
}

interface Changes {
  service: FileChangesService;
  endPrivateSession(): void;
}

/** The engine that changes files, with its switch, Guardian's permission and read-only mode looked at for it. */
function createChanges(deps: HiveToolsDeps, ports: ChangesDeps): Changes {
  // Why nothing may be changed: the switch first, then Guardian's permission to use the files, then read-only mode.
  const hold = (): HoldReason | null => {
    const settings = deps.settings();
    if (!settings.tools.fileChanges) return 'off';
    if (settings.guardian.fileAccess === 'deny') return 'denied';
    return settings.guardian.readOnly ? 'read-only' : null;
  };
  const now = ports.now ?? Date.now;
  const plans = createPlanStore({ now });
  const journal = createUndoJournal({ storage: ports.storage, isPrivate: ports.isPrivate, now });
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
    ...(ports.audit === undefined ? {} : { audit: ports.audit }),
  });
  return {
    service: {
      ...engine,
      unavailable: hold,
      folders: () => deps.files.roots().map((root) => win32.basename(root)),
      hasRules: () => deps.settings().tools.downloadRules.length > 0,
    },
    endPrivateSession() {
      journal.endPrivateSession();
      plans.clear();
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
  const clipboard =
    deps.clipboard === undefined ? undefined : createClipboard(deps.settings, deps.clipboard);

  // The switch that decides whether a tool is offered: a tool that is on no list is never offered.
  const switchOf = new Map<string, ToolsSwitch>(
    fileTools.tools.map((tool): [string, ToolsSwitch] => [tool.name, 'files']),
  );

  return {
    services: {
      files,
      ...(changes === undefined ? {} : { changes: changes.service }),
      ...(clipboard === undefined ? {} : { clipboard }),
    },
    family: {
      id: 'tools',
      tools: [...fileTools.tools],
      modules: [...fileTools.modules],
      visible: (tool) => {
        const feature = switchOf.get(tool.name);
        return feature !== undefined && deps.settings().tools[feature];
      },
    },
    endPrivateSession() {
      changes?.endPrivateSession();
    },
    refresh() {
      clipboard?.refresh();
    },
    handle(router) {
      if (clipboard !== undefined) registerClipboardHandlers({ router, history: clipboard });
    },
    dispose() {
      clipboard?.dispose();
    },
  };
}
