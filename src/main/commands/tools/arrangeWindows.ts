import type { CommandResult } from '@shared/cards';
import { parseArrange } from '@shared/hive/tools/windows/grammar';
import type { ArrangeRequest } from '@shared/hive/tools/windows/types';
import {
  arrangedCard,
  arrangedTold,
  failureCard,
  nothingToUndoCard,
  refusalCard,
  undoneCard,
  undoneTold,
  type Told,
} from '../../hive/tools/windows/present';
import { defineCommand, type ParseContext } from '../types';

/**
 * Arranging windows (TO-10) by the words of the user: "snap this window left", "maximize this window", "move this window to my other monitor", "tile my windows", "put chrome and notepad side
 * by side", "put my windows back". "This window" is the one that was in front when the bar was opened. It is done at once (it moves windows and nothing is lost), and the card has a button that
 * puts them back. "Done." is said, and the bar goes away by itself, only when a window was moved or put back: what it says when none was is what the card says.
 */

/** How long after an arrangement a bare "undo" is taken to be about it. */
const FOLLOW_UP_MS = 30 * 60 * 1000;

/** How long the bar stays after windows were moved or put back. */
const AUTO_CLOSE_MS = 3000;

/** What a request that ended says aloud, and what it means for the bar. */
const told = (words: Told): Pick<CommandResult, 'speech' | 'autoCloseMs' | 'failed'> => ({
  speech: words.speech,
  ...(words.closes ? { autoCloseMs: AUTO_CLOSE_MS } : {}),
  ...(words.failed ? { failed: true } : {}),
});

type Slots = { action: 'arrange'; request: ArrangeRequest } | { action: 'undo' };

/** A bare "undo" or "undo that" is about the windows only right after they were arranged: it could be about a sorting of files, or about anything else. */
function followsArrangement(ctx: ParseContext): boolean {
  const last = ctx.turns.at(-1);
  return (
    last !== undefined &&
    last.commandId === 'arrange-windows' &&
    ctx.now.getTime() - last.at <= FOLLOW_UP_MS
  );
}

const BARE_UNDO = /^(?:undo|undo\s+that|undo\s+it|put\s+(?:it|them)\s+back)$/;

export const arrangeWindowsCommand = defineCommand<Slots>({
  id: 'arrange-windows',
  number: 63,
  group: 'productivity',
  title: 'Arrange windows',
  icon: 'app',
  examples: [
    'Snap this window left',
    'Maximize this window',
    'Tile my windows',
    'Put chrome and notepad side by side',
    'Move this window to my other monitor',
    'Put my windows back',
  ],

  match(input, ctx) {
    const parsed = parseArrange(input.text);
    if (parsed !== null) {
      return {
        slots:
          parsed.kind === 'undo'
            ? { action: 'undo' }
            : { action: 'arrange', request: parsed.request },
        score: 0.97,
      };
    }
    if (BARE_UNDO.test(input.text) && followsArrangement(ctx)) {
      return { slots: { action: 'undo' }, score: 0.95 };
    }
    return null;
  },

  async run(slots, ctx): Promise<CommandResult> {
    const windows = ctx.services.tools?.windows;
    if (windows === undefined) return { cards: [refusalCard(ctx, 'off')] };

    if (slots.action === 'undo') {
      const outcome = await windows.undo(ctx.signal);
      if (!outcome.ok) {
        return outcome.reason === 'nothing'
          ? { cards: [nothingToUndoCard(ctx)], speech: 'There is nothing to put back.' }
          : { cards: [failureCard(ctx, outcome.reason)] };
      }
      return { cards: [undoneCard(ctx, outcome)], ...told(undoneTold(outcome)) };
    }

    const outcome = await windows.arrange(slots.request, ctx.signal);
    if (!outcome.ok) {
      const refused = outcome.reason === 'off' || outcome.reason === 'read-only';
      return {
        cards: [failureCard(ctx, outcome.reason, slots.request.operation)],
        ...(refused ? {} : { failed: true }),
      };
    }
    return { cards: [arrangedCard(ctx, outcome)], ...told(arrangedTold(outcome)) };
  },
});
