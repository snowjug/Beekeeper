/** IPC channel allow-lists of the pointing out in the bar that Beekeeper noticed something about how apps are opened (ME-14; zod-free: preload scripts import this file). */
import type { WindowRole } from '../../windows';

type Roles = readonly WindowRole[];

export const SUGGESTIONS_INVOKE = {
  /** Whether Beekeeper has something to point out now: an offer (an id and the kind, no word of what was noticed) or null. Only the bar asks, when it is open and idle. */
  'suggestions:next': ['assistant'],
  /** The bar says that it drew the card of the offer: the time is kept, so that it does not come too often. */
  'suggestions:shown': ['assistant'],
  /** What the user answered to the card: look at it (Settings > Memory opens), not now, or not again. */
  'suggestions:answer': ['assistant'],
} as const satisfies Record<string, Roles>;

export const SUGGESTIONS_EVENTS = {
  /** What was offered is not to be answered any more (Guardian became read-only): the bar drops its card. Nothing is in it. */
  'suggestions:withdrawn': ['assistant'],
} as const satisfies Record<string, Roles>;
