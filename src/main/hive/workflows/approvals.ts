/**
 * The consent of the user to a run of a workflow, and what a run does with it. A workflow is run only from a REVIEW that the user saw (`reviewWorkflow`), and the click on Run is
 * for that review and for no other thing: it is the redeeming of a token that was issued for the frozen snapshot that the review was made of (its workflow, its digest, the values
 * of its parameters, what each step was said to do). Nothing is reloaded by an id between the click and the run, so a workflow that was changed after the review is not the one that
 * runs; a token is used once, ends after ten minutes, and is taken back by a stop, by a change of the workflows and by a private session (which starts no run). Nothing is armed across
 * a restart: the tokens are in the memory of the program only.
 */
import type { ParamValues, Workflow } from '@shared/hive/workflow';
import type { WorkflowReview } from '@shared/hive/workflowReview';

/**
 * What the tools mean, as a number: a token that was issued for another meaning of them is none. It is raised whenever a tool of the allow-list changes what a step of it does, so that
 * nothing that was approved for the old meaning is run for the new one.
 */
export const WORKFLOW_SEMANTICS_VERSION = 1;

/** How long the click on Run may come after the review that it is for. */
export const APPROVAL_TTL_MS = 10 * 60_000;

/** How many reviews wait for their click at the most: the oldest goes when one more comes. */
export const MAX_WAITING_APPROVALS = 8;

/** The snapshot that a review was made of. */
export interface ReviewedRun {
  /** The id that the store gave the workflow, for the notices and for taking the tokens back when the workflow changes. */
  readonly workflowId: string;
  readonly workflow: Workflow;
  readonly digest: string;
  readonly values: ParamValues;
  readonly review: WorkflowReview;
}

export interface ApprovedRun extends ReviewedRun {
  readonly semantics: number;
}

export interface ApprovalDeps {
  now: () => number;
  /** A token that cannot be guessed: random, and long. */
  newToken: () => string;
  /** A private session starts no run. */
  isPrivate: () => boolean;
  ttlMs?: number;
}

function frozenCopy<T extends object>(value: T): Readonly<T> {
  return Object.freeze({ ...value });
}

export class WorkflowApprovals {
  private readonly waiting = new Map<string, { run: ApprovedRun; expiresAt: number }>();

  constructor(private readonly deps: ApprovalDeps) {}

  /**
   * The token for the click on Run of a review, or null: in a private session, and for a review that does not run as it stands (a step that is not allowed, that cannot be said, or
   * that is riskier than it allows itself).
   */
  issue(reviewed: ReviewedRun): string | null {
    if (this.deps.isPrivate() || !reviewed.review.runnable) return null;
    const token = this.deps.newToken();
    if (this.waiting.has(token)) return null;
    this.waiting.set(token, {
      run: {
        workflowId: reviewed.workflowId,
        workflow: reviewed.workflow,
        digest: reviewed.digest,
        values: frozenCopy(reviewed.values),
        review: reviewed.review,
        semantics: WORKFLOW_SEMANTICS_VERSION,
      },
      expiresAt: this.deps.now() + (this.deps.ttlMs ?? APPROVAL_TTL_MS),
    });
    for (const old of [...this.waiting.keys()].slice(0, -MAX_WAITING_APPROVALS)) {
      this.waiting.delete(old);
    }
    return token;
  }

  /**
   * The run that the token was issued for, once. A token that is unknown, used, taken back or ended is nothing, and one that ended or that a private session overtook is used up all the
   * same: it is not asked twice.
   */
  redeem(token: unknown): ApprovedRun | null {
    if (typeof token !== 'string') return null;
    const found = this.waiting.get(token);
    this.waiting.delete(token);
    if (found === undefined) return null;
    if (this.deps.now() > found.expiresAt || this.deps.isPrivate()) return null;
    return found.run;
  }

  /** Takes back every review that waits for its click: a stop, or the start of a private session. */
  withdraw(): void {
    this.waiting.clear();
  }

  /** Takes back the reviews of one workflow: it was changed, or deleted. */
  withdrawFor(workflowId: string): void {
    for (const [token, found] of [...this.waiting]) {
      if (found.run.workflowId === workflowId) this.waiting.delete(token);
    }
  }
}
