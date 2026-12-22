/**
 * Words that say that a search is of the user's own things on this PC ("search my pc for ...", "search everything for ...", "find ... everywhere", "search for ... on my pc").
 * Whatever else such a request says, no command that sends words out of this PC takes it (`CommandModule.sendsWords`, held by the engine), and the answer that opens the browser does
 * not either. A search that says which of the user's own things it looks in ("... in my downloads") is kept from those too.
 */
import { matchLeadingVerb } from '../text';

/** What is in quotes says nothing of where to look: x's of the same length stand for it. */
const QUOTED = /"[^"]*"|“[^”]*”|(?<=^|\s)'[^']*'(?=\s|$)|‘[^’]*’/g;
export const maskQuotes = (text: string): string =>
  text.replace(QUOTED, (quoted) => 'x'.repeat(quoted.length));

/**
 * Where a part of a request that says more may end: a word that joins what comes next ("and", "then", "after that" ...), also the last word of the request; a mark with a space after it;
 * a purpose ("to open it", "in order to read it"); or a new action on what was found ("open it", "send them"), said without any of these.
 */
const PARTS =
  /\s+(?:and|then|after\s+that|afterwards|after\s+which|so|but|because|before|if|when|while)(?=\s|$)|\s*[,;]|\.(?=\s)|(?=\s+(?:in\s+order\s+)?to\s+(?:open|play|watch|stream|send|e-?mail|share|show|save|copy|read|see|view|print|post|upload|delete|check|use)\b)|(?=\s+(?:open|play|watch|stream|send|e-?mail|share|show|save|copy|read|print|post|upload|delete|youtube|google|bing|summari[sz]e)\s+(?:it|them|that|those|this)\b)/g;

/** The beginnings of a request that end where one of its parts ends, the shortest first, and the whole of it last. */
export function clausesOf(text: string): string[] {
  const ends = [...maskQuotes(text).matchAll(PARTS)].map((found) => found.index);
  return [...ends.map((end) => text.slice(0, end).trimEnd()), text];
}

/** What starts a part that follows another without saying anything of it. */
const LEADING = /^(?:(?:then|and|also|please|now|next)\s+)+/;

/** The parts of a request, each on its own: what a later part asks counts too ("open notepad then search my pc for ..."). */
export function partsOf(text: string): string[] {
  const plain = maskQuotes(text);
  const ends = [...plain.matchAll(PARTS)].map((found) => [found.index, found[0].length]);
  let from = 0;
  const parts: string[] = [];
  for (const [end, length] of [...ends, [text.length, 0]] as const) {
    const part = text.slice(from, end).trim().replace(LEADING, '');
    if (part !== '') parts.push(part);
    from = (end ?? 0) + (length ?? 0);
  }
  return parts;
}

export const THIS_PC = String.raw`(?:my|this)\s+(?:pc|computer|laptop)`;
export const POLITE = String.raw`(?:\s+(?:please|now|right\s+now|today|tonight|for\s+me|thanks|thank\s+you|a\s+lot|so\s+much|very\s+much|okay|ok|too|also|as\s+well|first|again|quickly|real\s+quick|asap))*`;

const STUFF = String.raw`(?:all\s+(?:of\s+)?)?my\s+(?:stuff|things)`;
/** The user's own things by the word for them: folders, and what Beekeeper keeps. */
const OWN_THINGS = String.raw`(?:all\s+(?:of\s+)?)?my\s+(?:files|documents|docs|downloads|desktop|pictures|photos|folders?|notes|reminders|(?:browser\s+)?history|clipboard(?:\s+history)?)`;
/** The words with which a request looks for something. */
const SEARCHES = String.raw`(?:search(?:\s+for)?|look\s+(?:for|up)|lookup|find|locate|show(?:\s+me)?|get(?:\s+me)?)`;
const LOOK_IN = String.raw`^(?:search|look)\s+(?:through\s+|in\s+|on\s+)?`;
const PLACE = String.raw`\s(?:on|in|through|across|from)\s+`;

/** "search my pc for ...", "search all my stuff": the user's own, whatever the words after say. */
const MY_OWN = new RegExp(String.raw`${LOOK_IN}(?:${STUFF}|${THIS_PC})(?=[\s,;.]|$)`);
/** "search everything ...", "universal search ...": every place, unless its first part ends by naming the web. */
const EVERY_PLACE =
  /^(?:search|look)\s+(?:through\s+|in\s+)?(?:everything|everywhere)(?=[\s,;.]|$)|^universal\s+search(?=[\s,;.]|$)/;
/** A search that says, anywhere, that it looks on this PC: "search for the lease on my pc ...". */
const SEARCHING = new RegExp(String.raw`^${SEARCHES}\b`);
const ON_THIS_PC = new RegExp(String.raw`${PLACE}(?:${THIS_PC}|${STUFF})(?=[\s,;.]|$)`);
/** A question ("how to speed up windows on my pc") is the web's. */
const QUESTION = new RegExp(
  String.raw`^${SEARCHES}\s+(?:for\s+)?(?:how|why|what|when|where|who|which|whether|can\s+(?:i|you|it)|is\s+(?:it|there)|should\s+i|will)\b`,
);
/** "find the lease everywhere": said at the end of a part of a request. */
const EVERYWHERE_AT_END = new RegExp(String.raw`^${SEARCHES}\s+.+\s+everywhere${POLITE}$`);
/** A request that names the web first is the web's: "search the web for ... everywhere". */
const WEB_FIRST =
  /^(?:search|look(?:\s+up)?|find)\s+(?:on\s+|in\s+)?(?:the\s+)?(?:web|internet|online|google|bing|youtube)\b/;
/** A place on the web said at the end, outside quotes: "search everything for cats on youtube" is a request for the web. */
const WEB_AT_END =
  /\s(?:on|in|using|with|via|through)\s+(?:the\s+)?(?:web|internet|google|bing|youtube)$|\s\S+\s+online$/;
/** A later part that does something with what was found ("and open it", "to read it", "then look them up"): the search is of this PC, whatever place the request names. */
const THEN_DOES =
  /^(?:(?:in\s+order\s+)?to\s+)?(?:open|play|watch|stream|send|e-?mail|share|show|save|copy|read|view|print|post|upload|delete|check|use|find|search|look|youtube|google|bing|summari[sz]e)\b|\b(?:it|them|that\s+one|this\s+one)\b/;
/** A search of the user's own folders or of what Beekeeper keeps. */
const MY_THINGS_FIRST = new RegExp(String.raw`${LOOK_IN}(?:${OWN_THINGS})(?=[\s,;.]|$)`);
const IN_MY_THINGS = new RegExp(String.raw`${PLACE}${OWN_THINGS}(?=[\s,;.]|$)`);
/** What the video command starts with: "watch the video on my pc on youtube" is not for the web either. */
const PLAYING = /^(?:play|watch|put\s+on|stream)\b/;

/**
 * Whether a search of everything is for the web: its first clause ends by naming it, or the whole request does and no later part acts on what is found ("salt and pepper on youtube" is a
 * search of the web, "payroll and open it on youtube" is not).
 */
function namesTheWeb(plain: string, first: string): boolean {
  if (WEB_AT_END.test(first)) return true;
  if (!WEB_AT_END.test(plain)) return false;
  return !partsOf(plain)
    .slice(1)
    .some((part) => THEN_DOES.test(part));
}

function namesThisPc(text: string): boolean {
  const plain = maskQuotes(text);
  if (MY_OWN.test(plain)) return true;
  if (WEB_FIRST.test(plain)) return false;
  if (SEARCHING.test(plain) && !QUESTION.test(plain) && ON_THIS_PC.test(plain)) return true;
  const clauses = clausesOf(plain);
  if (EVERY_PLACE.test(plain)) return !namesTheWeb(plain, clauses[0] ?? plain);
  return clauses.some((clause) => EVERYWHERE_AT_END.test(clause));
}

function namesMyThings(text: string): boolean {
  const plain = maskQuotes(text);
  if (MY_THINGS_FIRST.test(plain)) return true;
  if (WEB_FIRST.test(plain) || QUESTION.test(plain)) return false;
  return SEARCHING.test(plain) && IN_MY_THINGS.test(plain);
}

/** The words with "search" that was typed wrong ("serach") written right, as the web search reads them too; else the words as they are. */
export function spelled(text: string): string {
  const fixed = matchLeadingVerb(text, ['search']);
  return fixed === null || fixed.exact ? text : `search ${fixed.rest}`.trim();
}

/** Whether the words (lower case, as the commands read them) ask for a search of this PC, also with a verb that was typed wrong, in any part of them: it is answered here, never by the web or a task. */
export function asksThisPc(text: string): boolean {
  // The first part is the start of the whole, and is read with what follows it (a place on the web said at the end).
  const whole = text.replace(LEADING, '');
  return [whole, ...partsOf(whole).slice(1)].some(
    (part) => namesThisPc(part) || namesThisPc(spelled(part)),
  );
}

/** Whether no command that sends words out may take them: a search of this PC, one that says which of the user's own things it looks in, or a video or a sound on this PC. */
export function keepsWords(text: string): boolean {
  if (asksThisPc(text)) return true;
  return [text, ...partsOf(text)].some((part) => {
    if (namesMyThings(part) || namesMyThings(spelled(part))) return true;
    const plain = maskQuotes(part);
    return PLAYING.test(plain) && (ON_THIS_PC.test(plain) || IN_MY_THINGS.test(plain));
  });
}
