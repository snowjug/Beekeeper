import type { AnyCommandModule } from '../types';
import { arrangeWindowsCommand } from '../tools/arrangeWindows';
import { clipboardHistoryCommand } from '../tools/clipboardHistory';
import { clipboardWritingCommand } from '../tools/clipboardWriting';
import { focusCommand } from '../tools/focus';
import { pasteIntoCommand } from '../tools/pasteInto';
import { routinesCommand } from '../tools/routines';
import { windowControlCommand } from '../tools/windowControl';
import { workspaceCommand } from '../tools/workspace';

/** Commands 60-79 and 90-99: what the desk of this PC answers to (the clipboard, the windows, the workspaces, focus, meetings and the routine of a day). Each has its switch in Settings > Tools, which its service looks at. */
export const deskCommands: readonly AnyCommandModule[] = [
  clipboardHistoryCommand,
  clipboardWritingCommand,
  pasteIntoCommand,
  arrangeWindowsCommand,
  windowControlCommand,
  workspaceCommand,
  focusCommand,
  routinesCommand,
];
