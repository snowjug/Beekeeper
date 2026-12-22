/**
 * Words that say that a search is of the user's own things on this PC ("search my pc for ...", "search everything for ...", "find ... everywhere", "search for ... on my pc").
 * Whatever else such a request says, no command that sends words out of this PC takes it (`CommandModule.sendsWords`, held by the engine), and the answer that opens the browser does
 * not either.
 */
import { matchLeadingVerb } from '../text';

/** What is in quotes says nothing of where to look: x's of the same length stand for it. */
const QUOTED = /"[^"]*"|“[^”]*”|(?<=^|\s)'[^']*'(?=\s|$)|‘[^’]*’/g;
export const maskQuotes = (text: string): string =>
  text.replace(QUOTED, (quoted) => 'x'.repeat(quoted.length));

/**
 * Where a part of a request that says more may end: a word that joins what comes next ("and", "then", "after that" ...), a mark with a space after it, or a new action on what was found
 * ("open it", "send them"), said without any of these.
 */
const PARTS =
  /\s+(?:and|then|after\s+that|afterwards|after\s+which)\s+|\s*[,;]|\.(?=\s)|(?=\s+(?:open|play|send|e-?mail|share|show|save|copy|read|print|post|upload|delete|youtube|google|bing|summari[sz]e)\s+(?:it|them|that|those|this)\b)/g;

/** The beginnings of a request that end where one of its parts ends, the shortest first, and the whole of it last. */
export function clausesOf(text: string): string[] {
  const ends = [...maskQuotes(text).matchAll(PARTS)].map((found) => found.index);
  return [...ends.map((end) => text.slice(0, end).trimEnd()), text];
}

export const THIS_PC = String.raw`(?:my|this)\s+(?:pc|computer|laptop)`;
export const POLITE = String.raw`(?:\s+(?:please|now|for\s+me|thanks|thank\s+you))*`;

/** "search my pc for ...", "search all my stuff": the user's own, whatever the words after say. */
const MY_OWN = new RegExp(
  String.raw`^(?:search|look)\s+(?:through\s+|in\s+)?(?:(?:all\s+(?:of\s+)?)?my\s+(?:stuff|things)|${THIS_PC})(?=[\s,;.]|$)`,
);
/** "search everything ...", "universal search ...": every place, unless its first part ends by naming the web. */
const EVERY_PLACE =
  /^(?:search|look)\s+(?:through\s+|in\s+)?(?:everything|everywhere)(?=[\s,;.]|$)|^universal\s+search(?=[\s,;.]|$)/;
/** "find the lease everywhere", "search for the lease on this computer": said at the end of a part of a request. A question ("how to ... on my pc") is the web's. */
const EVERYWHERE_AT_END = new RegExp(
  String.raw`^(?:search(?:\s+for)?|find|look\s+for)\s+.+\s+everywhere${POLITE}$`,
);
const PC_AT_END = new RegExp(
  String.raw`^(?:search(?:\s+for)?|find|look\s+for)\s+(?!(?:for\s+)?(?:how|why|what|when|where|who|which|whether)\b).+\s+(?:on|in)\s+${THIS_PC}${POLITE}(?:\s+(?:on|in|using|with|via|through)\s+(?:the\s+)?(?:web|internet|google|bing|youtube)|\s+online)?$`,
);
/** A request that names the web first is the web's: "search the web for ... everywhere". */
const WEB_FIRST =
  /^(?:search|look|find)\s+(?:on\s+|in\s+)?(?:the\s+)?(?:web|internet|google|bing|youtube)\b/;
/** A place on the web said at the end, outside quotes: "search everything for cats on youtube" is a request for the web. */
const WEB_AT_END =
  /\s(?:on|in|using|with|via|through)\s+(?:the\s+)?(?:web|internet|google|bing|youtube)$|\s\S+\s+online$/;

/** Whether the words (lower case, as the commands read them) ask for a search of this PC. */
function namesThisPc(text: string): boolean {
  const plain = maskQuotes(text);
  if (MY_OWN.test(plain)) return true;
  const parts = clausesOf(plain);
  if (EVERY_PLACE.test(plain)) return !WEB_AT_END.test(parts[0] ?? plain);
  return (
    !WEB_FIRST.test(plain) &&
    parts.some((part) => EVERYWHERE_AT_END.test(part) || PC_AT_END.test(part))
  );
}

/** The words with "search" that was typed wrong ("serach") written right, as the web search reads them too; else the words as they are. */
export function spelled(text: string): string {
  const fixed = matchLeadingVerb(text, ['search']);
  return fixed === null || fixed.exact ? text : `search ${fixed.rest}`.trim();
}

/** Whether the words ask for a search of this PC, also with a verb that was typed wrong. */
export function asksThisPc(text: string): boolean {
  return namesThisPc(text) || namesThisPc(spelled(text));
}
