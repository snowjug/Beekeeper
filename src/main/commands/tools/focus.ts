import type { Card, CommandResult } from '@shared/cards';
import { leftWords } from '@shared/hive/tools/focus/model';
import {
  doNotDisturbCard,
  endedCard,
  endFailureCard,
  extendedCard,
  extendFailureCard,
  notOnCard,
  refusalCard,
  startedCard,
  startFailureCard,
  statusOfCard,
} from '../../hive/tools/focus/present';
import type { Focus } from '../../hive/tools/focus/service';
import { defineCommand, type RunContext } from '../types';
import { handOn } from './handOn';
import { parseFocus, type ParsedFocus } from './focusWords';

/**
 * Focus mode (TO-16) by the words of the user: "focus for 25 minutes", "start focus mode", "extend focus by 10 minutes", "how long is left in focus mode", "end focus". Starting it is immediate (the user asked
 * for it in words, and "end focus" is the way back at any time, in every mode); the answer says what it does and what it does not do. "Do not disturb" is read as focus mode, and the answer says that it is not the
 * Do Not Disturb of Windows, which Beekeeper has no way to switch.
 */

/** What was understood, and the words as they were said: "start focus mode" may be about something else when focus mode is off, and is then left to what would have taken those words. */
type Slots = ParsedFocus & { said: string };

const SELF = 'focus';

const otherwise = (said: string, ctx: RunContext, ours: CommandResult): Promise<CommandResult> =>
  handOn(SELF, said, ctx, ours);

const closeAfterMs = 6_000;

function start(ctx: RunContext, focus: Focus, slots: Slots): CommandResult {
  const outcome = focus.start(
    slots.durationMs === undefined ? {} : { durationMs: slots.durationMs },
  );
  if (!outcome.ok) {
    return {
      cards: [startFailureCard(ctx, outcome.reason)],
      ...(outcome.reason === 'short' || outcome.reason === 'long' ? { failed: true } : {}),
    };
  }
  const length = leftWords(outcome.status.endsAt - outcome.status.startedAt);
  return {
    cards: [startedCard(ctx, outcome.status, { restarted: outcome.restarted })],
    speech: `Focus is on for ${length}.`,
    autoCloseMs: closeAfterMs,
  };
}

/** "Do not disturb" is the name of a feature of Windows that no program can switch on: nothing is begun by those words, and the person is told what focus mode is and may begin it with a button. */
function doNotDisturb(ctx: RunContext, focus: Focus | undefined, slots: Slots): CommandResult {
  const unavailable = focus === undefined ? 'off' : focus.unavailable();
  return {
    cards: [
      doNotDisturbCard(ctx, {
        unavailable,
        ...(slots.durationMs === undefined ? {} : { durationMs: slots.durationMs }),
      }),
    ],
    speech:
      'I cannot switch on Do Not Disturb in Windows. Focus mode holds my own notices instead.',
  };
}

function end(ctx: RunContext, focus: Focus | undefined, slots: Slots): CommandResult {
  const ended = focus?.end('user') ?? null;
  const card: Card =
    ended === null
      ? slots.doNotDisturb === true
        ? notOnCard(ctx, { doNotDisturb: true })
        : endFailureCard(ctx)
      : endedCard(ctx, ended);
  return { cards: [card], speech: ended === null ? 'Focus is not on.' : 'Focus ended.' };
}

function howLong(ctx: RunContext, focus: Focus | undefined): CommandResult {
  const status = focus?.status() ?? { active: false as const };
  if (!status.active)
    return { cards: [notOnCard(ctx, { doNotDisturb: false })], speech: 'Focus is not on.' };
  const now = ctx.now.getTime();
  return {
    cards: [statusOfCard(ctx, status, now)],
    speech: `${leftWords(status.endsAt - now)} of focus left.`,
  };
}

function extend(ctx: RunContext, focus: Focus | undefined, slots: Slots): CommandResult {
  if (focus === undefined) return { cards: [refusalCard(ctx, 'off')] };
  const outcome = focus.extend(slots.durationMs ?? 0);
  if (!outcome.ok) {
    return {
      cards: [extendFailureCard(ctx, outcome.reason)],
      ...(outcome.reason === 'short' || outcome.reason === 'long' ? { failed: true } : {}),
    };
  }
  const left = leftWords(outcome.status.endsAt - ctx.now.getTime());
  return {
    cards: [extendedCard(ctx, outcome.status, ctx.now.getTime())],
    speech: `Focus has ${left} left.`,
  };
}

export const focusCommand = defineCommand<Slots>({
  id: SELF,
  number: 65,
  group: 'productivity',
  title: 'Focus mode',
  icon: 'moon',
  examples: [
    'Focus for 25 minutes',
    'Start focus mode',
    'Extend focus by 10 minutes',
    'How long is left in focus mode',
    'End focus',
  ],

  match(input) {
    const parsed = parseFocus(input.text);
    if (parsed === null) return null;
    return { slots: { ...parsed, said: input.raw }, score: 0.97 };
  },

  async run(slots, ctx): Promise<CommandResult> {
    const focus = ctx.services.tools?.focus;
    switch (slots.action) {
      case 'start': {
        if (slots.doNotDisturb === true) return doNotDisturb(ctx, focus, slots);
        const refused = focus === undefined ? 'off' : focus.unavailable();
        // With the switch off, or where there is no focus mode, the words may be about something else ("start focus mode" may be the name of a program), and are left to what would have taken them.
        if (focus === undefined || refused === 'off') {
          return otherwise(slots.said, ctx, { cards: [refusalCard(ctx, 'off')] });
        }
        return start(ctx, focus, slots);
      }
      case 'end':
        return end(ctx, focus, slots);
      case 'status':
        return howLong(ctx, focus);
      case 'extend':
        return extend(ctx, focus, slots);
    }
  },
});
