import { describe, expect, it } from 'vitest';
import { emptyLearned, LearnedFileSchema } from '@shared/hive/extras/learned';
import {
  appSuggestions,
  browserSuggestion,
  candidatesFor,
  keptAppFor,
  PrefStateSchema,
  PREF_LIMITS,
  prefIdOf,
  prefsViewOf,
  withAppDecision,
  withBrowserDeclined,
  withoutPref,
  type AppPrefView,
  type BrowserPrefView,
  type Deriving,
  type PrefState,
} from '@shared/hive/extras/prefs';
import { noUsage, withAppOpened, withChoice, type UsageParts } from '@shared/hive/extras/usage';

const NOW = 1_800_000_000_000;
const CODE = { key: 'visual studio code', name: 'Visual Studio Code', kind: 'shortcut' } as const;
const BLOCKS = { key: 'code blocks', name: 'Code Blocks', kind: 'shortcut' } as const;
const EDGE = { key: 'microsoft edge', name: 'Microsoft Edge', kind: 'shortcut' } as const;
const CHROME = { key: 'google chrome', name: 'Google Chrome', kind: 'shortcut' } as const;
const NOTES = { key: 'notes', name: 'Notes', kind: 'shortcut' } as const;

/** The browsers as the memory names them: the kept name of what an app is called, or null. */
const browserOf = (name: string): string | null => {
  const plain = name.toLowerCase();
  if (plain.includes('edge')) return 'Edge';
  if (plain.includes('chrome')) return 'Chrome';
  return null;
};
const DERIVING: Deriving = { browserOf, browserKnown: false };

function opened(
  parts: UsageParts,
  app: { key: string; name: string; kind: string },
  times = 1,
): UsageParts {
  let next = parts;
  for (let n = 0; n < times; n += 1) {
    const counted = withAppOpened(next, app, NOW + n);
    if (counted === null) throw new Error('not counted');
    next = counted;
  }
  return next;
}

/** The apps are opened and the words are answered: `picks` is how many times each app was picked for the words. */
function answered(
  words: string,
  picks: ReadonlyArray<readonly [{ key: string; name: string; kind: string }, number]>,
  from: UsageParts = noUsage(),
): UsageParts {
  let parts = from;
  for (const [app, times] of picks) {
    parts = opened(parts, app, times);
    for (let n = 0; n < times; n += 1) {
      const counted = withChoice(parts, words, app, NOW + n);
      if (counted === null) throw new Error('not counted');
      parts = counted;
    }
  }
  return parts;
}

interface AppLike {
  key: string;
  name: string;
  kind: 'shortcut' | 'uwp' | 'builtin';
}

const decision = (
  state: 'on' | 'off',
  subject = 'code',
  app: AppLike = CODE,
  at = NOW,
): PrefState => ({
  kind: 'app',
  subject,
  state,
  app: { key: app.key, name: app.name, kind: app.kind },
  at,
});

describe('appSuggestions: when you say these words you pick this app', () => {
  it.each([
    ['asked three times and always the same app', [[CODE, 3]], true],
    [
      'four of five picks',
      [
        [CODE, 4],
        [BLOCKS, 1],
      ],
      true,
    ],
    [
      'three of five picks is not enough of them',
      [
        [CODE, 3],
        [BLOCKS, 2],
      ],
      false,
    ],
    [
      'three of four picks is not enough of them',
      [
        [CODE, 3],
        [BLOCKS, 1],
      ],
      false,
    ],
    ['asked only twice', [[CODE, 2]], false],
    [
      'two apps that were picked as often as each other',
      [
        [CODE, 3],
        [BLOCKS, 3],
      ],
      false,
    ],
    [
      'nine of eleven picks',
      [
        [CODE, 9],
        [BLOCKS, 2],
      ],
      true,
    ],
    [
      'eight of eleven picks',
      [
        [CODE, 8],
        [BLOCKS, 3],
      ],
      false,
    ],
  ] as const)('%s', (_why, picks, suggested) => {
    const found = appSuggestions(answered('code', picks));
    expect(found.length).toBe(suggested ? 1 : 0);
    if (suggested) expect(found[0]).toMatchObject({ subject: 'code', app: { key: CODE.key } });
  });

  it('says how often the app was picked, and how often the words were answered, with the name that is shown', () => {
    const found = appSuggestions(
      answered('code', [
        [CODE, 4],
        [BLOCKS, 1],
      ]),
    );
    expect(found).toEqual([
      {
        subject: 'code',
        app: { key: 'visual studio code', name: 'Visual Studio Code', kind: 'shortcut' },
        picked: 4,
        of: 5,
      },
    ]);
  });

  it('is made for each words apart, the most picked first and then by the words', () => {
    let parts = answered('code', [[CODE, 4]]);
    parts = answered('out', [[{ key: 'outlook', name: 'Outlook', kind: 'shortcut' }, 5]], parts);
    parts = answered('note', [[NOTES, 3]], parts);
    expect(appSuggestions(parts).map((one) => [one.subject, one.picked])).toEqual([
      ['out', 5],
      ['code', 4],
      ['note', 3],
    ]);
  });

  it('is not made for an app that is not counted any more', () => {
    const parts = answered('code', [[CODE, 4]]);
    expect(appSuggestions({ ...parts, apps: [] })).toEqual([]);
  });
});

describe('browserSuggestion: the browser that is opened most', () => {
  it.each([
    ['five opens of one browser', [[EDGE, 5]], 'Edge', true],
    [
      'four of five opens',
      [
        [EDGE, 4],
        [CHROME, 1],
      ],
      'Edge',
      true,
    ],
    [
      'three of five opens',
      [
        [EDGE, 3],
        [CHROME, 2],
      ],
      '',
      false,
    ],
    ['four opens are too few', [[EDGE, 4]], '', false],
    [
      'opens that were as many as each other',
      [
        [EDGE, 5],
        [CHROME, 5],
      ],
      '',
      false,
    ],
  ] as const)('%s', (_why, opens, value, suggested) => {
    let parts = noUsage();
    for (const [app, times] of opens) parts = opened(parts, app, times);
    const found = browserSuggestion(parts.apps, browserOf);
    if (suggested) expect(found).toMatchObject({ value });
    else expect(found).toBeNull();
  });

  it('counts only the apps that are browsers', () => {
    let parts = opened(noUsage(), NOTES, 40);
    parts = opened(parts, EDGE, 5);
    expect(browserSuggestion(parts.apps, browserOf)).toEqual({ value: 'Edge', opened: 5, of: 5 });
  });

  it('counts two apps that are one browser as that browser', () => {
    let parts = opened(noUsage(), EDGE, 3);
    parts = opened(parts, { key: 'edge', name: 'Edge', kind: 'uwp' }, 2);
    expect(browserSuggestion(parts.apps, browserOf)).toEqual({ value: 'Edge', opened: 5, of: 5 });
  });
});

describe('prefsViewOf: what the page is shown', () => {
  const asked = answered('code', [
    [CODE, 4],
    [BLOCKS, 1],
  ]);

  it('suggests, with the evidence, and offers the apps that were picked for the words', () => {
    const [one, ...rest] = prefsViewOf(asked, [], DERIVING);
    expect(rest).toEqual([]);
    expect(one).toMatchObject({
      id: 'app:code',
      kind: 'app',
      subject: 'code',
      state: 'suggested',
      app: { key: 'visual studio code', name: 'Visual Studio Code' },
      evidence: { picked: 4, of: 5 },
    });
    expect((one as AppPrefView).candidates.map((c) => [c.key, c.picked])).toEqual([
      ['visual studio code', 4],
      ['code blocks', 1],
    ]);
  });

  it('shows a kept preference as on, and suggests nothing else for the same words', () => {
    const view = prefsViewOf(asked, [decision('on', 'code', BLOCKS)], DERIVING);
    expect(view.map((one) => [one.id, one.state])).toEqual([['app:code', 'on']]);
    expect(view[0]).toMatchObject({ app: { key: 'code blocks' }, evidence: { picked: 1, of: 5 } });
  });

  it('shows a kept preference whose evidence is gone, with no evidence, and still offers the app', () => {
    const view = prefsViewOf(noUsage(), [decision('on')], DERIVING);
    expect(view).toHaveLength(1);
    expect(view[0]).toMatchObject({
      state: 'on',
      app: { key: 'visual studio code' },
      evidence: null,
    });
    expect((view[0] as AppPrefView).candidates.map((c) => c.key)).toEqual(['visual studio code']);
  });

  it('does not suggest again the app that the user said no to, and suggests another that is picked now', () => {
    const declined = prefsViewOf(asked, [decision('off')], DERIVING);
    expect(declined.map((one) => [one.id, one.state])).toEqual([['app:code', 'off']]);

    const later = answered('code', [[BLOCKS, 20]], asked);
    const view = prefsViewOf(later, [decision('off')], DERIVING);
    expect(view.map((one) => [one.id, one.state, (one as AppPrefView).app.key])).toEqual([
      ['app:code', 'suggested', 'code blocks'],
      ['app:code', 'off', 'visual studio code'],
    ]);
  });

  it('suggests the browser only when none is remembered, and not the one that the user said no to', () => {
    const parts = opened(noUsage(), EDGE, 9);
    const suggested = prefsViewOf(parts, [], DERIVING);
    expect(suggested).toEqual([
      {
        id: 'browser',
        kind: 'browser',
        state: 'suggested',
        browser: 'Edge',
        evidence: { opened: 9, of: 9 },
      },
    ]);
    expect(prefsViewOf(parts, [], { ...DERIVING, browserKnown: true })).toEqual([]);
    const declined = prefsViewOf(
      parts,
      [{ kind: 'browser', state: 'off', value: 'Edge', at: NOW }],
      DERIVING,
    );
    expect(declined.map((one) => [one.id, one.state])).toEqual([['browser', 'off']]);
    expect((declined[0] as BrowserPrefView).browser).toBe('Edge');
  });

  it('puts what is suggested first, then what is on, then what is off, and leaves out no decision of the user', () => {
    let parts = noUsage();
    const prefs: PrefState[] = [];
    for (let n = 0; n < 40; n += 1) {
      const app = { key: `app ${n}`, name: `App ${n}`, kind: 'shortcut' };
      parts = opened(parts, app);
      prefs.push(decision(n % 2 === 0 ? 'on' : 'off', `words ${n}`, app as typeof CODE));
    }
    parts = answered('code', [[CODE, 4]], parts);
    const view = prefsViewOf(parts, prefs.slice(0, PREF_LIMITS.decisions), DERIVING);
    expect(view).toHaveLength(41);
    expect(view[0]).toMatchObject({ id: 'app:code', state: 'suggested' });
    expect(
      view
        .filter((one) => one.state !== 'suggested')
        .map((one) => one.id)
        .sort(),
    ).toEqual(prefs.map((one) => prefIdOf(one)).sort());
    const states = view.map((one) => one.state);
    expect(states.indexOf('off')).toBeGreaterThan(states.lastIndexOf('on'));
  });

  it('cuts only what is suggested to a window, so that a kept preference or a no is never put out of sight by suggestions (c-cor F1, c-wire F1)', () => {
    let parts = noUsage();
    const prefs: PrefState[] = [];
    for (let n = 0; n < PREF_LIMITS.shown + 5; n += 1) {
      const app = { key: `tool ${n}`, name: `Tool ${n}`, kind: 'shortcut' };
      parts = answered(`tool ${n}`, [[app, 3]], parts);
    }
    for (let n = 0; n < PREF_LIMITS.decisions; n += 1) {
      prefs.push(decision(n % 3 === 0 ? 'off' : 'on', `kept ${n}`, CODE));
    }
    const view = prefsViewOf(parts, prefs, DERIVING);
    expect(view.filter((one) => one.state === 'suggested')).toHaveLength(PREF_LIMITS.shown);
    expect(view.filter((one) => one.state !== 'suggested')).toHaveLength(PREF_LIMITS.decisions);
    // Every one of them can be told apart and acted on by its id.
    expect(new Set(view.map((one) => one.id)).size).toBe(view.length);
    for (const one of prefs) {
      expect(view.find((shown) => shown.id === prefIdOf(one))?.state).toBe(one.state);
    }
    expect(view.slice(0, PREF_LIMITS.shown).every((one) => one.state === 'suggested')).toBe(true);
  });

  it('is the same whatever the order of what was counted is', () => {
    const a = prefsViewOf(
      asked,
      [decision('on', 'mail', NOTES), decision('off', 'edit', BLOCKS)],
      DERIVING,
    );
    const b = prefsViewOf(
      asked,
      [decision('off', 'edit', BLOCKS), decision('on', 'mail', NOTES)],
      DERIVING,
    );
    expect(a).toEqual(b);
  });
});

describe('the decisions that are kept', () => {
  it('keeps one decision for each words and replaces it when the user changes their mind', () => {
    let prefs = withAppDecision([], 'code', CODE, 'on', NOW) as PrefState[];
    prefs = withAppDecision(prefs, 'code', BLOCKS, 'on', NOW + 1) as PrefState[];
    expect(prefs).toEqual([decision('on', 'code', BLOCKS, NOW + 1)]);
    prefs = withAppDecision(prefs, 'code', BLOCKS, 'off', NOW + 2) as PrefState[];
    expect(prefs.map((one) => (one.kind === 'app' ? one.state : ''))).toEqual(['off']);
  });

  it('does not keep words that are not words that may be kept, or an app that may not be', () => {
    expect(withAppDecision([], 'My Secret Project', CODE, 'on', NOW)).toBeNull();
    expect(withAppDecision([], 'x'.repeat(31), CODE, 'on', NOW)).toBeNull();
    expect(
      withAppDecision([], 'code', { ...CODE, name: 'password=hunter2' }, 'on', NOW),
    ).toBeNull();
    expect(withAppDecision([], 'code', { ...CODE, kind: 'nothing' }, 'on', NOW)).toBeNull();
    expect(withAppDecision([], 'code', CODE, 'on', Number.NaN)).toBeNull();
  });

  it('keeps only so many, and says that it is full for a new one but still replaces one that is there', () => {
    let prefs: PrefState[] = [];
    for (let n = 0; n < PREF_LIMITS.decisions; n += 1) {
      prefs = withAppDecision(
        prefs,
        `words ${n}`.replace(/\d/g, (digit) => 'abcdefghij'[Number(digit)] ?? 'a'),
        CODE,
        'on',
        NOW,
      ) as PrefState[];
    }
    expect(prefs).toHaveLength(PREF_LIMITS.decisions);
    expect(withAppDecision(prefs, 'one more', CODE, 'on', NOW)).toBe('full');
    const again = withAppDecision(prefs, 'words a', BLOCKS, 'off', NOW + 1);
    expect(Array.isArray(again) && again.length).toBe(PREF_LIMITS.decisions);
  });

  it('keeps that the user said no to a browser, once', () => {
    let prefs = withBrowserDeclined([], 'Edge', NOW) as PrefState[];
    prefs = withBrowserDeclined(prefs, 'Chrome', NOW + 1) as PrefState[];
    expect(prefs).toEqual([{ kind: 'browser', state: 'off', value: 'Chrome', at: NOW + 1 }]);
    expect(withBrowserDeclined([], 'edge; drop table', NOW)).toBeNull();
    expect(withBrowserDeclined([], '', NOW)).toBeNull();
  });

  it('takes a decision away by its id, and says null when there is none', () => {
    const prefs = [
      decision('on'),
      { kind: 'browser', state: 'off', value: 'Edge', at: NOW } as PrefState,
    ];
    expect(withoutPref(prefs, 'app:code')?.map(prefIdOf)).toEqual(['browser']);
    expect(withoutPref(prefs, 'browser')?.map(prefIdOf)).toEqual(['app:code']);
    expect(withoutPref(prefs, 'app:mail')).toBeNull();
    expect(withoutPref(prefs, 'constructor')).toBeNull();
  });

  it('says which app is kept for the words that are asked, as they are cleaned, and only when it is on', () => {
    const prefs = [decision('on'), decision('off', 'mail', NOTES)];
    expect(keptAppFor(prefs, 'code')).toEqual({ key: CODE.key, name: CODE.name, kind: CODE.kind });
    expect(keptAppFor(prefs, 'Code')).toEqual({ key: CODE.key, name: CODE.name, kind: CODE.kind });
    expect(keptAppFor(prefs, 'mail')).toBeNull();
    expect(keptAppFor(prefs, 'notes')).toBeNull();
    expect(keptAppFor(prefs, 'my secret, please')).toBeNull();
    expect(keptAppFor([], 'code')).toBeNull();
  });

  it('offers no more than a few apps to change to, the most picked first', () => {
    const many = Array.from({ length: 9 }, (_, n) => ({
      key: `code app ${n}`,
      name: `Code app ${n}`,
      kind: 'shortcut' as const,
    }));
    const parts = answered(
      'code',
      many.map((app, n) => [app, n + 1] as const),
    );
    const found = candidatesFor(parts, 'code');
    expect(found).toHaveLength(PREF_LIMITS.candidates);
    expect(found.map((one) => one.picked)).toEqual([9, 8, 7, 6, 5, 4]);
  });

  it('says which apps the words were picked for, which are the only ones that a decision may name besides the one that is kept', () => {
    const parts = answered('code', [
      [CODE, 4],
      [BLOCKS, 1],
    ]);
    expect(candidatesFor(parts, 'code').map((one) => [one.key, one.picked])).toEqual([
      ['visual studio code', 4],
      ['code blocks', 1],
    ]);
    expect(candidatesFor(parts, 'mail')).toEqual([]);
    expect(candidatesFor(parts, 'My Secret')).toEqual([]);
  });
});

describe('the schema of a decision', () => {
  it('reads a decision of an app and of a browser, and nothing that has a field that it does not name', () => {
    expect(PrefStateSchema.safeParse(decision('on')).success).toBe(true);
    expect(
      PrefStateSchema.safeParse({ kind: 'browser', state: 'off', value: 'Edge', at: NOW }).success,
    ).toBe(true);
    expect(
      PrefStateSchema.safeParse({ ...decision('on'), path: 'C:\\Users\\Me\\code.lnk' }).success,
    ).toBe(false);
    expect(
      PrefStateSchema.safeParse({ kind: 'browser', state: 'on', value: 'Edge', at: NOW }).success,
    ).toBe(false);
    expect(PrefStateSchema.safeParse({ ...decision('on'), subject: 'Code' }).success).toBe(false);
    expect(
      PrefStateSchema.safeParse({ ...decision('on'), subject: 'my taxes, please' }).success,
    ).toBe(false);
    expect(
      PrefStateSchema.safeParse({
        ...decision('on'),
        app: { ...CODE, name: 'api_key: abcdefghijklmnop' },
      }).success,
    ).toBe(false);
  });

  it('is part of the document, which was written before it was as one with no decisions, and refuses two decisions for the same words', () => {
    expect(LearnedFileSchema.parse({ version: 1, outcomes: [] }).prefs).toEqual([]);
    expect(emptyLearned().prefs).toEqual([]);
    const parse = (prefs: unknown) =>
      LearnedFileSchema.safeParse({ ...emptyLearned(), prefs }).success;
    expect(parse([decision('on'), decision('off', 'mail', NOTES)])).toBe(true);
    expect(parse([decision('on'), decision('off')])).toBe(false);
    expect(
      parse(
        Array.from({ length: PREF_LIMITS.decisions + 1 }, (_, n) =>
          decision('on', `w${'abcdefghij'[n % 10]}${'abcdefghij'[Math.floor(n / 10)]}`),
        ),
      ),
    ).toBe(false);
  });
});
