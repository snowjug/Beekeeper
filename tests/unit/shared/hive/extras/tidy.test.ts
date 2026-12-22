import { describe, expect, it } from 'vitest';
import {
  emptyLearned,
  LearnedFileSchema,
  outcomesViewOf,
  type LearnedFile,
} from '@shared/hive/extras/learned';
import { STAMP_MAX } from '@shared/hive/extras/stamps';
import {
  canonicalKinds,
  consolidate,
  foldInto,
  logWithout,
  monthOf,
  tidyDue,
  TIDY,
  type Rollup,
} from '@shared/hive/extras/tidy';
import { property, type Random } from '../../../support/property';
import {
  app,
  DAY,
  folder,
  HOUR,
  mixed,
  NOTHING,
  NOW,
  outcome,
  pick,
  REF,
  rollup,
} from '../../../support/learnedFixtures';

describe('monthOf and canonicalKinds', () => {
  it('tells the month of a moment in UTC, at the edges of a month and of the times that can be kept', () => {
    expect(monthOf(Date.UTC(2026, 0, 31, 23, 59, 59, 999))).toBe('2026-01');
    expect(monthOf(Date.UTC(2026, 1, 1, 0, 0, 0, 0))).toBe('2026-02');
    expect(monthOf(0)).toBe('1970-01');
    expect(monthOf(STAMP_MAX)).toBe('9999-12');
  });

  it('tells the month in UTC, whatever the time zone of the PC is', () => {
    const zone = process.env['TZ'];
    try {
      for (const name of ['Pacific/Kiritimati', 'Pacific/Pago_Pago']) {
        process.env['TZ'] = name;
        expect(monthOf(Date.UTC(2026, 0, 31, 23, 59, 59, 999)), name).toBe('2026-01');
        expect(monthOf(Date.UTC(2026, 1, 1, 0, 0, 0, 0)), name).toBe('2026-02');
        expect(monthOf(Date.UTC(2026, 11, 31, 23, 59, 59, 999)), name).toBe('2026-12');
        expect(monthOf(Date.UTC(2027, 0, 1, 0, 0, 0, 0)), name).toBe('2027-01');
      }
    } finally {
      if (zone === undefined) delete process.env['TZ'];
      else process.env['TZ'] = zone;
    }
  });

  it('puts a kind that no kit has under `other`, and a kind once however often a task names it', () => {
    expect(canonicalKinds(['launch', 'launch', 'made-up', 'another', 'mail'])).toEqual([
      'launch',
      'other',
      'mail',
    ]);
    expect(canonicalKinds([])).toEqual([]);
  });
});

describe('foldInto: tasks become the totals of their month', () => {
  it('counts a task once in its month and once under each of its kinds', () => {
    const { rollups, dropped } = foldInto(
      [],
      [outcome(1, { at: Date.UTC(2026, 10, 3), kinds: ['launch', 'mail'], result: 'failed' })],
    );
    expect(dropped).toBe(0);
    expect(rollups).toEqual([
      {
        month: '2026-11',
        succeeded: 0,
        failed: 1,
        cancelled: 0,
        kinds: [
          { kind: 'launch', succeeded: 0, failed: 1, cancelled: 0 },
          { kind: 'mail', succeeded: 0, failed: 1, cancelled: 0 },
        ],
      },
    ]);
  });

  it('adds to the month that is there, in the months that it keeps newest first, and counts two unknown kinds of one task once', () => {
    const before = [rollup('2026-10'), rollup('2026-09')];
    const { rollups } = foldInto(before, [
      outcome(1, { at: Date.UTC(2026, 10, 3), kinds: ['made-up', 'another'] }),
      outcome(2, { at: Date.UTC(2026, 9, 30, 23, 59), result: 'cancelled', kinds: ['launch'] }),
    ]);
    expect(rollups.map((one) => one.month)).toEqual(['2026-11', '2026-10', '2026-09']);
    expect(rollups[0]).toMatchObject({ succeeded: 1, kinds: [{ kind: 'other', succeeded: 1 }] });
    expect(rollups[1]).toMatchObject({ succeeded: 1, cancelled: 1 });
    expect(rollups[1]?.kinds).toEqual([{ kind: 'launch', succeeded: 1, failed: 0, cancelled: 1 }]);
    expect(before[0]).toEqual(rollup('2026-10'));
  });

  it('keeps no more than 24 months, and says how many went: the oldest, even when it is the one that is folded', () => {
    const months = Array.from({ length: 24 }, (_, n) => rollup(monthOf(Date.UTC(2026, 11 - n, 1))));
    const newer = foldInto(months, [outcome(1, { at: Date.UTC(2027, 0, 5) })]);
    expect(newer.rollups).toHaveLength(24);
    expect(newer.rollups[0]?.month).toBe('2027-01');
    expect(newer.rollups.at(-1)?.month).toBe('2025-02');
    expect(newer.dropped).toBe(1);
    const older = foldInto(months, [outcome(1, { at: Date.UTC(2020, 0, 5) })]);
    expect(older.rollups).toEqual(months);
    expect(older.dropped).toBe(1);
  });

  it('does not count past the most that a total holds, and places a moment past the last that can be kept without failing', () => {
    const full = rollup('2026-11', {
      succeeded: TIDY.count,
      kinds: [{ kind: 'launch', succeeded: TIDY.count, failed: 0, cancelled: 0 }],
    });
    const { rollups } = foldInto([full], [outcome(1, { at: Date.UTC(2026, 10, 3) })]);
    expect(rollups[0]).toMatchObject({ succeeded: TIDY.count });
    expect(rollups[0]?.kinds[0]).toMatchObject({ succeeded: TIDY.count });
    expect(foldInto([], [outcome(1, { at: STAMP_MAX + 5_000 })]).rollups[0]?.month).toBe('9999-12');
  });

  property(
    'keeps every task that it is given: the totals and the tallies of the kinds are the same as of the tasks',
    (random: Random) => {
      const kinds = ['launch', 'mail', 'notes', 'screen', 'made-up', 'another'];
      const tasks = random.list(0, 40, (n) =>
        outcome(n, {
          at: Date.UTC(2026, random.int(0, 11), random.int(1, 28), random.int(0, 23)),
          result: random.pick(['succeeded', 'failed', 'cancelled'] as const),
          kinds: random
            .list(0, 4, () => random.pick(kinds))
            .filter((kind, at, all) => all.indexOf(kind) === at),
        }),
      );
      const { rollups, dropped } = foldInto([], tasks);
      expect(dropped).toBe(0);
      const view = outcomesViewOf({ ...emptyLearned(), rollups });
      const raw = outcomesViewOf({ ...emptyLearned(), outcomes: tasks });
      expect(view.total).toBe(raw.total);
      expect([view.succeeded, view.failed, view.cancelled]).toEqual([
        raw.succeeded,
        raw.failed,
        raw.cancelled,
      ]);
      expect(view.byKind).toEqual(raw.byKind);
      expect(rollups.every((one) => rollupIsValid(one))).toBe(true);
    },
  );
});

function rollupIsValid(one: Rollup): boolean {
  return LearnedFileSchema.safeParse({ ...emptyLearned(), rollups: [one] }).success;
}

describe('consolidate: the tidying of what was learned', () => {
  it('measures the age of a task from the newest thing that is kept, a task or an app or a pick or a folder, and not from the newest task: a task of 40 days ago is folded when an app was used today (c-docs 001230 F1)', () => {
    const file: LearnedFile = {
      ...emptyLearned(),
      outcomes: [outcome(1, { at: NOW - 40 * DAY })],
      apps: [app('notes', NOW - HOUR)],
    };
    const run = consolidate(file, NOW);
    expect(run.did.folded).toBe(1);
    expect(run.file.outcomes).toEqual([]);

    // With nothing newer than the task it is its own newest: it is not folded.
    const alone = consolidate(
      { ...emptyLearned(), outcomes: [outcome(1, { at: NOW - 40 * DAY })] },
      NOW,
    );
    expect(alone.did.folded).toBe(0);
    expect(alone.file.outcomes).toHaveLength(1);
  });

  it('folds the old task, forgets the stale app with its picks, the old pick and the stale folder, and says so, and keeps what the user decided', () => {
    const before = mixed();
    const copy = structuredClone(before);
    const run = consolidate(before, NOW);
    expect(run.changed).toBe(true);
    expect(run.did).toEqual({ folded: 1, apps: 1, picks: 2, folders: 1, months: 0 });
    expect(run.file.outcomes.map((one) => one.id)).toEqual(['task-000001']);
    expect(run.file.rollups).toEqual([
      {
        month: '2026-11',
        succeeded: 0,
        failed: 1,
        cancelled: 0,
        kinds: [
          { kind: 'launch', succeeded: 0, failed: 1, cancelled: 0 },
          { kind: 'mail', succeeded: 0, failed: 1, cancelled: 0 },
        ],
      },
    ]);
    expect(run.file.apps.map((one) => one.key)).toEqual(['notes']);
    expect(run.file.choices.map((one) => one.query)).toEqual(['notes']);
    expect(run.file.folders.map((one) => one.parts)).toEqual([['Clients']]);
    expect(run.file.prefs).toEqual(before.prefs);
    expect(run.file.log).toEqual([
      { at: NOW, action: 'folded', count: 1 },
      { at: NOW, action: 'expired-apps', count: 1 },
      { at: NOW, action: 'expired-picks', count: 2 },
      { at: NOW, action: 'expired-folders', count: 1 },
    ]);
    expect(run.file.consolidatedAt).toBe(NOW);
    expect(LearnedFileSchema.safeParse(run.file).success).toBe(true);
    expect(before).toEqual(copy);
  });

  it('counts, and lists, the picks that go with an app that is forgotten, though no pick of a kept app is old (c-cor F7)', () => {
    const file: LearnedFile = {
      ...emptyLearned(),
      outcomes: [outcome(1)],
      apps: [app('notes', REF - DAY), app('old editor', REF - 91 * DAY)],
      choices: [
        pick('notes', 'notes', REF - 2 * DAY),
        pick('code', 'old editor', REF - 91 * DAY),
        pick('edit', 'old editor', REF - 91 * DAY),
      ],
    };
    const run = consolidate(file, NOW);
    expect(run.did).toEqual({ ...NOTHING, apps: 1, picks: 2 });
    expect(run.file.choices.map((one) => one.query)).toEqual(['notes']);
    expect(run.file.log).toEqual([
      { at: NOW, action: 'expired-apps', count: 1 },
      { at: NOW, action: 'expired-picks', count: 2 },
    ]);
  });

  it('finds nothing more to do the second time, and writes nothing at all when it is asked again within a minute', () => {
    const first = consolidate(mixed(), NOW);
    const later = consolidate(first.file, NOW + HOUR);
    expect(later.did).toEqual(NOTHING);
    expect(later.changed).toBe(true);
    expect(later.file.log).toEqual(first.file.log);
    expect(later.file.consolidatedAt).toBe(NOW + HOUR);
    const again = consolidate(later.file, NOW + HOUR + 10_000);
    expect(again.changed).toBe(false);
    expect(again.file).toBe(later.file);
  });

  it('draws its lines at 30 days for a task and at 90 for a counter, counted from the newest record, to the millisecond', () => {
    const edge: LearnedFile = {
      ...emptyLearned(),
      outcomes: [
        outcome(1),
        outcome(2, { at: REF - 30 * DAY }),
        outcome(3, { at: REF - 30 * DAY - 1 }),
      ],
      apps: [app('exactly', REF - 90 * DAY), app('over', REF - 90 * DAY - 1)],
      choices: [
        pick('exactly', 'exactly', REF - 90 * DAY),
        pick('over', 'exactly', REF - 90 * DAY - 1),
      ],
      folders: [folder(['Exactly'], REF - 90 * DAY), folder(['Over'], REF - 90 * DAY - 1)],
    };
    const run = consolidate(edge, NOW);
    expect(run.did).toEqual({ folded: 1, apps: 1, picks: 1, folders: 1, months: 0 });
    expect(run.file.outcomes.map((one) => one.id)).toEqual(['task-000001', 'task-000002']);
    expect(run.file.apps.map((one) => one.key)).toEqual(['exactly']);
    expect(run.file.choices.map((one) => one.query)).toEqual(['exactly']);
    expect(run.file.folders.map((one) => one.parts[0])).toEqual(['Exactly']);
  });

  describe('the clock of the PC does not age anything', () => {
    const recent = (): LearnedFile => ({
      ...emptyLearned(),
      outcomes: [outcome(1), outcome(2, { at: REF - 3 * DAY })],
      apps: [app('notes', REF - DAY)],
      folders: [folder(['Clients'], REF - 5 * DAY)],
    });

    it('does not age what it holds when the clock jumps years ahead, with nothing used since', () => {
      const run = consolidate(recent(), Date.UTC(2099, 0, 1));
      expect(run.did).toEqual(NOTHING);
      expect(run.file.outcomes).toHaveLength(2);
      expect(run.file.apps).toHaveLength(1);
      expect(run.file.folders).toHaveLength(1);
    });

    it('does not age anything while the clock is behind everything that was kept', () => {
      const run = consolidate(mixed(), Date.UTC(2000, 0, 1));
      expect(run.did).toEqual(NOTHING);
      expect(run.file.apps).toHaveLength(2);
      expect(run.file.folders).toHaveLength(2);
    });

    it('does not take a time that is later than tomorrow for the newest record, and keeps the record that holds it', () => {
      const file = mixed();
      file.apps = [...file.apps, app('future', NOW + 400 * DAY)];
      const run = consolidate(file, NOW);
      expect(run.did).toEqual({ folded: 1, apps: 1, picks: 2, folders: 1, months: 0 });
      expect(run.file.apps.map((one) => one.key)).toEqual(['notes', 'future']);
    });

    it('takes a time that is exactly a day later than now for the newest record, and one that is later than that for none', () => {
      const file = (last: number): LearnedFile => ({
        ...emptyLearned(),
        outcomes: [outcome(1)],
        // 89.5 days before the record of today: old only if the record that is a day ahead is the newest.
        apps: [app('ahead', last), app('older', NOW - 89.5 * DAY)],
      });
      expect(consolidate(file(NOW + DAY), NOW).did.apps).toBe(1);
      expect(consolidate(file(NOW + DAY + 1), NOW).did.apps).toBe(0);
    });

    it('takes a record of today for the newest, whatever the clock says to be later than it', () => {
      const run = consolidate(mixed(), NOW + 200 * DAY);
      expect(run.did).toEqual({ folded: 1, apps: 1, picks: 2, folders: 1, months: 0 });
    });
  });

  it('keeps the totals of the 24 calendar months that end with the month of the newest record, and says how many months went', () => {
    const file: LearnedFile = {
      ...emptyLearned(),
      outcomes: [outcome(1)],
      rollups: [rollup('2026-11'), rollup('2025-01'), rollup('2024-12'), rollup('2020-06')],
    };
    const run = consolidate(file, NOW);
    expect(run.file.rollups.map((one) => one.month)).toEqual(['2026-11', '2025-01']);
    expect(run.did).toEqual({ folded: 0, apps: 0, picks: 0, folders: 0, months: 2 });
    expect(run.file.log[0]).toEqual({ at: NOW, action: 'expired-months', count: 2 });
  });

  it('counts the 24 months from the month of the newest record, and not from the month that the clock is in', () => {
    const file: LearnedFile = {
      ...emptyLearned(),
      outcomes: [outcome(1)],
      rollups: [rollup('2026-11'), rollup('2025-01'), rollup('2024-12')],
    };
    // The clock is three months ahead and nothing was used since: nothing that was kept is older for it.
    const run = consolidate(file, Date.UTC(2027, 2, 20, 12));
    expect(run.file.rollups.map((one) => one.month)).toEqual(['2026-11', '2025-01']);
    expect(run.did.months).toBe(1);
  });

  it('counts a month as dropped when the task that was folded was older than the 24 months that are kept, and its month went at once', () => {
    const kept = Array.from({ length: TIDY.months }, (_, n) =>
      rollup(monthOf(Date.UTC(2026, 11 - n, 1))),
    );
    const file: LearnedFile = {
      ...emptyLearned(),
      outcomes: [outcome(1), outcome(2, { at: Date.UTC(2020, 0, 5) })],
      rollups: kept,
    };
    const run = consolidate(file, NOW);
    expect(run.did).toEqual({ folded: 1, apps: 0, picks: 0, folders: 0, months: 1 });
    expect(run.file.rollups).toEqual(kept);
    expect(run.file.log.map((one) => [one.action, one.count])).toEqual([
      ['folded', 1],
      ['expired-months', 1],
    ]);
  });

  it('writes the time of the tidying a minute after the last, and not before; and one that is later than the clock is written over', () => {
    const file = { ...emptyLearned(), outcomes: [outcome(1)], consolidatedAt: NOW };
    expect(consolidate(file, NOW + 59_999).changed).toBe(false);
    expect(consolidate(file, NOW + 60_000).changed).toBe(true);
    expect(consolidate(file, NOW - 59_999).changed).toBe(false);
    const ahead = consolidate({ ...file, consolidatedAt: NOW + 10 * DAY }, NOW);
    expect(ahead.changed).toBe(true);
    expect(ahead.file.consolidatedAt).toBe(NOW);
  });

  it('keeps the newest 100 lines of the log, the newest first', () => {
    const log = Array.from({ length: 100 }, (_, n) => ({
      at: NOW - (n + 2) * DAY,
      action: 'expired-apps' as const,
      count: n + 1,
    }));
    const run = consolidate({ ...mixed(), log }, NOW);
    expect(run.file.log).toHaveLength(100);
    expect(run.file.log.slice(0, 4).map((line) => line.action)).toEqual([
      'folded',
      'expired-apps',
      'expired-picks',
      'expired-folders',
    ]);
    expect(run.file.log.at(-1)).toEqual(log[95]);
  });

  it('makes no file for a document that holds nothing', () => {
    const empty = emptyLearned();
    const run = consolidate(empty, NOW);
    expect(run.changed).toBe(false);
    expect(run.file).toBe(empty);
    expect(run.did).toEqual(NOTHING);
  });

  property(
    'keeps a document that is valid and every task that was counted, and has nothing left to do the second time',
    (random: Random) => {
      const kinds = ['launch', 'mail', 'notes', 'screen', 'made-up'];
      const keys = ['notes', 'mail', 'code', 'maps', 'music', 'photos'];
      const file: LearnedFile = {
        ...emptyLearned(),
        outcomes: random.list(0, 40, (n) =>
          outcome(n, {
            at: NOW - random.int(0, 400) * DAY - random.int(0, DAY),
            result: random.pick(['succeeded', 'failed', 'cancelled'] as const),
            kinds: random
              .list(0, 3, () => random.pick(kinds))
              .filter((kind, at, all) => all.indexOf(kind) === at),
          }),
        ),
        apps: keys
          .filter(() => random.chance())
          .map((key) => app(key, NOW - random.int(0, 300) * DAY)),
        folders: ['A', 'B', 'C', 'D']
          .filter(() => random.chance())
          .map((name) => folder([name], NOW - random.int(0, 300) * DAY)),
      };
      file.choices = file.apps
        .filter(() => random.chance())
        .map((one) => pick('words', one.key, one.last - random.int(0, 100) * DAY));
      const before = outcomesViewOf(file);
      const run = consolidate(file, NOW);
      expect(LearnedFileSchema.safeParse(run.file).success).toBe(true);
      const after = outcomesViewOf(run.file);
      expect(after.total).toBe(before.total);
      expect(after.byKind).toEqual(before.byKind);
      expect(consolidate(run.file, NOW).did).toEqual(NOTHING);
      expect(run.file.apps.length).toBeLessThanOrEqual(file.apps.length);
      expect(
        run.file.choices.every((one) => run.file.apps.some((kept) => kept.key === one.key)),
      ).toBe(true);
    },
  );
});

describe('tidyDue: whether a day has passed since the last tidying', () => {
  const held: LearnedFile = { ...emptyLearned(), outcomes: [outcome(1)] };

  it('is not due for a document that holds nothing, and is due for one that holds something and was never tidied', () => {
    expect(tidyDue(emptyLearned(), NOW)).toBe(false);
    expect(tidyDue(held, NOW)).toBe(true);
  });

  it.each([
    ['a task', { outcomes: [outcome(1)] }],
    ['the totals of a month', { rollups: [rollup('2026-10')] }],
    ['an app', { apps: [app('notes', REF)] }],
    ['a pick', { choices: [pick('notes', 'notes', REF)] }],
    ['a folder', { folders: [folder(['Clients'], REF)] }],
    [
      'what the user decided',
      {
        prefs: [
          {
            kind: 'app' as const,
            subject: 'code',
            state: 'on' as const,
            app: { key: 'notes', name: 'notes', kind: 'shortcut' as const },
            at: REF,
          },
        ],
      },
    ],
    ['a line of the log', { log: [{ at: REF, action: 'folded' as const, count: 1 }] }],
  ])('holds something, and is due, when all that it holds is %s', (_what, part) => {
    expect(tidyDue({ ...emptyLearned(), ...part }, NOW)).toBe(true);
  });

  it('is due when a day has passed, and not before; and when the last tidying is later than tomorrow, which no clock that is right says', () => {
    expect(tidyDue({ ...held, consolidatedAt: NOW - DAY + 1 }, NOW)).toBe(false);
    expect(tidyDue({ ...held, consolidatedAt: NOW - DAY }, NOW)).toBe(true);
    expect(tidyDue({ ...held, consolidatedAt: NOW + DAY }, NOW)).toBe(false);
    expect(tidyDue({ ...held, consolidatedAt: NOW + DAY + 1 }, NOW)).toBe(true);
  });
});

describe('logWithout: what the log says of a part that was forgotten', () => {
  it('takes out the lines of the actions that are named and no other', () => {
    const log = [
      { at: 3, action: 'folded' as const, count: 1 },
      { at: 2, action: 'expired-apps' as const, count: 2 },
      { at: 1, action: 'expired-months' as const, count: 3 },
    ];
    expect(logWithout(log, ['folded', 'expired-months'])).toEqual([log[1]]);
    expect(logWithout(log, [])).toEqual(log);
  });
});
