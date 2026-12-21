/**
 * What the commands of the bar may use of the everyday tools of this PC, as one object that `app.ts` hands in (like the memory): a command that needs
 * one of them says that it is off when it is not there. Every feature has its own switch in Settings > Tools, which its service looks at.
 */
import type { FileToolsService } from './files/service';

export interface ToolsServices {
  files: FileToolsService;
}
