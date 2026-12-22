/**
 * The pointing out in the bar that Beekeeper noticed something about how the user opens apps (ME-14). The bar asks when it is open and idle (`next`), says that it drew the card (`shown`) and
 * says what the user answered (`answer`). Every rule is decided here: the bar is given an id and a kind and nothing that was learned, and what it says back changes nothing that was learned or
 * decided, only when it was shown and what the user said (so that it does not come again and again), and, for "Look at it", opens Settings > Memory, where the user decides.
 *
 * There is one offer at a time. It is bound to the epoch of what was learned when it was made, so that something forgotten, a switch that was turned or a private session that came and went
 * meanwhile voids it (nothing is kept for it). It is answered once, taken before anything waits, and only after the bar said that it drew the card. An offer that is never shown or answered is
 * replaced by the next one that is due; there is no timer, so a click of the user, however late, is theirs.
 */
import type { LearnedResult } from '@shared/hive/extras/learned';
import type { SuggestionAnswer } from '@shared/hive/extras/suggest';
import type { SuggestionOffer } from '@shared/ipc/areas/suggestions.contract';
import type { LearnedService } from '../learned/service';

export interface SuggestDeps {
  learned: Pick<LearnedService, 'suggestionDue' | 'recordShown' | 'recordAnswer'>;
  /** The switch "Suggest things based on what Beekeeper learned". */
  enabled: () => boolean;
  /** Read-only mode of Guardian is on: nothing is offered. */
  readOnly: () => boolean;
  /** A private session is on: nothing is offered, and a card that was drawn before it began is not answered. */
  isPrivate: () => boolean;
  /** A task of the Queen runs or waits for the user. */
  busy: () => boolean;
  /** Opens Settings > Memory. */
  openSettings: () => void;
  newId: () => string;
}

interface Held {
  id: string;
  ticket: number;
  /** `offered`: given to the bar. `showing`: the bar said that it drew the card and the time is being kept. `shown`: kept. */
  stage: 'offered' | 'showing' | 'shown';
  recording: Promise<LearnedResult> | null;
}

const NOT_FOUND: LearnedResult = { ok: false, reason: 'not-found' };
const NOT_WANTED: LearnedResult = { ok: false, reason: 'off' };

export class SuggestService {
  private held: Held | null = null;
  /** Goes up each time that the switch of the user is turned: an answer that waits for the disk is kept only if it has not moved, whatever the switch says when the disk is ready (off and on again is not the same user choice). */
  private turned = 0;

  constructor(private readonly deps: SuggestDeps) {}

  /** The offer, or null when Beekeeper has nothing to point out now. Nothing is read when the switch is off. */
  next(): SuggestionOffer | null {
    if (!this.deps.enabled() || this.deps.readOnly() || this.deps.busy()) return null;
    const held = this.held;
    // The time of one is being kept: there is no second.
    if (held?.stage === 'showing') return null;
    const check = this.deps.learned.suggestionDue();
    if (!check.ok) return null;
    // The bar asked again before it drew the card (it was closed, or it was not idle): the same offer, not a second one.
    if (held !== null && held.stage === 'offered' && held.ticket === check.ticket) {
      return { id: held.id, kind: 'preferences' };
    }
    const offer: Held = {
      id: this.deps.newId(),
      ticket: check.ticket,
      stage: 'offered',
      recording: null,
    };
    this.held = offer;
    return { id: offer.id, kind: 'preferences' };
  }

  /** The switch of the user was turned on or off, read-only mode began, or a private session began or ended: what was offered is not what the user turned on or saw, and nothing that waits for the disk is kept for it. */
  switched(): void {
    this.held = null;
    this.turned += 1;
  }

  /** Whether the user still wants it: the switch is on, Guardian is not in read-only mode and no private session is on. What was offered before it stopped being so is not kept. */
  private wanted(): boolean {
    return this.deps.enabled() && !this.deps.readOnly() && !this.deps.isPrivate();
  }

  /** The bar drew the card of this offer: the time is kept (once, whatever the number of times that it is said). An offer that cannot be kept is let go, and the bar draws nothing. */
  shown(id: string): Promise<LearnedResult> {
    const held = this.held;
    if (held === null || held.id !== id) return Promise.resolve(NOT_FOUND);
    if (!this.wanted()) {
      this.held = null;
      return Promise.resolve(NOT_WANTED);
    }
    held.recording ??= this.keep(held);
    return held.recording;
  }

  private async keep(held: Held): Promise<LearnedResult> {
    held.stage = 'showing';
    const result = await this.deps.learned.recordShown(
      held.ticket,
      () => this.held === held && this.wanted(),
    );
    if (result.ok) held.stage = 'shown';
    else if (this.held === held) this.held = null;
    return result;
  }

  /** What the user answered. "Look at it" opens Settings > Memory whatever came of keeping the answer: the click is the user's own. */
  async answer(id: string, answer: SuggestionAnswer): Promise<LearnedResult> {
    const held = this.held;
    if (held === null || held.id !== id || held.stage !== 'shown') return NOT_FOUND;
    this.held = null;
    // The user turned it off since the card was drawn: the card is not theirs any more, and nothing is done for it.
    if (!this.wanted()) return NOT_WANTED;
    if (answer === 'accept') this.deps.openSettings();
    const turned = this.turned;
    return this.deps.learned.recordAnswer(
      answer,
      held.ticket,
      () => this.turned === turned && this.wanted(),
    );
  }
}
