import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { recall, type Recalled } from '@main/memory/recall';
import type { MemoryItem } from '@shared/memory/types';
import { property, Random } from '../../support/property';

const ROOT = resolve(__dirname, '..', '..', '..', '..');

const id = (n: number): string => `mem-${String(n).padStart(4, '0')}`;

function m(n: number, text: string, extra: Partial<MemoryItem> = {}): MemoryItem {
  return { id: id(n), version: 1, kind: 'note', text, createdAt: 0, updatedAt: 0, ...extra };
}

const typed = (n: number, key: string, text: string): MemoryItem =>
  m(n, text, { kind: 'preference', key, value: 'Edge' });

const ids = (result: Recalled): string[] => result.items.map((item) => item.id);

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    Object.freeze(value);
    for (const inner of Object.values(value as Record<string, unknown>)) deepFreeze(inner);
  }
  return value;
}

describe('recall', () => {
  describe('what a memory has to share with the request', () => {
    it('gives a memory that has one word of the request, and drops the one that has none', () => {
      const result = recall(
        [m(1, 'I prefer Edge as my browser'), m(2, 'tea with honey')],
        'which browser',
      );
      expect(ids(result)).toEqual([id(1)]);
      expect(result.dropped).toBe(1);
    });

    it('gives nothing, and counts every memory as dropped, when none has a word of the request', () => {
      const result = recall([m(1, 'tea with honey'), m(2, 'a walk at six')], 'browser');
      expect(result).toEqual({ items: [], dropped: 2 });
    });

    it('does not take the value of a typed memory for a word of its text', () => {
      const memory = m(1, 'tea with honey', {
        kind: 'preference',
        key: 'default_editor',
        value: 'Notepad',
      });
      expect(recall([memory], 'notepad')).toEqual({ items: [], dropped: 1 });
    });
  });

  describe('the weights', () => {
    const request = 'default browser alpha bravo charlie delta';
    const keyOnly = (n: number): MemoryItem => typed(n, 'default_browser', 'tea');
    const threeShared = (n: number): MemoryItem => m(n, 'alpha bravo charlie');

    it('counts one shared word, and that is enough for a memory to be given', () => {
      expect(ids(recall([m(1, 'alpha')], request))).toEqual([id(1)]);
    });

    it('puts a memory with two shared words before one with one', () => {
      expect(ids(recall([m(1, 'alpha'), m(2, 'alpha bravo')], request))).toEqual([id(2), id(1)]);
    });

    it('puts a memory with three shared words before one with two', () => {
      expect(ids(recall([m(1, 'alpha bravo'), threeShared(2)], request))).toEqual([id(2), id(1)]);
    });

    it('counts no more than three shared words: a memory with four ties with one that has three', () => {
      const four = m(2, 'alpha bravo charlie delta');
      expect(ids(recall([four, threeShared(1)], request))).toEqual([id(1), id(2)]);
    });

    it('counts a word that is twice in a memory once', () => {
      const result = recall([m(1, 'alpha alpha alpha alpha'), m(2, 'alpha bravo')], 'alpha bravo');
      expect(ids(result)).toEqual([id(2), id(1)]);
    });

    it('counts a key that has all its words in the request as much as three shared words', () => {
      expect(ids(recall([keyOnly(1), threeShared(2)], request))).toEqual([id(1), id(2)]);
      expect(ids(recall([keyOnly(2), threeShared(1)], request))).toEqual([id(1), id(2)]);
    });

    it('adds the key and the shared words: a key with one shared word comes before three shared words', () => {
      const keyed = typed(2, 'default_browser', 'alpha tea');
      expect(ids(recall([threeShared(1), keyed], request))).toEqual([id(2), id(1)]);
    });
  });

  describe('the key', () => {
    it('gives a memory for its key alone, when every word of the key is in the request', () => {
      const result = recall([typed(1, 'default_browser', 'tea')], 'open my default browser');
      expect(ids(result)).toEqual([id(1)]);
    });

    it('does not give it when a word of the key is not in the request', () => {
      const result = recall([typed(1, 'default_browser', 'tea')], 'open my browser');
      expect(result).toEqual({ items: [], dropped: 1 });
    });

    it('looks for the words of a key among every word of the request, the ones that say nothing as well', () => {
      expect(ids(recall([typed(1, 'go_to_folder', 'tea')], 'go to folder'))).toEqual([id(1)]);
    });

    it('takes a key without a separator for one word', () => {
      expect(ids(recall([typed(1, 'browser', 'tea')], 'browser'))).toEqual([id(1)]);
    });

    it.each(['', '_', '__', 'default__browser', '_browser', 'browser_'])(
      'does not give a memory for a key of %j that is empty or has an empty word',
      (key) => {
        expect(recall([m(1, 'tea', { key, value: 'x' })], 'default browser')).toEqual({
          items: [],
          dropped: 1,
        });
      },
    );

    it('does not give a memory for a key that no word of the request has', () => {
      expect(recall([typed(1, 'default_browser', 'tea')], 'weather today')).toEqual({
        items: [],
        dropped: 1,
      });
    });
  });

  describe('the words', () => {
    it.each([
      ['EDGE', 'edge'],
      ['edge', 'EDGE'],
      ['ÉCOLE', 'école'],
    ])('matches %s in the request with %s in the memory, without regard to case', (asked, kept) => {
      expect(ids(recall([m(1, `I use ${kept} daily`)], asked))).toEqual([id(1)]);
    });

    it.each([
      ['ＥＤＧＥ', 'edge'],
      ['edge', 'ＥＤＧＥ'],
      ['ﬁle', 'file'],
      ['cafe\u0301', 'café'],
      ['café', 'cafe\u0301'],
      ['２０２６', '2026'],
    ])('matches %s in the request with %s in the memory, as NFKC writes them', (asked, kept) => {
      expect(ids(recall([m(1, `I use ${kept} daily`)], asked))).toEqual([id(1)]);
    });

    it('takes a word for a run of letters and digits: a hyphen or a comma ends it', () => {
      expect(ids(recall([m(1, 'It is ms-edge, version two')], 'edge'))).toEqual([id(1)]);
      expect(ids(recall([m(1, 'It is windows11 pro')], 'windows11'))).toEqual([id(1)]);
    });

    it('does not take the letters of a word with digits for a word of their own', () => {
      expect(recall([m(1, 'It is windows11 pro')], 'windows')).toEqual({ items: [], dropped: 1 });
    });

    it('keeps the marks of a word in it: a word of Hindi with its vowel signs is one word', () => {
      const result = recall([m(1, 'मुझे हिन्दी पसंद है'), m(2, 'चाय पसंद है')], 'हिन्दी');
      expect(ids(result)).toEqual([id(1)]);
    });

    it('does not take a word of one character for a word', () => {
      expect(recall([m(1, 'x marks the spot')], 'x')).toEqual({ items: [], dropped: 1 });
    });

    it('takes a word of two characters for a word', () => {
      expect(ids(recall([m(1, 'the tv is in the lounge')], 'tv'))).toEqual([id(1)]);
    });

    it('does not take a letter of the planes beyond the first, which is two UTF-16 units, for two characters', () => {
      const rare = '\u{20000}';
      expect(rare).toHaveLength(2);
      expect(recall([m(1, `the ${rare} sign`)], rare)).toEqual({ items: [], dropped: 1 });
      expect(ids(recall([m(1, `the ${rare}${rare} sign`)], `${rare}${rare}`))).toEqual([id(1)]);
    });

    it.each(['not', 'no', 'never', "don't", "isn't", "won't"])(
      'counts %s, which is a negation, as a word: it is the memory that tells it',
      (negation) => {
        const result = recall([m(1, `I ${negation} use Chrome`), m(2, 'I like Edge')], negation);
        expect(ids(result)).toEqual([id(1)]);
      },
    );

    it.each([
      'an',
      'the',
      'my',
      'me',
      'is',
      'are',
      'to',
      'of',
      'and',
      'or',
      'for',
      'in',
      'on',
      'it',
      'its',
    ])('does not count %s, which says nothing of what a memory is about', (word) => {
      const result = recall([m(1, `plain ${word} words`), m(2, 'zebra stripes')], `${word} zebra`);
      expect(ids(result)).toEqual([id(2)]);
      expect(result.dropped).toBe(1);
    });
  });

  describe('the order', () => {
    it('puts the memory with the highest score first', () => {
      const result = recall(
        [m(1, 'alpha'), m(2, 'alpha bravo charlie'), m(3, 'alpha bravo')],
        'alpha bravo charlie',
      );
      expect(ids(result)).toEqual([id(2), id(3), id(1)]);
    });

    it('puts memories with the same score in the order of their ids', () => {
      const memories = [m(3, 'alpha one'), m(1, 'alpha two'), m(2, 'alpha three')];
      expect(ids(recall(memories, 'alpha'))).toEqual([id(1), id(2), id(3)]);
    });

    it('compares ids by their characters: not as numbers, and not by a locale', () => {
      const names = ['a0000002', 'B0000001', '9000000a', 'a0000001', '10000000'];
      const memories = names.map((name) => ({ ...m(1, 'alpha'), id: name }));
      expect(ids(recall(memories, 'alpha'))).toEqual([
        '10000000',
        '9000000a',
        'B0000001',
        'a0000001',
        'a0000002',
      ]);
    });

    it('gives the same eight of nine equal matches in whatever order they come', () => {
      const memories = Array.from({ length: 9 }, (_unused, n) => m(n + 1, 'a memory of tea'));
      const orders: MemoryItem[][] = [memories, [...memories].reverse()];
      for (let shift = 1; shift < 9; shift += 1) {
        orders.push([...memories.slice(shift), ...memories.slice(0, shift)]);
      }
      const random = new Random(20261220);
      for (let run = 0; run < 50; run += 1) {
        const order = [...memories];
        for (let at = order.length - 1; at > 0; at -= 1) {
          const other = random.int(0, at);
          [order[at], order[other]] = [order[other] as MemoryItem, order[at] as MemoryItem];
        }
        orders.push(order);
      }
      for (const order of orders) {
        expect(recall(order, 'tea')).toEqual({ items: memories.slice(0, 8), dropped: 1 });
      }
    });
  });

  describe('the caps', () => {
    const nine = Array.from({ length: 9 }, (_unused, n) => m(n + 1, 'a memory of tea'));

    it('gives eight memories at most, when it is not told otherwise', () => {
      const result = recall(nine, 'tea');
      expect(result.items).toHaveLength(8);
      expect(result.dropped).toBe(1);
    });

    it('gives as many memories at most as it is told', () => {
      expect(recall(nine, 'tea', { maxItems: 3 })).toEqual({ items: nine.slice(0, 3), dropped: 6 });
      expect(recall(nine, 'tea', { maxItems: 9 }).items).toHaveLength(9);
    });

    it('gives nothing when it is told to give no memory, or fewer than none', () => {
      expect(recall(nine, 'tea', { maxItems: 0 })).toEqual({ items: [], dropped: 9 });
      expect(recall(nine, 'tea', { maxItems: -1 })).toEqual({ items: [], dropped: 9 });
    });

    it('takes a number of memories that is not whole for the whole number below it', () => {
      expect(recall(nine, 'tea', { maxItems: 2.9 }).items).toHaveLength(2);
    });

    it('gives any number of memories when the number is infinite', () => {
      const many = Array.from({ length: 30 }, (_unused, n) => m(n + 1, 'a memory of tea'));
      expect(recall(many, 'tea', { maxItems: Infinity }).items).toHaveLength(30);
    });

    it.each([Number.NaN, undefined])('gives eight memories when it is told %s', (maxItems) => {
      expect(recall(nine, 'tea', { maxItems }).items).toHaveLength(8);
    });

    it('gives memories that make 1200 characters at most, when it is not told otherwise', () => {
      const long = Array.from({ length: 4 }, (_unused, n) => m(n + 1, `tea ${'x'.repeat(396)}`));
      expect(long.every((memory) => memory.text.length === 400)).toBe(true);
      expect(recall(long, 'tea')).toEqual({ items: long.slice(0, 3), dropped: 1 });
    });

    it('does not give a memory that would pass the characters by one', () => {
      const first = m(1, `tea ${'x'.repeat(596)}`);
      const second = m(2, `tea ${'x'.repeat(597)}`);
      expect(first.text).toHaveLength(600);
      expect(second.text).toHaveLength(601);
      expect(recall([first, second], 'tea')).toEqual({ items: [first], dropped: 1 });
      expect(recall([first, second], 'tea', { maxChars: 1201 }).items).toHaveLength(2);
    });

    it('gives as many characters at most as it is told', () => {
      const long = Array.from({ length: 4 }, (_unused, n) => m(n + 1, `tea ${'x'.repeat(396)}`));
      expect(recall(long, 'tea', { maxChars: 800 })).toEqual({
        items: long.slice(0, 2),
        dropped: 2,
      });
      expect(recall(long, 'tea', { maxChars: 799 })).toEqual({
        items: long.slice(0, 1),
        dropped: 3,
      });
    });

    it('stops at the first memory that would pass the characters, and does not go on to a shorter one', () => {
      const memories = [
        m(1, `tea ${'x'.repeat(496)}`),
        m(2, `tea ${'x'.repeat(796)}`),
        m(3, 'tea'),
      ];
      const result = recall(memories, 'tea', { maxChars: 1000 });
      expect(ids(result)).toEqual([id(1)]);
      expect(result.dropped).toBe(2);
    });

    it('passes over a memory that is longer than all the characters that may be given, and goes on', () => {
      const memories = [m(1, 'tea'), m(2, `tea ${'x'.repeat(1500)}`), m(3, 'tea with honey')];
      const result = recall(memories, 'tea');
      expect(ids(result)).toEqual([id(1), id(3)]);
      expect(result.dropped).toBe(1);
    });

    it('passes over a memory that is as long as the characters allowed plus one, and not one that is as long as they are', () => {
      const exact = m(1, `tea ${'x'.repeat(196)}`);
      const over = m(2, `tea ${'x'.repeat(197)}`);
      expect(exact.text).toHaveLength(200);
      expect(recall([over, exact], 'tea', { maxChars: 200 })).toEqual({
        items: [exact],
        dropped: 1,
      });
    });

    it('counts the characters as `text.length` does: a character of the planes beyond the first is two', () => {
      const memories = Array.from({ length: 4 }, (_unused, n) =>
        m(n + 1, `tea ${'\u{1f41d}'.repeat(198)}`),
      );
      expect(memories.every((memory) => memory.text.length === 400)).toBe(true);
      expect(recall(memories, 'tea')).toEqual({ items: memories.slice(0, 3), dropped: 1 });
    });

    it('gives nothing when it is told to give no characters, for every memory is longer', () => {
      expect(recall(nine, 'tea', { maxChars: 0 })).toEqual({ items: [], dropped: 9 });
      expect(recall(nine, 'tea', { maxChars: -5 })).toEqual({ items: [], dropped: 9 });
    });

    it('takes the characters that are not a number for 1200', () => {
      const long = Array.from({ length: 4 }, (_unused, n) => m(n + 1, `tea ${'x'.repeat(396)}`));
      expect(recall(long, 'tea', { maxChars: Number.NaN }).items).toHaveLength(3);
      expect(recall(long, 'tea', { maxChars: Infinity }).items).toHaveLength(4);
    });

    it('never cuts a text: what it gives is the memories that it was given', () => {
      const memories = [m(1, 'tea with honey'), m(2, 'tea with lemon')];
      const result = recall(memories, 'tea');
      expect(result.items[0]).toBe(memories[0]);
      expect(result.items[1]).toBe(memories[1]);
    });
  });

  describe('what it gives nothing for', () => {
    it('gives nothing when it has no memory, and has dropped none', () => {
      expect(recall([], 'tea')).toEqual({ items: [], dropped: 0 });
    });

    it.each(['', '   ', '\n\t', '?!...', '— –'])(
      'gives nothing for the request %j, which has no word',
      (request) => {
        expect(recall([m(1, 'tea with honey'), m(2, 'alpha')], request)).toEqual({
          items: [],
          dropped: 2,
        });
      },
    );

    it('gives nothing for a request of words that say nothing, even for a key made of them', () => {
      const memory = m(1, 'the my is of', { kind: 'preference', key: 'is_of', value: 'x' });
      expect(recall([memory], 'the my is of')).toEqual({ items: [], dropped: 1 });
    });

    it('gives nothing for a request of words of one character', () => {
      expect(recall([m(1, 'x y z')], 'x y z')).toEqual({ items: [], dropped: 1 });
    });
  });

  describe('what it is given', () => {
    const memories = [
      m(2, 'tea with honey'),
      m(1, 'tea at six'),
      typed(3, 'default_browser', 'my browser'),
    ];

    it('does not touch the memories, or the list of them', () => {
      const frozen = deepFreeze(structuredClone(memories));
      const before = JSON.stringify(frozen);
      const result = recall(frozen, 'tea default browser');
      expect(ids(result)).toEqual([id(3), id(1), id(2)]);
      expect(JSON.stringify(frozen)).toBe(before);
    });

    it('gives the same answer when it is asked twice', () => {
      expect(recall(memories, 'tea default browser')).toEqual(
        recall(memories, 'tea default browser'),
      );
    });

    it.each([
      ['no list', null],
      ['nothing', undefined],
      ['a number', 42],
      ['an object that is no list', {}],
      ['a list of nothing', [null]],
      ['a list of objects with no text', [{}]],
      ['a memory with a text that is no text', [{ text: 5 }]],
      ['a text', 'tea'],
    ])('does not throw, and gives nothing, when the memories are %s', (_what, hostile) => {
      expect(recall(hostile as unknown as MemoryItem[], 'tea')).toEqual({ items: [], dropped: 0 });
    });

    it.each([
      ['no request', undefined],
      ['a number', 5],
      ['an object', {}],
    ])('does not throw, and gives nothing, when the request is %s', (_what, hostile) => {
      expect(recall(memories, hostile as unknown as string)).toEqual({ items: [], dropped: 0 });
    });

    it('does not throw, and gives nothing, when the options are not an object', () => {
      const result = recall(memories, 'tea', null as unknown as undefined);
      expect(result).toEqual({ items: [], dropped: 0 });
    });
  });

  describe('for any memories and any request', () => {
    const WORDS = [
      'edge',
      'chrome',
      'browser',
      'tea',
      'coffee',
      'not',
      'never',
      'default',
      'folder',
      'work',
      'home',
      'the',
      'my',
      'is',
      'to',
      'zebra',
      'x',
      '11',
      'ＥＤＧＥ',
      'Café',
      'cafe\u0301',
      'हिन्दी',
    ];
    const KEYS = ['default_browser', 'default_editor', 'home_city', 'go_to_folder', 'browser'];
    const STOP = [
      'a',
      'an',
      'the',
      'my',
      'i',
      'me',
      'is',
      'are',
      'to',
      'of',
      'and',
      'or',
      'for',
      'in',
      'on',
      'it',
      'its',
    ];

    /** The same rules written out once more and in the plainest way, to hold the module to. */
    function oracleWords(text: string): string[] {
      const found = new Set<string>();
      for (const match of text
        .normalize('NFKC')
        .toLowerCase()
        .matchAll(/[\p{L}\p{M}\p{N}]+/gu)) {
        if ([...match[0]].length >= 2) found.add(match[0]);
      }
      return [...found];
    }

    function oracleScore(item: MemoryItem, request: string): number {
      const all = oracleWords(request);
      const counted = all.filter((word) => !STOP.includes(word));
      if (counted.length === 0) return 0;
      const inText = new Set(oracleWords(item.text));
      const shared = counted.filter((word) => inText.has(word)).length;
      const keyed =
        item.key !== undefined && item.key.split('_').every((word) => all.includes(word));
      return (keyed ? 6 : 0) + 2 * Math.min(3, shared);
    }

    function someText(random: Random): string {
      const words = random.list(1, 30, () => random.pick(WORDS));
      const padding = random.chance(0.15) ? ` ${'q'.repeat(random.int(0, 400))}` : '';
      return words.join(' ') + padding;
    }

    function someMemories(random: Random): MemoryItem[] {
      const numbers = new Set<number>();
      const count = random.int(0, 40);
      while (numbers.size < count) numbers.add(random.int(0, 99999));
      return [...numbers].map((n) => {
        const text = someText(random);
        return random.chance(0.25)
          ? m(n, text, { kind: 'preference', key: random.pick(KEYS), value: 'x' })
          : m(n, text);
      });
    }

    function shuffled<T>(random: Random, list: readonly T[]): T[] {
      const copy = [...list];
      for (let at = copy.length - 1; at > 0; at -= 1) {
        const other = random.int(0, at);
        [copy[at], copy[other]] = [copy[other] as T, copy[at] as T];
      }
      return copy;
    }

    property(
      'answers as the plain rules say, whatever the order of the memories and the caps',
      (random) => {
        const memories = someMemories(random);
        const request = someText(random);
        const maxItems = random.chance(0.3) ? undefined : random.int(0, 10);
        const maxChars = random.chance(0.3) ? undefined : random.int(0, 600);
        const options = {
          ...(maxItems === undefined ? {} : { maxItems }),
          ...(maxChars === undefined ? {} : { maxChars }),
        };
        const before = JSON.stringify(memories);

        const result = recall(memories, request, options);
        expect(JSON.stringify(memories)).toBe(before);

        // The same answer for any order of the same memories.
        const again = recall(shuffled(random, memories), request, options);
        expect(ids(again)).toEqual(ids(result));
        expect(again.dropped).toBe(result.dropped);

        // Every memory is given or dropped.
        expect(result.items.length + result.dropped).toBe(memories.length);

        // At most as many memories and characters as the caps allow.
        expect(result.items.length).toBeLessThanOrEqual(maxItems ?? 8);
        const chars = result.items.reduce((sum, item) => sum + item.text.length, 0);
        expect(chars).toBeLessThanOrEqual(maxChars ?? 1200);

        // Every memory given scores 2 or more, by the plain rules.
        for (const item of result.items)
          expect(oracleScore(item, request)).toBeGreaterThanOrEqual(2);

        // What is given is a prefix of the whole ranking, without the memories that are too long on their own.
        const ranking = memories
          .filter((item) => oracleScore(item, request) >= 2)
          .sort(
            (a, b) => oracleScore(b, request) - oracleScore(a, request) || (a.id < b.id ? -1 : 1),
          );
        const whole = recall(memories, request, { maxItems: Infinity, maxChars: Infinity });
        expect(ids(whole)).toEqual(ranking.map((item) => item.id));
        const fitting = ranking.filter((item) => item.text.length <= (maxChars ?? 1200));
        expect(ids(result)).toEqual(fitting.slice(0, result.items.length).map((item) => item.id));

        // It stops for a reason: the memories are all given, or the cap of memories is reached, or the next would pass the characters.
        const next = fitting[result.items.length];
        if (next !== undefined) {
          const full = result.items.length >= (maxItems ?? 8);
          expect(full || chars + next.text.length > (maxChars ?? 1200)).toBe(true);
        }

        // What it gives, it gives again.
        const second = recall(result.items, request, options);
        expect(ids(second)).toEqual(ids(result));
        expect(second.dropped).toBe(0);
      },
    );
  });

  describe('how long it takes', () => {
    it('takes less than two seconds of processor time to answer 100 requests over 500 memories of 300 characters', () => {
      // Loose on purpose: it is here to catch a recall that has become quadratic, not to measure (scripts/bench-memory-recall.mjs does),
      // and the processor time of this process does not grow with the load of a machine that is busy with other things.
      const random = new Random(20261220);
      const words = Array.from({ length: 800 }, (_unused, n) => `word${n}x${random.int(0, 99)}`);
      const sentence = (): string => {
        let text = '';
        while (text.length < 300) text += `${random.pick(words)} `;
        return text.slice(0, 300).trimEnd().padEnd(300, 'x');
      };
      const memories = Array.from({ length: 500 }, (_unused, n) =>
        random.chance(0.15)
          ? m(n + 1, sentence(), { kind: 'preference', key: 'default_browser', value: 'Edge' })
          : m(n + 1, sentence()),
      );
      const requests = Array.from(
        { length: 100 },
        () => `open my default browser ${random.list(2, 6, () => random.pick(words)).join(' ')}`,
      );
      const before = process.cpuUsage();
      let given = 0;
      for (const request of requests) given += recall(memories, request).items.length;
      const used = process.cpuUsage(before);
      expect(given).toBeGreaterThan(0);
      expect((used.user + used.system) / 1000).toBeLessThan(2000);
    });
  });

  describe('the benchmark', () => {
    const script = resolve(ROOT, 'scripts', 'bench-memory-recall.mjs');

    it('runs the real source and says the seed, the machine, and p50, p95 and max of one recall', () => {
      const run = spawnSync(
        process.execPath,
        [script, '--items', '30', '--queries', '8', '--warmup', '2', '--seed', '7'],
        { cwd: ROOT, encoding: 'utf8', timeout: 120_000 },
      );
      expect(run.status, run.stderr).toBe(0);
      expect(run.stdout).toContain('30 memories of 300 characters, 8 requests, seed 7');
      expect(run.stdout).toContain(`machine: ${process.platform} `);
      expect(run.stdout).toMatch(/recall: p50 [\d.]+ ms, p95 [\d.]+ ms, max [\d.]+ ms/);
      expect(run.stdout).toMatch(/processor time: p50 [\d.]+ ms, p95 [\d.]+ ms, max [\d.]+ ms/);
    });

    it('stops with a message, and does not run, for an option that it does not know', () => {
      const run = spawnSync(process.execPath, [script, '--bogus', '1'], {
        cwd: ROOT,
        encoding: 'utf8',
        timeout: 120_000,
      });
      expect(run.status).toBe(2);
      expect(run.stderr).toContain('Usage: node scripts/bench-memory-recall.mjs');
    });

    it('can run the module because the module has no import that is more than a type', () => {
      const source = readFileSync(resolve(ROOT, 'src', 'main', 'memory', 'recall.ts'), 'utf8');
      const imports = source
        .split('\n')
        .filter((line) => /^\s*(?:import|export\b.*\bfrom)\b/.test(line));
      expect(imports.length).toBeGreaterThan(0);
      for (const line of imports) expect(line).toMatch(/^import type /);
    });
  });
});
