/**
 * The items of the smart clipboard history (TO-04) and what is done to them: a copy is added, an item is pinned, removed or searched for, and what is too old is dropped. Every
 * function gives a new list and changes none that it was given. The list is kept newest first, in the order in which the copies were seen, and `orderedItems` is the order in which
 * it is shown (pinned items first).
 */
import { asMatched } from '../../../guardian/text';
import { CLIPBOARD_LIMITS, detectKind, type ClipboardItem } from './item';

type Limits = typeof CLIPBOARD_LIMITS;

export interface NewCopy {
  /** The id that a new item is given; a text that is kept already keeps the id that it has. */
  id: string;
  text: string;
  at: number;
  app: string | null;
}

/**
 * Puts a copy first. A text that is kept already is not kept twice: that item comes to the front again, with the new time and place and with its id and its pin. When more are kept than
 * the limit allows, the oldest that is not pinned goes: a pinned item is never dropped to make room.
 */
export function addItem(
  items: readonly ClipboardItem[],
  copy: NewCopy,
  limits: Limits = CLIPBOARD_LIMITS,
): { items: ClipboardItem[]; item: ClipboardItem } {
  const existing = items.find((entry) => entry.text === copy.text);
  const item: ClipboardItem =
    existing === undefined
      ? {
          id: copy.id,
          text: copy.text,
          at: copy.at,
          app: copy.app,
          pinned: false,
          kind: detectKind(copy.text),
        }
      : { ...existing, at: copy.at, app: copy.app };
  const kept = [item, ...items.filter((entry) => entry !== existing)];
  while (kept.length > limits.items) {
    const oldest = kept.findLastIndex((entry) => !entry.pinned);
    if (oldest < 0) break;
    kept.splice(oldest, 1);
  }
  return { items: kept, item };
}

/**
 * What was kept on the disk, put under what is in memory (the file was read after copies were already kept): a text that is in both is kept once, as the item in memory with the id that it has and the
 * pin of either; what has expired is left out; and no more are kept than the limit allows, the oldest that is not pinned going first. Each list may have as many pins as may be, so together they may have too
 * many: the pins of the file were made first and stay, then the newest of memory, and a pin over the limit goes. Its text keeps the time at which it was copied, so one that is more than a day old goes
 * with its pin: a copy is never made new, nor kept longer than it may be. Neither list is changed.
 */
export function mergeKept(
  memory: readonly ClipboardItem[],
  disk: readonly ClipboardItem[],
  now: number,
  limits: Limits = CLIPBOARD_LIMITS,
): ClipboardItem[] {
  const pinnedOnDisk = new Set(
    expireItems(disk, now, limits)
      .filter((entry) => entry.pinned)
      .map((entry) => entry.text),
  );
  const inMemory = new Set(memory.map((entry) => entry.text));
  const both = [
    ...memory.map((entry) =>
      !entry.pinned && pinnedOnDisk.has(entry.text) ? { ...entry, pinned: true } : entry,
    ),
    ...disk.filter((entry) => !inMemory.has(entry.text)),
  ];
  const alive = expireItems(both, now, limits);
  const overBudget = new Set(
    alive
      .filter((entry) => entry.pinned)
      .sort((a, b) => Number(pinnedOnDisk.has(b.text)) - Number(pinnedOnDisk.has(a.text)))
      .slice(limits.pinned),
  );
  const demoted = alive.map((entry) =>
    overBudget.has(entry) ? { ...entry, pinned: false } : entry,
  );
  // The pins over the limit, and what is too old without them, go before room is made: neither takes the room of a copy that stays.
  const kept = [...expireItems(demoted, now, limits)];
  while (kept.length > limits.items) {
    const oldest = kept.findLastIndex((entry) => !entry.pinned);
    if (oldest < 0) break;
    kept.splice(oldest, 1);
  }
  return kept;
}

/** What was copied more than a day ago is dropped, and a pinned item after a week. The very same list when nothing is. */
export function expireItems(
  items: readonly ClipboardItem[],
  now: number,
  limits: Limits = CLIPBOARD_LIMITS,
): readonly ClipboardItem[] {
  const alive = items.filter(
    (entry) => now - entry.at <= (entry.pinned ? limits.pinnedTtlMs : limits.ttlMs),
  );
  return alive.length === items.length ? items : alive;
}

/** The order in which items are shown: the pinned first, and each group with the newest first. */
export function orderedItems(items: readonly ClipboardItem[]): ClipboardItem[] {
  const byTime = (a: ClipboardItem, b: ClipboardItem): number => b.at - a.at;
  return [
    ...items.filter((entry) => entry.pinned).sort(byTime),
    ...items.filter((entry) => !entry.pinned).sort(byTime),
  ];
}

export type PinOutcome =
  { ok: true; items: ClipboardItem[] } | { ok: false; reason: 'not-found' | 'too-many-pinned' };

export function pinItem(
  items: readonly ClipboardItem[],
  id: string,
  pinned: boolean,
  limits: Limits = CLIPBOARD_LIMITS,
): PinOutcome {
  const target = items.find((entry) => entry.id === id);
  if (target === undefined) return { ok: false, reason: 'not-found' };
  if (pinned && !target.pinned && items.filter((entry) => entry.pinned).length >= limits.pinned) {
    return { ok: false, reason: 'too-many-pinned' };
  }
  return {
    ok: true,
    items: items.map((entry) => (entry === target ? { ...entry, pinned } : entry)),
  };
}

/** Without one item. The very same list when it is not there. */
export function removeItem(items: readonly ClipboardItem[], id: string): readonly ClipboardItem[] {
  return items.some((entry) => entry.id === id) ? items.filter((entry) => entry.id !== id) : items;
}

export function clearItems(_items: readonly ClipboardItem[]): ClipboardItem[] {
  return [];
}

/** The items that hold every word, in the order in which items are shown; no words is every item. Case and accents do not count. */
export function searchItems(items: readonly ClipboardItem[], query: string): ClipboardItem[] {
  const words = asMatched(query).toLowerCase().split(/\s+/).filter(Boolean);
  const shown = orderedItems(items);
  if (words.length === 0) return shown;
  return shown.filter((entry) => {
    const text = asMatched(entry.text).toLowerCase();
    return words.every((word) => text.includes(word));
  });
}
