/**
 * Pasting what was copied, or what is selected, into another app (TO-18): "paste what I copied into Notepad", "put my clipboard into Word", "send clipboard item 2 to Chrome", "copy the selected text from Chrome
 * into Notepad". The words have to name what goes (the clipboard, an item of its list, or what is selected) and an app: the app is found by its program and never by the title of a window. A question with what
 * would be pasted and where is always asked first.
 */
import { LANGUAGE_WORDS } from '@shared/hive/tools/clipboard/writing';
import type { TransferSource } from '../../hive/tools/clipboard/transfer';
import { programOf } from '../../hive/tools/clipboard/transfer';
import {
  transferQuestion,
  transferredCard,
  transferRefusalCard,
} from '../../hive/tools/clipboard/transferPresent';
import { defineCommand, type ParseContext } from '../types';
import { followsList } from './clipboardHistory';

interface Slots {
  app: string;
  source: TransferSource;
}

const PATTERN =
  /^(?:paste|put|insert|send|type)\s+(.+?)\s+(?:in\s+to|into|in|to)\s+(?:the\s+|my\s+)?(.+?)(?:\s+(?:app|window|program))?$/;
/** What is selected, of the app named after "from" or "in", or of the window that was in front. */
const SELECTION =
  /^(?:copy|send|put|paste|take)\s+(?:(?:the|my|this)\s+)?(?:(?:selected|highlighted)\s+(?:text|words?)|selection|what\s+i(?:'ve|\s+have)?\s+(?:just\s+)?(?:selected|highlighted))(?:\s+(?:from|in)\s+(?:the\s+)?(.+?)(?:\s+(?:app|window|program))?)?\s+(?:in\s+to|into|in|to)\s+(?:the\s+|my\s+)?(.+?)(?:\s+(?:app|window|program))?$/;
/** Words that mean the window that was in front. */
const THIS_WINDOW = /^(?:here|this(?:\s+(?:app|window|program))?)$/;
const CURRENT =
  /^(?:(?:my|the)\s+)?(?:clipboard(?:\s+(?:text|contents?))?|copied\s+text|what\s+i(?:'ve|\s+have)?\s+(?:just\s+)?copied)$/;
const ITEM =
  /^(?:(?:my|the)\s+)?(?:(clipboard)\s+(?:item|entry|number)|item|entry)\s*#?\s*(\d{1,2})$/;
/** Where the words say a place of Beekeeper's own, a language or a second thing to do, and not an app. */
const NOT_AN_APP =
  /^(?:clipboard(?:\s+history)?|history|notes?|a\s+(?:file|note))$|\s(?:and|then)\s|,/;

const appNamed = (words: string | undefined): string | null => {
  const app = (words ?? '').replace(/[.?!]+$/u, '').trim();
  return app === '' || NOT_AN_APP.test(app) || LANGUAGE_WORDS.has(app) ? null : app;
};

/** The words as a paste of what is selected, or null. */
function selectionSlots(text: string): Slots | null {
  const found = SELECTION.exec(text);
  if (found === null) return null;
  const app = appNamed(found[2]);
  const named = found[1]?.trim();
  const thisOne = named === undefined || THIS_WINDOW.test(named);
  const from = thisOne ? null : appNamed(named);
  if (app === null || (!thisOne && from === null)) return null;
  return { app, source: { kind: 'selection', from } };
}

function sourceOf(
  what: string,
  ctx: ParseContext,
): { source: TransferSource; score: number } | null {
  if (CURRENT.test(what)) return { source: { kind: 'current' }, score: 0.97 };
  const item = ITEM.exec(what);
  if (item === null) return null;
  const named = item[1] !== undefined;
  const number = Number(item[2]);
  if (number < 1 || (!named && !followsList(ctx))) return null;
  return { source: { kind: 'item', number }, score: named ? 0.97 : 0.93 };
}

export const pasteIntoCommand = defineCommand<Slots>({
  id: 'paste-into',
  number: 62,
  group: 'productivity',
  title: 'Paste what you copied into an app',
  icon: 'copy',
  examples: [
    'Paste what I copied into Notepad',
    'Put clipboard item 2 into Word',
    'Copy the selected text from Chrome into Notepad',
  ],

  match(input, ctx) {
    const selected = selectionSlots(input.text);
    if (selected !== null) return { slots: selected, score: 0.97 };
    const found = PATTERN.exec(input.text);
    if (found === null) return null;
    const what = sourceOf(found[1] ?? '', ctx);
    const app = appNamed(found[2]);
    if (what === null || app === null) return null;
    return { slots: { app, source: what.source }, score: what.score };
  },

  async run(slots, ctx) {
    const transfer = ctx.services.tools?.transfer;
    if (transfer === undefined || transfer.unavailable() !== null) {
      return { cards: [transferRefusalCard(ctx, { ok: false, reason: 'off' })], failed: true };
    }
    const ready = await transfer.prepare(slots.app, slots.source, ctx.signal);
    // A question that is asked after a stop is never shown, and keeps the words until it expires.
    if (ctx.signal.aborted) return { cards: [] };
    if (!ready.ok) return { cards: [transferRefusalCard(ctx, ready)], failed: true };
    const { prepared } = ready;

    let result: Awaited<ReturnType<typeof transfer.run>> | undefined;
    const app = programOf(prepared.window);
    const question = transferQuestion(prepared);
    const confirmation = ctx.services.confirm.request({
      action: 'content-transfer',
      title: question.title,
      detail: question.detail,
      confirmLabel: 'Paste',
      danger: false,
      run: async (signal) => {
        result = await transfer.run(prepared, signal);
        if (!result.ok && result.reason === 'stopped') throw new Error('stopped');
      },
      outcome: () => {
        if (result === undefined) return undefined;
        return result.ok ? transferredCard(ctx, result) : transferRefusalCard(ctx, result);
      },
    });
    return {
      cards: [
        {
          ...confirmation,
          sensitive: true,
          summary: `Asked before pasting what you copied into ${app}`,
        },
      ],
      speech: `Please confirm on the screen before I paste into ${app}.`,
      pin: true,
    };
  },
});
