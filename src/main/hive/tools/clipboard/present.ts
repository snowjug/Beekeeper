/**
 * What the user is shown of the clipboard history, in the bar. What was copied is text that anybody may have written, so it is shown as text and never as markup: in a code span, on one line and
 * cut, and never in the words of the card that comes first, which is what the history of the bar keeps of the answer: that card says how many items there are, in words that are ours. The card
 * that holds the items asks a screen reader to say how many there are and not to read them out, and has no text to copy.
 */
import type { Card, CardAction, TextCard } from '@shared/cards';
import { statusCard } from '../../../commands/lib/status';
import type { RunContext } from '../../../commands/types';
import { codeSpan } from '../files/present';
import type { ClipboardEntry, Failure, Listing } from './history';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** How long ago something was copied, as a person says it: "just now", "5 min ago", "3 h ago", "2 days ago". */
export function ageText(at: number, now: number): string {
  const age = Math.max(0, now - at);
  if (age < MINUTE_MS) return 'just now';
  if (age < HOUR_MS) return `${String(Math.floor(age / MINUTE_MS))} min ago`;
  if (age < DAY_MS) return `${String(Math.floor(age / HOUR_MS))} h ago`;
  const days = Math.floor(age / DAY_MS);
  return `${String(days)} ${days === 1 ? 'day' : 'days'} ago`;
}

export const KIND_WORDS = {
  url: 'link',
  email: 'e-mail address',
  path: 'path',
  number: 'number',
  code: 'code',
  text: 'text',
} as const satisfies Record<ClipboardEntry['kind'], string>;

const plural = (count: number, one: string, many: string): string =>
  `${String(count)} ${count === 1 ? one : many}`;

/** What the history is off for: the words say how to turn it on, and what it keeps. */
export function refusalCard(ctx: RunContext, reason: 'off' | 'private' | 'read-only'): Card {
  if (reason === 'private') {
    return statusCard(ctx, {
      tone: 'neutral',
      icon: 'lock',
      title: 'The clipboard history is paused',
      detail: 'A private session is on, so nothing is kept and nothing is shown.',
    });
  }
  if (reason === 'read-only') {
    return statusCard(ctx, {
      tone: 'warning',
      icon: 'lock',
      title: 'Read-only mode is on',
      detail:
        'Nothing is put on the clipboard or pinned while it is on. You can turn it off in Settings > Guardian.',
    });
  }
  return statusCard(ctx, {
    tone: 'neutral',
    icon: 'settings',
    title: 'The clipboard history is off',
    detail:
      'Turn it on in Settings > Tools. It keeps the text that you copy, on this PC only and for a day, and never what looks like a password or a key, nor what a password manager copies.',
  });
}

/** Why a request about one item could not be done. */
export function failureCard(ctx: RunContext, reason: Failure): Card {
  switch (reason) {
    case 'off':
    case 'private':
    case 'read-only':
      return refusalCard(ctx, reason);
    case 'stale':
      return statusCard(ctx, {
        tone: 'neutral',
        icon: 'info',
        title: 'I have no list to take that number from',
        detail: 'Say "clipboard history" to see what is kept, and then say the number of the item.',
        actions: [
          { type: 'command', label: 'Show the history', text: 'show my clipboard history' },
        ],
      });
    case 'not-found':
      return statusCard(ctx, {
        tone: 'neutral',
        icon: 'info',
        title: 'That item is not there',
        detail:
          'The number is not in the list that I showed, or the item is gone. Say "clipboard history" to see what is kept.',
      });
    case 'too-many-pinned':
      return statusCard(ctx, {
        tone: 'warning',
        icon: 'warning',
        title: 'Five items are pinned already',
        detail: 'Unpin one first: say "unpin clipboard item" and its number.',
      });
    case 'stopped':
      return statusCard(ctx, { tone: 'neutral', icon: 'stop', title: 'Stopped' });
    case 'failed':
      return statusCard(ctx, {
        tone: 'error',
        icon: 'error',
        title: 'I could not put it on the clipboard',
        detail: 'Another program may have the clipboard open. Try again in a moment.',
      });
  }
}

/** One item as two lines of the list: the text in a code span, and what is known of it under it. */
function entryRow(entry: ClipboardEntry, now: number): string {
  const facts = [
    KIND_WORDS[entry.kind],
    entry.app ?? 'unknown program',
    ageText(entry.at, now),
    plural(entry.chars, 'character', 'characters'),
    ...(entry.pinned ? ['pinned'] : []),
  ].join(' \u00b7 ');
  // Two spaces end the line without ending the item: what is known of it is the second line.
  return `${String(entry.number)}. ${codeSpan(entry.preview)}  \n   ${facts}`;
}

/**
 * The answer to "clipboard history" and to a search of it. The first card says how many items there are and holds no word that was copied: it is what the history of the bar keeps of this
 * answer. The list under it has the items, and asks to be announced by how many there are.
 */
export function listCards(ctx: RunContext, listing: Listing): Card[] {
  const { entries, matches, total, query } = listing;
  const searching = query.trim() !== '';
  if (entries.length === 0) {
    return [
      statusCard(ctx, {
        tone: 'neutral',
        icon: searching ? 'search' : 'copy',
        title: searching
          ? 'Nothing in the history holds those words'
          : 'Nothing has been copied yet',
        detail: searching
          ? `I looked through ${plural(total, 'item', 'items')}.`
          : 'What you copy from now on is kept here for a day.',
      }),
    ];
  }
  const now = ctx.now.getTime();
  const actions: CardAction[] = [
    { type: 'command', label: 'Copy 1', text: 'copy clipboard item 1' },
    { type: 'command', label: 'Pin 1', text: 'pin clipboard item 1' },
    { type: 'command', label: 'Delete 1', text: 'delete clipboard item 1' },
    { type: 'command', label: 'Clear the history', text: 'clear my clipboard history' },
  ];
  const list: TextCard = {
    kind: 'text',
    id: ctx.newId(),
    createdAt: now,
    markdown: entries.map((entry) => entryRow(entry, now)).join('\n'),
    announce: `Clipboard history, ${plural(entries.length, 'item', 'items')}.`,
    sensitive: true,
    actions,
  };
  const more = matches > entries.length ? ` Showing the first ${String(entries.length)}.` : '';
  // The list shows the pinned items first, whatever their age: "newest first" is said only of a list that has none.
  const order = entries.some((entry) => entry.pinned)
    ? 'pinned first, then the newest'
    : 'newest first';
  return [
    statusCard(ctx, {
      tone: 'success',
      icon: searching ? 'search' : 'copy',
      title: searching
        ? `${plural(matches, 'copy holds', 'copies hold')} those words`
        : 'Your clipboard history',
      detail: `${plural(searching ? matches : total, 'item', 'items')}, ${order}.${more}`,
    }),
    list,
  ];
}

/** What a change of one item says of itself: the number, the kind and how long it is, and never a word of the text. */
function aboutEntry(entry: ClipboardEntry): string {
  const place = entry.number > 0 ? `Item ${String(entry.number)}` : 'The item';
  return `${place}: ${KIND_WORDS[entry.kind]}, ${plural(entry.chars, 'character', 'characters')}${entry.app === null ? '' : `, from ${entry.app}`}.`;
}

export type EntryChange = 'copied' | 'pinned' | 'unpinned' | 'deleted';

const CHANGE_TITLES: Readonly<Record<EntryChange, string>> = {
  copied: 'Copied to the clipboard',
  pinned: 'Pinned',
  unpinned: 'Unpinned',
  deleted: 'Deleted from the history',
};

export function changeCard(ctx: RunContext, change: EntryChange, entry: ClipboardEntry): Card {
  return statusCard(ctx, {
    tone: 'success',
    icon: change === 'deleted' ? 'trash' : change === 'copied' ? 'copy' : 'check',
    title: CHANGE_TITLES[change],
    // What a pin is for is said where it is made: a pinned item is kept for a week, and the others for a day.
    detail:
      change === 'pinned'
        ? `${aboutEntry(entry)} Pinned items are kept for a week, the others for a day.`
        : aboutEntry(entry),
  });
}

/**
 * An item that is gone from the list while the file on the disk still holds it: it could not be written without it (`keeping`, so that it may be there again when Beekeeper starts), or, when nothing is to be
 * kept there, could not be removed.
 */
export function deletedNotFromDiskCard(
  ctx: RunContext,
  entry: ClipboardEntry,
  keeping: boolean,
): Card {
  return statusCard(ctx, {
    tone: 'warning',
    icon: 'warning',
    title: 'Deleted from the list, but not from the disk',
    detail: keeping
      ? `${aboutEntry(entry)} The file that Beekeeper keeps on the disk could not be written, so the item may be there again when Beekeeper starts. Clearing the history removes the file.`
      : `${aboutEntry(entry)} The file that Beekeeper kept on the disk could not be removed (a program may have it open), so the item is still in it, sealed. Clearing the history tries again to remove it.`,
  });
}

/** The question before the history is cleared. What is kept on the disk is named only when something is: a history that is in memory only has no files to remove. */
export function clearWords(count: number, onDisk: boolean): { title: string; detail: string } {
  // An empty list is asked about only for what may still be on the disk.
  if (count === 0) {
    return {
      title: 'Clear what is kept on the disk?',
      detail:
        'What Beekeeper keeps of your clipboard on the disk is removed. This cannot be undone.',
    };
  }
  return {
    title: `Clear ${plural(count, 'copied item', 'copied items')}?`,
    detail: onDisk
      ? 'They are forgotten, and what is kept of them on the disk is removed. This cannot be undone.'
      : 'They are forgotten. This cannot be undone.',
  };
}

export function clearedCard(
  ctx: RunContext,
  result: { cleared: number; diskCleared: boolean },
): Card {
  if (!result.diskCleared) {
    return statusCard(ctx, {
      tone: 'warning',
      icon: 'warning',
      title: 'Cleared, but a file is still there',
      detail:
        'What was kept on the disk could not be removed (a program may have it open). It is sealed, and Beekeeper will try again the next time that you clear the history or switch it off.',
    });
  }
  return statusCard(ctx, {
    tone: 'success',
    icon: 'check',
    title: result.cleared === 0 ? 'The history was empty' : 'The clipboard history is cleared',
    ...(result.cleared === 0
      ? {}
      : { detail: `${plural(result.cleared, 'item', 'items')} forgotten.` }),
  });
}
