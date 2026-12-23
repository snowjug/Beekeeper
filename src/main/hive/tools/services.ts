/**
 * What the commands of the bar may use of the everyday tools of this PC, as one object that `app.ts` hands in (like the memory): a command that needs
 * one of them says that it is off when it is not there. Every feature has its own switch in Settings > Tools, which its service looks at.
 */
import type { FileChanges, HoldReason } from './files/changes/engine';
import type { Duplicates } from './files/duplicates/engine';
import type { FileToolsService } from './files/service';
import type { Summaries } from './files/summaries/engine';
import type { UniversalSearch } from './search/service';
import type { ClipboardHistory } from './clipboard/history';
import type { ClipboardWriting } from './clipboard/writing';
import type { ClipboardTransfer } from './clipboard/transfer';
import type { Focus } from './focus/service';
import type { Routines } from './routines/service';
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

/** Finding and removing copies of files (TO-08), with its own switch, Guardian's permission and read-only mode looked at for it. */
export interface DuplicatesService extends Duplicates {
  /** Why nothing may be done now, or null; `read-only` does not hold a search back. */
  unavailable(): HoldReason | null;
  /** The folders that can be searched, by the names that the user knows them by. */
  folders(): string[];
}

export interface ToolsServices {
  files: FileToolsService;
  /** Absent in a build that gives the engine no disk: a command that needs it says that organizing files is off. */
  changes?: FileChangesService;
  /** Finding and removing copies (TO-08); absent in a build that gives no hashes and no Recycle Bin: the command says that it is off. */
  duplicates?: DuplicatesService;
  /** Summarizing one document (TO-13); absent in a build that gives no disk and no model: the command says that it is off. */
  summaries?: Summaries;
  /** Searching the places that the user chose (TO-19); absent in a build without it: the command says where to choose. */
  search?: UniversalSearch;
  /** The smart clipboard history (TO-04); absent where the PC cannot be asked about its clipboard: the commands then say that the history is off. */
  clipboard?: ClipboardHistory;
  /** Summarizing, rewriting and translating what was copied (TO-05); absent where the PC gives no clipboard or no model: the command says that it is off. */
  writing?: ClipboardWriting;
  /** Pasting what was copied into another app (TO-18); absent where the PC gives no clipboard or no windows: the command says that it is off. */
  transfer?: ClipboardTransfer;
  /** Arranging windows (TO-10); absent where the PC cannot be asked about its windows: the commands then say that it is off. */
  windows?: WindowArranger;
  /** Workspaces (TO-11); absent in a build that keeps no document: the commands then say that they are off. */
  workspaces?: Workspaces;
  /** Focus mode (TO-16); absent where the notices of the PC cannot be held back: the commands then say that it is off. */
  focus?: Focus;
  /** The meeting under way (TO-17); absent in a build without it: the commands then say that meetings and routines are off. */
  routines?: Routines;
}
