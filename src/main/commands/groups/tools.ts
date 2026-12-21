import type { AnyCommandModule } from '../types';
import { foundFileCommand, searchFilesCommand } from '../tools/searchFiles';

/** Commands 50 and up: what the everyday tools of this PC answer to (files). Each has its switch in Settings > Tools, which its service looks at. */
export const toolsCommands: readonly AnyCommandModule[] = [searchFilesCommand, foundFileCommand];
