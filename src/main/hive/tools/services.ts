/**
 * What the commands of the bar may use of the everyday tools of this PC, as one object that `app.ts` hands in (like the memory): a command that needs
 * one of them says that it is off when it is not there. Every feature has its own switch in Settings > Tools, which its service looks at.
 */
import type { FileChanges, HoldReason } from './files/changes/engine';
import type { FileToolsService } from './files/service';
import type { ClipboardHistory } from './clipboard/history';
import type { Focus } from './focus/service';
import type { WindowArranger } from './windows/service';
import type { Workspaces } from './workspaces/service';

/** The engine that changes files, with the switch of Settings > Tools, Guardian's permission and read-only mode looked at for it. */
export interface FileChangesService extends FileChanges {
  /** Why nothing may be changed now, or null. */
  unavailable(): HoldReason | null;
  /** The folders that can be sorted, by the names that the user knows them by. */
  folders(): string[];
  /** Whether the user has written any rule for sorting Downloads, as the settings have them now. */
  hasRules(): boolean;
}

export interface ToolsServices {
  files: FileToolsService;
  /** Absent in a build that gives the engine no disk: a command that needs it says that organizing files is off. */
  changes?: FileChangesService;
  /** The smart clipboard history (TO-04); absent where the PC cannot be asked about its clipboard: the commands then say that the history is off. */
  clipboard?: ClipboardHistory;
  /** Arranging windows (TO-10); absent where the PC cannot be asked about its windows: the commands then say that it is off. */
  windows?: WindowArranger;
  /** Workspaces (TO-11); absent in a build that keeps no document: the commands then say that they are off. */
  workspaces?: Workspaces;
  /** Focus mode (TO-16); absent where the notices of the PC cannot be held back: the commands then say that it is off. */
  focus?: Focus;
}
