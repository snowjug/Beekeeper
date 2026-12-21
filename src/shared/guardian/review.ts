/**
 * The Guardian Bee, as the user sees it in Settings: how many of the steps of a task it looks at, and why it may say no. It is a second look at a step, after the policy has said
 * allow or ask and before anyone is asked (see `src/main/guardian/review.ts`). It can only say no: what it says is one of a closed list of reasons that are ours, so that no word
 * of a model reaches the card, the audit log or the planner.
 */

/** Which steps the Guardian Bee looks at: none (how it is delivered), the ones that change something that matters, or every step. */
export const REVIEW_MODES = ['off', 'risky', 'every'] as const;
export type ReviewMode = (typeof REVIEW_MODES)[number];

export const REVIEW_MODE_LABELS: Readonly<Record<ReviewMode, string>> = {
  off: 'Off',
  risky: 'Steps that change something that matters',
  every: 'Every step',
};

/** Why it says no: the step is not part of what the user asked for, it looks as if text that was read caused it, or it could do more harm than the user meant. */
export const REVIEW_REASONS = ['not-asked', 'injected', 'unsafe'] as const;
export type ReviewReason = (typeof REVIEW_REASONS)[number];
