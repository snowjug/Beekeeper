import { afterEach, describe, expect, it } from 'vitest';
import {
  conversationsOf,
  dayKeyOf,
  hasWords,
  markWords,
  searchWords,
  timelineOf,
  TIMELINE,
  type Timed,
} from '@shared/hive/extras/timeline';
import { property, type Random } from '../../../support/property';

const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 20, 10, 0, 0);

interface Req extends Timed {
  text: string;
  source: 'text' | 'voice' | 'circle';
}

const req = (id: string, minutes: number, source: Req['source'] = 'text'): Req => ({
  id,
  at: T0 + minutes * MIN,
  text: `request ${id}`,
  source,
});

describe('conversationsOf: requests with no more than half an hour between them are one conversation', () => {
  it('groups by the gap, newest first, and a gap of exactly half an hour is no gap', () => {
    const conversations = conversationsOf([
      req('a', 0),
      req('b', 20),
      req('c', 50),
      req('d', 80.5),
    ]);
    expect(conversations.map((one) => one.items.map((item) => item.id))).toEqual([
      ['d'],
      ['c', 'b', 'a'],
    ]);
    // 50 - 20 = 30 minutes: the same conversation; 80.5 - 50 = 30.5: another.
    expect(conversationsOf([req('a', 0), req('b', 30)])).toHaveLength(1);
    expect(conversationsOf([req('a', 0), req('b', 30 + 1 / 60_000)])).toHaveLength(2);
  });

  it('names a conversation by its oldest request, so that the name is the same when newer requests join it', () => {
    const first = conversationsOf([req('a', 0), req('b', 10)]);
    expect(first[0]?.id).toBe('a');
    const later = conversationsOf([req('a', 0), req('b', 10), req('c', 38)]);
    expect(later).toHaveLength(1);
    expect(later[0]?.id).toBe('a');
    expect(later[0]).toMatchObject({ from: T0, to: T0 + 38 * MIN });
  });

  it('does not depend on the order that the requests come in, keeps equal times together and in the order given, and does not change what it is given', () => {
    const given = [req('c', 50), req('a', 0), req('b', 20), req('x', 20), req('y', 20)];
    const copy = structuredClone(given);
    const once = conversationsOf(given);
    expect(given).toEqual(copy);
    const shuffled = conversationsOf([...given].reverse());
    expect(shuffled.map((one) => one.items.map((item) => item.at))).toEqual(
      once.map((one) => one.items.map((item) => item.at)),
    );
    expect(once).toHaveLength(1);
    expect(once[0]?.items.map((item) => item.id)).toEqual(['c', 'b', 'x', 'y', 'a']);
  });

  it('puts a time that is no time (the file was written by something else) with the oldest, as one conversation, wherever it came in the list, and does not fail', () => {
    const odd = (id: string, at: number): Req => ({ id, at, text: 'x', source: 'text' });
    const conversations = conversationsOf([
      odd('nan', Number.NaN),
      req('a', 0),
      odd('far', Number.POSITIVE_INFINITY),
      odd('beyond', 8.64e15 + 1),
      odd('before', -8.64e15 - 1),
    ]);
    expect(conversations.map((one) => one.items.map((item) => item.id))).toEqual([
      ['a'],
      ['nan', 'far', 'beyond', 'before'],
    ]);
    expect(conversations[1]?.id).toBe('before');
    expect(conversationsOf([])).toEqual([]);
  });

  it('keeps what else a request holds', () => {
    const [only] = conversationsOf([req('a', 0, 'voice')]);
    expect(only?.items[0]).toEqual(req('a', 0, 'voice'));
  });

  property(
    'holds every request once, with no more than the gap inside a conversation and more than the gap between two',
    (random: Random) => {
      const given = random.list(0, 40, (n) => ({
        id: `r${n}`,
        at: T0 + random.int(0, 600) * MIN + random.int(0, 59_999),
      }));
      const conversations = conversationsOf(given);
      const ids = conversations.flatMap((one) => one.items.map((item) => item.id));
      expect([...ids].sort()).toEqual(given.map((item) => item.id).sort());
      for (const [index, one] of conversations.entries()) {
        for (let n = 1; n < one.items.length; n += 1) {
          const gap = (one.items[n - 1]?.at ?? 0) - (one.items[n]?.at ?? 0);
          expect(gap).toBeGreaterThanOrEqual(0);
          expect(gap).toBeLessThanOrEqual(TIMELINE.gapMs);
        }
        const older = conversations[index + 1];
        if (older !== undefined) expect(one.from - older.to).toBeGreaterThan(TIMELINE.gapMs);
        expect(one.id).toBe(one.items.at(-1)?.id);
      }
    },
  );
});

describe('dayKeyOf: the day of a moment on the calendar of the user', () => {
  const zone = process.env['TZ'];
  afterEach(() => {
    if (zone === undefined) delete process.env['TZ'];
    else process.env['TZ'] = zone;
  });

  it('is the date in the time zone of the PC, so that the same moment is another day in another zone', () => {
    const moment = Date.UTC(2026, 11, 20, 23, 30);
    process.env['TZ'] = 'UTC';
    expect(dayKeyOf(moment)).toBe('2026-12-20');
    process.env['TZ'] = 'Asia/Kolkata';
    expect(dayKeyOf(moment)).toBe('2026-12-21');
    process.env['TZ'] = 'America/Los_Angeles';
    expect(dayKeyOf(moment)).toBe('2026-12-20');
  });

  it('writes the year, the month and the day with their zeros, also for a moment far from today', () => {
    process.env['TZ'] = 'UTC';
    expect(dayKeyOf(Date.UTC(2026, 0, 5))).toBe('2026-01-05');
    const old = new Date(0);
    old.setUTCFullYear(900, 5, 7);
    expect(dayKeyOf(old.getTime())).toBe('0900-06-07');
    expect(dayKeyOf(8.64e15)).toBe('275760-09-13');
  });

  it('tells the day of the first moment for no moment, and never fails', () => {
    process.env['TZ'] = 'UTC';
    for (const none of [
      0,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      -Infinity,
      8.64e15 + 1,
      -8.64e15 - 1,
      1e20,
    ]) {
      expect(dayKeyOf(none)).toBe('1970-01-01');
    }
  });
});

describe('timelineOf: the requests by day and conversation', () => {
  const utc = (at: number): string => new Date(at).toISOString().slice(0, 10);
  const at = (day: number, hour: number, minute = 0): number =>
    Date.UTC(2026, 11, day, hour, minute);
  const item = (id: string, when: number, source: Req['source'] = 'text'): Req => ({
    id,
    at: when,
    text: `request ${id}`,
    source,
  });

  it('groups by day, the newest day first, and by conversation inside the day', () => {
    const days = timelineOf(
      [
        item('a', at(19, 9)),
        item('b', at(19, 9, 10)),
        item('c', at(19, 15)),
        item('d', at(20, 8)),
        item('e', at(20, 8, 20)),
      ],
      { dayOf: utc },
    );
    expect(days.map((day) => day.day)).toEqual(['2026-12-20', '2026-12-19']);
    // A day is at the moment of the newest of its conversations.
    expect(days.map((day) => day.at)).toEqual([at(20, 8, 20), at(19, 15)]);
    expect(
      days.map((day) => day.conversations.map((one) => one.shown.map((entry) => entry.id))),
    ).toEqual([[['e', 'd']], [['c'], ['b', 'a']]]);
  });

  it('puts a conversation that goes over midnight under the day of its newest request, whole', () => {
    const days = timelineOf([item('a', at(19, 23, 50)), item('b', at(20, 0, 10))], {
      dayOf: utc,
    });
    expect(days).toHaveLength(1);
    expect(days[0]?.day).toBe('2026-12-20');
    expect(days[0]?.conversations[0]?.items.map((one) => one.id)).toEqual(['b', 'a']);
  });

  it('shows only what is kept, in conversations that are what they were, and drops what has nothing to show', () => {
    const given = [
      item('a', at(20, 10, 0), 'voice'),
      item('b', at(20, 10, 25), 'text'),
      item('c', at(20, 10, 50), 'voice'),
      item('d', at(20, 14, 0), 'text'),
    ];
    const voice = timelineOf(given, { dayOf: utc, keep: (one) => one.source === 'voice' });
    // The voice requests are one conversation with the typed one between them, as they were: the filter does not make two of them.
    expect(voice[0]?.conversations).toHaveLength(1);
    expect(voice[0]?.conversations[0]?.shown.map((one) => one.id)).toEqual(['c', 'a']);
    expect(voice[0]?.conversations[0]?.items.map((one) => one.id)).toEqual(['c', 'b', 'a']);
    const circle = timelineOf(given, { dayOf: utc, keep: (one) => one.source === 'circle' });
    expect(circle).toEqual([]);
  });

  property(
    'holds every request that is kept once, whatever day it is, and none that is not',
    (random: Random) => {
      const given = random.list(0, 40, (n) =>
        item(
          `r${n}`,
          T0 + random.int(0, 5 * 24 * 60) * MIN,
          random.pick(['text', 'voice', 'circle'] as const),
        ),
      );
      const keep = (one: Req): boolean => one.source !== 'circle';
      const shown = timelineOf(given, { dayOf: utc, keep }).flatMap((day) =>
        day.conversations.flatMap((one) => one.shown.map((entry) => entry.id)),
      );
      expect([...shown].sort()).toEqual(
        given
          .filter(keep)
          .map((one) => one.id)
          .sort(),
      );
    },
  );
});

describe('searchWords: the words of a search, as the history looks for them', () => {
  it('lowers the case, splits at any blank, and drops the empty ones', () => {
    expect(searchWords('  Open   the\tCLOCK \n')).toEqual(['open', 'the', 'clock']);
    expect(searchWords('')).toEqual([]);
    expect(searchWords('   ')).toEqual([]);
  });

  it('keeps every word, however many there are: a request must have all of them (c-cor 013234 F2)', () => {
    const many = Array.from({ length: 40 }, (_, n) => `w${n}`).join(' ');
    expect(searchWords(many)).toHaveLength(40);
    expect(searchWords(many)[39]).toBe('w39');
    const thirteen = `${Array.from({ length: 12 }, (_, n) => `a${n}`).join(' ')} zzz`;
    const text = Array.from({ length: 12 }, (_, n) => `a${n}`).join(' ');
    expect(hasWords(searchWords(thirteen), text)).toBe(false);
    expect(hasWords(searchWords(thirteen), `${text} zzz`)).toBe(true);
  });

  it('reads the two sigmas of Greek as one letter, as the marks do (c-adv 005826 F4, c-cor)', () => {
    // A capital sigma is lower case `σ`, and `ς` at the end of a word when the whole text is lowered: a search for either finds both.
    expect(searchWords('οδος')).toEqual(['οδοσ']);
    expect(searchWords('ΟΔΟΣ')).toEqual(['οδοσ']);
    expect(searchWords('οδοσ')).toEqual(['οδοσ']);
  });
});

describe('hasWords: what the search of the history finds', () => {
  it('wants every word, in any case, in the texts that it is given, and none of them needs to be in the same text', () => {
    expect(hasWords(['open', 'clock'], 'Open the Clock')).toBe(true);
    expect(hasWords(['open', 'clock'], 'Open the door')).toBe(false);
    expect(hasWords(['open', 'clock'], 'Open the door', 'the clock is set')).toBe(true);
    expect(hasWords(['OPEN'], 'open')).toBe(true);
    expect(hasWords(['open'], 'OPEN')).toBe(true);
  });

  it('finds no words in every text, and reads a word as the letters that it is', () => {
    expect(hasWords([], 'anything')).toBe(true);
    expect(hasWords([], '')).toBe(true);
    expect(hasWords(['a.c'], 'abc')).toBe(false);
    expect(hasWords(['a.c'], 'xa.cx')).toBe(true);
    expect(hasWords(['(y'], 'x (y) z')).toBe(true);
  });

  it('does not find a word across the end of one text and the beginning of the next', () => {
    expect(hasWords(['ab'], 'a', 'b')).toBe(false);
    expect(hasWords(['a'], 'a', 'b')).toBe(true);
  });

  it('finds a Greek word whichever way its sigma is written, in capitals or in lower case, as the search and the marks both read it', () => {
    const words = searchWords('οδος');
    expect(hasWords(words, 'ΟΔΟΣ')).toBe(true);
    expect(hasWords(words, 'ο δρόμος οδός')).toBe(false);
    expect(hasWords(words, 'οδοσ')).toBe(true);
    expect(hasWords(searchWords('ΟΔΟΣ'), 'οδος')).toBe(true);
  });
});

describe('markWords: the part of a text that matched, as text and never as markup', () => {
  it('marks every place that a word is, in any case, and keeps the text as it was written', () => {
    expect(markWords('Open the Clock, then close the clock', ['clock'])).toEqual([
      { text: 'Open the ', match: false },
      { text: 'Clock', match: true },
      { text: ', then close the ', match: false },
      { text: 'clock', match: true },
    ]);
  });

  it('joins the places that overlap or touch, and marks each of several words', () => {
    expect(markWords('abcdef', ['abc', 'cd'])).toEqual([
      { text: 'abcd', match: true },
      { text: 'ef', match: false },
    ]);
    expect(markWords('abcdef', ['ab', 'cd', 'zz'])).toEqual([
      { text: 'abcd', match: true },
      { text: 'ef', match: false },
    ]);
    expect(markWords('open notepad', ['open', 'pad'])).toEqual([
      { text: 'open', match: true },
      { text: ' note', match: false },
      { text: 'pad', match: true },
    ]);
  });

  it('marks a place that is inside another once, and places of one word that overlap as one', () => {
    expect(markWords('abcdef', ['abcd', 'bc'])).toEqual([
      { text: 'abcd', match: true },
      { text: 'ef', match: false },
    ]);
    expect(markWords('aaa', ['aa'])).toEqual([{ text: 'aaa', match: true }]);
    expect(markWords('xaaay', ['aa'])).toEqual([
      { text: 'x', match: false },
      { text: 'aaa', match: true },
      { text: 'y', match: false },
    ]);
  });

  it('is one piece of text when there is nothing to mark, and nothing for no text', () => {
    expect(markWords('open notepad', [])).toEqual([{ text: 'open notepad', match: false }]);
    expect(markWords('open notepad', ['zzz'])).toEqual([{ text: 'open notepad', match: false }]);
    expect(markWords('', ['a'])).toEqual([]);
    expect(markWords('abc', [''])).toEqual([{ text: 'abc', match: false }]);
  });

  it('reads a word as the letters that it is, and never as a pattern', () => {
    expect(markWords('abc a.c', ['a.c'])).toEqual([
      { text: 'abc ', match: false },
      { text: 'a.c', match: true },
    ]);
    expect(markWords('x (y) [z] *', ['(y', '[z]', '*', '.*', '\\'])).toEqual([
      { text: 'x ', match: false },
      { text: '(y', match: true },
      { text: ') ', match: false },
      { text: '[z]', match: true },
      { text: ' ', match: false },
      { text: '*', match: true },
    ]);
  });

  it('does not turn a tag into markup: what is marked is a piece of the text, which the page puts in as text', () => {
    const parts = markWords('<img src=x onerror=alert(1)> hi', ['img', 'hi']);
    expect(parts.map((one) => one.text).join('')).toBe('<img src=x onerror=alert(1)> hi');
    expect(parts.filter((one) => one.match).map((one) => one.text)).toEqual(['img', 'hi']);
  });

  it('marks where the letters are in the text that was written, also where a lower case letter is longer than the capital that it was made from', () => {
    // `İ` in lower case is two units (an `i` and a dot): the place that is the `i`, or all of the lower case letter, is the one letter that was written.
    expect(markWords('İx', ['i'])).toEqual([
      { text: 'İ', match: true },
      { text: 'x', match: false },
    ]);
    expect(markWords('aİb', ['İ'])).toEqual([
      { text: 'a', match: false },
      { text: 'İ', match: true },
      { text: 'b', match: false },
    ]);
    // A word that begins at the dot that the lower case letter has is at the letter that was written.
    expect(markWords('İx', ['\u0307x'])).toEqual([{ text: 'İx', match: true }]);
    const text = 'İstanbul ve Izmir';
    const parts = markWords(text, ['izmir', 'bul']);
    expect(parts.map((one) => one.text).join('')).toBe(text);
    expect(parts.filter((one) => one.match).map((one) => one.text)).toEqual(['bul', 'Izmir']);
  });

  it('reads a word in any case, also when it is given with capitals', () => {
    expect(markWords('Say Hello', ['HELLO'])).toEqual([
      { text: 'Say ', match: false },
      { text: 'Hello', match: true },
    ]);
  });

  it('marks what a search for the other sigma finds: the two letters of Greek are one (c-adv 005826 F4)', () => {
    const text = 'ΟΔΟΣ';
    const words = searchWords('οδος');
    expect(hasWords(words, text)).toBe(true);
    expect(markWords(text, words)).toEqual([{ text, match: true }]);
    expect(markWords('δρόμος οδοσ', searchWords('ΟΔΟΣ'))).toEqual([
      { text: 'δρόμος ', match: false },
      { text: 'οδοσ', match: true },
    ]);
  });

  it('marks a word whichever sigma it is written with and whichever the text has: the marks read the text and the word as letters themselves, whoever made the words', () => {
    expect(markWords('οδός', ['οδόσ'])).toEqual([{ text: 'οδός', match: true }]);
    expect(markWords('ΟΔΟΣ', ['οδος'])).toEqual([{ text: 'ΟΔΟΣ', match: true }]);
  });

  it('marks no more words than TIMELINE.words, and the words after them are only looked for: the first twelve are marked, the thirteenth is not', () => {
    const words = Array.from({ length: 13 }, (_, n) => `w${String.fromCharCode(97 + n)}`);
    const text = words.join(' ');
    const marked = markWords(text, words)
      .filter((part) => part.match)
      .map((part) => part.text);
    expect(marked).toEqual(words.slice(0, TIMELINE.words));
    expect(marked).not.toContain(words[12]);
  });

  property(
    'gives back the text whole, in pieces that alternate and are never empty, and marks only what a word is',
    (random: Random) => {
      const text = random.text(0, 60);
      const words = random.list(0, 4, () => random.text(1, 3));
      const parts = markWords(text, words);
      expect(parts.map((one) => one.text).join('')).toBe(text);
      for (const [index, one] of parts.entries()) {
        expect(one.text).not.toBe('');
        if (index > 0) expect(one.match).not.toBe(parts[index - 1]?.match);
      }
      for (const one of parts.filter((part) => part.match)) {
        expect(
          words.some((word) => word !== '' && one.text.toLowerCase().includes(word.toLowerCase())),
        ).toBe(true);
      }
    },
  );
});
