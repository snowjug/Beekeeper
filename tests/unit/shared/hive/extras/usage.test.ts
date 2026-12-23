import { describe, expect, it } from 'vitest';
import { emptyLearned, LearnedFileSchema } from '@shared/hive/extras/learned';
import { STAMP_MAX } from '@shared/hive/extras/stamps';
import {
  appIdOf,
  cleanName,
  cleanQuery,
  folderIdOf,
  hasUsage,
  noUsage,
  USAGE_LIMITS,
  usageViewOf,
  usesOf,
  withAppOpened,
  withChoice,
  withFolderUsed,
  withoutApp,
  withoutFolder,
  wordsOfName,
  type UsageParts,
} from '@shared/hive/extras/usage';
import { property, type Random } from '../../../support/property';

const NOW = 1_800_000_000_000;
const CODE = { key: 'visual studio code', name: 'Visual Studio Code', kind: 'shortcut' };

function opened(parts: UsageParts, app = CODE, at = NOW): UsageParts {
  const next = withAppOpened(parts, app, at);
  if (next === null) throw new Error('not counted');
  return next;
}

describe('cleanName: a name that a program, a shortcut or a folder chose', () => {
  it.each([
    ['Visual Studio Code', 'Visual Studio Code'],
    ['  Visual   Studio\tCode  ', 'Visual Studio Code'],
    ['\uFF36isual Studio', 'Visual Studio'],
    ['Edge\u200B', 'Edge'],
    ['Notepad++', 'Notepad++'],
    [
      '\u0915\u0949\u0932\u0915\u0941\u0932\u0947\u091F\u0930',
      '\u0915\u0949\u0932\u0915\u0941\u0932\u0947\u091F\u0930',
    ],
  ])('keeps %j as it is shown: %j', (raw, shown) => {
    expect(cleanName(raw, 80)).toBe(shown);
  });

  it('writes a separator of lines as a blank, and takes a control character that is not seen out, as a person reads the name', () => {
    expect(cleanName('a\u2028b', 80)).toBe('a b');
    expect(cleanName('a\u0001b', 80)).toBe('ab');
  });

  it.each([
    ['nothing', ''],
    ['only blanks', '   \t '],
    ['a name that is too long, which is not cut', 'x'.repeat(81)],
    ['a password with its value', 'password=hunter2'],
    ['the shape of a token', 'sk-' + 'abcdefghijklmnopqrstuvwxyz' + '0123'],
  ])('refuses %s', (_why, raw) => {
    expect(cleanName(raw, 80)).toBeNull();
  });

  it('counts a character outside the first plane as one, as a person does', () => {
    expect(cleanName('\u{1F41D}'.repeat(80), 80)).not.toBeNull();
    expect(cleanName('\u{1F41D}'.repeat(81), 80)).toBeNull();
  });

  property('is its own fixed point: what it gives is what it gives again', (random: Random) => {
    const text = random.text(0, 100);
    const once = cleanName(text, 80);
    if (once !== null) expect(cleanName(once, 80)).toBe(once);
  });
});

describe('cleanQuery: the words that the user said when they chose an app', () => {
  it.each([
    ['code', 'code'],
    ['VS Code', 'vs code'],
    ['c++', 'c++'],
    ['visual studio', 'visual studio'],
  ])('keeps %j as %j', (raw, kept) => {
    expect(cleanQuery(raw)).toBe(kept);
  });

  it.each([
    ['a sentence with punctuation', 'open my secret project, please!'],
    ['a path', 'C:\\Users\\me\\x'],
    ['more than thirty characters', 'a'.repeat(31)],
    ['a link', 'http://example.com'],
    ['a password', 'password hunter2'],
    ['nothing', ''],
  ])('refuses %s', (_why, raw) => {
    expect(cleanQuery(raw)).toBeNull();
  });
});

describe('a clock that is wrong does not make what was used older (ME-13)', () => {
  const BEFORE = NOW - 400 * 86_400_000;

  it('keeps the time of the last use of an app, a pick and a folder when the clock went back, and counts the use all the same', () => {
    const app = opened(opened(noUsage()), CODE, BEFORE);
    expect(app.apps[0]).toMatchObject({ count: 2, first: NOW, last: NOW });
    const said = withChoice(
      withChoice(noUsage(), 'code', CODE, NOW) as UsageParts,
      'code',
      CODE,
      BEFORE,
    );
    expect(said?.choices[0]).toMatchObject({ count: 2, last: NOW });
    const place = { root: 'documents', parts: ['Clients'] };
    const folder = withFolderUsed(
      withFolderUsed(noUsage(), place, NOW) as UsageParts,
      place,
      BEFORE,
    );
    expect(folder?.folders[0]).toMatchObject({ count: 2, last: NOW });
  });

  it('holds a time that is later than the year 9999 to the last moment of it, so that what is kept is what the file can be read with', () => {
    const late = NOW * 1_000_000;
    const parts = withFolderUsed(
      withChoice(
        withAppOpened(noUsage(), CODE, late) as UsageParts,
        'code',
        CODE,
        late,
      ) as UsageParts,
      { root: 'documents', parts: ['Clients'] },
      late,
    ) as UsageParts;
    expect(parts.apps[0]?.last).toBe(STAMP_MAX);
    expect(parts.choices[0]?.last).toBe(STAMP_MAX);
    expect(parts.folders[0]?.last).toBe(STAMP_MAX);
    expect(LearnedFileSchema.safeParse({ ...emptyLearned(), ...parts }).success).toBe(true);
  });
});

describe('withAppOpened: an app that was opened', () => {
  it('counts it once, and again, with the first time kept and the last time moved', () => {
    const once = opened(noUsage());
    const twice = opened(once, CODE, NOW + 5_000);
    expect(twice.apps).toEqual([
      {
        key: 'visual studio code',
        name: 'Visual Studio Code',
        kind: 'shortcut',
        count: 2,
        first: NOW,
        last: NOW + 5_000,
      },
    ]);
  });

  it('puts the app that was used last first, and counts a shortcut and a packaged app of one name as two apps', () => {
    let parts = opened(noUsage(), { key: 'notes', name: 'Notes', kind: 'shortcut' }, NOW);
    parts = opened(parts, { key: 'notes', name: 'Notes', kind: 'uwp' }, NOW + 1);
    parts = opened(parts, { key: 'notes', name: 'Notes', kind: 'shortcut' }, NOW + 2);
    expect(parts.apps.map((app) => [app.kind, app.count])).toEqual([
      ['shortcut', 2],
      ['uwp', 1],
    ]);
  });

  it('does not count a name that may not be kept, a kind that is none, or a moment that is none, and leaves the counters as they were', () => {
    const parts = opened(noUsage());
    const before = JSON.stringify(parts);
    expect(withAppOpened(parts, { ...CODE, name: 'x'.repeat(200) }, NOW)).toBeNull();
    expect(withAppOpened(parts, { ...CODE, key: '' }, NOW)).toBeNull();
    expect(withAppOpened(parts, { ...CODE, name: 'api_key: abcdefghijklmnop' }, NOW)).toBeNull();
    expect(withAppOpened(parts, { ...CODE, kind: 'constructor' }, NOW)).toBeNull();
    expect(withAppOpened(parts, CODE, Number.NaN)).toBeNull();
    expect(JSON.stringify(parts)).toBe(before);
  });

  it('stores the name as it is shown: what is hidden is gone', () => {
    const parts = opened(noUsage(), { key: 'edge', name: 'Edge\u202E', kind: 'shortcut' });
    expect(parts.apps[0]?.name).toBe('Edge');
  });

  it('saturates the counter, and never goes past it', () => {
    let parts = opened(noUsage());
    parts = { ...parts, apps: parts.apps.map((app) => ({ ...app, count: USAGE_LIMITS.count })) };
    expect(opened(parts).apps[0]?.count).toBe(USAGE_LIMITS.count);
  });

  it('keeps only so many apps, and drops the one that was used least (and of those, the one that was used longest ago), never the one that was just used', () => {
    // App 0 is used twice, and longer ago than all of the others: it is not the one that goes, for it is not the one that was used least.
    let parts = opened(noUsage(), { key: 'app 0', name: 'App 0', kind: 'shortcut' }, NOW - 1);
    for (let n = 0; n < USAGE_LIMITS.apps; n += 1) {
      parts = opened(parts, { key: `app ${n}`, name: `App ${n}`, kind: 'shortcut' }, NOW + n);
    }
    parts = opened(parts, { key: 'new app', name: 'New app', kind: 'shortcut' }, NOW + 2_000);
    expect(parts.apps).toHaveLength(USAGE_LIMITS.apps);
    expect(parts.apps[0]?.key).toBe('new app');
    expect(parts.apps.some((app) => app.key === 'app 0')).toBe(true);
    // Of those that were used once, the one that was used longest ago is gone: App 1.
    expect(parts.apps.some((app) => app.key === 'app 1')).toBe(false);
    expect(parts.apps.some((app) => app.key === 'app 2')).toBe(true);
  });
});

describe('the words that an app was picked for go with the app', () => {
  it('are dropped when the app that they name is no longer counted, and only then', () => {
    let parts = noUsage();
    for (let n = 0; n < USAGE_LIMITS.apps; n += 1) {
      parts = opened(parts, { key: `app ${n}`, name: `App ${n}`, kind: 'shortcut' }, NOW + n);
      parts = opened(parts, { key: `app ${n}`, name: `App ${n}`, kind: 'shortcut' }, NOW + n);
    }
    parts = withChoice(parts, 'app', { key: 'app 0', kind: 'shortcut' }, NOW) as UsageParts;
    parts = withChoice(parts, 'app', { key: 'app 5', kind: 'shortcut' }, NOW) as UsageParts;
    // A new app takes the place of the one that was used least and longest ago: app 0.
    parts = opened(parts, { key: 'new app', name: 'New app', kind: 'shortcut' }, NOW + 10_000);
    expect(parts.apps.some((app) => app.key === 'app 0')).toBe(false);
    expect(parts.choices.map((choice) => choice.key)).toEqual(['app 5']);
  });

  it('are shown with the apps that are shown, the most often picked first', () => {
    let parts = opened(noUsage());
    parts = withChoice(parts, 'vis', CODE, NOW) as UsageParts;
    parts = withChoice(parts, 'code', CODE, NOW + 1) as UsageParts;
    parts = withChoice(parts, 'code', CODE, NOW + 2) as UsageParts;
    parts = withChoice(parts, 'not', { key: 'not counted', kind: 'shortcut' }, NOW) as UsageParts;
    expect(usageViewOf(parts).choices.map((choice) => [choice.query, choice.count])).toEqual([
      ['code', 2],
      ['vis', 1],
    ]);
  });
});

describe('withChoice: only words that the name of the app has are kept (R3)', () => {
  it.each([
    ['a word of the name', 'code'],
    ['all the words of the name', 'visual studio code'],
    ['the beginnings of words of the name', 'vis stu'],
    ['some words of the name, not in its order', 'studio visual'],
    ['one letter that a word of the name begins with', 'c'],
  ])('keeps %s', (_why, said) => {
    expect(withChoice(noUsage(), said, CODE, NOW)?.choices).toHaveLength(1);
  });

  it.each([
    ['a word that the name has not', 'visual studio code therapy'],
    ['only such a word', 'payroll'],
    ['an abbreviation of the name', 'vs code'],
    ['the middle of a word of the name', 'tudio'],
    ['the name of another app', 'notepad'],
    ['a word of the name and one that it has not', 'code payroll'],
  ])('does not keep %s', (_why, said) => {
    expect(withChoice(noUsage(), said, CODE, NOW)).toBeNull();
  });

  it.each([
    ['notepad++', 'notepad plus plus', 'notepad++'],
    ['notepad ++', 'notepad plus plus', 'notepad ++'],
    ['c#', 'c sharp', 'c#'],
    ['c# editor', 'c sharp editor', 'c# editor'],
    ['node.js', 'node js', 'node.js'],
    ['vs-code', 'vs code', 'vs-code'],
    ['notepad', 'notepad plus plus', 'notepad'],
    ['notepad+', 'notepad plus plus', 'notepad+'],
    ['plus', 'notepad plus plus', 'plus'],
  ])(
    'keeps %s for an app whose key is %s, as the key was made of the name that the signs were said in (c-win F3)',
    (said, key, words) => {
      const kept = withChoice(noUsage(), said, { key, kind: 'shortcut' }, NOW);
      expect(kept?.choices).toMatchObject([{ query: words, key }]);
    },
  );

  it.each([
    ['notepad++ pro', 'notepad plus plus'],
    ['c#sharp++', 'c sharp'],
    ['payroll++', 'notepad plus plus'],
    // The signs are words of the name that the key was made of: "notepad++" is not "notepad", nor "c#" the first word of "code".
    ['notepad++', 'notepad'],
    ['c#', 'code'],
    ['+', 'notepad plus plus'],
    ['-', 'notepad'],
  ])(
    'does not keep %s for an app whose key is %s: the signs are no words, and a word that the key has not is still none',
    (said, key) => {
      expect(withChoice(noUsage(), said, { key, kind: 'shortcut' }, NOW)).toBeNull();
    },
  );

  it('compares the words with the words of the name as the name is written: in any case, and apart by any blank', () => {
    expect(wordsOfName('code', 'Visual Studio Code')).toBe(true);
    expect(wordsOfName('Studio CODE', 'visual studio code')).toBe(true);
    expect(wordsOfName('studio code', 'visual  studio\tcode')).toBe(true);
    expect(wordsOfName('', 'visual studio code')).toBe(false);
    expect(wordsOfName('code', '')).toBe(false);
  });

  property(
    'keeps words only when each of them begins a word of the key, whatever was said',
    (random: Random) => {
      const names = ['visual studio code', 'microsoft edge', 'notes', 'code blocks'];
      const key = random.pick(names);
      const words = [
        'visual',
        'code',
        'edge',
        'micro',
        'notes',
        'therapy',
        'payroll',
        'vs',
        'c',
        'blocks',
      ];
      const said = random.list(1, 3, () => random.pick(words)).join(' ');
      const kept = withChoice(noUsage(), said, { key, kind: 'shortcut' }, NOW);
      const named = key.split(' ');
      const fragment = said.split(' ').every((word) => named.some((part) => part.startsWith(word)));
      expect(kept !== null).toBe(fragment);
      if (kept !== null) expect(kept.choices[0]?.query).toBe(said);
    },
  );
});

describe('withChoice: an app that was chosen when Beekeeper asked which one was meant', () => {
  it('counts the words and the app together, and the same pair again', () => {
    let parts = withChoice(noUsage(), 'Code', CODE, NOW) as UsageParts;
    parts = withChoice(parts, 'code', CODE, NOW + 1) as UsageParts;
    parts = withChoice(
      parts,
      'code',
      { key: 'code blocks', kind: 'shortcut' },
      NOW + 2,
    ) as UsageParts;
    expect(parts.choices.map((choice) => [choice.query, choice.key, choice.count])).toEqual([
      ['code', 'code blocks', 1],
      ['code', 'visual studio code', 2],
    ]);
  });

  it('does not count words that are no words of an app, or an app that may not be kept', () => {
    expect(withChoice(noUsage(), 'open my secret project, please', CODE, NOW)).toBeNull();
    expect(
      withChoice(noUsage(), 'code', { key: 'x'.repeat(200), kind: 'shortcut' }, NOW),
    ).toBeNull();
    expect(withChoice(noUsage(), 'code', { key: 'a', kind: 'nothing' }, NOW)).toBeNull();
  });

  it('keeps only so many pairs', () => {
    let parts = noUsage();
    for (let n = 0; n < USAGE_LIMITS.choices + 10; n += 1) {
      parts = withChoice(
        parts,
        'word',
        { key: `word ${n}`, kind: 'shortcut' },
        NOW + n,
      ) as UsageParts;
    }
    expect(parts.choices).toHaveLength(USAGE_LIMITS.choices);
    expect(parts.choices[0]?.key).toBe(`word ${USAGE_LIMITS.choices + 9}`);
  });
});

describe('withChoice: the words are the words of an app that the question offered (c-cor 232417 F1)', () => {
  const VS = { key: 'visual studio', kind: 'shortcut' };
  const OFFERED = ['visual studio', 'visual studio code'];

  it('keeps the pick whose name has not the words, when another app that was offered has them, so that the apps that were not picked do not win by being the only ones kept', () => {
    // "code" are words of Visual Studio Code, the other app of the question: the user who said them chose Visual Studio.
    expect(withChoice(noUsage(), 'code', VS, NOW)).toBeNull();
    const kept = withChoice(noUsage(), 'code', VS, NOW, OFFERED);
    expect(kept?.choices).toMatchObject([{ query: 'code', key: 'visual studio', count: 1 }]);
    const again = withChoice(kept as UsageParts, 'code', VS, NOW + 1, OFFERED);
    expect(again?.choices).toMatchObject([{ key: 'visual studio', count: 2 }]);
  });

  it.each([
    ['words that no app of the question has', 'payroll'],
    ['a word of an app and one that no app has', 'code payroll'],
    ['the middle of a word of an app', 'tudio'],
    ['an abbreviation of the name of an app', 'vs code'],
  ])('does not keep %s, whatever was offered', (_why, said) => {
    expect(withChoice(noUsage(), said, VS, NOW, OFFERED)).toBeNull();
  });

  it('keeps nothing of the apps that were offered, with no offer, as before', () => {
    expect(withChoice(noUsage(), 'code', VS, NOW, [])).toBeNull();
    expect(withChoice(noUsage(), 'visual', VS, NOW, [])?.choices).toHaveLength(1);
  });

  it('does not take an app that may not be kept, or a stamp that is no time, for the offer of one that may', () => {
    expect(
      withChoice(noUsage(), 'code', { key: 'x'.repeat(200), kind: 'shortcut' }, NOW, OFFERED),
    ).toBeNull();
    expect(
      withChoice(noUsage(), 'code', { key: 'visual', kind: 'nothing' }, NOW, OFFERED),
    ).toBeNull();
    expect(withChoice(noUsage(), 'code', VS, Number.NaN, OFFERED)).toBeNull();
  });
});

describe('withFolderUsed: a folder of the user\u2019s documents', () => {
  const ACME = { root: 'documents', parts: ['Clients', 'Acme'] };

  it('counts it below its place, and again', () => {
    let parts = withFolderUsed(noUsage(), ACME, NOW) as UsageParts;
    parts = withFolderUsed(parts, ACME, NOW + 1) as UsageParts;
    expect(parts.folders).toEqual([
      { root: 'documents', parts: ['Clients', 'Acme'], count: 2, last: NOW + 1 },
    ]);
  });

  it('counts a folder once whatever the case of its names is, as Windows does, and shows the case that was used last', () => {
    let parts = withFolderUsed(noUsage(), ACME, NOW) as UsageParts;
    parts = withFolderUsed(
      parts,
      { root: 'documents', parts: ['clients', 'ACME'] },
      NOW + 1,
    ) as UsageParts;
    expect(parts.folders).toEqual([
      { root: 'documents', parts: ['clients', 'ACME'], count: 2, last: NOW + 1 },
    ]);
    // Another place is another folder, and so is another name.
    parts = withFolderUsed(
      parts,
      { root: 'desktop', parts: ['clients', 'ACME'] },
      NOW + 2,
    ) as UsageParts;
    parts = withFolderUsed(
      parts,
      { root: 'documents', parts: ['clients', 'Acme 2'] },
      NOW + 3,
    ) as UsageParts;
    expect(parts.folders).toHaveLength(3);
  });

  it('keeps the spaces of the name of a folder as they are: two folders that differ by them are two (c-win F2)', () => {
    let parts = withFolderUsed(
      noUsage(),
      { root: 'documents', parts: ['Acme  Ltd'] },
      NOW,
    ) as UsageParts;
    parts = withFolderUsed(
      parts,
      { root: 'documents', parts: ['Acme Ltd'] },
      NOW + 1,
    ) as UsageParts;
    parts = withFolderUsed(
      parts,
      { root: 'documents', parts: ['Acme  Ltd'] },
      NOW + 2,
    ) as UsageParts;
    expect(parts.folders.map((one) => [one.parts, one.count])).toEqual([
      [['Acme  Ltd'], 2],
      [['Acme Ltd'], 1],
    ]);
    // One of them can be forgotten, and the other stays.
    const left = withoutFolder(parts, { root: 'documents', parts: ['Acme  Ltd'] }) as UsageParts;
    expect(left.folders.map((one) => one.parts)).toEqual([['Acme Ltd']]);
    expect(LearnedFileSchema.safeParse({ ...emptyLearned(), ...parts }).success).toBe(true);
  });

  it.each([
    ['a blank at the end', 'Acme '],
    ['a blank at the start', ' Acme'],
    ['a tab', 'Acme\tLtd'],
    ['a name with a hidden character', 'Ac\u200Bme'],
    ['a look-alike letter', '\uFF21cme'],
    ['nothing', ''],
  ])(
    'does not count a folder that has %s: it is refused, and not mended into another folder',
    (_why, name) => {
      expect(withFolderUsed(noUsage(), { root: 'documents', parts: ['ok', name] }, NOW)).toBeNull();
    },
  );

  it('counts a folder that is deeper than the bound as its ancestor at the bound', () => {
    const deep = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
    const parts = withFolderUsed(noUsage(), { root: 'desktop', parts: deep }, NOW) as UsageParts;
    expect(parts.folders[0]?.parts).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
  });

  it('does not count a place that is none, a path with nothing below the place, or a name that may not be kept', () => {
    expect(withFolderUsed(noUsage(), { root: 'system32', parts: ['x'] }, NOW)).toBeNull();
    expect(withFolderUsed(noUsage(), { root: 'documents', parts: [] }, NOW)).toBeNull();
    expect(
      withFolderUsed(noUsage(), { root: 'documents', parts: ['ok', 'password=hunter2'] }, NOW),
    ).toBeNull();
    expect(
      withFolderUsed(noUsage(), { root: 'documents', parts: ['x'.repeat(61)] }, NOW),
    ).toBeNull();
  });

  it('keeps only so many folders', () => {
    let parts = noUsage();
    for (let n = 0; n < USAGE_LIMITS.folders + 5; n += 1) {
      parts = withFolderUsed(parts, { root: 'documents', parts: [`p${n}`] }, NOW + n) as UsageParts;
    }
    expect(parts.folders).toHaveLength(USAGE_LIMITS.folders);
  });
});

describe('forgetting one thing that is counted', () => {
  it('takes an app, and the choices that named it, and says null when it was not counted', () => {
    let parts = opened(noUsage());
    parts = withChoice(parts, 'code', CODE, NOW) as UsageParts;
    parts = opened(parts, { key: 'notes', name: 'Notes', kind: 'shortcut' });
    const left = withoutApp(parts, CODE) as UsageParts;
    expect(left.apps.map((app) => app.key)).toEqual(['notes']);
    expect(left.choices).toEqual([]);
    expect(withoutApp(left, CODE)).toBeNull();
    expect(withoutApp(parts, { key: 'visual studio code', kind: 'uwp' })).toBeNull();
  });

  it('takes a folder, and says null when it was not counted', () => {
    const parts = withFolderUsed(noUsage(), { root: 'documents', parts: ['A'] }, NOW) as UsageParts;
    expect(withoutFolder(parts, { root: 'documents', parts: ['A'] })?.folders).toEqual([]);
    expect(withoutFolder(parts, { root: 'documents', parts: ['B'] })).toBeNull();
    // The name of a folder is the same name in another case.
    expect(withoutFolder(parts, { root: 'documents', parts: ['a'] })?.folders).toEqual([]);
    expect(withoutFolder(parts, { root: 'desktop', parts: ['A'] })).toBeNull();
  });
});

describe('what a window is shown of the counters', () => {
  it('gives all that is counted, the most used first, so that every one can be forgotten, and how many there are (c-wire F3)', () => {
    let parts = noUsage();
    for (let n = 0; n < 40; n += 1) {
      for (let times = 0; times <= n; times += 1) {
        parts = opened(
          parts,
          { key: `app ${n}`, name: `App ${n}`, kind: 'shortcut' },
          NOW + n * 100 + times,
        );
      }
    }
    const view = usageViewOf(parts);
    expect(view.apps).toHaveLength(40);
    expect(view.apps.map((app) => app.count)).toEqual(Array.from({ length: 40 }, (_, n) => 40 - n));
    expect(view.apps[0]?.key).toBe('app 39');
    expect(view.apps.at(-1)?.key).toBe('app 0');
    expect(view.appTotal).toBe(40);
    expect(USAGE_LIMITS.shown).toBeLessThan(view.apps.length);
    expect(view.folderTotal).toBe(0);
    expect(hasUsage(parts)).toBe(true);
    expect(hasUsage(noUsage())).toBe(false);
  });

  it('puts the uses of the apps in a map by their kind and key', () => {
    const parts = opened(opened(noUsage()));
    expect(usesOf(parts).get(appIdOf(CODE as never))).toBe(2);
  });
});

describe('the learned document with its counters', () => {
  it('reads a document that was written before the counters, with nothing counted', () => {
    const old = { version: 1, outcomes: [] };
    expect(LearnedFileSchema.parse(old)).toEqual(emptyLearned());
  });

  it('refuses a name that was not cleaned, two counters of one thing, and more counters than are kept', () => {
    const app = opened(noUsage()).apps[0];
    if (app === undefined) throw new Error('no app');
    const parse = (changes: object) =>
      LearnedFileSchema.safeParse({ ...emptyLearned(), ...changes }).success;
    expect(parse({ apps: [app] })).toBe(true);
    expect(parse({ apps: [{ ...app, name: ' Visual Studio Code' }] })).toBe(false);
    expect(parse({ apps: [{ ...app, name: 'a\u0001b' }] })).toBe(false);
    expect(parse({ apps: [app, app] })).toBe(false);
    expect(parse({ apps: [{ ...app, extra: true }] })).toBe(false);
    expect(parse({ apps: [{ ...app, count: 0 }] })).toBe(false);
    expect(parse({ apps: [{ ...app, count: USAGE_LIMITS.count + 1 }] })).toBe(false);
    expect(
      parse({
        apps: Array.from({ length: USAGE_LIMITS.apps + 1 }, (_, n) => ({ ...app, key: `k${n}` })),
      }),
    ).toBe(false);
    expect(parse({ folders: [{ root: 'documents', parts: ['a'], count: 1, last: 1 }] })).toBe(true);
    expect(parse({ folders: [{ root: 'c:', parts: ['a'], count: 1, last: 1 }] })).toBe(false);
    expect(parse({ folders: [{ root: 'documents', parts: [], count: 1, last: 1 }] })).toBe(false);
    expect(
      parse({
        folders: [
          { root: 'documents', parts: ['a', 'b', 'c', 'd', 'e', 'f', 'g'], count: 1, last: 1 },
        ],
      }),
    ).toBe(false);
    expect(
      parse({
        choices: [{ query: 'open the secret door', key: 'k', kind: 'shortcut', count: 1, last: 1 }],
      }),
    ).toBe(false);
  });

  property(
    'stays a document that the file reads, whatever is counted in whatever order',
    (random: Random) => {
      let parts = noUsage();
      const names = ['Code', 'Notes', 'Edge', 'Paint', 'x'.repeat(90), 'password=1', 'App \u202E1'];
      for (let step = 0; step < random.int(1, 60); step += 1) {
        const name = random.pick(names);
        const at = NOW + step;
        const kind = random.pick(['shortcut', 'uwp', 'builtin', 'bogus']);
        const choice = random.int(0, 2);
        const next =
          choice === 0
            ? withAppOpened(parts, { key: name.toLowerCase(), name, kind }, at)
            : choice === 1
              ? withChoice(
                  parts,
                  random.pick(['code', 'edit', 'a sentence, with commas']),
                  { key: name.toLowerCase(), kind },
                  at,
                )
              : withFolderUsed(
                  parts,
                  { root: random.pick(['documents', 'pictures', 'nope']), parts: [name, 'x'] },
                  at,
                );
        if (next !== null) parts = next;
        expect(LearnedFileSchema.safeParse({ ...emptyLearned(), ...parts }).success).toBe(true);
      }
      expect(parts.apps.length).toBeLessThanOrEqual(USAGE_LIMITS.apps);
      expect(new Set(parts.folders.map(folderIdOf)).size).toBe(parts.folders.length);
    },
  );
});
