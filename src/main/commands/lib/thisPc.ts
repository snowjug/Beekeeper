/**
 * Words that say that a search is of the user's own things on this PC ("search my pc for ...", "search everything for ...", "find ... everywhere", "search for ... on my pc").
 * Whatever else such a request says, no command that sends words out of this PC takes it (`CommandModule.sendsWords`, held by the engine), and the answer that opens the browser does
 * not either. A search that says which of the user's own things it looks in ("... in my downloads") is kept from those too.
 */
import { matchLeadingVerb, normalizeInput } from '../text';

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

/** A part as a request of its own: without the words that join it to the others, the name of the bee and politeness ("and could you please ..."). */
function alone(part: string): string {
  let text = part.trim();
  for (;;) {
    const next = normalizeInput(text.replace(LEADING, '')).text;
    if (next === text) return text;
    text = next;
  }
}

/** The parts of a request, each on its own: what a later part asks counts too ("open notepad then search my pc for ..."). */
export function partsOf(text: string): string[] {
  const plain = maskQuotes(text);
  const ends = [...plain.matchAll(PARTS)].map((found) => [found.index, found[0].length]);
  let from = 0;
  const parts: string[] = [];
  for (const [end, length] of [...ends, [text.length, 0]] as const) {
    const part = alone(text.slice(from, end));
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
const ON_MY_STUFF = new RegExp(String.raw`${PLACE}${STUFF}(?=[\s,;.]|$)`);
/**
 * A question of how things are done ("how to speed up windows", "the best way to ...") is the web's; what was said, done or kept ("why we rejected acme") is the user's own, and is not one.
 */
const GENERAL = String.raw`(?:how\s+(?:to|do|can|should|would|does)|(?:what(?:'s|\s+is|\s+are)\s+)?(?:the\s+)?best\s+way|where\s+(?:to|can|do)|why\s+(?:is|are|does|do)\s+(?:my|the|a|this)|can\s+(?:i|you|it)|is\s+(?:it|there)|should\s+i)\b`;
const QUESTION = new RegExp(String.raw`^${SEARCHES}\s+(?:for\s+)?${GENERAL}`);
/** "find the lease everywhere": said at the end of a part of a request. */
const EVERYWHERE_AT_END = new RegExp(String.raw`^${SEARCHES}\s+.+\s+everywhere${POLITE}$`);
/** A request that names the web first is the web's: "search the web for ... everywhere". */
const WEB_FIRST =
  /^(?:search|look(?:\s+up)?|find)\s+(?:on\s+|in\s+)?(?:the\s+)?(?:web|internet|online|google|bing|youtube)\b/;
/** A place on the web said at the end, outside quotes: "search everything for cats on youtube" is a request for the web. */
const WEB_AT_END =
  /\s(?:on|in|using|with|via|through)\s+(?:the\s+)?(?:web|internet|google|bing|youtube)$|\s\S+\s+online$/;
/**
 * A later part that does something with what was found ("and open it", "to read it online", "then email the results"): the search is of this PC, whatever place the request names. A word of
 * the query that is a verb too ("plug and play") does nothing with it.
 */
const THEN_DOES =
  /^(?:in\s+order\s+)?to\s+(?:open|play|watch|stream|send|e-?mail|share|show|save|copy|read|view|print|post|upload|delete|check|use)\b|\b(?:it|them|those|these|ones|that\s+one|this\s+one|the\s+results?)\b/;
/** A search of the user's own folders or of what Beekeeper keeps. */
const MY_THINGS_FIRST = new RegExp(String.raw`${LOOK_IN}(?:${OWN_THINGS})(?=[\s,;.]|$)`);
const IN_MY_THINGS = new RegExp(String.raw`${PLACE}${OWN_THINGS}(?=[\s,;.]|$)`);
/** What the video command starts with: "watch the video on my pc on youtube" is not for the web either. */
const PLAYING = /^(?:play|watch|put\s+on|stream)\b/;
/**
 * The user's own places as Hindi and Hinglish say them ("mere documents mein …", "मेरे कंप्यूटर पर …"). The rewriting of Hindi drops the "mere" that says whose they are, so the words as they
 * were said are looked at too. A "फ़" may be written with or without its dot.
 */
const MY_OWN_IN_HINDI =
  /(?:^|\s)(?:mere|meri|apne|apni|मेरे|मेरी|अपने|अपनी|(?:is|iss|इस)(?=\s+(?:pc|computer|laptop|कंप्यूटर|कम्प्यूटर|लैपटॉप|पीसी)\s))\s+(?:pc|computer|laptop|files?|documents?|downloads?|desktop|photos?|pictures?|folders?|notes?|कंप्यूटर|कम्प्यूटर|लैपटॉप|पीसी|फ\u093c?ाइल\S*|डॉक्यूमेंट\S*|डाक्यूमेंट\S*|डाउनलोड\S*|डेस्कटॉप|फ\u093c?ोटो\S*|फ\u093c?ोल्डर\S*|नोट्स)\s+(?:mein|me|main|mai|par|pe|में|पर|पे)(?=\s|$)/;

// A search that other words come before ("maybe search my pc for ...", "i want you to quickly look in my downloads"), unless they ask how it is done.
/** A question of how or why that comes before the verb of looking ("tell me how to search my pc"): a "show me how" is one too. */
const HOW_OR_WHY = String.raw`^(?:(?!\b(?:search|serach|look|lookup|find|locate)\b|\b(?:show|get)(?:\s+me)?\b(?!\s+(?:how|why|the\s+(?:best\s+)?way)\b)).)*\b(?:how|why|ways?)\b`;
const ASKS_HOW = new RegExp(HOW_OR_WHY);
/** A question ("where can i find drivers on my computer", "tell me how to search my pc") is the web's. "do" asks one only before who it asks about ("do i have"), else it says what to do ("do a search"). */
const ASKING = new RegExp(
  String.raw`^(?:how|why|what|when|where|who|which|whether|is|are|does|did|should|do(?=\s+(?:i|we|you|they)\b))\b|${HOW_OR_WHY}`,
);
/** The verbs of looking; "show" and "get" count with "me" or before "the", "my", "this" ("can i get netflix on my laptop" asks for no lookup). */
const VERBS_WITHIN = String.raw`\b(?:search(?:\s+for)?|serach|look(?:\s+(?:for|up))?|lookup|find|locate|show\s+me|get\s+me|(?:show|get)(?=\s+(?:the|my|that|this|all)\b))\b`;
/** The same, unless a question of how follows ("search for how to ..."). */
const VERB_WITHIN = String.raw`${VERBS_WITHIN}(?!\s+(?:for\s+)?${GENERAL})`;
const LOOK_WITHIN = String.raw`\b(?:search|serach|look)\s+(?:through\s+|in\s+|on\s+|of\s+)?`;
/** "... search my pc ...", or "... find the lease on my computer". */
const lookingIn = (verb: string, places: string): RegExp =>
  new RegExp(String.raw`(?:${LOOK_WITHIN}${places}|${verb}.*?${PLACE}${places})(?=[\s,;.]|$)`);
const MY_OWN_LATER = lookingIn(VERB_WITHIN, String.raw`(?:${THIS_PC}|${STUFF})`);
// A source of the user's own that is named is looked in, whatever the words looked for ask.
const MY_THINGS_LATER = lookingIn(VERBS_WITHIN, OWN_THINGS);
const EVERY_PLACE_LATER = new RegExp(
  String.raw`${LOOK_WITHIN}(?:everything|everywhere)(?=[\s,;.]|$)`,
);
const EVERYWHERE_LATER = new RegExp(String.raw`${VERB_WITHIN}\s+.+\s+everywhere${POLITE}$`);
/**
 * A later part that hands on or works on what was found ("and send it to sam", "then tell me what it says"). The whole part has to say it: a verb, maybe whom, what was found (it, them, "these",
 * a "one", "the files", what it says), and then only how or, for a verb that sends, to whom. "me" or "to sam" alone are not what was found, and words that go on say something else ("tell me it
 * will rain", "email sam that I will be late", "tell them to wait", "show me the files in my music"), so that such a request is not a task and its words about the user's own things stay here.
 */
const SENDING = String.raw`(?:send|e-?mail|mail|message|share|forward|attach|copy|move|save|post|upload|add|give|show|read)`;
const DOING = String.raw`(?:print|open|tell|summari[sz]e|translate|rename|delete|play|put)`;
// "to wait" is what someone is to do, not whom it is sent to.
const INFINITIVES = String.raw`(?:wait|stop|go|come|call|confirm|meet|bring|be|do|get|pay|check|leave|stay|help|know|join|reply|respond|cancel|start|finish|remember|read|see|look|make|take|have|buy|rest|sleep|end|work|try|ask|tell|find|sign|review|update|fix)`;
const WHOM = String.raw`(?:me|us|him|her|them|(?:the|a|an|my|our)\s+(?!(?:end|stop)\b)\S+(?:\s+\S+)?|(?!${INFINITIVES}\b)\S+)`;
const HOW = String.raw`(?:(?:to|with)\s+(?:me|us)|for\s+me|please|too|as\s+well|now|later|again|aloud|out\s+loud|by\s+(?:e-?mail|mail|message)|(?:in|into|with)\s+(?:(?:a|an|the|my)\s+)?(?:folder|zip|list|table|note|e-?mail|file|english|french|german|spanish|hindi|notepad|word|excel|powerpoint|outlook|paint|browser|chrome|edge)|as\s+(?:a|an)\s+(?:list|table|note|file|pdf|zip|summary|e-?mail))`;
const THINGS = String.raw`(?:results?|files?|documents?|docs?|pdfs?)`;
const WHICH = String.raw`(?:(?:newest|latest|oldest|first|last|second|third|biggest|largest|smallest|other|same|top|most\s+recent)\s+)?`;
// A "that" or "this" alone may begin a sentence of its own ("email sam that."), so it is what was found only with where it goes ("send that to sam").
const REFERENCE = String.raw`(?:it|them|(?:this|that)(?=\s+(?:to|with|in|into)\s)|these|those|ones?|(?:this|that)\s+one|(?:these|those)\s+(?:ones|${THINGS})|(?:one|all|each|both|some|any)\s+of\s+(?:it|them|these|those)|the\s+${THINGS}|the\s+${WHICH}ones?(?:\s+(?:from|about)\s+(?:(?:the|my|our)\s+)?\S+(?:\s+\S+)?|\s+(?:that|which)\s+\S+(?:\s+\S+){0,2})?|(?:what\s+(?:it|they)\s+(?:says?|contains?|means?)|what(?:'s|\s+is|\s+are)\s+(?:in|inside)\s+(?:it|them)|what\s+(?:you\s+)?(?:found|find))(?:\s+(?:about|for)\s+(?:(?:the|my|our)\s+)?\S+(?:\s+\S+)?)?)`;
/** What follows the verb: maybe whom, "a copy of" and the like, what was found, and how, to the end of the part. */
const restOf = (how: string): string =>
  String.raw`(?:\s+(?:me|us|him|her|them|(?:my|our)\s+\S+|(?!(?:the|a|an|it|that|this|those|these|one|what|about|my|our)\b)\S+))?(?:\s+(?:a|an|the|one|two|\d+)\s+(?:cop(?:y|ies)|summary|list)\s+of|\s+(?:the\s+)?(?:text|contents?|totals?|details?|numbers?)\s+(?:from|of|in)|\s+about)?\s+${REFERENCE}(?:\s+${how})*[\s,;.!?]*$`;
const HANDS_ON = new RegExp(
  String.raw`^(?:${SENDING}${restOf(String.raw`(?:${HOW}|(?:to|with)\s+${WHOM})`)}|${DOING}${restOf(HOW)}|open${restOf(`(?:${HOW}|up)`)})`,
);
// Words about what was found may go on after a comma or a period ("tell me that, it will rain"), so a mark ends a part only where a verb that hands on follows.
const JOINS = new RegExp(
  String.raw`\s*[,;.]?\s+(?:and\s+then|and|then|after\s+that|afterwards|after\s+which)\s+|(?:\s*[,;]|\.(?=\s))\s*(?=(?:(?:please|also|now)\s+)*(?:${SENDING}|${DOING})\b)`,
);

/** Whether the words, outside quotes, go on after a joiner to hand on what was found: the only way that words about the user's own things make a task of the Queen. */
export function handsOnWhatIsFound(text: string): boolean {
  return maskQuotes(text)
    .split(JOINS)
    .slice(1)
    .some((part) => HANDS_ON.test(alone(part)));
}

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
  if (SEARCHING.test(plain) && ON_MY_STUFF.test(plain)) return true;
  if (SEARCHING.test(plain) && !QUESTION.test(plain) && ON_THIS_PC.test(plain)) return true;
  const clauses = clausesOf(plain);
  const first = clauses[0] ?? plain;
  if (EVERY_PLACE.test(plain)) return !namesTheWeb(plain, first);
  if (clauses.some((clause) => EVERYWHERE_AT_END.test(clause))) return true;
  if (ASKING.test(plain)) return false;
  return (
    MY_OWN_LATER.test(plain) ||
    (EVERY_PLACE_LATER.test(plain) && !namesTheWeb(plain, first)) ||
    clauses.some((clause) => EVERYWHERE_LATER.test(clause))
  );
}

function namesMyThings(text: string): boolean {
  const plain = maskQuotes(text);
  if (MY_THINGS_FIRST.test(plain)) return true;
  if (WEB_FIRST.test(plain)) return false;
  // A search that names one of the user's own sources is of it, whatever the words looked for ask ("search for why we rejected acme in my browser history").
  if (SEARCHING.test(plain) && IN_MY_THINGS.test(plain)) return true;
  return !ASKING.test(plain) && MY_THINGS_LATER.test(plain);
}

/** A lookup in the user's own places that other words come before, a question too ("where can i find the lease in my documents"), unless it asks how or why. */
function looksInMine(text: string): boolean {
  const plain = maskQuotes(text);
  if (WEB_FIRST.test(plain) || ASKS_HOW.test(plain)) return false;
  return MY_OWN_LATER.test(plain) || MY_THINGS_LATER.test(plain);
}

/** The words with "search" that was typed wrong ("serach") written right, as the web search reads them too; else the words as they are. */
export function spelled(text: string): string {
  const fixed = matchLeadingVerb(text, ['search']);
  return fixed === null || fixed.exact ? text : `search ${fixed.rest}`.trim();
}

/** Whether the words (lower case, as the commands read them) ask for a search of this PC, also with a verb that was typed wrong, in any part of them: it is answered here, never by the web or a task. */
export function asksThisPc(text: string): boolean {
  // The first part is the start of the whole, and is read with what follows it (a place on the web said at the end).
  const whole = alone(text);
  return [whole, ...partsOf(whole).slice(1)].some(
    (part) => namesThisPc(part) || namesThisPc(spelled(part)),
  );
}

/** Whether no command that sends words out may take them: a search of this PC, one that says which of the user's own things it looks in, or a video or a sound on this PC. */
export function keepsWords(text: string): boolean {
  if (asksThisPc(text) || MY_OWN_IN_HINDI.test(maskQuotes(text))) return true;
  return [text, ...partsOf(text)].some((part) => {
    if (namesMyThings(part) || namesMyThings(spelled(part)) || looksInMine(part)) return true;
    const plain = maskQuotes(part);
    return PLAYING.test(plain) && (ON_THIS_PC.test(plain) || IN_MY_THINGS.test(plain));
  });
}
