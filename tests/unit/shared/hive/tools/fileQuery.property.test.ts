import { expect } from 'vitest';
import { describeFileQuery, matchesFileQuery, parseFileQuery } from '@shared/hive/tools/fileQuery';
import { property, TROUBLE, type Random } from '../../../support/property';

const NOW = new Date(2026, 10, 10, 15, 42, 0);

/** Words of the vocabulary of the parser, to put among the trouble: they are what makes a request odd. */
const VOCABULARY = [
  'find',
  'pdfs',
  'photos',
  'from',
  'last',
  'week',
  'month',
  'in',
  'downloads',
  'bigger',
  'than',
  '5',
  'mb',
  'named',
  'called',
  'folders',
  'files',
  'march',
  '2024',
  'older',
  'between',
  'and',
  'since',
  'before',
  'large',
  'huge',
  '.docx',
  '*.xlsx',
];

function request(random: Random): string {
  return random
    .list(0, 14, () => (random.chance(0.6) ? random.pick(VOCABULARY) : random.text(1, 8, TROUBLE)))
    .join(random.pick([' ', ' ', ' ', '  ', '\t']));
}

property(
  'a request is read, whatever it holds, to a few short words and sensible bounds',
  (random) => {
    const text = request(random);
    const query = parseFileQuery(text, NOW);
    expect(query.words.length, text).toBeLessThanOrEqual(8);
    for (const word of query.words) {
      expect(word.length, `${word} of ${text}`).toBeLessThanOrEqual(40);
      expect(word, text).toBe(word.toLowerCase());
      expect(/\s/.test(word), `${word} of ${text}`).toBe(false);
    }
    for (const extension of query.extensions)
      expect(extension.startsWith('.'), extension).toBe(true);
    if (query.modifiedAfter !== undefined && query.modifiedBefore !== undefined) {
      expect(query.modifiedAfter, text).toBeLessThan(query.modifiedBefore);
    }
    for (const bytes of [query.minBytes, query.maxBytes]) {
      if (bytes !== undefined) {
        expect(Number.isFinite(bytes) && bytes >= 0, `${String(bytes)} of ${text}`).toBe(true);
      }
    }
    // It can always be told back in words, and it never matches by accident what it cannot read.
    expect(describeFileQuery(query).length, text).toBeGreaterThan(0);
    expect(
      typeof matchesFileQuery(query, {
        name: random.text(0, 12),
        kind: random.pick(['file', 'folder'] as const),
        sizeBytes: random.int(0, 1_000_000_000),
        modifiedAt: random.int(0, 2_000_000_000_000),
      }),
    ).toBe('boolean');
  },
);

property(
  'the words of a name are found in a name that has them all, and in no name that lacks one',
  (random) => {
    // Words that the parser has no use for, so that they come back as they were written.
    const word = (): string => `q${random.text(5, 9, [...'abcdefghijklmnoprstuvwxz0123456789'])}`;
    const words = [...new Set(random.list(1, 3, word))];
    const query = parseFileQuery(`find ${words.join(' ')}`, NOW);
    expect(query.words).toEqual(words);

    const scrambled = random.pick([words, [...words].reverse()]);
    const name = `${scrambled.join(random.pick(['-', ' ', '_']))}.txt`.toUpperCase();
    const entry = { name, kind: 'file' as const, sizeBytes: 10, modifiedAt: NOW.getTime() };
    expect(matchesFileQuery(query, entry), name).toBe(true);

    const missing = random.int(0, words.length - 1);
    const lacking = words.filter((_word, index) => index !== missing).join('-');
    if (!lacking.toLowerCase().includes(words[missing] ?? '')) {
      expect(matchesFileQuery(query, { ...entry, name: `${lacking || 'x'}.txt` }), lacking).toBe(
        false,
      );
    }
  },
);
