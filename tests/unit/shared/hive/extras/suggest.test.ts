import { describe, expect, it } from 'vitest';
import { emptyLearned, LearnedFileSchema, LEARNED_LIMITS } from '@shared/hive/extras/learned';
import { prefsViewOf, type PrefState } from '@shared/hive/extras/prefs';
import { STAMP_MAX } from '@shared/hive/extras/stamps';
import {
  dueNow,
  noSuggestions,
  SUGGEST,
  suggestionsViewOf,
  SuggestionsSchema,
  withAnswer,
  withShown,
  type Suggestions,
} from '@shared/hive/extras/suggest';
import { noUsage, withAppOpened, withChoice, type UsageParts } from '@shared/hive/extras/usage';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 11, 20, 12, 0, 0);
const CODE = { key: 'visual studio code', name: 'Visual Studio Code', kind: 'shortcut' } as const;
const BLOCKS = { key: 'code blocks', name: 'Code Blocks', kind: 'shortcut' } as const;

/** Counters in which the words `code` were answered `times` times with Visual Studio Code: the rule of ME-07 suggests it from three. */
function answered(
  times: number,
  words = 'code',
  app: typeof CODE | typeof BLOCKS = CODE,
): UsageParts {
  let parts = noUsage();
  for (let n = 0; n < times; n += 1) {
    const opened = withAppOpened(parts, app, NOW + n);
    if (opened === null) throw new Error('not counted');
    const chosen = withChoice(opened, words, app, NOW + n);
    if (chosen === null) throw new Error('not counted');
    parts = chosen;
  }
  return parts;
}

const on = (subject: string, app: typeof CODE | typeof BLOCKS): PrefState => ({
  kind: 'app',
  subject,
  state: 'on',
  app: { key: app.key, name: app.name, kind: app.kind },
  at: NOW,
});
const off = (subject: string, app: typeof CODE | typeof BLOCKS): PrefState => ({
  ...on(subject, app),
  state: 'off',
});

const state = (changes: Partial<Suggestions> = {}): Suggestions => ({
  ...noSuggestions(),
  ...changes,
});
const due = (
  parts: UsageParts,
  prefs: readonly PrefState[] = [],
  kept: Suggestions = noSuggestions(),
  now = NOW,
) => dueNow(parts, prefs, kept, now);

describe('dueNow: whether Beekeeper may point something out now', () => {
  it('is due when the page would show an app that was noticed and not decided, and for nothing else', () => {
    expect(due(answered(3))).toBe(true);
    expect(due(noUsage())).toBe('nothing');
    // Two answers are not yet a rule.
    expect(due(answered(2))).toBe('nothing');
  });

  it('is due exactly when the page of the settings shows a preference that is suggested', () => {
    const cases: Array<[UsageParts, PrefState[]]> = [
      [answered(3), []],
      [answered(3), [on('code', CODE)]],
      [answered(3), [off('code', CODE)]],
      [answered(3), [on('code', BLOCKS)]],
      [answered(3), [off('code', BLOCKS)]],
      [answered(3, 'studio'), [on('code', CODE)]],
      [answered(1), []],
    ];
    for (const [parts, prefs] of cases) {
      const shown = prefsViewOf(parts, prefs, { browserOf: () => null, browserKnown: true });
      expect(due(parts, prefs) === true).toBe(shown.some((one) => one.state === 'suggested'));
    }
  });

  it('is not due for an app that the user kept or said no to, but is for another that is noticed for the same words', () => {
    expect(due(answered(3), [on('code', CODE)])).toBe('nothing');
    expect(due(answered(3), [off('code', CODE)])).toBe('nothing');
    const other = answered(4, 'code', BLOCKS);
    expect(due(other, [off('code', CODE)])).toBe(true);
  });

  it('never suggests a browser: only what the counters of the apps say', () => {
    let parts = noUsage();
    for (let n = 0; n < 6; n += 1) {
      const opened = withAppOpened(
        parts,
        { key: 'microsoft edge', name: 'Microsoft Edge', kind: 'shortcut' },
        NOW + n,
      );
      if (opened === null) throw new Error('not counted');
      parts = opened;
    }
    expect(due(parts)).toBe('nothing');
  });

  it('says that it is for ever once the user said not again, before it says anything else', () => {
    expect(due(answered(3), [], state({ never: true }))).toBe('never');
    expect(due(noUsage(), [], state({ never: true }))).toBe('never');
  });

  it('waits while the quiet time lasts, and is due again at the moment that it ends', () => {
    const quiet = state({ quietUntil: NOW + HOUR });
    expect(due(answered(3), [], quiet)).toBe('paused');
    expect(due(answered(3), [], quiet, NOW + HOUR - 1)).toBe('paused');
    expect(due(answered(3), [], quiet, NOW + HOUR)).toBe(true);
  });

  it('does not believe a quiet time that is farther away than the longest wait of the rules, 30 days and a day for a clock that was set back (a clock that was ahead)', () => {
    // The second "Not now" waits 30 days: a clock that was set back by an hour since then still sees them.
    expect(due(answered(3), [], state({ quietUntil: NOW + 30 * DAY + HOUR }))).toBe('paused');
    expect(due(answered(3), [], state({ quietUntil: NOW + 31 * DAY }))).toBe('paused');
    expect(due(answered(3), [], state({ quietUntil: NOW + 31 * DAY + 1 }))).toBe(true);
    expect(due(answered(3), [], state({ quietUntil: STAMP_MAX }))).toBe(true);
    expect(SUGGEST.longestQuiet).toBe(31 * DAY);
  });

  it('allows one in a day: a day after the last it is due again', () => {
    const last = NOW - DAY + 1;
    expect(due(answered(3), [], state({ shown: [last] }))).toBe('day');
    expect(due(answered(3), [], state({ shown: [NOW - DAY] }))).toBe(true);
    // An older one does not matter however many there are of them.
    expect(due(answered(3), [], state({ shown: [NOW - DAY, NOW - 2 * DAY] }))).toBe(true);
  });

  it('allows three in a week: with three in the last seven days it waits for the oldest of them to be seven days old', () => {
    const three = [NOW - DAY, NOW - 3 * DAY, NOW - 7 * DAY + 1];
    expect(due(answered(3), [], state({ shown: three }))).toBe('week');
    const oldest = [NOW - DAY, NOW - 3 * DAY, NOW - 7 * DAY];
    expect(due(answered(3), [], state({ shown: oldest }))).toBe(true);
    // Two in the week, a day apart, leave room for one more.
    expect(due(answered(3), [], state({ shown: [NOW - DAY, NOW - 3 * DAY] }))).toBe(true);
  });

  it('counts a time that is a few hours ahead (a clock that was set back) and no time that is later than tomorrow', () => {
    expect(due(answered(3), [], state({ shown: [NOW + 2 * HOUR] }))).toBe('day');
    expect(due(answered(3), [], state({ shown: [NOW + DAY] }))).toBe('day');
    expect(due(answered(3), [], state({ shown: [NOW + DAY + 1] }))).toBe(true);
    expect(due(answered(3), [], state({ shown: [STAMP_MAX, STAMP_MAX - 1, STAMP_MAX - 2] }))).toBe(
      true,
    );
  });
});

describe('withShown: what is kept of the times that it was shown', () => {
  it('puts now first and keeps the newest few, without changing what it was given', () => {
    const before = state({ shown: [NOW - DAY, NOW - 2 * DAY, NOW - 3 * DAY] });
    const copy = structuredClone(before);
    const next = withShown(before, NOW);
    expect(next.shown).toEqual([NOW, NOW - DAY, NOW - 2 * DAY]);
    expect(before).toEqual(copy);
    expect(next.shown).toHaveLength(SUGGEST.kept);
  });

  it('drops a time that is later than tomorrow, and keeps the rest of the state', () => {
    const next = withShown(
      state({ shown: [NOW + DAY + 1, NOW - DAY], nots: 2, quietUntil: NOW - HOUR }),
      NOW,
    );
    expect(next).toEqual({
      shown: [NOW, NOW - DAY],
      nots: 2,
      quietUntil: NOW - HOUR,
      never: false,
    });
  });

  it('keeps the times newest first when one of them is ahead of now', () => {
    expect(withShown(state({ shown: [NOW + HOUR] }), NOW).shown).toEqual([NOW + HOUR, NOW]);
  });

  it('keeps a time that is within the bound of a stamp, and none that is not a whole time', () => {
    expect(withShown(state(), STAMP_MAX).shown).toEqual([STAMP_MAX]);
    expect(withShown(state(), -5).shown).toEqual([0]);
  });
});

describe('withAnswer: what the three buttons come to', () => {
  it('Not now waits a week, then a month, and the third time it is for ever', () => {
    const first = withAnswer(noSuggestions(), 'later', NOW);
    expect(first).toMatchObject({ nots: 1, quietUntil: NOW + 7 * DAY, never: false });
    const second = withAnswer(first, 'later', NOW + 8 * DAY);
    expect(second).toMatchObject({ nots: 2, quietUntil: NOW + 8 * DAY + 30 * DAY, never: false });
    const third = withAnswer(second, 'later', NOW + 40 * DAY);
    expect(third).toMatchObject({ nots: 3, quietUntil: null, never: true });
  });

  it('Not again is for ever, whatever came before, and leaves no wait that would come to an end', () => {
    expect(withAnswer(noSuggestions(), 'never', NOW)).toMatchObject({ never: true });
    expect(withAnswer(state({ nots: 1, quietUntil: NOW + DAY }), 'never', NOW)).toEqual({
      shown: [],
      nots: 1,
      quietUntil: null,
      never: true,
    });
  });

  it('Look at it waits a week, and does not count as Not now', () => {
    const next = withAnswer(state({ nots: 1 }), 'accept', NOW);
    expect(next).toMatchObject({ nots: 1, quietUntil: NOW + 7 * DAY, never: false });
  });

  it('keeps what was shown, and a document that went wrong (more nots than there are) is for ever', () => {
    const kept = state({ shown: [NOW - HOUR] });
    expect(withAnswer(kept, 'later', NOW).shown).toEqual([NOW - HOUR]);
    const wrong = withAnswer(state({ nots: 3 }), 'later', NOW);
    expect(wrong).toMatchObject({ nots: 3, never: true, quietUntil: null });
    expect(SuggestionsSchema.safeParse(wrong).success).toBe(true);
  });

  it('does not change what it was given, and keeps a time within the bound of a stamp', () => {
    const before = state({ nots: 1 });
    const copy = structuredClone(before);
    withAnswer(before, 'later', NOW);
    expect(before).toEqual(copy);
    expect(withAnswer(noSuggestions(), 'accept', STAMP_MAX).quietUntil).toBe(STAMP_MAX);
    expect(withAnswer(noSuggestions(), 'later', STAMP_MAX).quietUntil).toBe(STAMP_MAX);
    expect(withAnswer(state({ nots: 1 }), 'later', STAMP_MAX).quietUntil).toBe(STAMP_MAX);
  });
});

describe('what is kept in the document', () => {
  it('is read from a document that was written before there were suggestions, as none', () => {
    const { suggestions: _dropped, ...older } = emptyLearned();
    const read = LearnedFileSchema.safeParse(older);
    expect(read.success && read.data.suggestions).toEqual(noSuggestions());
    expect(emptyLearned().suggestions).toEqual(noSuggestions());
  });

  it('is not shared: each empty document has a state of its own', () => {
    const first = emptyLearned();
    first.suggestions.shown.push(1);
    expect(emptyLearned().suggestions.shown).toEqual([]);
    const { suggestions: _dropped, ...older } = emptyLearned();
    const read = LearnedFileSchema.parse(older);
    read.suggestions.shown.push(1);
    expect(LearnedFileSchema.parse(older).suggestions.shown).toEqual([]);
  });

  it.each([
    ['more times than are kept', { shown: [1, 2, 3, 4] }],
    ['a time after the year 9999', { shown: [STAMP_MAX + 1] }],
    ['a time that is not whole', { shown: [1.5] }],
    ['a negative time', { shown: [-1] }],
    ['more nots than there are', { nots: 4 }],
    ['a negative count', { nots: -1 }],
    ['a quiet time after the year 9999', { quietUntil: STAMP_MAX + 1 }],
    ['a flag that is not a flag', { never: 'yes' }],
    ['a field that it does not name', { why: 'because' }],
  ])('is refused with %s', (_name, change) => {
    expect(SuggestionsSchema.safeParse({ ...noSuggestions(), ...change }).success).toBe(false);
    expect(
      LearnedFileSchema.safeParse({
        ...emptyLearned(),
        suggestions: { ...noSuggestions(), ...change },
      }).success,
    ).toBe(false);
  });

  it('is read with the largest values that it allows', () => {
    const largest = {
      shown: [STAMP_MAX, STAMP_MAX - 1, STAMP_MAX - 2],
      nots: 3,
      quietUntil: STAMP_MAX,
      never: true,
    };
    expect(SuggestionsSchema.safeParse(largest).success).toBe(true);
    expect(JSON.stringify(largest).length).toBeLessThan(LEARNED_LIMITS.fileBytes / 1000);
  });
});

describe('suggestionsViewOf: what the page says of it', () => {
  it.each([
    ['a time that it was shown', { shown: [NOW - DAY] }],
    ['a "Not now"', { nots: 1 }],
    ['a wait', { quietUntil: NOW - DAY }],
    ['"Not again"', { never: true }],
  ])('says that something is kept when there is %s, and nothing else', (_what, changes) => {
    expect(suggestionsViewOf(state(changes), NOW).kept).toBe(true);
  });

  it('says that nothing is kept for a state that was never used, and what is kept otherwise', () => {
    expect(suggestionsViewOf(noSuggestions(), NOW)).toEqual({
      kept: false,
      never: false,
      until: null,
    });
    expect(suggestionsViewOf(state({ shown: [NOW - DAY] }), NOW)).toEqual({
      kept: true,
      never: false,
      until: null,
    });
    expect(suggestionsViewOf(state({ nots: 1, quietUntil: NOW + DAY }), NOW)).toEqual({
      kept: true,
      never: false,
      until: NOW + DAY,
    });
    expect(suggestionsViewOf(state({ never: true, nots: 3 }), NOW)).toEqual({
      kept: true,
      never: true,
      until: null,
    });
  });

  it('says nothing of a quiet time that is over, or that is not believed', () => {
    expect(suggestionsViewOf(state({ nots: 1, quietUntil: NOW - 1 }), NOW).until).toBeNull();
    expect(
      suggestionsViewOf(state({ nots: 1, quietUntil: NOW + SUGGEST.longestQuiet + 1 }), NOW).until,
    ).toBeNull();
  });
});
