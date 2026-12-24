import type { CardAction, CardIcon, CardTone, CommandResult, StatusCard } from '@shared/cards';
import { failureForLog } from '@shared/failure';
import { SystemError } from '../../system/types';
import { maskQuotes } from '../lib/thisPc';
import type { RunContext } from '../types';

export interface StatusOptions {
  tone: CardTone;
  icon: CardIcon;
  title: string;
  detail?: string;
  copyText?: string;
  openUrl?: string;
  actions?: CardAction[];
}

export function statusCard(ctx: RunContext, options: StatusOptions): StatusCard {
  return { id: ctx.newId(), createdAt: ctx.now.getTime(), kind: 'status', ...options };
}

/** Codes that mean "not possible here" rather than "something broke". */
const EXPECTED_FAILURES: ReadonlySet<SystemError['code']> = new Set([
  'unsupported',
  'not-found',
  'invalid-argument',
]);

/** A friendly card for a failed action; `action` completes "I couldn't ...". Never throws. */
export function failureResult(ctx: RunContext, action: string, error: unknown): CommandResult {
  // A run that was stopped (Esc, a Stop button) ended the helper itself: that is no failure to apologise for.
  if (ctx.signal.aborted) return { cards: [], failed: true };
  // What the log says is what kind of failure it was: `action` and the error carry what was asked for.
  ctx.logger.warn('A command could not do what was asked:', failureForLog(error));
  const expected = error instanceof SystemError && EXPECTED_FAILURES.has(error.code);
  const detail = error instanceof SystemError ? error.message : 'Something unexpected went wrong.';
  const card = statusCard(ctx, {
    tone: expected ? 'warning' : 'error',
    icon: expected ? 'warning' : 'error',
    title: `I couldn't ${action}`,
    detail,
  });
  return { cards: [card], speech: `Sorry, I couldn't ${action}.`, failed: true };
}

/** `ui.openExternal` returned false or threw: the default browser could not be started. */
export function browserFailure(ctx: RunContext): CommandResult {
  const card = statusCard(ctx, {
    tone: 'error',
    icon: 'web',
    title: "I couldn't open your browser",
    detail: 'Check your default browser and try again.',
  });
  return { cards: [card], speech: "Sorry, I couldn't open your browser.", failed: true };
}

/** Words that start another step after "then" or a full stop, or after "and" whatever follows. */
const STEP_VERBS = String.raw`open|copy|send|e-?mail|save|tell|show|read|download|click|summari[sz]e`;
/** More of them, which after a bare "and" may be part of what is searched for ("hotels and check availability"): they count there only with a thing to act on. */
const MORE_VERBS = String.raw`close|quit|exit|kill|launch|start|run|play|pause|stop|set|turn|mute|unmute|take|lock|remind|add|make|create|write|delete|remove|move|attach|share|print|upload|post|translate|go|switch|check|minimi[sz]e|maximi[sz]e`;
/** Something of the PC, a timer however long it is said to be, or a thing of theirs. */
const COMMAND_OBJECT = String.raw`(?:(?:up|down|on|off)\s+)?(?:(?:(?:the|my|a|an)\s+)?(?:chrome|edge|firefox|browser|notepad|calculator|spotify|word|excel|settings|volume|brightness|sound|music|timer|alarm|reminder|note|screenshot|pc|computer|window|app|tab|bluetooth|wi-?fi|lights?)|(?:[\w-]+\s+){0,4}?(?:timer|alarm|reminder|stopwatch)|(?:my|our)\s+(?:[\w-]+\s+){0,2}(?:notes?|documents?|docs?|files?|photos?|pictures?|pdfs?|downloads?|desktop|folders?|e-?mails?|mail|screenshots?|clipboard|history|videos?|music|contacts|calendar))\b`;
/** Verbs that a question names together ("open and close", "how to start and stop"): that "and" starts no step. */
const PAIRED_VERBS: readonly (readonly [string, string])[] = [
  [String.raw`open(?:s|ing)?`, String.raw`clos(?:e|es|ing)|shut`],
  [String.raw`start(?:s|ing)?`, String.raw`stop(?:s|ping)?`],
  [String.raw`turn(?:ing)?\s+on`, String.raw`(?:turn(?:ing)?\s+)?off`],
  [String.raw`enabl(?:e|es|ing)`, String.raw`disabl(?:e|es|ing)`],
  [String.raw`connect(?:s|ing)?`, String.raw`disconnect(?:s|ing)?`],
  [String.raw`add(?:s|ing)?`, String.raw`remov(?:e|es|ing)|delet(?:e|es|ing)`],
  [String.raw`install(?:s|ing)?`, String.raw`uninstall(?:s|ing)?`],
  [String.raw`cop(?:y|ies|ying)`, String.raw`past(?:e|es|ing)`],
  [String.raw`mut(?:e|es|ing)`, String.raw`unmut(?:e|es|ing)`],
  [String.raw`lock(?:s|ing)?`, String.raw`unlock(?:s|ing)?`],
  [String.raw`zip(?:s|ping)?`, String.raw`unzip(?:s|ping)?`],
  [String.raw`paus(?:e|es|ing)`, String.raw`resum(?:e|es|ing)|play(?:s|ing)?`],
  [String.raw`minimi[sz](?:e|es|ing)`, String.raw`maximi[sz](?:e|es|ing)`],
];
const NOT_A_PAIR = PAIRED_VERBS.map(
  ([first, second]) =>
    String.raw`(?!(?<=\b(?:${first})(?:\s+\w+)?\s)and\s+(?:then\s+)?(?:${second})\b)`,
).join('');
/**
 * Closing or silencing anything, and "remind me", are another step ("… and close discord"): not where the words go on what is searched for ("close to", "how to quit smoking",
 * "close contacts", "songs that remind me of summer").
 */
const ALWAYS_A_STEP = String.raw`${NOT_A_PAIR}\band\s+(?:(?:then|please)\s+)?(?:remind\s+me(?!\s+of\b)\b|(?<!\b(?:how\s+(?:to|do\s+(?:i|you))|tips\s+(?:to|for)|ways?\s+to)\s+(?:close|quit|exit|kill|mute|unmute)\b[^.?!]*)(?:close|quit|exit|kill|mute|unmute)\s+(?!(?:to|by|enough|together|up|down|early|late|smoking|drinking|vaping|signs?|strateg\w*|interviews?|polls?|routes?|doors?|contacts?|friends?|family|calls?|range|matches|encounters?|combat|ties|relationships?|proximity)\b)\S)`;
/** A request that goes on to another step ("search for cats and email them to sam", "… cats then close chrome", "… cats. save it") is not only a search. */
const MORE_STEPS = new RegExp(
  String.raw`(?:\bthen\s+|[.?!;]\s+)(?:(?:then|please|and)\s+)?(?:${STEP_VERBS}|${MORE_VERBS})\b|${NOT_A_PAIR}\band\s+(?:(?:then|please)\s+)?(?:(?:${STEP_VERBS})\b|(?:${MORE_VERBS})\s+(?:it\b|${COMMAND_OBJECT}))|${ALWAYS_A_STEP}`,
);
/** A search of how something is done. */
export const HOW_TO = /\bhow\s+(?:to|(?:do|can|could|should|would)\s+(?:i|you|we))\b/i;

const STEP_AT = new RegExp(MORE_STEPS.source, 'i');

/** The words in the form that the commands read them in (NFKC, straight quotes), and where each of its characters was written. */
function asRead(words: string): { plain: string; at: number[] } {
  let plain = '';
  const at: number[] = [];
  let written = 0;
  for (const char of words) {
    const read = char
      .normalize('NFKC')
      .replace(/[\u201c\u201d]/g, '"')
      .replace(/[\u2018\u2019\u201b]/g, "'");
    for (let unit = 0; unit < read.length; unit += 1) at.push(written);
    plain += read;
    written += char.length;
  }
  at.push(written);
  return { plain, at };
}

/**
 * The words up to the step that they go on to, and that step ("search for cats" and "close discord"), both as they were written (an address and a note keep their capitals), and whether only
 * "and" leads to it (no "then", no mark); null when they go on to none.
 */
export function splitStep(words: string): { head: string; step: string; bare: boolean } | null {
  const { plain, at } = asRead(words);
  const found = STEP_AT.exec(maskQuotes(plain));
  if (found === null) return null;
  const head = plain.slice(0, found.index).replace(/[\s,;.?!]+(?:(?:and|then|please)\b\s*)*$/i, '');
  const step = plain.slice(found.index).replace(/^[\s,;.?!]*(?:(?:and|then|please)\b\s*)*/i, '');
  if (head === '' || step === '') return null;
  const from = plain.length - step.length;
  return {
    head: words.slice(0, at[head.length]),
    step: words.slice(at[from]),
    bare: !/\bthen\b|[.?!;]/i.test(plain.slice(head.length, from)),
  };
}

const ANOTHER_STEP = new RegExp(ALWAYS_A_STEP);

/**
 * Whether words go on to another step, a quoted title's own words aside ('play "Mr. Show"'), and not as part of a how-to that goes on with "and" ("how to set a timer and lock my computer"),
 * which is one search. Closing, silencing and "remind me" are another step after a how-to too.
 */
export function goesOn(words: string): boolean {
  const masked = maskQuotes(words);
  if (!MORE_STEPS.test(masked)) return false;
  if (ANOTHER_STEP.test(masked)) return true;
  const split = splitStep(words);
  return split === null || !split.bare || !HOW_TO.test(maskQuotes(split.head));
}

/**
 * "Open chrome and …", "take me to bing then …": a browser (or a search site) opened for what follows. The first group is its name.
 */
export const OPEN_BROWSER = String.raw`(?:open|go\s+to|launch|start|take\s+me\s+to)\s+(google\s+chrome|google|bing|chrome|microsoft\s+edge|edge|firefox|(?:(?:the|my)\s+)?browser)\s+(?:and\s+(?:then\s+)?|then\s+)`;

/** Collapses whitespace and caps the length of text taken from the user. */
export function tidyQuery(text: string, maxLength = 200): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, maxLength);
}

/** Shortens text for speech so a long query is not read out in full. */
export function spoken(text: string, maxLength = 80): string {
  return text.length > maxLength ? `${text.slice(0, maxLength)}…` : text;
}
