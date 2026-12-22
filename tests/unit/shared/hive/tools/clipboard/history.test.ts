import { describe, expect, it } from 'vitest';
import {
  addItem,
  clearItems,
  expireItems,
  mergeKept,
  orderedItems,
  pinItem,
  removeItem,
  searchItems,
} from '@shared/hive/tools/clipboard/history';
import { CLIPBOARD_LIMITS, type ClipboardItem } from '@shared/hive/tools/clipboard/item';

const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 11, 21, 12, 0, 0);

const make = (text: string, at: number, extra: Partial<ClipboardItem> = {}): ClipboardItem => ({
  id: `id-${text}`,
  text,
  at,
  app: 'notepad',
  pinned: false,
  kind: 'text',
  ...extra,
});

const texts = (items: readonly ClipboardItem[]): string[] => items.map((entry) => entry.text);

describe('addItem', () => {
  it('puts a new copy first, with its kind, its place and the time, not pinned', () => {
    const added = addItem([], { id: 'n1', text: 'https://example.com', at: NOW, app: 'chrome' });
    expect(added.item).toEqual({
      id: 'n1',
      text: 'https://example.com',
      at: NOW,
      app: 'chrome',
      pinned: false,
      kind: 'url',
    });
    expect(added.items).toEqual([added.item]);
  });

  it('keeps the newest first', () => {
    const first = addItem([], { id: '1', text: 'one', at: NOW, app: null });
    const second = addItem(first.items, { id: '2', text: 'two', at: NOW + 1, app: null });
    expect(texts(second.items)).toEqual(['two', 'one']);
  });

  it('does not repeat a text: the copy that was kept comes to the front again, with its id and its pin', () => {
    const items = [make('b', NOW - 2, { pinned: true }), make('a', NOW - 3)];
    const again = addItem(items, { id: 'fresh', text: 'a', at: NOW, app: 'edge' });
    expect(texts(again.items)).toEqual(['a', 'b']);
    expect(again.item).toEqual({ ...make('a', NOW), app: 'edge' });
    expect(again.item.id).toBe('id-a');
    expect(addItem(items, { id: 'x', text: 'b', at: NOW, app: null }).item.pinned).toBe(true);
  });

  it('never keeps more than the limit, and drops the oldest that is not pinned', () => {
    let items: readonly ClipboardItem[] = [];
    for (let index = 0; index < CLIPBOARD_LIMITS.items + 5; index += 1) {
      items = addItem(items, {
        id: `i${String(index)}`,
        text: `t${String(index)}`,
        at: NOW + index,
        app: null,
      }).items;
    }
    expect(items).toHaveLength(CLIPBOARD_LIMITS.items);
    expect(items[0]?.text).toBe(`t${String(CLIPBOARD_LIMITS.items + 4)}`);
    expect(texts(items)).not.toContain('t0');
    expect(texts(items)).not.toContain('t4');
    expect(texts(items)).toContain('t5');
  });

  it('never drops a pinned item to make room', () => {
    let items: readonly ClipboardItem[] = [make('keep me', NOW - 1_000, { pinned: true })];
    for (let index = 0; index < CLIPBOARD_LIMITS.items + 3; index += 1) {
      items = addItem(items, {
        id: `i${String(index)}`,
        text: `t${String(index)}`,
        at: NOW + index,
        app: null,
      }).items;
    }
    expect(items).toHaveLength(CLIPBOARD_LIMITS.items);
    expect(texts(items)).toContain('keep me');
  });

  it('changes nothing in the list that it was given', () => {
    const items = Object.freeze([Object.freeze(make('a', NOW))]);
    expect(() => addItem(items, { id: 'x', text: 'b', at: NOW + 1, app: null })).not.toThrow();
    expect(items).toHaveLength(1);
  });
});

describe('mergeKept', () => {
  it('puts what was kept on the disk under what is in memory, each in its own order', () => {
    const memory = [make('new 2', NOW), make('new 1', NOW - 1_000)];
    const disk = [make('old 2', NOW - 2 * HOUR), make('old 1', NOW - 3 * HOUR)];
    expect(texts(mergeKept(memory, disk, NOW))).toEqual(['new 2', 'new 1', 'old 2', 'old 1']);
  });

  it('keeps a text that is in both once: the item in memory, with the pin of either and the id that it has', () => {
    const memory = [make('same', NOW), make('only in memory', NOW - 1_000)];
    const disk = [
      make('same', NOW - HOUR, { pinned: true, id: 'from-disk' }),
      make('only on disk', NOW - 2 * HOUR),
    ];
    const merged = mergeKept(memory, disk, NOW);
    expect(texts(merged)).toEqual(['same', 'only in memory', 'only on disk']);
    expect(merged[0]).toMatchObject({ id: 'id-same', pinned: true, at: NOW });
    // Nothing that was pinned is unpinned by a merge.
    expect(
      mergeKept([make('same', NOW, { pinned: true })], [make('same', NOW - HOUR)], NOW)[0]?.pinned,
    ).toBe(true);
  });

  it('never keeps more than the limit, drops the oldest that is not pinned, and never drops a pinned item to make room', () => {
    const memory = Array.from({ length: CLIPBOARD_LIMITS.items }, (_unused, index) =>
      make(`memory ${String(index)}`, NOW - index),
    );
    const disk = [
      make('pinned on disk', NOW - 5 * HOUR, { pinned: true }),
      make('old on disk', NOW - 6 * HOUR),
    ];
    const merged = mergeKept(memory, disk, NOW);
    expect(merged).toHaveLength(CLIPBOARD_LIMITS.items);
    expect(texts(merged)).toContain('pinned on disk');
    expect(texts(merged)).not.toContain('old on disk');
    expect(texts(merged)).not.toContain(`memory ${String(CLIPBOARD_LIMITS.items - 1)}`);
  });

  /** As many pinned items as may be, newest first, the first of them copied then. */
  const pins = (prefix: string, at: number): ClipboardItem[] =>
    Array.from({ length: CLIPBOARD_LIMITS.pinned }, (_unused, index) =>
      make(`${prefix} ${String(index)}`, at - index, { pinned: true }),
    );
  const pinnedTexts = (items: readonly ClipboardItem[]): string[] =>
    texts(items.filter((entry) => entry.pinned));

  it('keeps no more pins than may be: those of the file stay, then the newest of memory, and a pin that is taken off takes no text', () => {
    const memory = pins('memory', NOW);
    const disk = pins('disk', NOW - HOUR).slice(2);
    const merged = mergeKept(memory, disk, NOW);
    expect(pinnedTexts(merged)).toEqual(['memory 0', 'memory 1', 'disk 2', 'disk 3', 'disk 4']);
    expect(texts(merged)).toEqual([...texts(memory), ...texts(disk)]);
    // A copy that lost its pin and has time left is not made new.
    expect(merged[2]).toEqual({ ...make('memory 2', NOW - 2), pinned: false });
  });

  it('counts a text that the file has pinned as pinned there, though memory holds it', () => {
    const memory = [make('new pin', NOW, { pinned: true }), make('disk 4', NOW - 1_000)];
    const merged = mergeKept(memory, pins('disk', NOW - HOUR), NOW);
    expect(pinnedTexts(merged)).toEqual(['disk 4', 'disk 0', 'disk 1', 'disk 2', 'disk 3']);
  });

  it('does not let what has expired take a place or a pin, in the file or in memory', () => {
    const week = CLIPBOARD_LIMITS.pinnedTtlMs;
    const memory = [make('pinned', NOW, { pinned: true }), make('old', NOW - 2 * 24 * HOUR)];
    const merged = mergeKept(memory, pins('expired', NOW - week - 1), NOW);
    expect(merged).toEqual([memory[0]]);
    // A pin of the file that has expired pins no copy of its text.
    const copy = [make('expired 0', NOW)];
    expect(mergeKept(copy, pins('expired', NOW - week - 1), NOW)).toEqual(copy);
  });

  it('keeps the time of a copy whose pin goes, so that it is not said to be new and goes when its day is over', () => {
    const merged = mergeKept(
      [make('pinned earlier today', NOW - 23 * HOUR, { pinned: true })],
      pins('disk', NOW - HOUR),
      NOW,
    );
    expect(merged[0]).toEqual(make('pinned earlier today', NOW - 23 * HOUR));
    expect(texts(expireItems(merged, NOW + 2 * HOUR))).not.toContain('pinned earlier today');
  });

  it('drops a copy whose pin goes when it is too old to be kept without it, and does not keep it for longer than a week', () => {
    const almostAWeek = NOW - CLIPBOARD_LIMITS.pinnedTtlMs + 1;
    const merged = mergeKept(
      [make('pinned in a long outage', almostAWeek, { pinned: true })],
      pins('disk', NOW),
      NOW,
    );
    expect(texts(merged)).toEqual(texts(pins('disk', NOW)));
    expect(pinnedTexts(merged)).toHaveLength(CLIPBOARD_LIMITS.pinned);
  });

  it('takes no room for fresh copies away for pins that expire in the same merge (c-adv 125109 F3)', () => {
    // Five pins of memory too old to stay without their pin lose it to the five of the file: they go, and must not have pushed copies out first.
    const oldPins = Array.from({ length: 5 }, (_, i) =>
      make(`old ${String(i)}`, NOW - 2 * CLIPBOARD_LIMITS.ttlMs - i, { pinned: true }),
    );
    const fresh = Array.from({ length: CLIPBOARD_LIMITS.items - 5 }, (_, i) =>
      make(`fresh ${String(i)}`, NOW - i - 1),
    );
    const disk = Array.from({ length: 5 }, (_, i) =>
      make(`disk ${String(i)}`, NOW - 3 * CLIPBOARD_LIMITS.ttlMs - i, { pinned: true }),
    );
    const merged = mergeKept([...fresh, ...oldPins], disk, NOW);
    expect(texts(merged)).toEqual([...texts(fresh), ...texts(disk)]);
  });

  it('changes nothing in the lists that it was given, and is the list of memory when the disk holds nothing', () => {
    const memory = Object.freeze([Object.freeze(make('a', NOW))]);
    const disk = Object.freeze([Object.freeze(make('b', NOW - HOUR))]);
    expect(texts(mergeKept(memory, disk, NOW))).toEqual(['a', 'b']);
    expect(mergeKept(memory, [], NOW)).toEqual(memory);
    expect(texts(mergeKept([], disk, NOW))).toEqual(['b']);
  });
});

describe('expireItems', () => {
  it('drops what was copied more than a day ago, and keeps what is not that old', () => {
    const items = [
      make('fresh', NOW - HOUR),
      make('edge', NOW - CLIPBOARD_LIMITS.ttlMs),
      make('stale', NOW - CLIPBOARD_LIMITS.ttlMs - 1),
    ];
    expect(texts(expireItems(items, NOW))).toEqual(['fresh', 'edge']);
  });

  it('keeps a pinned item longer, for a week, and not for ever', () => {
    const items = [
      make('pinned day', NOW - 2 * CLIPBOARD_LIMITS.ttlMs, { pinned: true }),
      make('pinned week', NOW - CLIPBOARD_LIMITS.pinnedTtlMs - 1, { pinned: true }),
    ];
    expect(texts(expireItems(items, NOW))).toEqual(['pinned day']);
  });

  it('returns the very same list when nothing expired', () => {
    const items = [make('a', NOW)];
    expect(expireItems(items, NOW)).toBe(items);
  });

  it('does not drop an item that is dated after now (a clock that was set back)', () => {
    expect(texts(expireItems([make('future', NOW + 5 * HOUR)], NOW))).toEqual(['future']);
  });
});

describe('orderedItems', () => {
  it('lists the pinned items first, and each group with the newest first', () => {
    const items = [
      make('c', NOW - 1),
      make('p2', NOW - 2, { pinned: true }),
      make('b', NOW - 3),
      make('p1', NOW - 4, { pinned: true }),
    ];
    expect(texts(orderedItems(items))).toEqual(['p2', 'p1', 'c', 'b']);
  });
});

describe('pinItem', () => {
  const items = [make('a', NOW), make('b', NOW - 1), make('c', NOW - 2)];

  it('pins and unpins one item by its id', () => {
    const pinned = pinItem(items, 'id-b', true);
    expect(pinned.ok && pinned.items.find((entry) => entry.id === 'id-b')?.pinned).toBe(true);
    const back = pinned.ok ? pinItem(pinned.items, 'id-b', false) : pinned;
    expect(back.ok && back.items.find((entry) => entry.id === 'id-b')?.pinned).toBe(false);
  });

  it('says so when the item is not there', () => {
    expect(pinItem(items, 'nope', true)).toEqual({ ok: false, reason: 'not-found' });
  });

  it('does not pin more than the limit, and still unpins and re-pins one that is pinned', () => {
    let current: readonly ClipboardItem[] = Array.from(
      { length: CLIPBOARD_LIMITS.pinned + 1 },
      (_u, index) => make(`p${String(index)}`, NOW - index),
    );
    for (let index = 0; index < CLIPBOARD_LIMITS.pinned; index += 1) {
      const result = pinItem(current, `id-p${String(index)}`, true);
      expect(result.ok).toBe(true);
      if (result.ok) current = result.items;
    }
    expect(pinItem(current, `id-p${String(CLIPBOARD_LIMITS.pinned)}`, true)).toEqual({
      ok: false,
      reason: 'too-many-pinned',
    });
    expect(pinItem(current, 'id-p0', true).ok).toBe(true);
    expect(pinItem(current, 'id-p0', false).ok).toBe(true);
  });
});

describe('removeItem and clearItems', () => {
  it('removes one item by its id and nothing else', () => {
    const items = [make('a', NOW), make('b', NOW - 1)];
    expect(texts(removeItem(items, 'id-a'))).toEqual(['b']);
    expect(removeItem(items, 'nope')).toBe(items);
  });

  it('clears all of them, pinned ones too', () => {
    expect(clearItems([make('a', NOW, { pinned: true })])).toEqual([]);
  });
});

describe('searchItems', () => {
  const items = [
    make('Invoice 2026 for Priya', NOW),
    make('priya@example.com', NOW - 1),
    make('Café menu', NOW - 2),
    make('something else', NOW - 3, { pinned: true }),
  ];

  it('finds the items that hold every word, whichever way they are cased', () => {
    expect(texts(searchItems(items, 'PRIYA'))).toEqual([
      'Invoice 2026 for Priya',
      'priya@example.com',
    ]);
    expect(texts(searchItems(items, 'invoice priya'))).toEqual(['Invoice 2026 for Priya']);
    expect(texts(searchItems(items, 'invoice nobody'))).toEqual([]);
  });

  it('finds a word with or without its accent', () => {
    expect(texts(searchItems(items, 'cafe'))).toEqual(['Café menu']);
    expect(texts(searchItems(items, 'café'))).toEqual(['Café menu']);
  });

  it('lists the pinned first, as the whole list is', () => {
    expect(texts(searchItems(items, 'e'))[0]).toBe('something else');
  });

  it('finds nothing for words that are nothing, and everything for none', () => {
    expect(searchItems(items, '   ')).toHaveLength(items.length);
    expect(searchItems(items, '')).toHaveLength(items.length);
  });
});
