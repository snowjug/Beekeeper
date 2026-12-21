import type { AnyCommandModule } from '../types';
import { arrangeWindowsCommand } from '../tools/arrangeWindows';
import { clipboardHistoryCommand } from '../tools/clipboardHistory';

/** Commands 60-79 and 90-99: what the desk of this PC answers to (the clipboard, the windows, focus). Each has its switch in Settings > Tools, which its service looks at. */
export const deskCommands: readonly AnyCommandModule[] = [
  clipboardHistoryCommand,
  arrangeWindowsCommand,
];
