/**
 * Words that a command may take that are about something else (R33): "open citrix workspace" is about an app, and "start my slack workspace" may be. They go where they would have gone if the command were not there
 * (every other command is asked, as the engine does), and what came of that is said first. When nothing was done for them, what the command has to say of the words follows it, so that someone who has what
 * the command is for and mistyped a name is shown the names, and someone who has not is told where it is turned on. Words that no other command takes are answered by `ours` alone.
 */
import type { CommandResult } from '@shared/cards';
import { createCommandEngine } from '../engine';
import { runIntent } from '../runner';
import type { RunContext } from '../types';

export async function handOn(
  selfId: string,
  said: string,
  ctx: RunContext,
  ours: CommandResult,
): Promise<CommandResult> {
  const others = ctx.services.listCommands().filter(({ id }) => id !== selfId);
  const intent = createCommandEngine({ modules: others }).parse(said, {
    now: ctx.now,
    turns: ctx.turns,
  });
  if (intent === null) return ours;
  const answer = await runIntent(intent, ctx);
  // The turn that the bar writes down is ours, and what the other command left in its context is for the other: it is told whose words were handed on, so that the question that it asked (which app was meant)
  // is still known to it as its own when a button of the question is pressed.
  const result =
    answer.context === undefined
      ? answer
      : { ...answer, context: { ...answer.context, handedOnBy: selfId } };
  return result.failed === true ? { ...result, cards: [...result.cards, ...ours.cards] } : result;
}
