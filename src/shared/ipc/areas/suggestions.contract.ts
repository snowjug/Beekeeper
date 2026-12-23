/** IPC schemas and payload types of the pointing out in the bar that Beekeeper noticed something about how apps are opened (ME-14). */
import { z } from 'zod';
import type { LearnedResult } from '../../hive/extras/learned';
import { SUGGESTION_ANSWERS } from '../../hive/extras/suggest';

const out = <T>() => z.custom<T>();

/** What is offered: an id that the answers name, and the kind of what was noticed. There is one kind, and it names nothing that was learned. */
export interface SuggestionOffer {
  id: string;
  kind: 'preferences';
}

/** The id of an offer: made by the program, of letters, digits, `-` and `_`. */
const offerId = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);

export const suggestionsEventSchemas = {
  // What was offered is void (read-only mode began): the bar drops a card that it shows. Nothing is in it.
  'suggestions:withdrawn': z.null(),
};

export const suggestionsInvokeSchemas = {
  'suggestions:next': { input: z.void(), output: out<SuggestionOffer | null>() },
  'suggestions:shown': {
    input: z.object({ id: offerId }).strict(),
    output: out<LearnedResult>(),
  },
  'suggestions:answer': {
    input: z.object({ id: offerId, answer: z.enum(SUGGESTION_ANSWERS) }).strict(),
    output: out<LearnedResult>(),
  },
};
