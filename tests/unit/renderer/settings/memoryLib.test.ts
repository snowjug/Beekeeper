import { describe, expect, it } from 'vitest';
import { MEMORY_REFUSALS, type MemoryItem, type MemoryRefusal } from '@shared/memory/types';
import {
  countCharacters,
  editRefusal,
  FORGET_ALL_WITHDRAWN,
  forgetAllRefusal,
  forgetRefusal,
  howLongAgo,
  isoOf,
  keyLostNote,
  leftoverWarning,
  newestFirst,
  oneLine,
  startFreshRefusal,
  typedNote,
} from '@renderer/settings/lib/memory';

const NOW = Date.UTC(2026, 11, 20, 12, 0, 0);
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

describe('howLongAgo', () => {
  it.each([
    [0, 'just now'],
    [59 * SECOND, 'just now'],
    [MINUTE, '1 minute ago'],
    [5 * MINUTE + 10 * SECOND, '5 minutes ago'],
    [59 * MINUTE + 59 * SECOND, '59 minutes ago'],
    [HOUR, '1 hour ago'],
    [2 * HOUR + 30 * MINUTE, '2 hours ago'],
    [23 * HOUR + 59 * MINUTE, '23 hours ago'],
    [DAY, 'yesterday'],
    [47 * HOUR, 'yesterday'],
    [2 * DAY, '2 days ago'],
    [29 * DAY + 23 * HOUR, '29 days ago'],
  ])('%d ms ago is "%s"', (span, words) => {
    expect(howLongAgo(NOW - span, NOW)).toBe(words);
  });

  it('says "just now" for a moment that is a little ahead of the clock', () => {
    expect(howLongAgo(NOW + 5 * MINUTE, NOW)).toBe('just now');
  });

  it('gives the date once it is a month ago or more', () => {
    const words = howLongAgo(NOW - 40 * DAY, NOW);
    expect(words).toContain('2026');
    expect(words).not.toContain('ago');
  });
});

describe('isoOf', () => {
  it('gives the moment for the dateTime of a time element', () => {
    expect(isoOf(NOW)).toBe('2026-12-20T12:00:00.000Z');
  });

  it.each([Number.NaN, 1e20, -1e20])('gives nothing for %s, which is no moment', (value) => {
    expect(isoOf(value)).toBeUndefined();
  });
});

describe('newestFirst', () => {
  const item = (id: string, createdAt: number, updatedAt: number): MemoryItem => ({
    id,
    version: 1,
    kind: 'note',
    text: id,
    createdAt,
    updatedAt,
  });

  it('puts the memory that was written last first, then the one that was made last, then by id', () => {
    const items = [
      item('mem-bbbb', 10, 50),
      item('mem-aaaa', 10, 50),
      item('mem-made-later', 20, 50),
      item('mem-edited', 5, 90),
      item('mem-oldest', 1, 1),
    ];
    const before = items.map((one) => one.id);

    expect(newestFirst(items).map((one) => one.id)).toEqual([
      'mem-edited',
      'mem-made-later',
      'mem-aaaa',
      'mem-bbbb',
      'mem-oldest',
    ]);
    expect(items.map((one) => one.id)).toEqual(before);
  });
});

describe('the words of a refusal', () => {
  it('has a sentence for every refusal that the memory can give, to both requests', () => {
    for (const reason of MEMORY_REFUSALS) {
      expect(forgetRefusal(reason)).toMatch(/\S{3,}/);
      expect(startFreshRefusal(reason)).toMatch(/\S{3,}/);
    }
  });

  it('says a thing of its own for each of the refusals that a person can do something about', () => {
    const words = new Set(MEMORY_REFUSALS.map((reason) => forgetRefusal(reason)));
    // Nine reasons have a sentence of their own; the rest (the memory is off, full, or the request was not valid) share one.
    expect(words.size).toBe(10);
    expect(forgetRefusal('stale')).toBe(
      'That changed in the meantime. The list is up to date now.',
    );
    expect(forgetRefusal('not-found')).toBe('That was already forgotten.');
    expect(forgetRefusal('private')).toBe(
      'Nothing is forgotten in a private session. Try again when it ends.',
    );
    expect(forgetRefusal('unknown-outcome')).toBe(
      'I am not sure that was forgotten. Check the list.',
    );
  });

  it('says in plain words, to both requests, that read-only mode is on and where it is turned off', () => {
    expect(forgetRefusal('read-only')).toBe(
      'Read-only mode is on (Settings > Guardian), so nothing was forgotten. Turn it off there and try again.',
    );
    expect(startFreshRefusal('read-only')).toBe(
      'Read-only mode is on (Settings > Guardian), so nothing was changed. Turn it off there and try again.',
    );
  });

  it('says only that it was not done for a reason that the memory gets later, instead of nothing', () => {
    const later = 'a-reason-that-is-added-later' as unknown as MemoryRefusal;
    expect(forgetRefusal(later)).toBe('That could not be done. Check the list.');
    expect(startFreshRefusal(later)).toBe('That could not be done. Check this page.');
  });
});

describe('the words of a refusal of an edit', () => {
  it('has a sentence for every refusal that the memory can give', () => {
    for (const reason of MEMORY_REFUSALS) expect(editRefusal(reason)).toMatch(/\S{3,}/);
  });

  it.each([
    [
      'secret',
      'That looks like a password, a PIN or a key. Beekeeper does not keep those, so nothing was changed. Take it out of the words and save again.',
    ],
    ['invalid', 'Keep it to one line of 300 characters at most.'],
    ['full', 'The memory file is full. Forget something first.'],
    ['stale', 'That changed in the meantime. The list is up to date now.'],
    ['not-found', 'That was already forgotten.'],
    ['private', 'Nothing is changed in a private session. Try again when it ends.'],
    [
      'read-only',
      'Read-only mode is on (Settings > Guardian), so nothing was changed. Turn it off there and try again.',
    ],
    ['locked', 'Beekeeper cannot open its memory, so nothing was changed.'],
    ['damaged', 'The memory file is damaged, so nothing was changed.'],
    [
      'unavailable',
      'Another program may be using the memory file, so nothing was changed. Try again in a moment.',
    ],
    [
      'write-failed',
      'The memory could not be saved, so nothing was changed. Try again in a moment.',
    ],
    ['unknown-outcome', 'I am not sure that was saved. Check the list.'],
  ] as const)('says %s in words of its own', (reason, words) => {
    expect(editRefusal(reason)).toBe(words);
  });

  it('says only that it was not done for a reason that the page is never refused with, and for one that the memory gets later', () => {
    const later = 'a-reason-that-is-added-later' as unknown as MemoryRefusal;
    const others: readonly MemoryRefusal[] = ['off', 'cancelled', 'held', later];
    for (const reason of others) {
      expect(editRefusal(reason)).toBe('That could not be done. Check the list.');
    }
  });

  it('is not a sentence of the other requests: an edit that was not saved is said as one, and a forget as a forget', () => {
    for (const reason of ['locked', 'damaged', 'unavailable', 'write-failed'] as const) {
      expect(editRefusal(reason)).not.toBe(forgetRefusal(reason));
      expect(forgetRefusal(reason)).toContain('nothing was forgotten');
      expect(editRefusal(reason)).toContain('nothing was changed');
    }
  });
});

describe('the words of a question that was withdrawn', () => {
  it('says that the memory changed while the user was deciding, that the question was closed, and what to do', () => {
    expect(FORGET_ALL_WITHDRAWN).toBe(
      'The memory changed while you were deciding, so the question was closed. The list is up to date now: forget all again if you still want to.',
    );
  });

  it('does not say that anything was forgotten, or was not: no request was made, and a change that the user made themselves can be the cause', () => {
    expect(FORGET_ALL_WITHDRAWN).not.toMatch(/forgotten/);
    expect(forgetAllRefusal('stale')).toContain('nothing was forgotten');
  });
});

describe('the words of a change that left an older copy of the memory file on the PC', () => {
  const COPY =
    'an older copy is still on this PC. Another program has an older version of the memory file open, so Beekeeper could not remove it yet. It is encrypted, and Beekeeper tries again at every change and when it starts.';

  it.each([
    ['Forgotten', `Forgotten, but ${COPY}`],
    ['Everything was forgotten', `Everything was forgotten, but ${COPY}`],
    ['Saved', `Saved, but ${COPY}`],
  ] as const)('says that %s, and then what stands, in the words of the bar', (done, words) => {
    expect(leftoverWarning(done)).toBe(words);
  });

  it('says that the change was made, and does not say that anything failed', () => {
    for (const done of ['Forgotten', 'Everything was forgotten', 'Saved'] as const) {
      const words = leftoverWarning(done);
      expect(words.startsWith(`${done}, but an older copy`)).toBe(true);
      expect(words).not.toMatch(/fail|could not (forget|save)|not forgotten|not saved/i);
    }
  });
});

describe('countCharacters', () => {
  it.each([
    ['', 0],
    ['my cat', 6],
    ['😀', 1],
    ['😀😀😀', 3],
    ['नमस्ते', 6],
    ['\u00e9', 1],
    ['e\u0301', 2],
  ])(
    'counts %j as %d characters: each code point is one, though a string may hold two units for it',
    (text, count) => {
      expect(countCharacters(text)).toBe(count);
    },
  );
});

describe('oneLine', () => {
  it.each([
    ['my cat is Mo', 'my cat is Mo'],
    ['my cat\nis Mo', 'my cat is Mo'],
    ['my cat\r\nis Mo', 'my cat is Mo'],
    ['my cat\ris Mo', 'my cat is Mo'],
    ['my cat\n\n\nis Mo', 'my cat is Mo'],
    ['my cat\u2028is Mo\u2029and old', 'my cat is Mo and old'],
    ['\nmy cat\n', ' my cat '],
  ])('writes %j as %j', (text, line) => {
    expect(oneLine(text)).toBe(line);
  });
});

describe('the words about a memory that is kept under a key', () => {
  it('tells what the memory of the browser is used for, and nothing of a memory that has no key or a key that the page does not know', () => {
    expect(typedNote('default_browser')).toBe(
      'Sets the browser that Beekeeper opens for “my browser”',
    );
    expect(typedNote(undefined)).toBeNull();
    expect(typedNote('a_key_of_a_later_version')).toBeNull();
    expect(typedNote('')).toBeNull();
  });

  it('says that words which no longer state the browser are no longer used for it', () => {
    expect(keyLostNote('default_browser')).toBe(
      'These words no longer say your browser, so Beekeeper no longer uses this memory for it.',
    );
  });

  it('says it of a key that the page does not know too, without the name of the key, and not as the words about the browser', () => {
    const words = keyLostNote('a_key_of_a_later_version');
    expect(words).toBe(
      'These words no longer say what this memory was used for, so Beekeeper no longer uses it for that.',
    );
    expect(words).not.toContain('a_key_of_a_later_version');
    expect(words).not.toBe(keyLostNote('default_browser'));
  });
});
