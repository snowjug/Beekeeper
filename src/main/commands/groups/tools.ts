import type { AnyCommandModule } from '../types';
import { duplicateFilesCommand } from '../tools/duplicateFiles';
import { organizeFilesCommand, undoFileChangesCommand } from '../tools/organizeFiles';
import { renameFilesCommand } from '../tools/renameFiles';
import { searchEverythingCommand } from '../tools/searchEverything';
import { foundFileCommand, searchFilesCommand } from '../tools/searchFiles';
import { suggestOrganizeCommand } from '../tools/suggestOrganize';
import { summarizeDocumentCommand } from '../tools/summarizeDocument';

/** Commands 50 and up: what the everyday tools of this PC answer to (files). Each has its switch in Settings > Tools, which its service looks at. */
export const toolsCommands: readonly AnyCommandModule[] = [
  searchFilesCommand,
  foundFileCommand,
  organizeFilesCommand,
  undoFileChangesCommand,
  renameFilesCommand,
  suggestOrganizeCommand,
  duplicateFilesCommand,
  summarizeDocumentCommand,
  searchEverythingCommand,
];
