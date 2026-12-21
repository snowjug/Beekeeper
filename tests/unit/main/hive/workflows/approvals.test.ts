import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { parseWorkflow, workflowDigest, type Workflow } from '@shared/hive/workflow';
import { reviewWorkflow, type DescribeStep } from '@shared/hive/workflowReview';
import {
  APPROVAL_TTL_MS,
  MAX_WAITING_APPROVALS,
  WORKFLOW_SEMANTICS_VERSION,
  WorkflowApprovals,
  type ReviewedRun,
} from '@main/hive/workflows/approvals';

// Phase 6, P6-C1: the click on Run is for the review that the user saw: a token for a frozen snapshot, used once, that ends, and that nothing carries over a stop, a change or a private session.

const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');
const says: DescribeStep = () => ({ said: 'a step', detail: null, risk: 'low' });

function workflowOf(name = 'Start my day'): Workflow {
  const parsed = parseWorkflow({
    format: 'beekeeper-workflow',
    version: 1,
    name,
    params: [{ name: 'who', label: 'Whom', type: 'text', default: 'Maya' }],
    steps: [{ id: 'a', tool: 'add_note', args: { text: { param: 'who' } }, maxRisk: 'low' }],
    source: 'written',
  });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
  return parsed.workflow;
}

function reviewed(
  id = 'w1',
  describe: DescribeStep = says,
  values: Record<string, string> = { who: 'Leo' },
): ReviewedRun {
  const workflow = workflowOf();
  return {
    workflowId: id,
    workflow,
    digest: workflowDigest(workflow, sha256),
    values,
    review: reviewWorkflow(workflow, values, describe),
  };
}

function setup(options: { ttlMs?: number } = {}) {
  const clock = { now: 1_000_000 };
  const session = { private: false };
  let counter = 0;
  const approvals = new WorkflowApprovals({
    now: () => clock.now,
    newToken: () => `token-${(counter += 1)}`,
    isPrivate: () => session.private,
    ...(options.ttlMs === undefined ? {} : { ttlMs: options.ttlMs }),
  });
  return { approvals, clock, session };
}

describe('the approval of a run of a workflow', () => {
  it('is a token for a review that runs, and what comes back for the token is the snapshot that the review was made of', () => {
    const { approvals } = setup();
    const run = reviewed();
    const token = approvals.issue(run);
    expect(token).toBe('token-1');
    const back = approvals.redeem(token);
    expect(back).toMatchObject({
      workflowId: 'w1',
      digest: run.digest,
      values: { who: 'Leo' },
      semantics: WORKFLOW_SEMANTICS_VERSION,
    });
    expect(back?.workflow).toBe(run.workflow);
    expect(back?.review).toBe(run.review);
    expect(Object.isFrozen(back?.workflow)).toBe(true);
  });

  it('is used once: the second click on the same token is nothing', () => {
    const { approvals } = setup();
    const token = approvals.issue(reviewed());
    expect(approvals.redeem(token)).not.toBeNull();
    expect(approvals.redeem(token)).toBeNull();
  });

  it('is not issued for a review that does not run as it stands', () => {
    const { approvals } = setup();
    const refused = reviewed('w1', () => ({ said: 'x', detail: null, risk: 'critical' }));
    expect(refused.review.runnable).toBe(false);
    expect(approvals.issue(refused)).toBeNull();
    const unsaid = reviewed('w1', () => ({ problem: 'no' }));
    expect(approvals.issue(unsaid)).toBeNull();
  });

  it('is not issued in a private session, and one that was issued is nothing once a private session has begun, and is used up all the same', () => {
    const { approvals, session } = setup();
    session.private = true;
    expect(approvals.issue(reviewed())).toBeNull();
    session.private = false;
    const token = approvals.issue(reviewed());
    session.private = true;
    expect(approvals.redeem(token)).toBeNull();
    session.private = false;
    expect(approvals.redeem(token)).toBeNull();
  });

  it('ends after ten minutes, and not before', () => {
    expect(APPROVAL_TTL_MS).toBe(10 * 60_000);
    const { approvals, clock } = setup();
    const early = approvals.issue(reviewed('w1'));
    const late = approvals.issue(reviewed('w2'));
    clock.now += APPROVAL_TTL_MS;
    expect(approvals.redeem(early)).not.toBeNull();
    clock.now += 1;
    expect(approvals.redeem(late)).toBeNull();
  });

  it('ends after the time that it is given, when it is given one', () => {
    const { approvals, clock } = setup({ ttlMs: 5_000 });
    const token = approvals.issue(reviewed());
    clock.now += 5_001;
    expect(approvals.redeem(token)).toBeNull();
  });

  it.each([
    undefined,
    null,
    7,
    {},
    [],
    true,
    '',
    'token-99',
    '__proto__',
    'constructor',
    'toString',
  ])('is nothing for %j, which is no token that was issued', (token) => {
    const { approvals } = setup();
    approvals.issue(reviewed());
    expect(approvals.redeem(token)).toBeNull();
    expect(approvals.redeem('token-1')).not.toBeNull();
  });

  it('is taken back by a stop, with every other that waits', () => {
    const { approvals } = setup();
    const tokens = [approvals.issue(reviewed('w1')), approvals.issue(reviewed('w2'))];
    approvals.withdraw();
    expect(tokens.map((token) => approvals.redeem(token))).toEqual([null, null]);
    expect(approvals.redeem(approvals.issue(reviewed('w3')))).not.toBeNull();
  });

  it('is taken back when its workflow is changed or deleted, and only that workflow’s', () => {
    const { approvals } = setup();
    const one = approvals.issue(reviewed('w1'));
    const two = approvals.issue(reviewed('w2'));
    const again = approvals.issue(reviewed('w1'));
    approvals.withdrawFor('w1');
    expect(approvals.redeem(one)).toBeNull();
    expect(approvals.redeem(again)).toBeNull();
    expect(approvals.redeem(two)).not.toBeNull();
  });

  it('keeps no more than eight reviews waiting: the oldest goes when one more comes', () => {
    expect(MAX_WAITING_APPROVALS).toBe(8);
    const { approvals } = setup();
    const tokens = Array.from({ length: 9 }, (_x, index) => approvals.issue(reviewed(`w${index}`)));
    expect(approvals.redeem(tokens[0])).toBeNull();
    for (const token of tokens.slice(1)) expect(approvals.redeem(token)).not.toBeNull();
  });

  it('does not take the place of a token that is waiting, when the maker of tokens gives the same one twice', () => {
    const clock = { now: 1_000 };
    const approvals = new WorkflowApprovals({
      now: () => clock.now,
      newToken: () => 'same',
      isPrivate: () => false,
    });
    expect(approvals.issue(reviewed('first'))).toBe('same');
    expect(approvals.issue(reviewed('second'))).toBeNull();
    expect(approvals.redeem('same')).toMatchObject({ workflowId: 'first' });
  });

  it('holds its own copy of the values: what the caller does to them afterwards does not reach the run', () => {
    const { approvals } = setup();
    const values = { who: 'Leo' };
    const token = approvals.issue(reviewed('w1', says, values));
    values.who = 'Someone else';
    const back = approvals.redeem(token);
    expect(back?.values).toEqual({ who: 'Leo' });
    expect(Object.isFrozen(back?.values)).toBe(true);
  });

  it('is not the one that a click for another review redeems: each token is its own', () => {
    const { approvals } = setup();
    const a = approvals.issue(reviewed('a'));
    const b = approvals.issue(reviewed('b'));
    expect(approvals.redeem(b)).toMatchObject({ workflowId: 'b' });
    expect(approvals.redeem(a)).toMatchObject({ workflowId: 'a' });
  });
});
