import type { CommandResult } from '@shared/cards';
import type { ClipboardHistory, ItemRef } from '../../hive/tools/clipboard/history';
import {
  changeCard,
  clearedCard,
  clearWords,
  deletedNotFromDiskCard,
  failureCard,
  listCards,
  refusalCard,
  type EntryChange,
} from '../../hive/tools/clipboard/present';
import { statusCard } from '../lib/status';
import { defineCommand, type ParseContext, type RunContext } from '../types';

/**
 * The clipboard history (TO-04) by the words of the user: "show my clipboard history", "find invoice in my clipboard history", "copy clipboard item 2", "pin clipboard item 2", "delete clipboard
 * item 2", "clear my clipboard history". An item is named by its number in the list that was shown last, and the history looks at the list that it showed and not at one that has moved since.
 * Nothing that was copied is in a slot, in the context of the turn or in the words that are spoken: what is said is how many items there are.
 */

/** How long after a list a bare "copy number 2" is taken to be about it. */
const FOLLOW_UP_MS = 10 * 60 * 1000;

type Slots =
  | { action: 'list'; query: string }
  | { action: 'recopy' | 'pin' | 'unpin' | 'delete'; number: number }
  | { action: 'clear' };

const HISTORY = String.raw`(?:my\s+|the\s+)?clipboard(?:\s+history)?`;
const ITEM = String.raw`(?:clipboard\s+)?(?:item|entry|number|no\.?|#)\s*(\d{1,2})`;
const FROM_HISTORY = String.raw`(?:\s+(?:from|in|on)\s+${HISTORY})?`;

const LIST = [
  /^(?:show|list|open|see|view|display)(?:\s+me)?\s+(?:my\s+|the\s+)?(?:clipboard(?:\s+history|\s+items)?|copy\s+history|recent\s+copies)$/,
  /^(?:my\s+|the\s+)?clipboard\s+history$/,
  /^(?:show|list)(?:\s+me)?\s+(?:what\s+(?:i\s+(?:have\s+)?copied|i\s+copied)(?:\s+(?:lately|recently|earlier|before))?|my\s+recent\s+copies)$/,
  /^what\s+(?:did|have)\s+i\s+(?:copy|copied)(?:\s+(?:lately|recently|earlier|before|today))?$/,
  /^what\s+was\s+on\s+my\s+clipboard(?:\s+(?:before|earlier))?$/,
] as const;
const SEARCH = [
  /^(?:find|search\s+for|look\s+for|look\s+up)\s+(.+?)\s+in\s+(?:my\s+|the\s+)?clipboard(?:\s+history)?$/,
  /^search\s+(?:my\s+|the\s+)?clipboard(?:\s+history)?\s+for\s+(.+)$/,
  // "clipboard history search for invoice": the form that the docs and the checklist of Windows give.
  /^(?:my\s+|the\s+)?clipboard(?:\s+history)?\s+(?:search\s+for|find)\s+(.+)$/,
] as const;
const RECOPY = [
  new RegExp(String.raw`^copy\s+${ITEM}(?:\s+(?:again|back))?${FROM_HISTORY}$`),
  new RegExp(
    String.raw`^(?:put|get)\s+${ITEM}\s+(?:back\s+)?(?:on|to|onto|in)\s+(?:my\s+|the\s+)?clipboard$`,
  ),
  /^copy\s+(\d{1,2})\s+again$/,
] as const;
const PIN = new RegExp(String.raw`^(pin|unpin)\s+${ITEM}${FROM_HISTORY}$`);
const DELETE = new RegExp(String.raw`^(?:delete|remove|erase)\s+${ITEM}${FROM_HISTORY}$`);
const CLEAR = [
  new RegExp(String.raw`^(?:clear|delete|erase|wipe|empty)\s+(?:all\s+(?:of\s+)?)?${HISTORY}$`),
  /^(?:clear|delete|erase|wipe)\s+(?:my\s+)?copy\s+history$/,
] as const;

/** The words that name the clipboard in a phrase: without one a bare number is about the list only right after the list. */
const NAMES_THE_HISTORY = /clipboard|copy history|recent copies/;

/** Whether the answer right before this one was the list, and recent: only then does a bare "copy number 2" mean one of its items. */
export function followsList(ctx: ParseContext): boolean {
  const last = ctx.turns.at(-1);
  return (
    last !== undefined &&
    last.commandId === 'clipboard-history' &&
    ctx.now.getTime() - last.at <= FOLLOW_UP_MS
  );
}

/** An item by its number: a bare number is the history's only right after its list, since "delete item 2" or "pin number 3" could be about anything else. */
function numbered(
  action: 'recopy' | 'pin' | 'unpin' | 'delete',
  digits: string | undefined,
  text: string,
  ctx: ParseContext,
): { slots: Slots; score: number } | null {
  const number = Number(digits);
  if (!Number.isInteger(number) || number < 1) return null;
  const explicit = NAMES_THE_HISTORY.test(text);
  if (!explicit && !followsList(ctx)) return null;
  return { slots: { action, number }, score: explicit ? 0.97 : 0.93 };
}

/** A query that is in quotes is what is inside them. */
const unquoted = (words: string | undefined): string | undefined =>
  words
    ?.trim()
    .replace(/^(["'])(.*)\1$/, '$2')
    .trim();

function matchSlots(text: string, ctx: ParseContext): { slots: Slots; score: number } | null {
  if (LIST.some((pattern) => pattern.test(text))) {
    return { slots: { action: 'list', query: '' }, score: 0.97 };
  }
  for (const pattern of SEARCH) {
    const query = unquoted(pattern.exec(text)?.[1]);
    if (query !== undefined && query !== '') {
      return { slots: { action: 'list', query }, score: 0.96 };
    }
  }
  if (CLEAR.some((pattern) => pattern.test(text))) {
    return { slots: { action: 'clear' }, score: 0.97 };
  }
  const pinned = PIN.exec(text);
  if (pinned !== null)
    return numbered(pinned[1] === 'unpin' ? 'unpin' : 'pin', pinned[2], text, ctx);
  const deleted = DELETE.exec(text);
  if (deleted !== null) return numbered('delete', deleted[1], text, ctx);
  for (const pattern of RECOPY) {
    const copied = pattern.exec(text);
    if (copied !== null) return numbered('recopy', copied[1], text, ctx);
  }
  return null;
}

const refOf = (number: number): ItemRef => ({ number });

/** What each change to one item is called on the card, and said aloud. */
const CHANGES = {
  recopy: ['copied', 'Copied.'],
  pin: ['pinned', 'Pinned.'],
  unpin: ['unpinned', 'Unpinned.'],
  delete: ['deleted', 'Deleted.'],
} as const satisfies Record<'recopy' | 'pin' | 'unpin' | 'delete', readonly [EntryChange, string]>;

export const clipboardHistoryCommand = defineCommand<Slots>({
  id: 'clipboard-history',
  number: 60,
  group: 'productivity',
  title: 'Clipboard history',
  icon: 'copy',
  examples: [
    'Show my clipboard history',
    'What did I copy earlier',
    'Find invoice in my clipboard history',
    'Copy clipboard item 2',
    'Clear my clipboard history',
  ],
  readsQuotedText: true,

  match(input, ctx) {
    return matchSlots(input.text, ctx);
  },

  async run(slots, ctx) {
    const history = ctx.services.tools?.clipboard;
    if (history === undefined) return { cards: [refusalCard(ctx, 'off')] };

    if (slots.action === 'clear') return clear(ctx, history);

    if (slots.action === 'list') {
      const outcome = history.list(slots.query);
      if (!outcome.ok) return { cards: [failureCard(ctx, outcome.reason)] };
      const { entries } = outcome.value;
      return {
        cards: listCards(ctx, outcome.value),
        speech:
          entries.length === 0
            ? 'There is nothing in your clipboard history.'
            : entries.length === 1
              ? 'There is one item in your clipboard history. It is on the screen.'
              : `There are ${String(entries.length)} items in your clipboard history. They are on the screen.`,
      };
    }

    if (slots.action === 'delete') {
      const removed = await history.remove(refOf(slots.number));
      if (!removed.ok) return { cards: [failureCard(ctx, removed.reason)], failed: true };
      // An item that could not be taken off the disk is said not to be gone for good, and the bar stays for the person to read it.
      if (!removed.onDisk) {
        return {
          cards: [deletedNotFromDiskCard(ctx, removed.value, history.status().keepOnDisk)],
          speech: 'Deleted, but the file on the disk could not be updated.',
        };
      }
      return {
        cards: [changeCard(ctx, 'deleted', removed.value)],
        speech: CHANGES.delete[1],
        autoCloseMs: 2500,
      };
    }

    const outcome =
      slots.action === 'recopy'
        ? await history.recopy(refOf(slots.number), ctx.signal)
        : history.pin(refOf(slots.number), slots.action === 'pin');
    if (!outcome.ok) return { cards: [failureCard(ctx, outcome.reason)], failed: true };
    const [change, said] = CHANGES[slots.action];
    return {
      cards: [changeCard(ctx, change, outcome.value)],
      speech: said,
      autoCloseMs: 2500,
    };
  },
});

/** The history is cleared after a click: what was kept is forgotten for good, so it is asked first. */
function clear(ctx: RunContext, history: ClipboardHistory): CommandResult {
  const status = history.status();
  // An empty list is not an empty disk: a file that could not be removed, read or written may still hold what was copied.
  if (status.count === 0 && !status.diskProblem && !status.saveProblem) {
    return {
      cards: [
        status.enabled
          ? statusCard(ctx, {
              tone: 'neutral',
              icon: 'check',
              title: 'The history is empty already',
            })
          : refusalCard(ctx, 'off'),
      ],
      speech: 'There is nothing to clear.',
    };
  }
  const words = clearWords(status.count, status.keepOnDisk || status.diskProblem);
  let result: { cleared: number; diskCleared: boolean } | undefined;
  const question = ctx.services.confirm.request({
    action: 'clipboard-history',
    title: words.title,
    detail: words.detail,
    confirmLabel: 'Clear the history',
    danger: false,
    run: async () => {
      result = await history.clear();
    },
    outcome: () => (result === undefined ? undefined : clearedCard(ctx, result)),
  });
  return { cards: [question], speech: `${words.title} Please confirm on the screen.`, pin: true };
}
