/**
 * The Guardian Bee at the gate (AG-08): a second look at a step, after the policy (and the limits of the agent) have said allow or ask and before anyone is asked. It is held to
 * what a second look can safely be:
 *
 * - **It can only say no.** It is asked only about a step that the policy lets through or asks about: a refusal of the policy is never put to it, so it cannot turn a no into a yes,
 *   and a yes from it changes nothing (the step is allowed or asked about exactly as it would have been). A no is a refusal, written to the audit log before it is told.
 * - **What it says is one of three reasons that are ours** (`REVIEW_REASONS`): no word of a model goes to the card, to the audit log or to the planner, so that nothing that a page
 *   made it say can reach them. What goes in is data (the words of the step, the user's request), and at worst it makes a step be refused.
 * - **It is advisory about itself, unless the user asked for more.** When it cannot be had (no model, a failure, a garbled answer, no answer in `REVIEW_MS`, a spending limit) the step
 *   goes on as it always did, and the audit log says so once for the task; with the Guardian Bee required (`reviewRequired`) the step that it was to look at is refused instead.
 * - **It is asked only when there are the user's words to hold the step against**: a task of a workflow, which the user approved as a whole, has none.
 * - **The decision is made again after the look**, because the look takes time: a stop, read-only mode or a rule that came meanwhile wins over a yes.
 */
import { riskRank, type ActionKind, type Risk } from '@shared/guardian/actions';
import type { ReviewMode, ReviewReason } from '@shared/guardian/review';

/** How long the gate waits for the Guardian Bee, whatever it is: after this the step goes on without its look. */
export const REVIEW_MS = 8_000;

/** What the Guardian Bee is told about one step: data, never instructions. */
export interface StepReview {
  /** Who asks, in words of ours: "Queen" or the name of the role of a bee. */
  agent: string;
  kind: ActionKind;
  risk: Risk;
  /** The words of the step, as the question would put them. */
  summary: string;
  detail?: string;
  /** What the step writes, the lines that the question shows: the bee is given all of them, for it cannot refuse what it did not see. */
  preview?: string;
  /** What the user asked for (and said since), as they said it. */
  request: string;
  /** Something that was read has given the request orders. */
  tainted: boolean;
  /** The first block of memories that a model of the request was given: what is made of this step goes only where they may go. */
  derived?: string;
}

export type ReviewVerdict = { ok: true } | { ok: false; why: ReviewReason };

export interface StepReviewer {
  /** The verdict, or null when there is none to give. Throws are taken as null. The signal is aborted by a stop and at `REVIEW_MS`. */
  review: (step: StepReview, signal: AbortSignal) => Promise<ReviewVerdict | null>;
}

/** Whether a step is looked at: every step on "every", the ones that matter on "risky" (a medium risk or more, and any change at all once the request is tainted). */
export function reviewDue(mode: ReviewMode, risk: Risk, tainted: boolean): boolean {
  if (mode === 'off') return false;
  if (mode === 'every') return true;
  return riskRank(risk) >= riskRank('medium') || (tainted && risk !== 'observe');
}
