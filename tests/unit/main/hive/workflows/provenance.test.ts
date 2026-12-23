import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { WORKFLOW_TOOLS, type WorkflowToolName } from '@shared/hive/workflowReview';
import { commandToolbox } from '@main/hive/tools/toolbox';
import { freeValuePlaces } from '@main/hive/workflows/collect';
import { ARGUMENT_KINDS, isUsersOwn, kindAt } from '@main/hive/workflows/provenance';
import { property } from '../../../support/property';

// c-cor 131846 F1: whether a literal of a step is the user's own is decided on the value in the form in which the tool USES it. One table says what each argument of each tool is, and each kind says what "the same
// value" is: never a form that folds what the tool keeps apart (compatibility forms, hidden characters, the letters of Turkish), and a fold only where the tool applies it itself.

describe('the table of what a value of a tool is', () => {
  const toolbox = commandToolbox();

  it('has an entry for every tool of the list of the workflows, and for no other', () => {
    expect(Object.keys(ARGUMENT_KINDS).sort()).toEqual(Object.keys(WORKFLOW_TOOLS).sort());
  });

  it.each(Object.keys(WORKFLOW_TOOLS))(
    'says what every free argument of %s is, and names no argument that the tool does not have',
    (tool) => {
      const free = freeValuePlaces(toolbox.get(tool)?.args).sort();
      expect(Object.keys(ARGUMENT_KINDS[tool as WorkflowToolName]).sort()).toEqual(free);
    },
  );

  it('says the kind of each argument that the decisions of the draft depend on', () => {
    expect(kindAt('open_website', '/address')).toBe('address');
    expect(kindAt('open_app', '/name')).toBe('name');
    expect(kindAt('start_timer', '/label')).toBe('label');
    expect(kindAt('start_timer', '/seconds')).toBe('number');
    expect(kindAt('set_volume', '/percent')).toBe('number');
    expect(kindAt('set_volume', '/amount')).toBe('number');
    expect(kindAt('set_brightness', '/percent')).toBe('number');
    expect(kindAt('set_brightness', '/amount')).toBe('number');
    expect(kindAt('convert_units', '/value')).toBe('number');
    expect(kindAt('set_alarm', '/at')).toBe('time');
    expect(kindAt('set_reminder', '/at')).toBe('time');
    expect(kindAt('set_reminder', '/text')).toBe('text');
    expect(kindAt('add_note', '/text')).toBe('text');
    expect(kindAt('search_web', '/query')).toBe('text');
    expect(kindAt('play_youtube', '/query')).toBe('text');
    expect(kindAt('calculate', '/expression')).toBe('text');
    expect(kindAt('get_time', '/place')).toBe('text');
  });

  it('knows no kind for a tool that is not on the list, a place that the tool does not have, or a name that an object has', () => {
    expect(kindAt('close_app', '/name')).toBeUndefined();
    expect(kindAt('open_app', '/other')).toBeUndefined();
    expect(kindAt('open_app', '')).toBeUndefined();
    expect(kindAt('open_app', 'name')).toBeUndefined();
    expect(kindAt('constructor', '/name')).toBeUndefined();
    expect(kindAt('open_app', '/constructor')).toBeUndefined();
    expect(kindAt('open_app', '/__proto__')).toBeUndefined();
    for (const place of ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf']) {
      expect(kindAt('open_app', place), place).toBeUndefined();
    }
    expect(kindAt('open_windows_settings', '/page')).toBeUndefined();
  });

  it('finds no free argument in a choice among fixed values, in a flag or in a null, and finds the places of an object', () => {
    const schema = z
      .object({
        mode: z.enum(['a', 'b']),
        fixed: z.literal('x'),
        either: z.union([z.literal('p'), z.literal('q')]),
        on: z.boolean().optional(),
        nothing: z.null(),
        n: z.number(),
        text: z.string().optional(),
        nested: z.object({ deep: z.string(), pick: z.literal('a'), flag: z.boolean() }),
        list: z.array(z.string()),
        mixed: z.union([z.literal('one'), z.string()]),
      })
      .strict();
    expect(freeValuePlaces(schema)).toEqual(['/n', '/text', '/nested/deep', '/list', '/mixed']);
    expect(freeValuePlaces(undefined)).toEqual([]);
  });
});

describe('an address is the same when the tool opens the same page', () => {
  it.each<[string, string, string[], boolean]>([
    ['as it was typed', 'https://example.test/a', ['open https://example.test/a'], true],
    [
      'with blanks at its ends, which the tool takes off',
      ' https://example.test/a ',
      ['open https://example.test/a'],
      true,
    ],
    ['with no scheme, which is https', 'example.test/a', ['open https://example.test/a'], true],
    ['when the user wrote no scheme', 'https://example.test/a', ['open example.test/a'], true],
    [
      'with the scheme and the host in capitals',
      'HTTPS://EXAMPLE.TEST/a',
      ['open https://example.test/a'],
      true,
    ],
    [
      'with the port that the scheme has',
      'https://example.test:443/a',
      ['open https://example.test/a'],
      true,
    ],
    [
      'with dot segments, which the parser resolves',
      'https://example.test/a/../b',
      ['open https://example.test/b'],
      true,
    ],
    [
      'with the empty path for the slash',
      'https://example.test/',
      ['open https://example.test'],
      true,
    ],
    [
      'with a host in full-width letters, which the parser reads as the host',
      'https://example.test/',
      ['open https://ｅｘａｍｐｌｅ.test/'],
      true,
    ],
    [
      'with a host that has a combining mark, which the parser reads as the precomposed letter',
      'https://b\u00fccher.test/',
      ['open https://bu\u0308cher.test/'],
      true,
    ],
    [
      'in quotes with a full stop after it',
      'https://example.test/a',
      ['open "https://example.test/a".'],
      true,
    ],
    ['in brackets', 'https://example.test/a', ['open (https://example.test/a)'], true],
    ['before a comma', 'https://example.test/a', ['open https://example.test/a, then rest'], true],
    [
      'in the second of the words of the user',
      'https://example.test/a',
      ['take a note', 'open https://example.test/a'],
      true,
    ],
    [
      'with a path in another case',
      'https://example.test/a',
      ['open https://example.test/A'],
      false,
    ],
    [
      'with a full-width letter in the path',
      'https://example.test/A',
      ['open https://example.test/Ａ'],
      false,
    ],
    [
      'with a full-width letter in the query',
      'https://example.test/?q=A',
      ['open https://example.test/?q=Ａ'],
      false,
    ],
    [
      'with a full-width letter in the fragment',
      'https://example.test/#A',
      ['open https://example.test/#Ａ'],
      false,
    ],
    [
      'with a ligature in the path',
      'https://example.test/file',
      ['open https://example.test/ﬁle'],
      false,
    ],
    [
      'with a circled digit in the path',
      'https://example.test/1',
      ['open https://example.test/①'],
      false,
    ],
    [
      'with the dotless i in the path',
      'https://example.test/i',
      ['open https://example.test/ı'],
      false,
    ],
    [
      'with the dotted capital I in the path',
      'https://example.test/I',
      ['open https://example.test/İ'],
      false,
    ],
    [
      'with a combining sequence in the path for a precomposed letter',
      'https://example.test/\u00e9',
      ['open https://example.test/e\u0301'],
      false,
    ],
    [
      'with a precomposed letter in the path for a combining sequence',
      'https://example.test/e\u0301',
      ['open https://example.test/\u00e9'],
      false,
    ],
    [
      'with a slash at the end of the path',
      'https://example.test/a',
      ['open https://example.test/a/'],
      false,
    ],
    ['with another scheme', 'http://example.test/a', ['open https://example.test/a'], false],
    ['with a longer path', 'https://example.test/a', ['open https://example.test/a/b'], false],
    [
      'with a query in another order',
      'https://example.test/?a=1&b=2',
      ['open https://example.test/?b=2&a=1'],
      false,
    ],
    [
      'with a percent-encoding in another case',
      'https://example.test/%2f',
      ['open https://example.test/%2F'],
      false,
    ],
    ['with a host that is longer', 'example.test', ['open notexample.test'], false],
    ['in a mail address, which is no page', 'example.test', ['write to maya@example.test'], false],
    ['when it is not an address', 'not an address', ['not an address'], false],
    ['when it is a name of a host with no dot', 'localhost', ['open localhost'], false],
    [
      'when it is not an address of the web',
      'ftp://example.test/a',
      ['ftp://example.test/a'],
      false,
    ],
    ['when the user said no address', 'https://example.test/a', ['open notepad'], false],
    ['when the user said nothing', 'https://example.test/a', [], false],
  ])('%s', (_what, literal, words, expected) => {
    expect(isUsersOwn(literal, words, 'address')).toBe(expected);
  });

  it('reads an address that has a mark of a sentence or of a bracket round it, for each mark', () => {
    const address = 'https://example.test/a';
    const reads = (said: string): boolean => isUsersOwn(address, [said], 'address');
    for (const mark of Array.from(`)"'\u201d\u2019\u00bb>]}.,;:!?`)) {
      expect(reads(`open ${address}${mark}`), `after ${mark}`).toBe(true);
    }
    for (const mark of Array.from(`("'\u201c\u2018\u00ab<[{`)) {
      expect(reads(`open ${mark}${address}`), `before ${mark}`).toBe(true);
    }
  });

  it('keeps what stands inside a pair of marks, and a bracket of the address itself, as it is: a part of an address is not the address (c-cor 201401 F2)', () => {
    const own = (literal: string, said: string): boolean => isUsersOwn(literal, [said], 'address');
    expect(own('https://example.test/a', 'open "https://example.test/a!"')).toBe(false);
    expect(own('https://example.test/a!', 'open "https://example.test/a!"')).toBe(true);
    expect(own('https://example.test/a', 'open ("https://example.test/a").')).toBe(true);
    expect(own('https://example.test/a', 'open "https://example.test/a! now"')).toBe(false);
    expect(own('https://example.test/a_(b', 'open https://example.test/a_(b)')).toBe(false);
    expect(own('https://example.test/a_(b)', 'open https://example.test/a_(b).')).toBe(true);
    expect(own('https://example.test/a', '(see https://example.test/a)')).toBe(true);
  });
});

describe('the name of an app is the same as the tool reads it: in lower case, with the blanks run together, and nothing else', () => {
  it.each<[string, string, string[], boolean]>([
    ['as it was typed', 'notepad', ['open notepad'], true],
    ['with blanks at its ends, which the tool takes off', ' notepad ', ['open notepad'], true],
    ['in capitals, which the tool lower-cases', 'NOTEPAD', ['open notepad'], true],
    ['when the user wrote capitals', 'notepad', ['open Notepad'], true],
    ['with other blanks, which the tool runs together', 'vs  code', ['open vs\u00a0code'], true],
    ['when it is only a part of a word', 'pad', ['open notepad'], false],
    ['when it is a word that goes on', 'note', ['open notepad'], false],
    ['in full-width letters', 'notepad', ['open ｎｏｔｅｐａｄ'], false],
    ['with a ligature', 'file manager', ['open ﬁle manager'], false],
    ['with the dotless i', 'iris', ['open ırıs'], false],
    [
      'with the dotted capital I, which is a letter and a mark when it is lower case',
      'istanbul',
      ['open İstanbul'],
      false,
    ],
    ['with a precomposed letter for a combining sequence', 'caf\u00e9', ['open cafe\u0301'], false],
    ['with a hidden character in the words of the user', 'notepad', ['open not\u200bepad'], false],
    ['when it is nothing', '', ['open notepad'], false],
  ])('%s', (_what, literal, words, expected) => {
    expect(isUsersOwn(literal, words, 'name')).toBe(expected);
  });
});

describe('the label of a timer is the same as the tool keeps it: the first letter as a capital, and nothing else', () => {
  it.each<[string, string, string[], boolean]>([
    ['as it was typed', 'tea', ['a timer for tea'], true],
    ['with blanks at its ends, which the tool takes off', ' tea ', ['a timer for tea'], true],
    ['with a capital that the user did not write', 'Tea', ['a timer for tea'], true],
    ['with a capital that the user wrote', 'tea', ['a timer for Tea'], true],
    ['with another letter in capitals', 'TEA', ['a timer for tea'], false],
    ['with the second letter in the other case', 'tea', ['a timer for tEa'], false],
    ['when it is a part of a word', 'te', ['a timer for tea'], false],
    ['with a full-width first letter', 'tea', ['a timer for ｔea'], false],
    [
      'with a first letter whose capital is not a capital of the small letter that is written',
      'İstanbul',
      ['a timer for i\u0307stanbul'],
      false,
    ],
    ['when it is nothing', '', ['a timer for tea'], false],
  ])('%s', (_what, literal, words, expected) => {
    expect(isUsersOwn(literal, words, 'label')).toBe(expected);
  });
});

describe('a text is the same only when it is exactly what the user wrote', () => {
  it.each<[string, string, string[], boolean]>([
    ['the same words', 'buy milk', ['take a note: buy milk'], true],
    ['with other blanks', 'buy  milk', ['take a note: buy\n milk'], false],
    ['with a line break for a blank', 'buy milk', ['buy\nmilk'], false],
    ['with a no-break space for a space', 'a b', ['a\u00a0b'], false],
    ['with a space for a no-break space', 'a\u00a0b', ['a b'], false],
    ['in capitals', 'REPORT', ['search report'], false],
    ['in full-width letters', 'report', ['search ｒｅｐｏｒｔ'], false],
    [
      'in full-width letters, as the user wrote them',
      'ｒｅｐｏｒｔ',
      ['search ｒｅｐｏｒｔ'],
      true,
    ],
    ['with a ligature', 'office', ['search oﬃce'], false],
    ['with a circled digit for a digit', '1', ['option ①'], false],
    ['with a digit for a circled digit', '①', ['option 1'], false],
    ['with the dotless i', 'i', ['say ı'], false],
    ['with the dotted capital I', 'I', ['say İ'], false],
    [
      'with a combining sequence for a precomposed letter',
      'caf\u00e9',
      ['order cafe\u0301'],
      false,
    ],
    [
      'with a precomposed letter for a combining sequence',
      'cafe\u0301',
      ['order caf\u00e9'],
      false,
    ],
    ['with the same combining sequence', 'cafe\u0301', ['order cafe\u0301'], true],
    ['with a hidden character in the words of the user', 'notepad', ['open not\u200bepad'], false],
    ['with a hidden character after it', 'notepad', ['open notepad\u200b'], false],
    ['with a hidden character before it', 'notepad', ['open \u200bnotepad'], false],
    ['with a mark that sits on its last letter', 'cafe', ['order cafe\u0301'], false],
    ['with a digit against it', 'note', ['note5 x'], false],
    ['with a format character after it', 'notepad', ['open notepad\u0600'], false],
    ['with a reserved ignorable character after it', 'notepad', ['open notepad\u2065'], false],
    ['with a format character before it', 'notepad', ['open \u0600notepad'], false],
    ['with a reserved ignorable character before it', 'notepad', ['open \u2065notepad'], false],
    ['with marks at its ends', 'c++', ['learn c++ today'], true],
    ['with blanks at its ends, which the tool takes off', ' report ', ['search report'], true],
    ['when it is nothing', '', ['x'], false],
    ['when it is only blanks', '   ', ['x   y'], false],
  ])('%s', (_what, literal, words, expected) => {
    expect(isUsersOwn(literal, words, 'text')).toBe(expected);
  });
});

describe('a number is the same only when its digits stand in the words of the user as they wrote them', () => {
  it.each<[string, number, string[], boolean]>([
    ['as it was typed', 30, ['set it to 30'], true],
    ['in full-width digits', 30, ['set it to ３０'], false],
    ['in circled digits', 3, ['option ③'], false],
    ['as a circled digit', 1, ['option ①'], false],
    ['in digits of another script', 30, ['set it to ٣٠'], false],
    ['with a hidden character between its digits', 30, ['3\u200b0'], false],
    ['with a hidden character after it', 30, ['30\u200b5'], false],
    ['with a hidden character before it', 30, ['5\u200b30'], false],
    ['with a mark that sits on its last digit', 30, ['30\u0301'], false],
    ['with a mark that sits on a letter before it', 30, ['x\u030130'], false],
    ['with a digit before it', 30, ['set it to 530'], false],
    ['with a format character after it', 30, ['30\u0600'], false],
    ['with a format character before it', 30, ['\u060030'], false],
    ['with a reserved ignorable character after it', 30, ['30\u2065'], false],
    ['with a reserved ignorable character before it', 30, ['\u206530'], false],
    ['when it is a word', 30, ['set it to thirty'], false],
  ])('%s', (_what, literal, words, expected) => {
    expect(isUsersOwn(literal, words, 'number')).toBe(expected);
  });

  it('is decided by the kind of its place: a text at the place of a number, and a number at the place of a text or of an address, are not decided; with no kind given it is the kind of the type', () => {
    expect(isUsersOwn('30', ['set it to 30'], 'number')).toBe(false);
    expect(isUsersOwn(30, ['set it to 30'], 'text')).toBe(false);
    expect(isUsersOwn(30, ['set it to 30'], 'address')).toBe(false);
    expect(isUsersOwn(30, ['set it to 30'])).toBe(true);
    expect(isUsersOwn('30', ['set it to 30'])).toBe(true);
  });

  property(
    'is the user’s own only if its digits stand in their words as they were written',
    (random) => {
      const ALPHABET = [...'0123456789 ,.-a%', '３', '０', '①', '٣', '\u200b', '\u0301', '–'];
      const words = random.list(1, 2, () => random.text(0, 12, ALPHABET));
      const value = random.pick([0, 1, 5, 12, 20, 30, 100, 2.5, -5, 1000]);
      if (!isUsersOwn(value, words)) return;
      expect(
        words.some((word) => word.includes(String(value))),
        `${String(value)} in ${JSON.stringify(words)}`,
      ).toBe(true);
    },
  );

  // c-cor 131846 F3: the user who gave two numbers of a range chose neither of them, at whichever end, and however the range is written.
  property(
    'is not the user’s own at either end of a range, however it is written, and is when it stands alone beside the range',
    (random) => {
      const first = random.int(0, 99);
      const second = random.int(0, 99);
      const mark = random.pick([
        '-',
        '–',
        '—',
        '−',
        '〜',
        '~',
        ' - ',
        ' – ',
        ' — ',
        ' to ',
        ' TO ',
        ' through ',
        ' thru ',
        '..',
        '...',
        '…',
        ' -- ',
      ]);
      const unit = random.pick(['', '', '%', '°', ' min', ' minutes']);
      const sign = random.pick(['', '', '+', '-', '−']) + random.pick(['', '', '$', '€']);
      const before = random.pick(['', 'set it to ', 'between ', 'from ']);
      const after = random.pick(['', ' please', '.', ')', ', ok']);
      const range = `${before}${first}${unit}${mark}${sign}${second}${unit}${after}`;
      expect(isUsersOwn(first, [range]), range).toBe(false);
      expect(isUsersOwn(second, [range]), range).toBe(false);
      expect(isUsersOwn(first, [`${range} or just ${first}`]), range).toBe(true);
      expect(isUsersOwn(second, [`${range} or just ${second}`]), range).toBe(true);
    },
  );

  property(
    'is not the user’s own at either end of a range that is said with between and and, and is when it stands alone beside the range',
    (random) => {
      const first = random.int(0, 99);
      const second = random.int(0, 99);
      const unit = random.pick(['', '', '%', '°', ' min', ' minutes']);
      const sign = (): string => random.pick(['', '', '+', '$', '+$', '-', '−', '€']);
      const lead = random.pick(['', 'set it ', 'somewhere ', 'Set the volume ']);
      const between = random.pick(['between', 'Between', 'BETWEEN']);
      const and = random.pick([' and ', ' AND ', ' And ']);
      const after = random.pick(['', ' please', '.', ')', ', ok']);
      const range = `${lead}${between} ${sign()}${first}${unit}${and}${sign()}${second}${unit}${after}`;
      expect(isUsersOwn(first, [range]), range).toBe(false);
      expect(isUsersOwn(second, [range]), range).toBe(false);
      expect(isUsersOwn(first, [`${range} or just ${first}`]), range).toBe(true);
      expect(isUsersOwn(second, [`${range} or just ${second}`]), range).toBe(true);
    },
  );
});

describe('a time is the same when it is the same instant, read as the tool reads it', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each<[string, string, string[], boolean]>([
    ['written as it was', '2026-12-22T09:00:00Z', ['ring me at 2026-12-22T09:00:00Z'], true],
    [
      'with blanks at its ends, which the tool takes off',
      ' 2026-12-22T09:00:00Z ',
      ['ring me at 2026-12-22T09:00:00Z'],
      true,
    ],
    [
      'written in another offset',
      '2026-12-22T09:00:00Z',
      ['ring me at 2026-12-22T10:00:00+01:00'],
      true,
    ],
    [
      'with a full stop after it',
      '2026-12-22T09:00:00Z',
      ['ring me at 2026-12-22T09:00:00Z.'],
      true,
    ],
    [
      'when it is a second later',
      '2026-12-22T09:00:00Z',
      ['ring me at 2026-12-22T09:00:01Z'],
      false,
    ],
    [
      'when it is the same minute and other seconds',
      '2026-12-22T09:00:00Z',
      ['ring me at 2026-12-22T09:00:59Z'],
      false,
    ],
    [
      'when it is the same time on the clock in another offset',
      '2026-12-22T09:00:00+01:00',
      ['ring me at 2026-12-22T09:00:00Z'],
      false,
    ],
    [
      'with the same parts of a second',
      '2026-12-22T09:00:00.500Z',
      ['at 2026-12-22T09:00:00.500Z'],
      true,
    ],
    [
      'with other parts of a second',
      '2026-12-22T09:00:00.500Z',
      ['at 2026-12-22T09:00:00.501Z'],
      false,
    ],
    [
      'when the user wrote full-width digits, which the tool does not read',
      '2026-12-22T09:00:00Z',
      ['ring me at ２０２６-12-22T09:00:00Z'],
      false,
    ],
    [
      'when it is a time that the tool does not read',
      'tomorrow at nine',
      ['tomorrow at nine'],
      false,
    ],
    [
      'when it has a blank for the T, which the tool does not read',
      '2026-12-22 09:00:00',
      ['2026-12-22 09:00:00'],
      false,
    ],
    [
      'when it is a date that the tool does not read, though a date can be made of it',
      '12/22/2026',
      ['on 12/22/2026'],
      false,
    ],
    ['when the user said no time', '2026-12-22T09:00:00Z', ['ring me tomorrow'], false],
  ])('%s', (_what, literal, words, expected) => {
    expect(isUsersOwn(literal, words, 'time')).toBe(expected);
  });

  it('reads a time that has no offset in the clock of this PC, as the tool does', () => {
    vi.stubEnv('TZ', 'UTC');
    expect(isUsersOwn('2026-12-22T09:00:00', ['at 2026-12-22T09:00:00Z'], 'time')).toBe(true);
    vi.stubEnv('TZ', 'Europe/Paris');
    expect(isUsersOwn('2026-12-22T09:00:00', ['at 2026-12-22T09:00:00Z'], 'time')).toBe(false);
    expect(isUsersOwn('2026-12-22T09:00:00', ['at 2026-12-22T08:00:00Z'], 'time')).toBe(true);
    expect(isUsersOwn('2026-12-22T08:00:00Z', ['at 2026-12-22T09:00:00'], 'time')).toBe(true);
  });
});
