import type { CommandResult } from '@shared/cards';
import type { AnyCommandModule, RunContext } from '../../commands/types';

/**
 * A command that nobody can say (its matcher never matches), which a tool of the Queen runs through the executor, under the gate. The ids and the
 * numbers of such modules are the family's own: `createQueen` refuses two of one id.
 */
export function hiddenModule(
  id: string,
  number: number,
  title: string,
  run: (slots: unknown, ctx: RunContext) => Promise<CommandResult> | CommandResult,
): AnyCommandModule {
  return {
    id,
    number,
    group: 'assistant',
    title,
    icon: 'app',
    examples: [],
    match: () => null,
    run,
  };
}
