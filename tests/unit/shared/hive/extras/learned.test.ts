import { describe, expect, it } from 'vitest';
import {
  emptyLearned,
  LEARNED_LIMITS,
  LearnedFileSchema,
  OutcomeSchema,
  outcomesViewOf,
  withOutcome,
  wordsOfKind,
  type LearnedFile,
  type Outcome,
} from '@shared/hive/extras/learned';
import { property, type Random } from '../../../support/property';

function outcome(n: number, changes: Partial<Outcome> = {}): Outcome {
  return {
    id: `task-${String(n).padStart(6, '0')}`,
    at: 1_700_000_000_000 + n,
    result: 'succeeded',
    kinds: ['launch'],
    tools: ['open_app'],
    steps: 1,
    problems: 0,
    asked: false,
    screen: false,
    bees: 0,
    seconds: 3,
    ...changes,
  };
}

describe('OutcomeSchema: what a record of a task may hold', () => {
  it('reads a record that is made of numbers, flags and names of lists', () => {
    expect(OutcomeSchema.safeParse(outcome(1)).success).toBe(true);
  });

  it.each([
    ['a field of its own', { ...outcome(1), instruction: 'open the secret report' }],
    ['a text in the place of a kind', outcome(1, { kinds: ['Open the secret report'] })],
    ['a kind in capitals', outcome(1, { kinds: ['Launch'] })],
    ['a tool whose name is a sentence', outcome(1, { tools: ['open the report'] })],
    ['more kinds than may be named', outcome(1, { kinds: ['a', 'b', 'c', 'd', 'e'] })],
    [
      'more tools than may be named',
      outcome(1, { tools: Array.from({ length: 9 }, (_, n) => `tool_${n}`) }),
    ],
    ['a result that is no result', outcome(1, { result: 'done' as never })],
    ['a fraction of a step', outcome(1, { steps: 1.5 })],
    ['a negative count', outcome(1, { problems: -1 })],
    ['a hundred steps', outcome(1, { steps: 100 })],
    ['ten bees', outcome(1, { bees: 10 })],
    ['a task that took more than an hour', outcome(1, { seconds: 3601 })],
    ['an id that is a sentence', outcome(1, { id: 'a task of mine' })],
    ['an id that is nothing', outcome(1, { id: '' })],
  ])('refuses %s', (_why, value) => {
    expect(OutcomeSchema.safeParse(value).success).toBe(false);
  });
});

describe('LearnedFileSchema: the document', () => {
  it('reads the empty document and refuses another version or a field of its own', () => {
    expect(LearnedFileSchema.safeParse(emptyLearned()).success).toBe(true);
    expect(LearnedFileSchema.safeParse({ ...emptyLearned(), version: 2 }).success).toBe(false);
    expect(LearnedFileSchema.safeParse({ ...emptyLearned(), notes: [] }).success).toBe(false);
  });

  it('refuses two outcomes of one task and more outcomes than are kept', () => {
    expect(
      LearnedFileSchema.safeParse({ ...emptyLearned(), outcomes: [outcome(1), outcome(1)] })
        .success,
    ).toBe(false);
    const many = Array.from({ length: LEARNED_LIMITS.outcomes + 1 }, (_, n) => outcome(n));
    expect(LearnedFileSchema.safeParse({ ...emptyLearned(), outcomes: many }).success).toBe(false);
  });
});

describe('withOutcome: a task is kept once, the newest first, and only so many', () => {
  it('puts the outcome at the head', () => {
    const first = withOutcome(emptyLearned(), outcome(1));
    const second = first === null ? null : withOutcome(first, outcome(2));
    expect(second?.outcomes.map((one) => one.id)).toEqual(['task-000002', 'task-000001']);
  });

  it('keeps a task once, whichever way it was told twice', () => {
    const file = withOutcome(emptyLearned(), outcome(1)) as LearnedFile;
    expect(withOutcome(file, outcome(1, { result: 'failed' }))).toBeNull();
  });

  it('does not add what is not an outcome', () => {
    expect(withOutcome(emptyLearned(), { ...outcome(1), steps: 1000 })).toBeNull();
    expect(withOutcome(emptyLearned(), { ...outcome(1), extra: 'words' } as Outcome)).toBeNull();
  });

  it('forgets the oldest when there are more than are kept, and leaves the file that it was given as it was', () => {
    let file = emptyLearned();
    for (let n = 0; n < LEARNED_LIMITS.outcomes; n += 1)
      file = withOutcome(file, outcome(n)) as LearnedFile;
    const before = JSON.stringify(file);
    const next = withOutcome(file, outcome(LEARNED_LIMITS.outcomes)) as LearnedFile;
    expect(next.outcomes).toHaveLength(LEARNED_LIMITS.outcomes);
    expect(next.outcomes[0]?.id).toBe(outcome(LEARNED_LIMITS.outcomes).id);
    expect(next.outcomes.some((one) => one.id === outcome(0).id)).toBe(false);
    expect(JSON.stringify(file)).toBe(before);
  });

  property(
    'keeps a file that is valid, unique and newest first, whatever is added in whatever order',
    (random: Random) => {
      let file = emptyLearned();
      const told = random.int(1, 40);
      const used: number[] = [];
      for (let at = 0; at < told; at += 1) {
        const n = random.int(0, 25);
        used.push(n);
        const next = withOutcome(
          file,
          outcome(n, { result: random.pick(['succeeded', 'failed', 'cancelled'] as const) }),
        );
        if (next !== null) file = next;
        expect(LearnedFileSchema.safeParse(file).success).toBe(true);
      }
      expect(new Set(file.outcomes.map((one) => one.id)).size).toBe(file.outcomes.length);
      expect(file.outcomes.length).toBe(new Set(used).size);
    },
  );
});

describe('outcomesViewOf: what the page is shown', () => {
  it('counts how tasks ended, and how each kind of work went, the most tried first', () => {
    const file: LearnedFile = {
      ...emptyLearned(),
      outcomes: [
        outcome(5, { kinds: ['launch', 'screen'], result: 'failed' }),
        outcome(4, { kinds: ['launch'], result: 'succeeded' }),
        outcome(3, { kinds: ['launch'], result: 'cancelled' }),
        outcome(2, { kinds: ['notes'], result: 'succeeded' }),
        outcome(1, { kinds: [], result: 'succeeded' }),
      ],
    };
    const view = outcomesViewOf(file);
    expect(view).toMatchObject({ total: 5, succeeded: 3, failed: 1, cancelled: 1 });
    expect(view.byKind).toEqual([
      { kind: 'launch', succeeded: 1, failed: 1, cancelled: 1 },
      { kind: 'notes', succeeded: 1, failed: 0, cancelled: 0 },
      { kind: 'screen', succeeded: 0, failed: 1, cancelled: 0 },
    ]);
  });

  it('shows only the newest outcomes, newest first, and none for an empty document', () => {
    expect(outcomesViewOf(emptyLearned())).toEqual({
      total: 0,
      succeeded: 0,
      failed: 0,
      cancelled: 0,
      byKind: [],
      recent: [],
    });
    const file: LearnedFile = {
      ...emptyLearned(),
      outcomes: Array.from({ length: 50 }, (_, n) => outcome(50 - n)),
    };
    const { recent, total } = outcomesViewOf(file);
    expect(total).toBe(50);
    expect(recent).toHaveLength(LEARNED_LIMITS.recent);
    expect(recent[0]?.id).toBe(outcome(50).id);
  });
});

describe('wordsOfKind', () => {
  it('says in words what a kit is, and says "something else" for a name that no kit has, even one that an object has', () => {
    expect(wordsOfKind('timers')).toBe('timers, alarms and reminders');
    expect(wordsOfKind('nothing-like-it')).toBe('something else');
    expect(wordsOfKind('constructor')).toBe('something else');
    expect(wordsOfKind('toString')).toBe('something else');
  });
});
