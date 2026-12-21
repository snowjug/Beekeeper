/**
 * Now and then Beekeeper points out that it noticed something about how the user opens apps (ME-14), so that they look at it in Settings > Memory, where it is listed with its evidence and where
 * they decide what is done with it. The pointing out names nothing that was learned: not an app, not the words that the user said, not a number. It is made from the counters of the apps alone
 * (the same rule that the page of the settings suggests a preference by: `undecidedApps`), and it changes nothing that was learned; what is kept here is only when it was shown and what the user
 * said of it, so that it does not come again and again.
 *
 * It never comes more than once in a day nor three times in a week. "Not now" makes it wait a week, then a month, and the third time it does not come again; "Not again" is for ever; "Look at it" makes
 * it wait a week. A time that is later than tomorrow, or a wait that is longer than the rules ever make one, is not believed (a clock that was ahead must not silence it for ever).
 */
import { z } from 'zod';
import { stampOf, stampSchema } from './stamps';
import { undecidedApps, type PrefState } from './prefs';
import type { UsageParts } from './usage';

const DAY = 86_400_000;

export const SUGGEST = {
  /** How many times that it was shown are kept: the newest. */
  kept: 3,
  /** At most one in this long, and `perWeek` in a week. */
  day: DAY,
  week: 7 * DAY,
  perWeek: 3,
  /** "Not now" waits this many days the first and the second time; the third time it is for ever. */
  notNowDays: [7, 30],
  /** "Look at it" waits this many days. */
  lookedAtDays: 7,
  /** The most that it ever waits (30 days), and a day for a clock that was set back: a longer wait is not believed. */
  longestQuiet: 31 * DAY,
  /** A time that is later than this after now is no time that a clock that is right gave. */
  slack: DAY,
  /** An offer that was not answered is let go after this long. */
  offerMs: 10 * 60_000,
} as const;

/** The most "Not now" that are counted: the last one of them makes it for ever. */
const NOTS_MAX = SUGGEST.notNowDays.length + 1;

/** What is kept in the document of what was learned: no word of anything. */
export const SuggestionsSchema = z
  .object({
    /** When it was shown, the newest first. */
    shown: z.array(stampSchema).max(SUGGEST.kept),
    /** How many times the user said "Not now". */
    nots: z.number().int().min(0).max(NOTS_MAX),
    /** It does not come before this time. */
    quietUntil: stampSchema.nullable(),
    /** The user said "Not again", or "Not now" for the third time. */
    never: z.boolean(),
  })
  .strict();

export type Suggestions = z.infer<typeof SuggestionsSchema>;

/** What it is when nothing was shown or said: a new object each time. */
export function noSuggestions(): Suggestions {
  return { shown: [], nots: 0, quietUntil: null, never: false };
}

export const SUGGESTION_ANSWERS = ['accept', 'later', 'never'] as const;
export type SuggestionAnswer = (typeof SUGGESTION_ANSWERS)[number];

/** Why it is not due now. */
export type NotDue = 'never' | 'nothing' | 'paused' | 'day' | 'week';

/** A time that a clock that is right could have given, as of `now`. */
const believed = (time: number, now: number): boolean => time <= now + SUGGEST.slack;

/** The wait that is in force: not one that is over, and not one that is longer than the rules ever make it. */
function quietEnd(state: Suggestions, now: number): number | null {
  const until = state.quietUntil;
  return until !== null && until > now && until <= now + SUGGEST.longestQuiet ? until : null;
}

/**
 * Whether it may be shown now: true, or why not. Something must have been noticed and not decided (what the page of the settings suggests of the apps), the user has not said that it is not to
 * come again, it is not waiting, and it was not shown too often.
 */
export function dueNow(
  parts: Pick<UsageParts, 'apps' | 'choices'>,
  prefs: readonly PrefState[],
  state: Suggestions,
  now: number,
): true | NotDue {
  if (state.never) return 'never';
  if (undecidedApps(parts, prefs).length === 0) return 'nothing';
  if (quietEnd(state, now) !== null) return 'paused';
  const recent = state.shown.filter((time) => believed(time, now));
  if (recent.some((time) => time > now - SUGGEST.day)) return 'day';
  if (recent.filter((time) => time > now - SUGGEST.week).length >= SUGGEST.perWeek) return 'week';
  return true;
}

/** The state with this moment among the times that it was shown (the newest few, newest first; a time that is not believed is let go). Nothing that is given is changed. */
export function withShown(state: Suggestions, now: number): Suggestions {
  const at = stampOf(now);
  const shown = [at, ...state.shown.filter((time) => believed(time, at))]
    .sort((a, b) => b - a)
    .slice(0, SUGGEST.kept);
  return { ...state, shown };
}

/** The state after the user's answer. Nothing that is given is changed. */
export function withAnswer(state: Suggestions, answer: SuggestionAnswer, now: number): Suggestions {
  switch (answer) {
    case 'never':
      return { ...state, never: true, quietUntil: null };
    case 'accept':
      return { ...state, quietUntil: stampOf(now + SUGGEST.lookedAtDays * DAY) };
    case 'later': {
      const nots = Math.min(NOTS_MAX, state.nots + 1);
      const days = SUGGEST.notNowDays[nots - 1];
      if (days === undefined) return { ...state, nots, never: true, quietUntil: null };
      return { ...state, nots, quietUntil: stampOf(now + days * DAY) };
    }
  }
}

/** What the page of the settings is told of it: whether anything is kept (so that "Show suggestions again" has something to do), whether it is for ever, and when it comes again if it waits. */
export interface SuggestionsView {
  kept: boolean;
  never: boolean;
  until: number | null;
}

export function suggestionsViewOf(state: Suggestions, now: number): SuggestionsView {
  return {
    kept: state.shown.length > 0 || state.nots > 0 || state.quietUntil !== null || state.never,
    never: state.never,
    until: quietEnd(state, now),
  };
}
