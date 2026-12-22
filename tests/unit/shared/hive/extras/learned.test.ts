import { describe, expect, it } from 'vitest';
import {
  emptyLearned,
  LEARNED_LIMITS,
  LearnedFileSchema,
  learnedViewOf,
  OutcomeSchema,
  outcomesViewOf,
  withOutcome,
  wordsOfKind,
  type LearnedFile,
  type Outcome,
} from '@shared/hive/extras/learned';
import { PREF_LIMITS } from '@shared/hive/extras/prefs';
import { STAMP_MAX } from '@shared/hive/extras/stamps';
import { LEARNED_KINDS, TIDY, TIDY_ACTIONS, type Rollup } from '@shared/hive/extras/tidy';
import { USAGE_LIMITS } from '@shared/hive/extras/usage';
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

/** The month `n` months before 2099-12: twenty-four different ones. */
const monthOfIndex = (n: number): string => {
  const index = 2099 * 12 + 11 - n;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;
};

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

describe('LearnedFileSchema: the totals and the log of the tidying (ME-13)', () => {
  const parse = (changes: object) =>
    LearnedFileSchema.safeParse({ ...emptyLearned(), ...changes }).success;
  const kind: Rollup['kinds'][number] = { kind: 'launch', succeeded: 1, failed: 0, cancelled: 0 };
  const month = (name: string, changes: Partial<Rollup> = {}): Rollup => ({
    month: name,
    succeeded: 1,
    failed: 0,
    cancelled: 0,
    kinds: [{ kind: 'launch', succeeded: 1, failed: 0, cancelled: 0 }],
    ...changes,
  });

  it('reads a document that was written before the tidying as one that was never tidied', () => {
    const older = LearnedFileSchema.safeParse({ version: 1, outcomes: [outcome(1)] });
    expect(
      older.success && [older.data.rollups, older.data.log, older.data.consolidatedAt],
    ).toEqual([[], [], null]);
  });

  it('reads the totals of months, a line of the log and the time of the last tidying, up to the last moment that can be kept', () => {
    expect(
      parse({
        rollups: [month('2026-11'), month('2026-10')],
        log: [{ at: 5, action: 'folded', count: 2 }],
        consolidatedAt: 5,
      }),
    ).toBe(true);
    expect(parse({ outcomes: [outcome(1, { at: STAMP_MAX })], consolidatedAt: STAMP_MAX })).toBe(
      true,
    );
  });

  it.each([
    ['two totals of one month', { rollups: [month('2026-11'), month('2026-11')] }],
    ['a month that is none', { rollups: [month('2026-13')] }],
    ['a month before 1970', { rollups: [month('1969-12')] }],
    ['a month of two digits of the year', { rollups: [month('26-11')] }],
    ['a month that holds no task', { rollups: [month('2026-11', { succeeded: 0 })] }],
    ['two totals of one kind in a month', { rollups: [month('2026-11', { kinds: [kind, kind] })] }],
    [
      'a kind that no kit has in a month',
      { rollups: [month('2026-11', { kinds: [{ ...kind, kind: 'made-up' }] as never })] },
    ],
    [
      'a total past the most that it holds',
      { rollups: [month('2026-11', { succeeded: TIDY.count + 1 })] },
    ],
    ['a field of its own in a month', { rollups: [{ ...month('2026-11'), name: 'notes' }] }],
    [
      'more months than are kept',
      { rollups: Array.from({ length: TIDY.months + 1 }, (_, n) => month(monthOfIndex(n))) },
    ],
    ['a line of the log that did nothing', { log: [{ at: 1, action: 'folded', count: 0 }] }],
    [
      'a line of the log of an action that is none',
      { log: [{ at: 1, action: 'deleted', count: 1 }] },
    ],
    [
      'a line of the log with a name in it',
      { log: [{ at: 1, action: 'folded', count: 1, name: 'notes' }] },
    ],
    [
      'more lines than the log keeps',
      { log: Array.from({ length: TIDY.log + 1 }, () => ({ at: 1, action: 'folded', count: 1 })) },
    ],
    ['a tidying after the year 9999', { consolidatedAt: STAMP_MAX + 1 }],
    ['a task that ended after the year 9999', { outcomes: [outcome(1, { at: STAMP_MAX + 1 })] }],
  ])('refuses %s', (_why, changes) => {
    expect(parse(changes)).toBe(false);
  });
});

describe('LearnedFileSchema: counters of use (ME-05)', () => {
  it('reads a document that was written before the counters were, as one with no counters', () => {
    const older = LearnedFileSchema.safeParse({ version: 1, outcomes: [outcome(1)] });
    expect(older.success).toBe(true);
    expect(older.success && [older.data.apps, older.data.choices, older.data.folders]).toEqual([
      [],
      [],
      [],
    ]);
  });

  it('refuses two counters of one app, one pair or one folder (in another case), and a counter that is not one that may be kept', () => {
    const app = { key: 'notes', name: 'Notes', kind: 'shortcut', count: 1, first: 1, last: 1 };
    const folder = { root: 'documents', parts: ['Clients'], count: 1, last: 1 };
    const parse = (changes: object) =>
      LearnedFileSchema.safeParse({ ...emptyLearned(), ...changes }).success;
    expect(parse({ apps: [app], folders: [folder] })).toBe(true);
    expect(parse({ apps: [app, app] })).toBe(false);
    expect(parse({ folders: [folder, { ...folder, parts: ['clients'] }] })).toBe(false);
    expect(parse({ apps: [{ ...app, name: 'password=hunter2' }] })).toBe(false);
    expect(parse({ apps: [{ ...app, path: 'C:\\Users\\Me\\notes.lnk' }] })).toBe(false);
    expect(parse({ folders: [{ ...folder, root: 'C:\\Users' }] })).toBe(false);
  });

  it('holds, in the worst case that the schema allows, less than the sealed file may hold', () => {
    const wide = (length: number): string => '\u{1F600}'.repeat(length);
    const worst = {
      version: 1,
      outcomes: Array.from({ length: LEARNED_LIMITS.outcomes }, (_, n) => ({
        ...outcome(n, { id: `${'a'.repeat(70)}${String(n).padStart(10, '0')}` }),
        kinds: Array.from(
          { length: LEARNED_LIMITS.kinds },
          (_k, k) => `${'a'.repeat(23)}${'abcd'[k] ?? 'a'}`,
        ),
        tools: Array.from({ length: LEARNED_LIMITS.tools }, (_t, t) => `${'a'.repeat(39)}${t}`),
        at: STAMP_MAX,
        steps: 99,
        problems: 99,
        seconds: 3600,
      })),
      apps: Array.from({ length: USAGE_LIMITS.apps }, (_, n) => ({
        key: `${wide(USAGE_LIMITS.name - 4)}${String(n).padStart(4, '0')}`,
        name: `${wide(USAGE_LIMITS.name - 4)}${String(n).padStart(4, '0')}`,
        kind: 'builtin',
        count: USAGE_LIMITS.count,
        first: STAMP_MAX,
        last: STAMP_MAX,
      })),
      choices: Array.from({ length: USAGE_LIMITS.choices }, (_, n) => ({
        query: `${'a'.repeat(USAGE_LIMITS.query - 3)}${String(n).padStart(3, '0')}`,
        key: `${wide(USAGE_LIMITS.name - 4)}${String(n).padStart(4, '0')}`,
        kind: 'builtin',
        count: USAGE_LIMITS.count,
        last: STAMP_MAX,
      })),
      folders: Array.from({ length: USAGE_LIMITS.folders }, (_, n) => ({
        root: 'documents',
        parts: Array.from(
          { length: USAGE_LIMITS.depth },
          (_p, p) => `${wide(USAGE_LIMITS.part - 4)}${String(n).padStart(3, '0')}${p}`,
        ),
        count: USAGE_LIMITS.count,
        last: STAMP_MAX,
      })),
      prefs: Array.from({ length: PREF_LIMITS.decisions }, (_, n) => ({
        kind: 'app',
        subject: `${'a'.repeat(USAGE_LIMITS.query - 3)}${String(n).padStart(3, '0')}`,
        state: 'on',
        app: {
          key: `${wide(USAGE_LIMITS.name - 4)}${String(n).padStart(4, '0')}`,
          name: `${wide(USAGE_LIMITS.name - 4)}${String(n).padStart(4, '0')}`,
          kind: 'builtin',
        },
        at: STAMP_MAX,
      })),
      rollups: Array.from({ length: TIDY.months }, (_, n) => ({
        month: monthOfIndex(n),
        succeeded: TIDY.count,
        failed: TIDY.count,
        cancelled: TIDY.count,
        kinds: LEARNED_KINDS.map((kind) => ({
          kind,
          succeeded: TIDY.count,
          failed: TIDY.count,
          cancelled: TIDY.count,
        })),
      })),
      log: Array.from({ length: TIDY.log }, (_, n) => ({
        at: STAMP_MAX,
        action: TIDY_ACTIONS[n % TIDY_ACTIONS.length],
        count: TIDY.count,
      })),
      consolidatedAt: STAMP_MAX,
    };
    const read = LearnedFileSchema.safeParse(worst);
    expect(read.success, read.success ? '' : JSON.stringify(read.error.issues.slice(0, 3))).toBe(
      true,
    );
    expect(Buffer.byteLength(JSON.stringify(worst))).toBeLessThan(LEARNED_LIMITS.fileBytes);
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

  it('folds the oldest task into the totals of its month when there are more than are kept, so that no task is lost', () => {
    let file = emptyLearned();
    for (let n = 0; n < LEARNED_LIMITS.outcomes + 2; n += 1) {
      file = withOutcome(
        file,
        outcome(n, { result: n === 0 ? 'failed' : 'succeeded', kinds: ['mail'] }),
      ) as LearnedFile;
    }
    expect(file.outcomes).toHaveLength(LEARNED_LIMITS.outcomes);
    expect(file.rollups).toHaveLength(1);
    const view = outcomesViewOf(file);
    expect(view).toMatchObject({ total: LEARNED_LIMITS.outcomes + 2, failed: 1 });
    expect(view.byKind).toEqual([
      { kind: 'mail', succeeded: LEARNED_LIMITS.outcomes + 1, failed: 1, cancelled: 0 },
    ]);
    expect(LearnedFileSchema.safeParse(file).success).toBe(true);
  });

  it('lists the month whose totals are dropped when a task is folded into totals that are 24 months already, and says nothing when no month goes (c-cor F6)', () => {
    const months = Array.from({ length: TIDY.months }, (_, n) => ({
      month: `${2024 + Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, '0')}`,
      succeeded: 1,
      failed: 0,
      cancelled: 0,
      kinds: [],
    })) satisfies Rollup[];
    const recent = Date.UTC(2026, 11, 20);
    const outcomes = Array.from({ length: LEARNED_LIMITS.outcomes }, (_, n) =>
      outcome(n, { at: n === LEARNED_LIMITS.outcomes - 1 ? Date.UTC(2019, 2, 10) : recent - n }),
    );
    const full: LearnedFile = { ...emptyLearned(), rollups: months, outcomes };

    const next = withOutcome(full, outcome(999, { at: recent + 5 })) as LearnedFile;
    expect(next.outcomes).toHaveLength(LEARNED_LIMITS.outcomes);
    expect(next.rollups).toHaveLength(TIDY.months);
    expect(next.rollups.some((one) => one.month === '2019-03')).toBe(false);
    expect(next.log).toEqual([{ at: recent + 5, action: 'expired-months', count: 1 }]);
    expect(LearnedFileSchema.safeParse(next).success).toBe(true);

    // The log keeps no more lines than it keeps: the newest line is first, and the oldest goes.
    const logged = Array.from({ length: TIDY.log }, (_, n) => ({
      at: n + 1,
      action: 'folded' as const,
      count: 1,
    }));
    const crowded = withOutcome(
      { ...full, log: logged },
      outcome(997, { at: recent + 7 }),
    ) as LearnedFile;
    expect(crowded.log).toHaveLength(TIDY.log);
    expect(crowded.log[0]).toEqual({ at: recent + 7, action: 'expired-months', count: 1 });
    expect(crowded.log.at(-1)).toEqual(logged[TIDY.log - 2]);

    // A task that goes into a month that is kept already drops no month, and leaves the log as it was.
    const recentOldest: LearnedFile = {
      ...full,
      outcomes: outcomes.map((one) => ({ ...one, at: Date.UTC(2025, 11, 15) })),
    };
    const kept = withOutcome(recentOldest, outcome(998, { at: recent })) as LearnedFile;
    expect(kept.log).toEqual([]);
    expect(kept.rollups).toHaveLength(TIDY.months);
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
      earlier: [],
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

describe('outcomesViewOf: the tasks that were folded into months (ME-13)', () => {
  const total = (
    name: string,
    succeeded: number,
    failed: number,
    kinds: Rollup['kinds'],
  ): Rollup => ({
    month: name,
    succeeded,
    failed,
    cancelled: 0,
    kinds,
  });

  it('counts them with the tasks that are kept, under the kinds that they tried, and lists the months newest first', () => {
    const file: LearnedFile = {
      ...emptyLearned(),
      outcomes: [outcome(1, { kinds: ['launch'], result: 'succeeded' })],
      rollups: [
        total('2026-09', 1, 0, [{ kind: 'notes', succeeded: 1, failed: 0, cancelled: 0 }]),
        total('2026-10', 2, 1, [{ kind: 'launch', succeeded: 2, failed: 1, cancelled: 0 }]),
      ],
    };
    const view = outcomesViewOf(file);
    expect(view).toMatchObject({ total: 5, succeeded: 4, failed: 1, cancelled: 0 });
    expect(view.byKind).toEqual([
      { kind: 'launch', succeeded: 3, failed: 1, cancelled: 0 },
      { kind: 'notes', succeeded: 1, failed: 0, cancelled: 0 },
    ]);
    expect(view.earlier).toEqual([
      { month: '2026-10', total: 3, succeeded: 2, failed: 1, cancelled: 0 },
      { month: '2026-09', total: 1, succeeded: 1, failed: 0, cancelled: 0 },
    ]);
    expect(view.recent).toHaveLength(1);
  });

  it('counts the kinds that no kit has as one, once for a task that names two of them', () => {
    const view = outcomesViewOf({
      ...emptyLearned(),
      outcomes: [outcome(1, { kinds: ['made-up', 'another', 'mail'] })],
    });
    expect(view.byKind).toEqual([
      { kind: 'mail', succeeded: 1, failed: 0, cancelled: 0 },
      { kind: 'other', succeeded: 1, failed: 0, cancelled: 0 },
    ]);
  });

  it('shows when it was tidied, the log and whether an older copy of the file stands', () => {
    const log = [{ at: 9, action: 'folded' as const, count: 2 }];
    const shown = learnedViewOf(
      { state: 'ready', enabled: true, private: false, leftover: true },
      { ...emptyLearned(), log, consolidatedAt: 9 },
    );
    expect(shown.tidy).toEqual({ at: 9, log });
    expect(shown.leftover).toBe(true);
    const plain = learnedViewOf({ state: 'ready', enabled: true, private: false }, emptyLearned());
    expect(plain.tidy).toEqual({ at: null, log: [] });
    expect(plain.leftover).toBe(false);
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
