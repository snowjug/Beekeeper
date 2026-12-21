import { describe, expect, it } from 'vitest';
import { lookAlikes, similarWords, type Say } from '@shared/hive/extras/lookalike';
import { property, type Random } from '../../../support/property';

const say = (id: string, text: string, at = 1_000): Say => ({ id, text, at });

/** The pairs as the ids of their memories. */
const named = (items: readonly Say[]) =>
  lookAlikes(items).map((pair) => ({ older: pair.older.id, newer: pair.newer.id }));

describe('similarWords: when two memories use nearly the same words', () => {
  it.each([
    [
      'the same words in another case, with other signs and spaces',
      'My dog is called Rex.',
      'my  dog is called   rex',
    ],
    ['the same words written with wide letters', 'I like tea', '\uFF29 like \uFF54\uFF45\uFF41'],
    ['one word more in four', 'I prefer dark mode', 'I prefer dark mode always'],
    [
      'the same words in another order',
      'blue is my favourite colour',
      'my favourite colour is blue',
    ],
    ['one word only that is the same', 'Tea', 'tea!'],
  ])('says so of %s', (_why, a, b) => {
    expect(similarWords(a, b)).toBe(true);
    expect(similarWords(b, a)).toBe(true);
  });

  it.each([
    ['two memories that share half of their words', 'I like tea', 'I like coffee'],
    [
      'a short memory and a longer one that holds it',
      'I like tea',
      'I like tea but not in the morning',
    ],
    ['two short memories with different words', 'tea', 'coffee'],
    [
      'two memories that share three words of seven',
      'my sister lives in Paris',
      'my brother lives in Rome',
    ],
    ['a memory and nothing', 'I like tea', ''],
    ['two memories of signs only', '\u{1F600}', '\u{1F622}'],
    ['two memories of nothing', '', ''],
  ])('does not say so of %s', (_why, a, b) => {
    expect(similarWords(a, b)).toBe(false);
    expect(similarWords(b, a)).toBe(false);
  });

  it('wants three different words in each before the share of their words counts', () => {
    expect(similarWords('cat sleeps', 'sleeps cat')).toBe(false);
    expect(similarWords('my cat sleeps', 'sleeps my cat')).toBe(true);
  });

  it('draws the line at three of four of all the different words', () => {
    expect(similarWords('alpha beta gamma', 'alpha beta gamma delta')).toBe(true);
    expect(similarWords('alpha beta gamma', 'alpha beta gamma delta epsilon')).toBe(false);
    expect(
      similarWords('alpha beta gamma delta epsilon', 'alpha beta gamma delta epsilon zeta eta'),
    ).toBe(false);
  });

  it('keeps the marks of a word in the word', () => {
    expect(
      similarWords(
        '\u0928\u092E\u0938\u094D\u0924\u0947 \u0926\u0941\u0928\u093F\u092F\u093E',
        '\u0926\u0941\u0928\u093F\u092F\u093E \u0928\u092E\u0938\u094D\u0924\u0947',
      ),
    ).toBe(false);
    expect(
      similarWords(
        '\u0928\u092E\u0938\u094D\u0924\u0947 \u0926\u0941\u0928\u093F\u092F\u093E \u0905\u091A\u094D\u091B\u093E',
        '\u0905\u091A\u094D\u091B\u093E \u0926\u0941\u0928\u093F\u092F\u093E \u0928\u092E\u0938\u094D\u0924\u0947',
      ),
    ).toBe(true);
  });

  property(
    'is symmetric and holds for a text and itself, whatever the text is',
    (random: Random) => {
      const words = [
        'tea',
        'coffee',
        'blue',
        'dog',
        'Rex',
        'I',
        'like',
        'my',
        'is',
        'Paris',
        '1999',
      ];
      const text = (): string =>
        Array.from({ length: random.int(0, 8) }, () => random.pick(words)).join(
          random.pick([' ', '  ', ', ']),
        );
      const a = text();
      const b = text();
      expect(similarWords(a, b)).toBe(similarWords(b, a));
      if (/[A-Za-z0-9]/.test(a)) expect(similarWords(a, a)).toBe(true);
    },
  );
});

describe('lookAlikes: the pairs of memories that the page points out', () => {
  it('pairs the memories that use nearly the same words, the older of each pair first, and none that differ', () => {
    const pairs = named([
      say('aaaaaaaa', 'I prefer dark mode always', 3_000),
      say('bbbbbbbb', 'I like tea', 2_000),
      say('cccccccc', 'I prefer dark mode', 1_000),
      say('dddddddd', 'I like coffee', 4_000),
    ]);
    expect(pairs).toEqual([{ older: 'cccccccc', newer: 'aaaaaaaa' }]);
  });

  it('puts a pair of the same time in the order of the ids, and the newest pairs first', () => {
    const pairs = named([
      say('id-b-old', 'water the plants on monday', 10),
      say('id-a-old', 'water the plants on monday.', 10),
      say('id-c-new', 'my dog is called Rex', 50),
      say('id-d-new', 'my dog is called rex!', 60),
    ]);
    expect(pairs).toEqual([
      { older: 'id-c-new', newer: 'id-d-new' },
      { older: 'id-a-old', newer: 'id-b-old' },
    ]);
  });

  it('points out no more than the page shows, the latest first, for the longest list of the same memory', () => {
    const many = Array.from({ length: 500 }, (_, n) =>
      say(`memory-${String(n).padStart(4, '0')}`, `I like tea very much ${'word '.repeat(40)}`, n),
    );
    const pairs = named(many);
    expect(pairs).toHaveLength(10);
    expect(pairs[0]).toEqual({ older: 'memory-0498', newer: 'memory-0499' });
    expect(pairs[1]).toEqual({ older: 'memory-0497', newer: 'memory-0499' });
  });

  it('works through a long list of memories that are all different', () => {
    const different = Array.from({ length: 500 }, (_, n) =>
      say(
        `memory-${String(n).padStart(4, '0')}`,
        `${'alpha beta gamma delta '.repeat(5)} unique${n} other${n}`,
        n,
      ),
    );
    expect(named(different)).toEqual([]);
  });

  property(
    'never pairs a memory with itself or two memories twice, and the older is the older',
    (random: Random) => {
      const texts = [
        'I like tea',
        'i like tea.',
        'my dog is called Rex',
        'my dog is called rex',
        'blue',
        'Blue!',
        'water the plants',
      ];
      const items = Array.from({ length: random.int(0, 12) }, (_, n) =>
        say(`memory-${String(n).padStart(4, '0')}`, random.pick(texts), random.int(0, 5)),
      );
      const pairs = named(items);
      const at = new Map(items.map((item) => [item.id, item.at]));
      const seen = new Set<string>();
      for (const pair of pairs) {
        expect(pair.older).not.toBe(pair.newer);
        const key = [pair.older, pair.newer].sort().join('|');
        expect(seen.has(key)).toBe(false);
        seen.add(key);
        expect(at.get(pair.older) as number).toBeLessThanOrEqual(at.get(pair.newer) as number);
      }
      expect(pairs.length).toBeLessThanOrEqual(10);
    },
  );
});
