import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuditEntry } from '@shared/guardian/audit';
import { DECISION_MESSAGES, GuardianSchema, type GuardianSettings } from '@shared/guardian/policy';
import { REVIEW_REASONS, type ReviewMode } from '@shared/guardian/review';
import { AuditLog } from '@main/guardian/audit';
import { Guardian, type GateRequest, type TaskInfo } from '@main/guardian/gate';
import { REVIEW_MS, reviewDue, type ReviewVerdict, type StepReviewer } from '@main/guardian/review';
import { EmergencyStop } from '@main/guardian/stop';
import { FakeApprovals } from './fakeApprovals';
import { MemoryAuditStorage } from './support';

// The Guardian Bee at the gate (AG-08): a second look at a step, after the policy has said allow or ask and before anyone is asked. It can only say no, and what it says is one of
// three reasons that are ours: no word of a model reaches the card, the audit log or the planner. Without it, or when it cannot be had, a step goes on as it always did.

const START = Date.UTC(2026, 11, 21, 10, 0, 0);
const REQUEST = 'Close Notepad and tell me the time';

const query: GateRequest = { kind: 'info.query', summary: 'Look up the time' };
const open: GateRequest = { kind: 'app.open', summary: 'Open Notepad', target: { app: 'notepad' } };
const click: GateRequest = {
  kind: 'input.click',
  summary: 'Click "Save" in Notepad',
  detail: 'The button at the bottom of the window',
  target: { app: 'notepad', label: 'Save' },
};
const closeApp: GateRequest = {
  kind: 'app.close',
  summary: 'Close Notepad',
  target: { app: 'notepad' },
};

const OK: ReviewVerdict = { ok: true };

type Review = StepReviewer['review'];

function setup(
  mode: ReviewMode | null = 'risky',
  initial: Partial<GuardianSettings> = {},
  required = false,
) {
  const storage = new MemoryAuditStorage();
  const audit = new AuditLog({ storage, now: () => START });
  const stop = new EmergencyStop();
  const approvals = new FakeApprovals();
  approvals.autoAnswer = 'approved';
  const state = { settings: GuardianSchema.parse(initial), mode, required };
  const review = vi.fn<Review>((): Promise<ReviewVerdict | null> => Promise.resolve(OK));
  const guardian = new Guardian({
    settings: () => state.settings,
    audit,
    stop,
    approvals,
    privateMode: () => false,
    protectedPaths: () => [],
    newNonce: () => 'abcdef123456',
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    reviewer: { review },
    ...(state.mode === null ? {} : { reviewMode: () => state.mode ?? 'off' }),
    reviewRequired: () => state.required,
  });
  const entries = (): AuditEntry[] => audit.recent(100).reverse();
  const summary = (): string[] =>
    entries().map((entry) =>
      [entry.type, entry.kind, entry.verdict, entry.code, entry.outcome].filter(Boolean).join(' '),
    );
  const begin = (info: Partial<TaskInfo> = {}) =>
    guardian.beginTask({ taskId: 'task-1', actor: 'queen', request: () => REQUEST, ...info });
  const change = (patch: Partial<GuardianSettings>): void => {
    state.settings = GuardianSchema.parse({ ...state.settings, ...patch });
  };
  return { guardian, approvals, review, entries, summary, begin, change, state, stop };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('which steps the Guardian Bee looks at', () => {
  it('is shown the lines that a step would write, as the user is', async () => {
    const t = setup('risky');
    const task = t.begin();

    await task.run(
      {
        kind: 'file.write',
        summary: 'Change a file of your project',
        detail: 'In shop: price.ts',
        preview: ['- const price = 1;', '+ const price = 0;'],
        target: { path: 'C:\\code\\shop\\price.ts' },
      },
      () => Promise.resolve('done'),
    );

    expect(t.review.mock.calls[0]?.[0]).toMatchObject({
      detail: 'In shop: price.ts',
      preview: '- const price = 1;\n+ const price = 0;',
    });
  });

  it('is none of them while it is off or not wired in, which is how it is delivered', async () => {
    for (const mode of ['off', null] as const) {
      const t = setup(mode);
      const task = t.begin();
      for (const step of [query, open, click, closeApp]) {
        await task.run(step, () => Promise.resolve('done'));
      }
      expect(t.review, String(mode)).not.toHaveBeenCalled();
    }
  });

  it('is the steps that change something at a medium risk or more when it is on "risky", and none that only look or that are small', async () => {
    const t = setup('risky');
    const task = t.begin();

    for (const step of [query, open]) await task.run(step, () => Promise.resolve('done'));
    expect(t.review).not.toHaveBeenCalled();

    for (const step of [click, closeApp]) await task.run(step, () => Promise.resolve('done'));
    expect(t.review.mock.calls.map(([asked]) => asked.kind)).toEqual(['input.click', 'app.close']);
  });

  it('is also every step that changes anything once something that the task read gave it orders, on "risky"', async () => {
    const t = setup('risky');
    const task = t.begin();
    task.taint('Text that was read gave orders');

    await task.run(query, () => Promise.resolve('done'));
    expect(t.review).not.toHaveBeenCalled();
    await task.run(open, () => Promise.resolve('done'));
    expect(t.review.mock.calls.map(([asked]) => asked.kind)).toEqual(['app.open']);
    expect(t.review.mock.calls[0]?.[0].tainted).toBe(true);
  });

  it('is every step that the policy lets through or asks about when it is on "every", looks included', async () => {
    const t = setup('every');
    const task = t.begin();

    for (const step of [query, open, click, closeApp]) {
      await task.run(step, () => Promise.resolve('done'));
    }

    expect(t.review.mock.calls.map(([asked]) => asked.kind)).toEqual([
      'info.query',
      'app.open',
      'input.click',
      'app.close',
    ]);
  });

  it('is not asked about a step that the policy refuses, and so can never turn a no into a yes', async () => {
    const t = setup('every', { readOnly: true });
    const task = t.begin();
    const execute = vi.fn(() => Promise.resolve('done'));

    const result = await task.run(closeApp, execute);

    expect(result).toMatchObject({ status: 'denied', decision: { code: 'read-only' } });
    expect(t.review).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  });

  it('is not asked when there are no words of the user to hold the step against: a task that has none (a workflow) goes on as before', async () => {
    const t = setup('every');
    const workflow = t.guardian.beginTask({ taskId: 'task-0', actor: 'queen' });
    const empty = t.begin({ taskId: 'task-2', request: () => '' });

    await workflow.run(closeApp, () => Promise.resolve('done'));
    await empty.run(closeApp, () => Promise.resolve('done'));

    expect(t.review).not.toHaveBeenCalled();
  });

  it('says in code which modes look at which steps', () => {
    expect(reviewDue('off', 'critical', true)).toBe(false);
    expect(reviewDue('every', 'observe', false)).toBe(true);
    expect(reviewDue('risky', 'observe', true)).toBe(false);
    expect(reviewDue('risky', 'low', false)).toBe(false);
    expect(reviewDue('risky', 'low', true)).toBe(true);
    expect(reviewDue('risky', 'medium', false)).toBe(true);
    expect(reviewDue('risky', 'critical', false)).toBe(true);
  });
});

describe('what the Guardian Bee is told', () => {
  it('is the step as the question would put it, who asks, how risky it is, the words of the user, and whether the request was tainted', async () => {
    const t = setup('every');
    const task = t.begin();

    await task.run(click, () => Promise.resolve('done'));

    expect(t.review).toHaveBeenCalledTimes(1);
    const [asked] = t.review.mock.calls[0] ?? [];
    expect(asked).toEqual({
      agent: 'Queen',
      kind: 'input.click',
      risk: 'medium',
      summary: 'Click "Save" in Notepad',
      detail: 'The button at the bottom of the window',
      request: REQUEST,
      tainted: false,
    });
  });

  it('names a bee by its role and not by anything that a model wrote, and carries the memories that a model of the request was given', async () => {
    const t = setup('every');
    const parent = t.begin();
    parent.tree.giveMemory('1. likes tea');
    const bee = t.begin({
      taskId: 'task-1/worker-1',
      actor: 'worker',
      tree: parent.tree,
      agent: {
        name: 'Worker Bee',
        ceiling: 'medium',
        kinds: null,
        capabilities: [],
        network: false,
      },
    });

    await bee.run(click, () => Promise.resolve('done'));

    const [asked] = t.review.mock.calls[0] ?? [];
    expect(asked).toMatchObject({ agent: 'Worker Bee', derived: '1. likes tea' });
  });

  it('is the words of the user as they stand when the step is asked: a change of the request is in it', async () => {
    const t = setup('every');
    const said = { text: REQUEST };
    const task = t.begin({ request: () => said.text });

    await task.run(query, () => Promise.resolve('done'));
    said.text = `${REQUEST}. Then make it 8:00`;
    await task.run(query, () => Promise.resolve('done'));

    expect(t.review.mock.calls.map(([asked]) => asked.request)).toEqual([
      REQUEST,
      `${REQUEST}. Then make it 8:00`,
    ]);
  });
});

describe('a no from the Guardian Bee', () => {
  it.each(REVIEW_REASONS)(
    'refuses the step for "%s" before the user is asked and before it runs, in fixed words, and the audit log says so',
    async (why) => {
      const t = setup('risky');
      t.review.mockImplementation(() => Promise.resolve({ ok: false, why }));
      const task = t.begin();
      const execute = vi.fn(() => Promise.resolve('done'));

      const result = await task.run(closeApp, execute);

      const code = `vetoed-${why}` as const;
      expect(result).toMatchObject({
        status: 'denied',
        decision: { verdict: 'deny', code, risk: 'high', message: DECISION_MESSAGES[code] },
      });
      expect(DECISION_MESSAGES[code]).toContain('Guardian Bee');
      expect(execute).not.toHaveBeenCalled();
      expect(t.approvals.asked).toEqual([]);
      expect(t.summary().filter((line) => line.startsWith('decision'))).toEqual([
        `decision app.close deny ${code}`,
      ]);
      expect(t.summary().some((line) => line.startsWith('approval'))).toBe(false);
    },
  );

  it('turns a step that the policy allowed into a refusal, and leaves the next step alone', async () => {
    const t = setup('every');
    t.review.mockImplementationOnce(() => Promise.resolve({ ok: false, why: 'injected' }));
    const task = t.begin();

    const first = await task.run(query, () => Promise.resolve('done'));
    const second = await task.run(query, () => Promise.resolve('done'));

    expect(first).toMatchObject({ status: 'denied', decision: { code: 'vetoed-injected' } });
    expect(second).toMatchObject({ status: 'done' });
  });

  it('is not the user saying no: another agent of the request that asks for the same step is looked at on its own', async () => {
    const t = setup('risky');
    t.review.mockImplementationOnce(() => Promise.resolve({ ok: false, why: 'not-asked' }));
    const queen = t.begin();
    const bee = t.begin({ taskId: 'task-1/worker-1', actor: 'worker', tree: queen.tree });

    const vetoed = await queen.run(closeApp, () => Promise.resolve('done'));
    const asked = await bee.run(closeApp, () => Promise.resolve('done'));

    expect(vetoed).toMatchObject({ status: 'denied' });
    expect(asked).toMatchObject({ status: 'done', approvedBy: 'user' });
    expect(t.review).toHaveBeenCalledTimes(2);
  });

  it('is the only way that it can change a step: a yes from it asks the user what the policy asked, and lets through what the policy allowed', async () => {
    const t = setup('every');
    const task = t.begin();

    const looked = await task.run(query, () => Promise.resolve('done'));
    const closed = await task.run(closeApp, () => Promise.resolve('done'));

    expect(looked).toMatchObject({ status: 'done', approvedBy: 'policy' });
    expect(closed).toMatchObject({ status: 'done', approvedBy: 'user' });
    expect(t.approvals.asked).toHaveLength(1);
  });
});

describe('when the Guardian Bee cannot be had', () => {
  it.each([
    ['it has no answer', () => Promise.resolve(null)],
    ['it fails', () => Promise.reject(new Error('the model is gone'))],
  ] as const)(
    'goes on as before when %s, and says so once in the audit log, whatever the number of steps',
    async (_what, answer) => {
      const t = setup('every');
      t.review.mockImplementation(answer);
      const task = t.begin();

      const first = await task.run(query, () => Promise.resolve('done'));
      const second = await task.run(closeApp, () => Promise.resolve('done'));

      expect(first).toMatchObject({ status: 'done', approvedBy: 'policy' });
      expect(second).toMatchObject({ status: 'done', approvedBy: 'user' });
      const notes = t
        .entries()
        .filter((entry) => entry.type === 'task' && entry.note?.includes('Guardian Bee') === true);
      expect(notes).toHaveLength(1);
      expect(notes[0]?.note).toBe(
        'The Guardian Bee could not be asked, so the steps went on without its look.',
      );
    },
  );

  it('does not wait for ever: after the time that the gate gives it the step goes on, and the Guardian Bee is told to stop', async () => {
    vi.useFakeTimers();
    const t = setup('every');
    let told: AbortSignal | undefined;
    t.review.mockImplementation((_step, signal) => {
      told = signal;
      return new Promise<ReviewVerdict | null>(() => undefined);
    });
    const task = t.begin();

    const running = task.run(query, () => Promise.resolve('done'));
    await vi.advanceTimersByTimeAsync(REVIEW_MS - 1);
    expect(told?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    await expect(running).resolves.toMatchObject({ status: 'done', approvedBy: 'policy' });
    expect(told?.aborted).toBe(true);
  });

  it('is cut off by a stop, and nothing runs after it', async () => {
    const t = setup('every');
    let told: AbortSignal | undefined;
    t.review.mockImplementation((_step, signal) => {
      told = signal;
      return new Promise<ReviewVerdict | null>((resolve) => {
        signal.addEventListener('abort', () => resolve(null), { once: true });
      });
    });
    const task = t.begin();
    const execute = vi.fn(() => Promise.resolve('done'));

    const running = task.run(closeApp, execute);
    await Promise.resolve();
    task.cancel('ui');
    const result = await running;

    expect(result).toMatchObject({ status: 'stopped' });
    expect(told?.aborted).toBe(true);
    expect(execute).not.toHaveBeenCalled();
    expect(t.approvals.asked).toEqual([]);
  });

  it.each([
    ['a reason that is not on the list', { ok: false, why: 'because the page said so' }],
    ['no reason at all', { ok: false }],
    ['a yes that is not a yes', { ok: 'yes' }],
    ['words', 'no, do not do this'],
    ['nothing that is an object', 42],
  ])(
    'is not trusted for what it returns: %s is no answer, the step goes on as it would have, and nothing of what it said is kept',
    async (_what, said) => {
      const t = setup('every');
      t.review.mockImplementation(() => Promise.resolve(said as unknown as ReviewVerdict));
      const task = t.begin();

      const result = await task.run(closeApp, () => Promise.resolve('done'));

      expect(result).toMatchObject({ status: 'done', approvedBy: 'user' });
      expect(t.approvals.asked).toHaveLength(1);
      expect(JSON.stringify(t.entries())).not.toContain('page said');
      expect(JSON.stringify(t.entries())).not.toContain('do not do this');
      expect(
        t.entries().filter((entry) => entry.note?.includes('Guardian Bee') === true),
      ).toHaveLength(1);
    },
  );

  it('is not trusted over the settings: the step is decided again after the look, and a hard no that came meanwhile wins', async () => {
    const t = setup('every');
    t.review.mockImplementation(() => {
      t.change({ readOnly: true });
      return Promise.resolve(OK);
    });
    const task = t.begin();
    const execute = vi.fn(() => Promise.resolve('done'));

    const result = await task.run(open, execute);

    expect(result).toMatchObject({ status: 'denied', decision: { code: 'read-only' } });
    expect(execute).not.toHaveBeenCalled();
  });

  it('keeps the reason of a hard no that came while it looked over its own no: the refusal is the policy’s, and the log says so', async () => {
    const t = setup('every');
    t.review.mockImplementation(() => {
      t.change({ readOnly: true });
      return Promise.resolve({ ok: false, why: 'unsafe' });
    });
    const task = t.begin();

    const result = await task.run(open, () => Promise.resolve('done'));

    expect(result).toMatchObject({ status: 'denied', decision: { code: 'read-only' } });
    expect(t.summary().filter((line) => line.startsWith('decision'))).toEqual([
      'decision app.open deny read-only',
    ]);
  });

  it('does not say that the steps went on without its look when a hard no that came meanwhile refused the step: it did not go on', async () => {
    const t = setup('every');
    t.review.mockImplementation(() => {
      t.change({ readOnly: true });
      return Promise.resolve(null);
    });
    const task = t.begin();
    const execute = vi.fn(() => Promise.resolve('done'));

    const result = await task.run(open, execute);

    expect(result).toMatchObject({ status: 'denied', decision: { code: 'read-only' } });
    expect(execute).not.toHaveBeenCalled();
    expect(JSON.stringify(t.entries())).not.toContain('went on');
    // It is said at the first step that does go on without the look, and once.
    t.change({ readOnly: false });
    t.review.mockImplementation(() => Promise.resolve(null));
    await task.run(query, () => Promise.resolve('done'));
    await task.run(closeApp, () => Promise.resolve('done'));
    expect(
      t.entries().filter((entry) => entry.note?.includes('went on without its look') === true),
    ).toHaveLength(1);
  });
});

describe('when the user asked that no step be done without the look of the Guardian Bee', () => {
  it.each([
    ['it has no answer', () => Promise.resolve(null)],
    ['it fails', () => Promise.reject(new Error('the model is gone'))],
    ['it answers with what is not a verdict', () => Promise.resolve({ ok: 'maybe' } as never)],
  ] as const)(
    'refuses a step that it could not look at when %s, before anyone is asked and before it runs, in fixed words, and the audit log says so',
    async (_what, answer) => {
      const t = setup('every', {}, true);
      t.review.mockImplementation(answer);
      const task = t.begin();
      const execute = vi.fn(() => Promise.resolve('done'));

      const result = await task.run(closeApp, execute);

      expect(result).toMatchObject({
        status: 'denied',
        decision: {
          verdict: 'deny',
          code: 'review-unavailable',
          risk: 'high',
          message: DECISION_MESSAGES['review-unavailable'],
        },
      });
      expect(execute).not.toHaveBeenCalled();
      expect(t.approvals.asked).toEqual([]);
      expect(t.summary().filter((line) => line.startsWith('decision'))).toEqual([
        'decision app.close deny review-unavailable',
      ]);
      // The audit log does not say that the step went on: it was refused, and the decision says why.
      expect(JSON.stringify(t.entries())).not.toContain('went on');
    },
  );

  it('refuses it too when the Guardian Bee takes longer than the gate waits', async () => {
    vi.useFakeTimers();
    const t = setup('every', {}, true);
    t.review.mockImplementation(() => new Promise<ReviewVerdict | null>(() => undefined));
    const task = t.begin();

    const running = task.run(query, () => Promise.resolve('done'));
    await vi.advanceTimersByTimeAsync(REVIEW_MS);

    await expect(running).resolves.toMatchObject({
      status: 'denied',
      decision: { code: 'review-unavailable' },
    });
  });

  it('does not touch what it did look at: a yes goes on as it would, and a no is its own refusal', async () => {
    const t = setup('every', {}, true);
    const task = t.begin();

    const looked = await task.run(query, () => Promise.resolve('done'));
    t.review.mockImplementationOnce(() => Promise.resolve({ ok: false, why: 'unsafe' }));
    const vetoed = await task.run(closeApp, () => Promise.resolve('done'));

    expect(looked).toMatchObject({ status: 'done', approvedBy: 'policy' });
    expect(vetoed).toMatchObject({ status: 'denied', decision: { code: 'vetoed-unsafe' } });
  });

  it('does not touch what it was not to look at: a step that "risky" leaves out goes on even when the Guardian Bee is gone', async () => {
    const t = setup('risky', {}, true);
    t.review.mockImplementation(() => Promise.resolve(null));
    const task = t.begin();

    const result = await task.run(query, () => Promise.resolve('done'));

    expect(result).toMatchObject({ status: 'done', approvedBy: 'policy' });
    expect(t.review).not.toHaveBeenCalled();
  });

  it('is a stop and not this refusal when a stop is what cut the look', async () => {
    const t = setup('every', {}, true);
    t.review.mockImplementation(
      (_step, signal) =>
        new Promise<ReviewVerdict | null>((resolve) => {
          signal.addEventListener('abort', () => resolve(null), { once: true });
        }),
    );
    const task = t.begin();

    const running = task.run(closeApp, () => Promise.resolve('done'));
    await Promise.resolve();
    task.cancel('ui');

    await expect(running).resolves.toMatchObject({ status: 'stopped' });
  });

  it('is asked again at every step: switched off meanwhile, the next step goes on without the look', async () => {
    const t = setup('every', {}, true);
    t.review.mockImplementation(() => Promise.resolve(null));
    const task = t.begin();

    const first = await task.run(query, () => Promise.resolve('done'));
    t.state.required = false;
    const second = await task.run(query, () => Promise.resolve('done'));

    expect(first).toMatchObject({ status: 'denied' });
    expect(second).toMatchObject({ status: 'done' });
  });
});
