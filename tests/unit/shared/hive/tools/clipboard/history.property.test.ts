import {
  addItem,
  clearItems,
  expireItems,
  orderedItems,
  pinItem,
  removeItem,
} from '@shared/hive/tools/clipboard/history';
import { CLIPBOARD_LIMITS, type ClipboardItem } from '@shared/hive/tools/clipboard/item';
import { property } from '../../../../support/property';

const NOW = Date.UTC(2026, 11, 21, 12, 0, 0);
const WORDS = [
  'a',
  'b',
  'c',
  'd',
  'e',
  'hello',
  'https://x.y',
  'me@x.y',
  '42',
  'C:\\f',
  'long text here',
];

/** A plain check: the matchers of the runner cost more than the thing that is checked, over thousands of steps. */
function holds(condition: boolean, what: string): void {
  if (!condition) throw new Error(what);
}

property(
  'the history keeps its invariants through any run of copies, pins, removals and expiries',
  (random) => {
    let items: readonly ClipboardItem[] = [];
    let clock = NOW;
    let serial = 0;
    const steps = random.int(1, 120);
    for (let step = 0; step < steps; step += 1) {
      const roll = random.next();
      clock += random.int(0, 3 * 3_600_000);
      if (roll < 0.6) {
        serial += 1;
        const text = random.chance(0.5)
          ? random.pick(WORDS)
          : `${random.pick(WORDS)} ${String(random.int(0, 70))}`;
        items = addItem(items, {
          id: `n${String(serial)}`,
          text,
          at: clock,
          app: random.chance(0.8) ? 'notepad' : null,
        }).items;
      } else if (roll < 0.75) {
        const target = items[random.int(0, Math.max(0, items.length - 1))];
        if (target !== undefined) {
          const result = pinItem(items, target.id, random.chance());
          if (result.ok) items = result.items;
        }
      } else if (roll < 0.85) {
        const target = items[random.int(0, Math.max(0, items.length - 1))];
        if (target !== undefined) items = removeItem(items, target.id);
      } else if (roll < 0.99) {
        items = expireItems(items, clock);
      } else {
        items = clearItems(items);
      }

      holds(items.length <= CLIPBOARD_LIMITS.items, 'more items than the limit');
      holds(new Set(items.map((entry) => entry.text)).size === items.length, 'a text twice');
      holds(new Set(items.map((entry) => entry.id)).size === items.length, 'an id twice');
      holds(
        items.filter((entry) => entry.pinned).length <= CLIPBOARD_LIMITS.pinned,
        'more pinned than the limit',
      );
      for (let index = 1; index < items.length; index += 1) {
        holds((items[index - 1]?.at ?? 0) >= (items[index]?.at ?? 0), 'not newest first');
      }
      const shown = orderedItems(items);
      holds(shown.length === items.length, 'the shown list lost an item');
      const firstUnpinned = shown.findIndex((entry) => !entry.pinned);
      holds(
        firstUnpinned < 0 || shown.slice(firstUnpinned).every((entry) => !entry.pinned),
        'a pinned item after one that is not',
      );
    }
    for (const entry of expireItems(items, clock)) {
      const age = clock - entry.at;
      holds(
        age <= (entry.pinned ? CLIPBOARD_LIMITS.pinnedTtlMs : CLIPBOARD_LIMITS.ttlMs),
        'an item that is too old was kept',
      );
    }
  },
  { runs: 150 },
);
