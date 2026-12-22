/**
 * Pasting what was copied into another app (TO-18): "paste what I copied into Notepad", "put my clipboard into Word", "send clipboard item 2 to Chrome". The words have to name the clipboard or an item of its list,
 * and an app: the app is found by its program and never by the title of a window. A question with what would be pasted and where is always asked first.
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
const CURRENT =
  /^(?:(?:my|the)\s+)?(?:clipboard(?:\s+(?:text|contents?))?|copied\s+text|what\s+i(?:'ve|\s+have)?\s+(?:just\s+)?copied)$/;
const ITEM =
  /^(?:(?:my|the)\s+)?(?:(clipboard)\s+(?:item|entry|number)|item|entry)\s*#?\s*(\d{1,2})$/;
/** Where the words say a place of Beekeeper's own, a language or a second thing to do, and not an app. */
const NOT_AN_APP =
  /^(?:clipboard(?:\s+history)?|history|notes?|a\s+(?:file|note))$|\s(?:and|then)\s|,/;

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
  examples: ['Paste what I copied into Notepad', 'Put clipboard item 2 into Word'],

  match(input, ctx) {
    const found = PATTERN.exec(input.text);
    if (found === null) return null;
    const what = sourceOf(found[1] ?? '', ctx);
    const app = (found[2] ?? '').replace(/[.?!]+$/u, '').trim();
    if (what === null || app === '' || NOT_AN_APP.test(app) || LANGUAGE_WORDS.has(app)) return null;
    return { slots: { app, source: what.source }, score: what.score };
  },

  async run(slots, ctx) {
    const transfer = ctx.services.tools?.transfer;
    if (transfer === undefined || transfer.unavailable() !== null) {
      return { cards: [transferRefusalCard(ctx, { ok: false, reason: 'off' })], failed: true };
    }
    const ready = await transfer.prepare(slots.app, slots.source, ctx.signal);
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
