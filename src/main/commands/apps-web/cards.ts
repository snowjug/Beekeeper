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

/** A request that goes on to another step ("search for cats and email them to sam", "… cats then close chrome", "… cats. save it") is not only a search. */
const MORE_STEPS =
  /(?:\b(?:and|then)\s+|[.?!;]\s+)(?:(?:then|please|and)\s+)?(?:open|close|quit|exit|kill|launch|start|run|play|pause|stop|set|turn|mute|unmute|take|lock|remind|add|make|create|write|delete|remove|move|copy|send|e-?mail|save|tell|show|read|download|click|summari[sz]e|attach|share|print|translate|go|switch|check|minimi[sz]e|maximi[sz]e)\b/;
/** Whether words go on to another step, a quoted title's own words aside ('play "Mr. Show"'). */
export const goesOn = (words: string): boolean => MORE_STEPS.test(maskQuotes(words));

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
