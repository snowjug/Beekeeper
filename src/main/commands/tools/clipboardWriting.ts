/**
 * Summarizing, rewriting, proofreading and translating what was copied (TO-05): "summarize my clipboard", "make what I copied more polite", "fix the grammar of my clipboard", "translate clipboard item 2
 * into Hindi". The words must name the clipboard or an item of its list: "summarize this" or "translate that" is not this command. A model on this PC answers at once; a model in the cloud only when
 * Settings lets it, after a question that shows what would be sent. Nothing changes the clipboard until Copy is pressed (or "copy that" is said).
 */
import { TRANSLATE_LANGUAGES, type TranslateCode } from '@shared/circle/translate';
import { LANGUAGE_WORDS, type Tone, type WritingTask } from '@shared/hive/tools/clipboard/writing';
import type { WritingSource } from '../../hive/tools/clipboard/writing';
import {
  writingQuestion,
  writingRefusalCard,
  writingWords,
  writtenCard,
} from '../../hive/tools/clipboard/writingPresent';
import { statusCard } from '../lib/status';
import { defineCommand, type ParseContext } from '../types';
import { followsList } from './clipboardHistory';

type Slots =
  | { kind: 'task'; task: WritingTask; source: WritingSource }
  /** A translation whose language is not said, or is not one that can be translated into. */
  | { kind: 'language'; word: string | null };

const TARGET = new RegExp(
  String.raw`^(?:(?:my|the)\s+)?(?:clipboard(?:\s+(?:text|contents?))?|copied\s+text|what\s+i(?:'ve|\s+have)?\s+(?:just\s+)?copied)$`,
);
const ITEM =
  /^(?:(?:my|the)\s+)?(?:(clipboard)\s+(?:item|entry|number)|item|entry)\s*#?\s*(\d{1,2})$/;

const TONE_WORDS: ReadonlyMap<string, Tone> = new Map<string, Tone>([
  ['polite', 'polite'],
  ['politer', 'polite'],
  ['politely', 'polite'],
  ['formal', 'formal'],
  ['formally', 'formal'],
  ['friendly', 'friendly'],
  ['friendlier', 'friendly'],
  ['casual', 'casual'],
  ['casually', 'casual'],
  ['professional', 'professional'],
  ['professionally', 'professional'],
  ['short', 'shorter'],
  ['shorter', 'shorter'],
  ['concise', 'shorter'],
  ['simple', 'simpler'],
  ['simpler', 'simpler'],
  ['simply', 'simpler'],
  ['clear', 'clearer'],
  ['clearer', 'clearer'],
  ['clearly', 'clearer'],
]);
const TONE = `(${[...TONE_WORDS.keys()].join('|')})`;

const SUMMARIZE = [
  /^(?:summari[sz]e|sum\s+up|tl\s*;?\s*dr(?:\s+of)?)\s+(.+)$/,
  /^(?:(?:give|show|get)\s+me\s+)?(?:a\s+)?(?:(?:short|quick|brief)\s+)?summary\s+of\s+(.+)$/,
] as const;
const PROOFREAD = [
  /^proof\s*-?\s*read\s+(.+)$/,
  /^(?:fix|correct|check)\s+(?:the\s+)?(?:grammar|spelling|typos|spelling\s+and\s+grammar|grammar\s+and\s+spelling)\s+(?:of|in|on)\s+(.+)$/,
] as const;
const TRANSLATE = /^translate\s+(.+?)(?:\s+(?:in)?to\s+(.+)|\s+in\s+(.+))?$/;
const REWRITE = new RegExp(
  String.raw`^(?:rewrite|reword|rephrase)\s+(.+?)(?:\s+(?:(?:to\s+(?:be|sound)|so\s+(?:that\s+)?it\s+(?:is|sounds)|and\s+make\s+it)\s+)?(?:more\s+)?${TONE})?$`,
);
const MAKE = new RegExp(String.raw`^make\s+(.+?)\s+(?:(?:sound|read)\s+)?(?:more\s+)?${TONE}$`);
const CHANGE_TO = /^(shorten|simplify|clarify)\s+(.+)$/;

/** The copy that the words name: the clipboard now, or an item of the list of the history (a bare "item 2" only right after that list). */
function sourceOf(
  what: string,
  ctx: ParseContext,
): { source: WritingSource; score: number } | null {
  if (TARGET.test(what)) return { source: { kind: 'current' }, score: 0.97 };
  const item = ITEM.exec(what);
  if (item === null) return null;
  const named = item[1] !== undefined;
  const number = Number(item[2]);
  if (number < 1 || (!named && !followsList(ctx))) return null;
  return { source: { kind: 'item', number }, score: named ? 0.97 : 0.93 };
}

const languageOf = (word: string): TranslateCode | undefined =>
  LANGUAGE_WORDS.get(
    word
      .replace(/[.?!]+$/u, '')
      .replace(/\s+language$/u, '')
      .trim(),
  );

/** The task that the words ask for and what they call the copy, or null. */
function asked(
  text: string,
): { task: WritingTask | { kind: 'language'; word: string | null }; what: string } | null {
  for (const pattern of SUMMARIZE) {
    const what = pattern.exec(text)?.[1];
    if (what !== undefined) return { task: { kind: 'summarize' }, what };
  }
  for (const pattern of PROOFREAD) {
    const what = pattern.exec(text)?.[1];
    if (what !== undefined) return { task: { kind: 'proofread' }, what };
  }
  const translate = TRANSLATE.exec(text);
  if (translate !== null) {
    const word = translate[2] ?? translate[3];
    const to = word === undefined ? undefined : languageOf(word);
    return {
      task: to === undefined ? { kind: 'language', word: word ?? null } : { kind: 'translate', to },
      what: translate[1] ?? '',
    };
  }
  const change = CHANGE_TO.exec(text);
  if (change !== null) {
    const tone =
      change[1] === 'shorten' ? 'shorter' : change[1] === 'simplify' ? 'simpler' : 'clearer';
    return { task: { kind: 'rewrite', tone }, what: change[2] ?? '' };
  }
  const rewrite = REWRITE.exec(text) ?? MAKE.exec(text);
  if (rewrite === null) return null;
  return {
    task: { kind: 'rewrite', tone: TONE_WORDS.get(rewrite[2] ?? '') ?? null },
    what: rewrite[1] ?? '',
  };
}

const LANGUAGES = Object.values(TRANSLATE_LANGUAGES)
  .map(({ name }) => name)
  .join(', ');

export const clipboardWritingCommand = defineCommand<Slots>({
  id: 'clipboard-writing',
  number: 61,
  group: 'productivity',
  title: 'Rewrite or translate what you copied',
  icon: 'copy',
  examples: [
    'Summarize my clipboard',
    'Make what I copied more polite',
    'Translate my clipboard into Hindi',
    'Fix the grammar of my clipboard',
  ],

  match(input, ctx) {
    const found = asked(input.text);
    if (found === null) return null;
    const named = sourceOf(found.what, ctx);
    if (named === null) return null;
    const { task } = found;
    return {
      slots:
        task.kind === 'language'
          ? { kind: 'language', word: task.word }
          : { kind: 'task', task, source: named.source },
      score: named.score,
    };
  },

  async run(slots, ctx) {
    const writing = ctx.services.tools?.writing;
    if (writing === undefined || writing.unavailable() !== null) {
      return { cards: [writingRefusalCard(ctx, { ok: false, reason: 'off' })], failed: true };
    }
    if (slots.kind === 'language') {
      return {
        cards: [
          statusCard(ctx, {
            tone: 'neutral',
            icon: 'info',
            title:
              slots.word === null
                ? 'Which language?'
                : `I cannot translate into ${slots.word.slice(0, 40)}`,
            detail: `I can translate into ${LANGUAGES}. Say, for example, “translate my clipboard into Hindi”.`,
          }),
        ],
        failed: true,
      };
    }
    const { task, source } = slots;
    const ready = await writing.prepare(task, source);
    // A question that is asked after a stop is never shown, and keeps the words until it expires.
    if (ctx.signal.aborted) return { cards: [] };
    if (!ready.ok) return { cards: [writingRefusalCard(ctx, ready)], failed: true };
    const { prepared } = ready;
    const words = writingWords(task);
    if (prepared.model.local) {
      const written = await writing.run(prepared, ctx.signal);
      if (!written.ok) return { cards: [writingRefusalCard(ctx, written)], failed: true };
      return { cards: [writtenCard(ctx, task, written)], speech: words.speech, pin: true };
    }

    let result: Awaited<ReturnType<typeof writing.run>> | undefined;
    const question = writingQuestion(prepared);
    const confirmation = ctx.services.confirm.request({
      action: 'send-to-cloud',
      title: question.title,
      detail: question.detail,
      confirmLabel: words.send,
      danger: false,
      run: async (signal) => {
        result = await writing.run(prepared, signal);
        if (!result.ok && result.reason === 'stopped') throw new Error('stopped');
      },
      outcome: () => {
        if (result === undefined) return undefined;
        return result.ok ? writtenCard(ctx, task, result) : writingRefusalCard(ctx, result);
      },
    });
    return {
      cards: [
        {
          ...confirmation,
          sensitive: true,
          summary: 'Asked before what you copied went to the cloud',
        },
      ],
      speech: 'Please confirm on the screen before I send it to the cloud.',
      pin: true,
    };
  },
});
