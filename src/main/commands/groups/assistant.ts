import { circleToSearchCommand } from '../assistant/circle-to-search';
import { dictateCommand } from '../assistant/dictation';
import { settingsAndHelpCommand } from '../assistant/settings-and-help';
import { stopCommand } from '../assistant/stop';
import { taskStatusCommand } from '../assistant/taskStatus';
import type { AnyCommandModule } from '../types';

/**
 * Commands 26-29 (circle to search, open settings / what can you do, stop / cancel, dictation), and the v1.1 addition of
 * "what are you doing" (42), which says how a task goes.
 */
export const assistantCommands: readonly AnyCommandModule[] = [
  circleToSearchCommand,
  settingsAndHelpCommand,
  stopCommand,
  dictateCommand,
  taskStatusCommand,
];
