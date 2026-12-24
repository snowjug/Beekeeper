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

/** Where another question or request may begin: punctuation (not the colon of "d: drive"), or an "or" or "but" before one ("how do I open it or what is in …"; "by name or date" goes on). */
const NEXT_CLAUSE =
  /(?:[.?!;]|(?<!\b[a-z]):)+(?=\s|$)|\s+(?:or|but)\s+(?=(?:what|which|who|when|where|did|do|does|is|are|can|the|a|an|my|show|tell|give|list|find|read|summari[sz]e|explain|open|send|e-?mail)\b)/;

/** The clauses after the first, each on its own as a request: what a later one asks counts too ("here is how to help: find … on my pc"). */
const laterClauses = (text: string): string[] =>
  maskQuotes(text).split(NEXT_CLAUSE).slice(1).map(alone);

export const THIS_PC = String.raw`(?:my|this)\s+(?:pc|computer|laptop)`;
export const POLITE = String.raw`(?:\s+(?:please|now|right\s+now|today|tonight|for\s+me|thanks|thank\s+you|a\s+lot|so\s+much|very\s+much|okay|ok|too|also|as\s+well|first|again|quickly|real\s+quick|asap))*`;

/**
 * The words that may stand before the noun of one's own thing ("my old but important documents", "my proof of purchase documents", "my end of the year reports"): any, up to a word that begins
 * another phrase (a determiner, a pronoun, "is"), or a sentence's end. Each word is read one way only, so they are read in one pass. A question of how allows only `QUALIFIERS`, as every word
 * of one must be known.
 */
const WORDS_BEFORE = String.raw`(?:of\s+(?:the|a|an)\s+|(?!(?:a|an|the|my|your|our|i|you|we|they|it|he|she|is|are|was|were|there|here)(?=\s))(?:[^\s,;:!?.]|\.(?=\S))+\s+)*`;
const QUALIFIERS = String.raw`(?:latest|last|recent|old|new|onedrive|personal|private|work|own|saved|school|business)`;
const QUALIFIER = String.raw`(?:${QUALIFIERS}\s+)?`;
/** This PC by any words for it, where a search of it is told apart ("on my work laptop"). */
const MY_PC = String.raw`(?:my|this)\s+${WORDS_BEFORE}(?:pc|computer|laptop)`;

const STUFF = String.raw`(?:all\s+(?:of\s+)?)?my\s+${WORDS_BEFORE}(?:stuff|things)`;
/** The words for the user's own things: folders, and what Beekeeper keeps. */
const OWN_NOUN = String.raw`(?:files?|documents?|docs?|downloads?|desktop|pictures?|photos?|folders?|notes?|reminders?|(?:browser\s+)?history|clipboard(?:\s+history)?)`;
/** The user's own things by the word for them. */
const OWN_THINGS = String.raw`(?:all\s+(?:of\s+)?)?my\s+${WORDS_BEFORE}${OWN_NOUN}`;
/** The words with which a request looks for something. */
const SEARCHES = String.raw`(?:search(?:\s+for)?|look\s+(?:for|up)|lookup|find|locate|show(?:\s+me)?|get(?:\s+me)?)`;
const LOOK_IN = String.raw`^(?:search|look)\s+(?:through\s+|in\s+|on\s+)?`;
const PLACE = String.raw`\s(?:on|in|through|across|from|inside|within)\s+`;

/** "search my pc for ...", "search all my stuff": the user's own, whatever the words after say. */
const MY_OWN = new RegExp(String.raw`${LOOK_IN}(?:${STUFF}|${MY_PC})(?=[\s,;.]|$)`);
/** "search everything ...", "universal search ...": every place, unless its first part ends by naming the web. */
const EVERY_PLACE =
  /^(?:search|look)\s+(?:through\s+|in\s+)?(?:everything|everywhere)(?=[\s,;.]|$)|^universal\s+search(?=[\s,;.]|$)/;
/** A search that says, anywhere, that it looks on this PC: "search for the lease on my pc ...". */
const SEARCHING = new RegExp(String.raw`^${SEARCHES}\b`);
const ON_THIS_PC = new RegExp(String.raw`${PLACE}(?:${MY_PC}|${STUFF})(?=[\s,;.]|$)`);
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
/** What may stand between "how" or "why" and the verb of looking: "how do I …", "why can't I …", "the best way to …". No word is matched by two of them (that would take for ever to fail). */
const HOW_HELPERS = String.raw`(?:\s+(?:come|to|do|does|did|can|can't|cannot|could|couldn't|should|would|is|are|am|i|you|we|they|one|it|the|my|a|an|be|not|don't|doesn't|won't|isn't|aren't|ever|even|just|best|go\s+about|start|begin|\w+ly))*`;
/**
 * A question of how or why that asks of the verb of looking, the first there is ("tell me how to search my pc", a "show me how" too). "here is how to help: find …" asks nothing of how of the
 * search.
 */
const HOW_OR_WHY = String.raw`^(?:(?!\b(?:search|serach|look|lookup|find|locate)\b|\b(?:show|get)(?:\s+me)?\b(?!\s+(?:how|why|the\s+(?:best\s+)?way)\b)).)*\b(?:how|why|ways?)\b${HOW_HELPERS}\s+(?:search|serach|look|lookup|find|locate|show|get)\b`;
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
const MY_OWN_LATER = lookingIn(VERB_WITHIN, String.raw`(?:${MY_PC}|${STUFF})`);
// A source of the user's own that is named is looked in, whatever the words looked for ask.
const MY_THINGS_LATER = lookingIn(VERBS_WITHIN, OWN_THINGS);
const EVERY_PLACE_LATER = new RegExp(
  String.raw`${LOOK_WITHIN}(?:everything|everywhere)(?=[\s,;.]|$)`,
);
const EVERYWHERE_LATER = new RegExp(String.raw`${VERB_WITHIN}\s+.+\s+everywhere${POLITE}$`);
/**
 * A later part that does something with what was found: it says a verb for it and names it ("and send it to Mary Jane", "then tell me what it says"). It decides only whether the Queen is offered the
 * request, never whether she is given it (the user says so), so that it may take what only seems to hand something on. No part of it is tried over and over (the words can be long).
 */
const HANDS_ON =
  /^(?:send|e-?mail|mail|message|share|forward|attach|copy|move|save|print|post|upload|open|read|show|tell|give|summari[sz]e|translate|rename|delete|play|put|add)\b.*?\b(?:it|them|this|that|these|those|one|ones|results?|files?|documents?|docs?|pdfs?|what\s+(?:you\s+)?(?:found|find))\b/;
const JOINS =
  /\s+(?:and\s+then|and|then|after\s+that|afterwards|after\s+which)\s+|\s*[,;]\s*|\.\s+/;

/** Whether the words, outside quotes, go on after a joiner to hand on what was found: then a task of the Queen is offered for words about the user's own things. */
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
  return [whole, ...partsOf(whole).slice(1), ...laterClauses(whole)].some(
    (part) => namesThisPc(part) || namesThisPc(spelled(part)),
  );
}

/** Advice asked about how things are kept: "anything wrong with saving backups" looks nothing up, "anything wrong with pricing" does. */
const EVALUATED = String.raw`(?:wrong|bad|risky|unsafe|dangerous|harmful)\s+(?:with|about|in)\s+(?:saving|keeping|storing|putting|leaving|backing\s+up|syncing|sharing|moving|deleting|organi[sz]ing|naming|using|having)\b`;
/** What the user says they wrote or kept, or asks whether they have ("did I write", "I've saved", "is there anything"); "how do I save" says none of it, and nor does advice asked for. */
const I_KEPT = new RegExp(
  String.raw`\bdid\s+i\s+(?:write|note|save|put|keep|type|record|mention|say)\b|\bhave\s+i\s+(?:written|noted|saved|put|kept|typed|recorded|mentioned|said|got)\b|\bi(?:\s+have|'ve|\s+had)?\s+(?:wrote|written|noted|saved|kept|typed|recorded|mentioned)\b|\b(?:do\s+i\s+have|is\s+there)\s+(?:anything|something)\b(?!\s+${EVALUATED})`,
  'g',
);
/** "what's in my notes", "what did my documents say", "does my history mention …", "which of my documents …". */
const MINE_SAYS = new RegExp(
  String.raw`\bwhat(?:'?s|\s+is|\s+was|\s+do\s+i\s+have)\s+(?:(?:written|saved|noted)\s+)?(?:in|on|inside|within)\s+my\s+${WORDS_BEFORE}${OWN_NOUN}\b|\bwhat\s+my\s+${WORDS_BEFORE}${OWN_NOUN}\s+(?:say|says|mention|mentions|contain|contains)\b|\b(?:do|does|did)\s+(?:any\s+of\s+)?my\s+${WORDS_BEFORE}${OWN_NOUN}\s+(?:say|mention|contain)\b|\bwhich\s+(?:of\s+)?my\s+${WORDS_BEFORE}${OWN_NOUN}\b`,
);
/** A character of a host's or a share's name, in any alphabet ("\\a\财务\…"). */
const NAME = String.raw`[\w.$\u0080-\uffff-]`;
/** Videos and music as folders, not as arts or apps ("in my music app"). */
const MEDIA = String.raw`(?:videos|music(?!\s+(?:app|player|service|account|subscription|theory|taste)\b))`;
/** OneDrive and a drive of the user's ("my usb drive", "my external hard drive", "the d: drive"), not the drive to work. */
const DRIVE = String.raw`(?:onedrive(?:\s*-\s*\w+)?|(?:(?:usb|external|hard|shared|network|removable|backup)\s+){0,2}(?:[a-z]:?\s+)?drive(?!\s+(?:to|home|there|back)\b))`;
/** "drive d", "drive e:": a letter said after ("a" and "i" are words too, and are read as letters only with their colon). */
const DRIVE_LETTER = String.raw`drive\s+(?:[b-hj-z]:?|[ai]:)`;
/** "how do I see what's in my clipboard": a question of how to look, with nothing more asked of what is there. */
const SEE_WHAT = new RegExp(
  String.raw`^how\s+(?:to|(?:do|can|could|would|should)\s+(?:i|you|we))\s+(?:see|check|find\s+out|view|tell|list)\s+what(?:'?s|\s+is)\s+(?:in|on|inside|within)\s+(?:(?:my|your|the|this)\s+)?${QUALIFIER}(?:${OWN_NOUN}|${MEDIA}|${DRIVE}|stuff|things)(?:\s+folder)?\s*[?.!]*$`,
);
/** "go through my documents and …" looks through them. */
const GO_THROUGH = new RegExp(String.raw`\bgo(?:ing)?\s+through\s+${OWN_THINGS}\b`, 'g');
/**
 * A folder or a drive of the user's, anywhere in a sentence, however it is named: "in my notes", "in the documents folder", "from your downloads", "on my usb drive", "in onedrive".
 */
const MY_PLACE = new RegExp(
  String.raw`(?:^|\s)(?:on|in|through|across|from|inside|within|under)\s+(?:(?:all\s+(?:of\s+)?)?(?:my|your|our)\s+${WORDS_BEFORE}(?:${OWN_NOUN}|${MEDIA}|${DRIVE}|stuff|things)|(?:(?:the|this|that)\s+)?${QUALIFIER}(?:documents|downloads|desktop|pictures|photos|videos|music)\s+folder|(?:(?:the|this|that)\s+)?(?:downloads|onedrive(?:\s*-\s*\w+)?)|(?:the|this|that)\s+(?:(?:usb|external|removable|backup|hard|shared|network)\s+(?:hard\s+)?|[a-z]:?\s+)drive|(?:(?:the|this|that|my|your|our)\s+)?${DRIVE_LETTER}|(?:(?:my|the|your)\s+)?[a-z]:|(?:\\\\|//)(?:${NAME}+|\?(?=[\\/])))(?=[\s\\/,;.?!']|$)`,
);
/**
 * A question of how it is done, up to its verb: "how do I save", "how can I start going through", "the best way to go through". Only the words of keeping or of looking through that it holds
 * are part of it: "here is how to help: what do my documents say …" asks nothing of how of what the documents say.
 */
const HOW_IT_IS_DONE =
  /\b(?:how\s+(?:to|do|did|can|could|should|would|does|have)\s+(?:(?:i|you|we|one)\s+)?|(?:best\s+)?ways?\s+(?:to|of)\s+)(?:(?:start|begin|be|keep|continue|go\s+about|best|even|just|ever|\w+ly)\s+){0,3}(?:go(?:ing)?\s+through|write|written|note|noted|save|saved|put|keep|kept|type|typed|record|recorded|mention|mentioned|say|said)\b/g;

/**
 * A question about what is in the user's own things, or a look through them by other words, in one sentence: "what did I write in my notes about …", "in my notes what did I write …",
 * "go through my documents and …". A question of how it is done ("how did I save …", "how do I see what is in …") is not one.
 */
function recallsMine(plain: string): boolean {
  return plain.split(/[.?!;]+(?=\s|$)/).some((sentence) => {
    if (MINE_SAYS.test(sentence) && !SEE_WHAT.test(sentence.trim())) return true;
    const found = [
      ...sentence.matchAll(GO_THROUGH),
      ...(MY_PLACE.test(sentence) ? sentence.matchAll(I_KEPT) : []),
    ];
    if (found.length === 0) return false;
    const asked = [...sentence.matchAll(HOW_IT_IS_DONE)];
    return found.some(
      ({ index }) => !asked.some((how) => index >= how.index && index < how.index + how[0].length),
    );
  });
}

/**
 * Whether words look through the user's own things or ask what they kept in them: a search of this PC, one that says which of them it looks in, a question of what was written there, or a
 * video or a sound on this PC.
 */
export function looksThroughMine(text: string): boolean {
  if (asksThisPc(text) || MY_OWN_IN_HINDI.test(maskQuotes(text))) return true;
  return [text, ...partsOf(text), ...laterClauses(text)].some((part) => {
    if (namesMyThings(part) || namesMyThings(spelled(part)) || looksInMine(part)) return true;
    const plain = maskQuotes(part);
    if (recallsMine(plain)) return true;
    return PLAYING.test(plain) && (ON_THIS_PC.test(plain) || IN_MY_THINGS.test(plain));
  });
}

/*
 * What may be asked about the user's places and still go out: how to manage files as such, or a folder that is in trouble. Every word of such a clause is one of these lists, so that nothing
 * of what is in the files ("the acquisition price in my documents …") can be in it.
 */
/** Files as such, and nothing of what is in them: "a file", "my old photos", "them". */
const SOME_FILES = String.raw`(?:(?:a|an|the|my|these|those|some|any|all|of|large|big|duplicate|temporary|hidden|deleted|${QUALIFIERS})\s+){0,4}(?:files?|photos?|pictures?|documents?|docs?|folders?|downloads?|notes?|videos?|music|pdfs?|backups?|passwords?|stuff|things|data|desktop|them|it)`;
/** What is done with files, which asks nothing of what they hold. */
const UPKEEP = String.raw`(?:sav(?:e|ing)|stor(?:e|ing)|keep(?:ing)?|put(?:ting)?|organi[sz](?:e|ing)|sort(?:ing)?|mov(?:e|ing)|cop(?:y|ying)(?:\s+and\s+past(?:e|ing))?|drag(?:ging)?\s+and\s+drop(?:ping)?|back(?:ing)?\s+up|sync(?:ing)?|delet(?:e|ing)|clean(?:ing)?(?:\s+up)?|free(?:ing)?\s+up|arrang(?:e|ing)|renam(?:e|ing)|nam(?:e|ing)|shar(?:e|ing)|protect(?:ing)?|encrypt(?:ing)?|restor(?:e|ing)|recover(?:ing)?|open(?:ing)?|find(?:ing)?|go(?:ing)?\s+through)`;
/**
 * A place of no one's words: the user's own folders, devices, and who is shared with. Each reads one way only (inside the repeats of `AS_SUCH` a second way would take for ever to fail): "usb
 * drive" is "usb" and then "drive", and "a drive" is no drive letter.
 */
const SOME_PLACE = String.raw`(?:(?:old|new|other|external|hard|shared|network|removable|backup|latest|last|recent|personal|private|work|own|saved|school|business)\s+){0,2}(?:${OWN_NOUN}|videos|music|pc|computer|laptop|stuff|things|${DRIVE_LETTER}|(?:(?:[b-z]|[a-z]:)\s+)?drive|usb(?:\s+stick)?|phone|camera|onedrive|cloud|team|family|friends|colleagues|coworkers)(?:\s+(?:folder|drive))?`;
/** Where, how and how well, after which the clause ends. */
const AS_SUCH = String.raw`(?:\s+(?:by\s+(?:name|date|type|size|kind|month|year)(?:\s+or\s+(?:name|date|type|size|kind))?|(?:in|on|from|to|into|onto|inside|within|with|under|or)\s+(?:(?:my|your|our|the|this|that|a|an)\s+)?${SOME_PLACE}|faster|quickly|easily|better|properly|safely|automatically|again|and\s+${UPKEEP}\s+${SOME_FILES}))*\s*[?.!]*$`;
/** "how do I organize …", "how can I start going through …", "help me back up …", "is there anything wrong with saving …", "what should I put on …". */
const UPKEEP_HELP = new RegExp(
  String.raw`^(?:(?:(?:tell\s+me|explain|show\s+me)\s+)?how\s+(?:to|(?:do|did|can|could|should|would)\s+(?:i|you|we))\s+(?:(?:start|begin|be|keep|go\s+about|best|even|just|ever|quickly|easily|properly|safely|actually|really|simply|correctly|automatically|efficiently|neatly|ideally|manually)\s+){0,3}|(?:(?:what(?:'?s|\s+is)\s+)?(?:the\s+)?(?:best\s+)?way\s+to|help\s+me(?:\s+to)?|(?:give\s+me\s+)?(?:some\s+)?(?:tips|advice|ideas)\s+(?:on|for)|is\s+there\s+(?:anything|something)\s+(?:wrong|bad|risky|unsafe|dangerous|harmful)\s+(?:with|about|in)|(?:what\s+)?(?:should|can|could)\s+i)\s+)${UPKEEP}(?:\s+${SOME_FILES})?${AS_SUCH}`,
);
/** "why is my documents folder so big": the folder itself is asked about. */
const WHY_SO = new RegExp(
  String.raw`^why\s+(?:is|are)\s+(?:my|the|your)\s+${QUALIFIER}(?:${OWN_NOUN}|videos|music|onedrive)(?:\s+folder)?\s+(?:so\s+)?(?:big|large|full|slow|empty|huge|cluttered|messy)\s*[?.!]*$`,
);
/** "my photos are not syncing from my pictures folder": trouble with them, not anything in them. */
const TROUBLE = new RegExp(
  String.raw`^(?:why\s+(?:is|are|isn'?t|aren'?t)\s+)?(?:my|the)\s+${QUALIFIER}(?:${OWN_NOUN}|videos|music|onedrive)(?:\s+folder)?(?:\s+(?:is|are))?(?:\s+not|n't)?\s+(?:syncing|working|opening|showing(?:\s+up)?|loading|updating)(?:\s+(?:from|to|in|on|with)\s+(?:(?:my|the)\s+)?${SOME_PLACE})*\s*[?.!]*$`,
);
/** What is done in an editor with what a document is made of, which asks nothing of what it says: "how do I add a table in my document". */
const EDITING = String.raw`(?:add|insert|create|make|change|edit|format|remove|delete|resize|move|copy|center|align|number|print|export|convert|save|protect|sign|compress|rotate|crop|fix|undo|find)`;
const DOCUMENT_PART = String.raw`(?:tables?|table\s+of\s+contents|page\s+numbers?|page\s+breaks?|page\s+orientation|headers?|footers?|footnotes?|fonts?|font\s+size|margins?|images?|pictures?|photos?|links?|hyperlinks?|comments?|signatures?|watermarks?|columns?|rows?|titles?|headings?|bullet\s+points?|line\s+spacing|sections?|text\s+box(?:es)?|charts?|graphs?|shapes?|symbols?|colou?rs?|borders?|spelling|grammar|word\s+count|formatting|text|it|them|one)`;
const EDIT_HELP = new RegExp(
  String.raw`^(?:how\s+(?:to|(?:do|can|could|should|would)\s+(?:i|you))|(?:what(?:'?s|\s+is)\s+)?(?:the\s+)?(?:best\s+)?way\s+to)\s+${EDITING}\s+(?:(?:a|an|the|my|some|all|new|another)\s+)?${DOCUMENT_PART}(?:\s+and\s+${DOCUMENT_PART})?${AS_SUCH}`,
);
const HELP: readonly RegExp[] = [UPKEEP_HELP, EDIT_HELP, WHY_SO, TROUBLE, SEE_WHAT];
const isHelp = (text: string): boolean => HELP.some((help) => help.test(text));

/** A thing of the user's as words take it as their object: "my usb drive", "my tax documents folder", "the downloads folder". */
const MY_OBJECT = String.raw`(?:(?:all\s+(?:of\s+)?)?(?:my|your|our)\s+${WORDS_BEFORE}(?:${OWN_NOUN}|${MEDIA}|${DRIVE}|stuff|things)(?:\s+folder)?|(?:the|this|that)\s+${QUALIFIER}(?:documents|downloads|desktop|pictures|photos|videos|music)\s+folder)`;
/**
 * "my notes about …", "the documents folder for …", "my photos of …": what is in them, with no word for where; or words that read one of them ("check my usb drive …", "read my documents
 * folder and …", "a summary of my clipboard history").
 */
const MY_CONTENT = new RegExp(
  String.raw`\b${MY_OBJECT}(?:\s*,)?\s+(?:about|on|regarding|concerning|for|mentioning|that|which|with|from|of)\b|\b(?:check|read|scan|review|analy[sz]e|compare|summari[sz]e|explain|translate|go\s+(?:over|through)|look\s+(?:at|through|in)|(?:contents?|summary|gist|overview)\s+of|share|e-?mail|send|upload|post|attach|forward)\s+(?:(?:a\s+copy|all)\s+of\s+)?${MY_OBJECT}\b`,
);
/**
 * Where another request may follow a web search: a mark, a joiner ("as well as", "&"), or a verb of its own with its object ("… print the contract", "… email me the plan"; "how to print the
 * labels" goes on).
 */
const AFTER_WEB =
  /\s*[,;()]\s*|\s+[&+/–—-]+(?=\s)|\s+(?:and(?:\/or)?|then|also|plus|next|finally|as\s+well\s+as|along\s+with|together\s+with|in\s+addition\s+to|besides|additionally|moreover|furthermore|meanwhile|after|afterwards|so|but|because|before|if|when|while)(?=\s|$)|(?<!\bto)(?=\s+(?:print|check|read|send|e-?mail|mail|message|share|forward|attach|upload|post|give|save|open|summari[sz]e|explain|translate|compare|review|analy[sz]e|scan|copy|move|rename|delete|find|show|tell)\s+(?:the|my|our|your|this|that|these|those|all|a|an|some|me|us|them|him|her|it)\b)/;
/** A thing of the user's, however it is used: what is asked after a web search names them too ("… share my notes"). */
const MY_THING = new RegExp(String.raw`\b${MY_OBJECT}\b`);

/** What a web search asks for: the words after "search the web for". */
const searchedFor = (search: string): string =>
  search.replace(WEB_FIRST, '').replace(/^(?:\s+(?:for|about))?\s+/, '');

/**
 * The parts of a clause, as they are read for what they ask of the user's things: their words (a place is read as written, with the colon of "d:"), the same as a request of its own, and whether
 * the web takes them. A web search ("search the web for …") takes its own words, not what is asked after them; a question of how is one search ("how to organize and sort files …").
 */
function partsAsked(clause: string) {
  const trimmed = clause.trim();
  if (!WEB_FIRST.test(trimmed))
    return [{ words: clause, said: trimmed, theWebs: false, afterWeb: false }];
  const [search = '', ...after] = isHelp(searchedFor(trimmed))
    ? [trimmed]
    : trimmed.split(AFTER_WEB);
  return [
    { words: search, said: search, theWebs: true, afterWeb: false },
    ...after.map((part) => ({ words: part, said: alone(part), theWebs: false, afterWeb: true })),
  ];
}

/**
 * A search or a video, a browser or YouTube opened first or not ("open youtube and play …", "open google. search for …", "youtube for …"): what is asked after it is read as after "search
 * google for". The words that name the web first themselves (`WEB_FIRST`) are read by `partsAsked`.
 */
const SEARCH_LEAD =
  /^(?:(?:open|go\s+to|launch|start|take\s+me\s+to)\s+(?:google\s+chrome|google|bing|chrome|microsoft\s+edge|edge|firefox|you\s?tube|(?:(?:the|my)\s+)?browser)(?:\s*[,.;]+\s*(?:(?:and|then)\s+)*|\s+(?:and\s+(?:then\s+)?|then\s+)?))*(?=(?:search|google|bing|look\s?up|find|youtube|play|listen|watch|put\s+on|stream|show(?=.*\son\s+youtube\b))\b)/;
/** The words of such a lead up to what is looked for. */
const LEAD_VERB =
  /^(?:search|google|bing|look\s?up|find|youtube|play|listen(?:\s+to)?|watch|put\s+on|stream|show(?:\s+me)?)(?:\s+(?:for|about))?\s+/;

/** Whether such a search goes on to a thing of theirs ("… for cats and share my documents"), a search that asks how aside. */
function goesOnToMine(plain: string): boolean {
  const lead = SEARCH_LEAD.exec(plain);
  if (lead === null) return false;
  const search = plain.slice(lead[0].length);
  if (lead[0] === '' && WEB_FIRST.test(search)) return false;
  if (isHelp(search.replace(LEAD_VERB, ''))) return false;
  return search
    .split(NEXT_CLAUSE)
    .flatMap((clause) => clause.split(AFTER_WEB))
    .slice(1)
    .some((part) => MY_THING.test(part) && !isHelp(alone(part)));
}

/**
 * Whether a part names a place of the user's own, or what is in their things, or comes after one that does, and is no help with them: what it asks about is theirs ("the plan in my documents",
 * "compare my notes on …", "… then tell me what it says"). A web search takes its own words, unless their things were named before them; after it, a thing of theirs that is named ("… share my
 * notes") and a search of this PC ("… as well as search my pc for …") are theirs too. Help with files, the whole of it, is no one's own.
 */
function asksAboutMine(plain: string): boolean {
  if (isHelp(plain.trim())) return false;
  if (goesOnToMine(plain.trim())) return true;
  let named = false;
  let searched = false;
  for (const { words, said, theWebs, afterWeb } of plain.split(NEXT_CLAUSE).flatMap(partsAsked)) {
    if (said === '') continue;
    const web = theWebs || WEB_FIRST.test(said);
    // What comes after a web search, also in a sentence of its own, is what is asked after it.
    const names =
      MY_PLACE.test(words) ||
      MY_CONTENT.test(words) ||
      ((afterWeb || (searched && !web)) && (MY_THING.test(words) || asksThisPc(said)));
    // Once their things are named, what follows may speak of them in any words: it is theirs too.
    if ((named || (names && !web)) && !isHelp(web ? searchedFor(said) : said)) return true;
    named ||= names;
    searched ||= web;
  }
  return false;
}

/*
 * What says what to do with files, and nothing of what is in them ("move the PDFs in my downloads to documents"): a verb of managing, files by their kind, where they are and how. Every word of
 * it is one of these lists (quoted words stand as x's), so that "copy the price from my documents to a note" is none.
 */
/** Files by their kind: "the PDFs", "my old photos", "duplicate screenshots", "them". */
const FILES_BY_KIND = String.raw`(?:(?:a|an|the|my|these|those|some|any|all|of|large|big|duplicate|temporary|hidden|deleted|${QUALIFIERS})\s+){0,4}(?:(?:pdf|word|excel|powerpoint|jpe?g|png|mp3|mp4|zip|text|txt|csv|image)\s+)?(?:files?|photos?|pictures?|pdfs?|documents?|docs?|images?|videos?|screenshots?|downloads?|desktop|installers?|spreadsheets?|presentations?|archives?|music|songs?|folders?|notes?|copies|duplicates?|everything|them|it|these|those)(?:\s+folder)?`;
const MANAGING = String.raw`(?:move|copy|rename|sort|organi[sz]e|tidy(?:\s+up)?|clean(?:\s+up)?|delete|remove|back\s+up|zip|compress|archive|arrange|group|categori[sz]e)`;
/** Where from and to, and how: "in my downloads", "to documents", "by date", "by replacing xxxxx with xxxxx", "to lowercase". */
const HOW_MANAGED = String.raw`(?:(?:from|in|on|inside|within|of|to|into|onto)\s+(?:(?:my|the|a|an)\s+)?${QUALIFIER}(?:documents|downloads|desktop|pictures|photos|videos|music|onedrive|(?:(?:usb|external)\s+)?drive|folders?)(?:\s+folder)?|by\s+(?:name|date|type|size|kind|month|year|extension)(?:\s+and\s+(?:name|date|type|month|year))?|by\s+(?:replacing\s+x+\s+with\s+x+|adding\s+x+(?:\s+at\s+the\s+(?:start|end|beginning))?|removing\s+x+|numbering\s+them)|to\s+(?:lower\s*case|upper\s*case|title\s*case)|with\s+(?:underscores|hyphens|dashes)|(?:that\s+(?:are|were)\s+)?older\s+than\s+(?:a|an|one|\d+)\s+(?:days?|weeks?|months?|years?))`;
const MANAGES = new RegExp(
  String.raw`^(?:(?:first|then|and|also|now|next|finally|lastly|please)\s+)*${MANAGING}\s+${FILES_BY_KIND}(?:\s+and\s+${FILES_BY_KIND})?(?:\s+(?:${HOW_MANAGED}|and\s+${MANAGING}\s+${FILES_BY_KIND}))*\s*[?.!]*$`,
);
/** Where a next step begins: what each says is read on its own ("and" joins what is managed too). */
const NEXT_STEP = /\s*(?:[,;]|\bthen\b)\s*/;
/** A report on what was managed, which asks nothing of what the files hold: "tell me the new names", "tell me how many files are in each folder". */
const REPORTS =
  /^(?:(?:and|then|also|finally|please)\s+)*(?:tell|show)\s+me\s+(?:the\s+(?:new|old)\s+names|how\s+many(?:\s+(?:files|photos|items|there|are|were|is|in|each|every|folder|folders|you|moved|renamed|copied|deleted))*|what\s+you\s+(?:did|changed|moved|renamed|copied|deleted))\s*[?.!]*$/;

/**
 * A server's folder or a device, said anywhere: "\\server\…", "\\a\share", "//server/…", "\\?\…", "\\.\…" (a lone "\\d" of a pattern is none). A one-letter server's share has a letter or a
 * digit, of any alphabet, or a path after it ("\\a\---\x").
 */
const UNC = String.raw`(?:\\\\(?:${NAME}{2,}|[?.])\\|\\\\[\w$\u0080-\uffff-]\\(?:[^\s\\/"'*?<>|:]*[\w\u0080-\uffff]|[^\s\\/"'*?<>|:]+(?=\\[^\s\\]))|//(?:${NAME}{2,}|[?.])/|//[\w$\u0080-\uffff-]/(?:[^\s\\/"'*?<>|:]*[\w\u0080-\uffff]|[^\s\\/"'*?<>|:]+(?=/[^\s/])))`;
/**
 * A path on a drive, but not into the Windows or program folders, which hold nothing of the user's. The folder is judged by the whole path: it ends at a separator, a quote, the end, or a
 * space after which no folder goes on ("c:\windows so big", not "c:\windows backup #1\x"), and ".." anywhere in the path (any character that a name may hold) climbs out of it again.
 */
const DRIVE_PATH = String.raw`[a-z]:[\\/](?![\\/]*(?:windows|program files(?: \(x86\))?|programdata)(?=[\\/"']|$|\s(?![^?*"<>|:]*[\\/]))(?![^?*"<>|:]*[\\/]\.\.))`;
/** A folder of the profile that a path may start from with no drive ("onedrive - contoso" is a work one). */
const PROFILE = String.raw`(?:documents|downloads|desktop|pictures|videos|music|onedrive(?:\s*-\s*[^\\/:*?"<>|]{1,64}?)?)`;
/** The variables of the folders of Windows and of programs, which hold nothing of the user's. */
const SYSTEM_VARIABLES = String.raw`%(?:programfiles(?:\(x86\))?|programw6432|commonprogramfiles(?:\(x86\))?|programdata|allusersprofile|windir|systemroot)%`;
/** Kinds of files and of devices said in a pair ("music/videos", "desktop/mobile apps"), which are no folder of the user's when only words go on after them. */
const SAID_PAIRS = String.raw`(?:(?:music|videos|pictures)\/(?:videos|movies|music|pictures|photos|images|audio|podcasts)|documents\/(?:pdfs?|spreadsheets?|images|photos)|desktop\/(?:mobile|web|laptop|server|tablet|phone|client))(?=[?!.,;"')]*(?:\s|$))`;
/** A path from where one is or from the root, with no drive, "/" as "\": ".\notes.txt", "../…", "\documents\…", "documents/taxes". */
const RELATIVE_PATH = String.raw`(?:\.{1,2}[\\/](?=[^\s\\/])|[\\/]${PROFILE}[\\/]|(?!${SAID_PAIRS})${PROFILE}(?:\\(?=[^\s\\])|\/(?=[^\s\\/])))`;
/** Words that open or read what is named after them. */
const OPENERS = String.raw`open|read|check|summari[sz]e|explain|translate|review|scan|analy[sz]e|compare|show|print|send|e-?mail|attach|upload|share|look\s+at|go\s+over|go\s+through`;
/** Words that read what a folder holds or ask for it, after which even a pair is its path ("what is in documents/photos"; "open source desktop/mobile apps" is software). */
const READS = String.raw`open(?!\s+source\b)|read|check|summari[sz]e|translate|review|scan|analy[sz]e|show|print|send|e-?mail|attach|upload|share|look\s+(?:at|in|inside|through)|search\s+(?:in|inside|through)|go\s+over|go\s+through|list|what(?:'?s|\s+is)\s+in(?:side)?|(?:files?|photos?|pictures?|videos?|documents?|pdfs?)(?:\s+are)?\s+in(?:side)?|contents\s+of`;
/** What changes, sends or runs a file. */
const FILE_VERBS = String.raw`copy|move|delete|remove|rename|zip|compress|archive|back\s+up|forward|mail|message|run|execute|edit|save|load|import|export|convert|sign|encrypt|decrypt`;
/**
 * Talk of a pair just before it, which makes it no folder: a topic ("read more about desktop/web"), a comparison ("the difference between desktop/mobile"), a question of how it is done ("how to
 * organize music/videos") or a search of the web for it.
 */
const TOPIC_OF = String.raw`\b(?:about|differences?\s+between|how\s+(?:to|(?:do|did|can|could|should|would)\s+(?:i|you|we|one))\s+(?:(?:best|just|even|ever|\w+ly)\s+)?(?:${UPKEEP}|[a-z]+)|(?:search|google)\s+(?:(?:google|bing|youtube|online|the\s+(?:web|internet))\s+)?(?:for|about))\s+(?:(?:the|a|an)\s+)?['"]?`;
/** Devices said in a pair before what is made for them, to the end of the clause ("desktop/mobile apps"), are talk of software, unless a path or a file's name goes on after. */
const SOFTWARE_PAIR = String.raw`desktop\/(?:mobile|web|laptop|server|tablet|phone|client)(?:\s+(?:apps?|applications?|frameworks?|development|design|versions?|platforms?|devices?|users?|(?:web)?sites?|support|parity|modes?|views?|browsers?|games?|software|programs?|updates?|clients?|tools?|screens?|layouts?|compatibility|experiences?|builds?))+(?=\s*(?:[?!,;)]|\.(?=\s|$)|$))(?!(?:[^?"'<>|*]|(?<=\w)'(?=\w))*(?:[\\/]|\.[\w-]+))`;
/** Words that name the pair as a folder or its files ('the files in the folder "desktop/mobile apps"'). */
const CALLED_A_FOLDER = String.raw`(?:files?|folders?|director(?:y|ies))\s+(?:(?:in|inside|from|of|on|named|called)\s+)?(?:(?:the|my|our|your|a|an|this|that)\s+)?(?:(?:folder|directory)\s+)?`;
/**
 * A folder read, asked about or acted on, a pair of kinds too ("read documents/photos", "copy just the files out of the tax documents/photos"), as a path with "\" is: any words may stand
 * between, up to the end of a sentence, and only talk of the pair just before it makes it none. A quoted pair is a path's.
 */
const NAMED_FOLDER = String.raw`(?:${READS}|${FILE_VERBS})\s+(?:(?:[^\s,;:!?.]|\.(?=\S))+,?\s+)*(?:${CALLED_A_FOLDER}['"]?|['"](?<!${TOPIC_OF})|(?<!['"])(?<!${TOPIC_OF})(?!${SOFTWARE_PAIR}))${PROFILE}[\\/](?=[^\s\\/])`;
/** A pattern's escapes ("\d", "\s+", "\[" said alone): classes and marks, then a quantifier, a mark that no name goes on with, a space or the end. */
const REGEX_ESCAPE = String.raw`(?:\\{1,2}(?:[dwsbntr0-9pfv]|u[0-9a-f]{4}|x[0-9a-f]{2}|[.^$*+?()\[\]{}|-]))+(?=[*+?{]|\.(?![\w.])|[,;:!?)"'\x60]|\s|$)`;
/** Unix's devices, which are no one's files. */
const DEVICE = String.raw`\/dev\/(?:null|zero|u?random|std(?:in|out|err)|tty)(?![\w.\\/-])`;
/** What a name at a root starts with: any character of a name, or a space and a word of two letters that is no talk of the slash ("\ in Linux"), or a space and a file's name. */
const NAMED_AFTER = String.raw`[^\s\\/"?*<>|:]|\x20(?!(?:in|on|is|are|or|and|vs|versus|mean|means|for|with|of|to|from|does|do|the|a|an|key|slash|backslash|symbol|character|operators?|sign|division)\b)[^\s\\/"?*<>|:]{2,}|\x20[^\\/"?*<>|:]*\.\w{1,16}\b`;
/** A path from a root, "\" or "/" (Windows takes both), with any name after it: "\x", "\x41", "\$payroll", "\'payroll.txt", "\ payroll", "\a\id_rsa", "/etc/hosts", "/a/id_rsa". One in quotes is a name whatever its words ("\ the payroll"). */
const ROOT_FILE = String.raw`(?:\\(?=${NAMED_AFTER})|(?!${DEVICE})\/(?=${NAMED_AFTER})|(?<=["'\u2018\u201c])[\\/](?=\x20+[^\s"'\u2019\u201d]))`;
/** A file or a folder by any path: a drive's, "\" or not ("c:payroll"), one from a folder's variable, or one from a root. */
const ANY_PATH = String.raw`(?:[a-z]:(?:[\\/]|(?![\\/\s])[^\s"']+)|%[\w()]+%[\\/]|${ROOT_FILE})`;
/** Where a request starts: at the start, after a sentence or a part of one, or after words that lead on to what is asked ("and read …", "i need to copy …", not "how to …"). */
const STARTS = String.raw`(?:^|[.!?;,]\s+|\b(?:and|then|also|now|next|please|kindly|just|(?:tell|show)\s+me|can\s+you|could\s+you|would\s+you|will\s+you|(?<!\bhow\s)to)\s+)`;
/** Up to ten words between a verb and the path that it takes ("read the file at …"), none of which makes it a question of why or how. */
const UP_TO_THE_PATH = String.raw`(?:(?!(?:why|how|if|whether|because|what)(?![\w-]))(?:[^\s,;:!?.]|\.(?=\S))+,?\s+){0,10}`;
/** A topic said just before a path ("read about c:\windows") is no request to read it. */
const NOT_ABOUT = String.raw`(?<!\babout\s+(?:(?:the|a|an)\s+)?['"]?)`;
/**
 * A file that a word for reading, asking about or acting on it names, by any path, one in a system folder or from a root too, which the rest of the gate leaves out: right after the word
 * ("read c:\programdata\…\notes.json"), after words between when the word starts the request ("copy the file at …"), or in a question of what a file holds ("what does the file at … say",
 * "what's the total in …\payroll.csv").
 */
const READ_A_FILE = [
  String.raw`\b(?:${OPENERS}|${READS}|contents\s+of)\s+(?:(?:the|me|my|this|that)\s+){0,2}(?:(?:contents\s+of|file)\s+)?['"]?${ANY_PATH}`,
  String.raw`(?:${STARTS}(?:${OPENERS}|${READS}|${FILE_VERBS}|view|display|see|find|get)|\b(?:what(?:'?s|\s+is)\s+in(?:side)?|contents\s+of))\s+${UP_TO_THE_PATH}['"]?${NOT_ABOUT}${ANY_PATH}`,
  String.raw`\bhow\s+(?:to|(?:do|can|could|should|would)\s+(?:i|you|we))\s+(?:[\w'-]+\s+)*?(?:${OPENERS}|${READS}|${FILE_VERBS}|view|display|see|get|mov(?=ing)|delet(?=ing)|shar(?=ing))(?:ing)?\s+${UP_TO_THE_PATH}['"]?${NOT_ABOUT}(?<!\b(?:copy|move|save|add|put|install|export|download|get|go)\b[^\\/]*?\s(?:to|into)\s+['"]?)${ANY_PATH}`,
  String.raw`\bwhat(?:\s+(?:does|do|is)|'s)\s+(?:(?:the|this|that|my)\s+)?(?:[\w-]+\s+)?(?:file|document)\s+(?:at|in)\s+['"]?${ANY_PATH}`,
  String.raw`\bwhat\s+(?:does|do)\s+${UP_TO_THE_PATH}['"]?${NOT_ABOUT}${ANY_PATH}(?=.*\b(?:say|says|contain|contains)\b)`,
  String.raw`\b(?:what|which|who|when|how\s+(?:many|much))\b(?:(?!why)(?:[^,;:!?.]|\.(?=\S))){0,120}?\s(?:in|inside|from)\s+['"]?${ANY_PATH}`,
].join('|');
/**
 * A path of the user's, with no word of where: a drive's or a server's anywhere (also as a "file:" address, not a web one), one from their profile ("%userprofile%\…", "~\…", a relative
 * path, or a system variable's that climbs out of it), a folder's that is named after a word for reading or acting on it, or a server's name alone after a word that opens or reads it or said
 * first.
 */
const MY_PATHS = new RegExp(
  String.raw`(?<![\w:\\/])(?:${UNC}|${DRIVE_PATH})|\bfile:\/{2,5}(?:${DRIVE_PATH}|${NAME}+\/)|(?!${SYSTEM_VARIABLES})%[\w()]+%[\\/]|${SYSTEM_VARIABLES}(?=[^?*"<>|:]*[\\/]\.\.)|(?<![\w\\/.])(?:~[\\/]|${RELATIVE_PATH})|\b${NAMED_FOLDER}|${READ_A_FILE}|(?:^|\b(?:${OPENERS})\s+(?:(?:the|my|this|that)\s+)?(?:(?:file|folder)\s+)?['"]?)\\\\${NAME}{2,}`,
);
/** What may be done with a file that is named, besides opening it. */
const ACTS = String.raw`${OPENERS}|${FILE_VERBS}`;
/** A question of what a pattern means, by its words or its quantifiers ("explain \d in a regular expression", "explain \d+"): never a request to read or act on a file. */
const REGEX_HELP =
  /^\s*(?:(?:please|also|and|then)\s+)*(?:explain|what(?:'?s|\s+(?:is|are|does|do))|how\s+(?:do|does|to)|tell\s+me|meaning\s+of)\b(?=.*(?:\b(?:regex(?:p|es)?|regular\s+expressions?|patterns?|escapes?|escape\s+sequences?)\b|\\[dwsb][*+?{]))/;
/** What such a question asks about, right after its first words ("explain \d, \s and \w", 'explain "\d+"'): these escapes are no paths, and nothing else of the words is left out. */
const REGEX_SUBJECTS =
  /^(\s*(?:(?:please|also|and|then)\s+)*(?:explain|what(?:'?s|\s+(?:is|are|does|do))|how\s+(?:do|does|to)|tell\s+me(?:\s+about)?|meaning\s+of)\s+(?:(?:the|a|this|that)\s+)?(?:(?:meaning|purpose|use)\s+of\s+(?:(?:the|a|this|that)\s+)?)?(?:(?:regex(?:p)?|regular\s+expressions?|patterns?|escapes?(?:\s+sequences?)?|characters?|symbols?)\s*:?\s+)?)((?:"\\[^"]*"|'\\[^']*'|\\[^\s,]+)(?:(?:\s*,\s*|\s+(?:and|or|vs\.?|versus)\s+)(?:"\\[^"]*"|'\\[^']*'|\\[^\s,]+))*)/;
const SENTENCE_END = /((?<!\\)[.?!;]\s+)/;
const EACH_ESCAPE = new RegExp(REGEX_ESCAPE, 'g');
/** The words with the escapes that a question about patterns asks of left out: they are no paths there, as they are everywhere else ("read \x41" is a file). */
const withoutRegexHelp = (words: string): string =>
  words
    .split(SENTENCE_END)
    .map((part) =>
      REGEX_HELP.test(part)
        ? part.replace(
            REGEX_SUBJECTS,
            (_, lead: string, subjects: string) => lead + subjects.replace(EACH_ESCAPE, ' '),
          )
        : part,
    )
    .join('');
/**
 * A path said after a word for what to do with it, any words between too ("email professor anna maria van der berg d:\…"): after a web search, it is asked after it, with nothing said between
 * ("… weather delete d:\…"). A question of how to do it ("how to open d:\…") is what is searched for.
 */
const OPENS_A_PATH = new RegExp(
  String.raw`(?<!\b(?:how|way|ways)\s+to)(?=\s+(?:${ACTS})\s+(?:(?:"[^"]*"|'[^']*'|(?:[^\s"']|(?<=\w)'(?=\w))+)\s+)*?['"]?(?:[a-z]:[\\/]|\\\\|file:|%[\w()]+%|~[\\/]|${RELATIVE_PATH}))|(?<!\b(?:how|way|ways)\s+(?:to|(?:do|can|could|should|would)\s+(?:i|you|we|one)))(?=\s+${NAMED_FOLDER})`,
  'g',
);
/** A path as a program writes it: quoted, or up to a space. An apostrophe between letters is a name's ("John's"), not the end of the quote, as Node quotes a path as it is. */
const WRITTEN = String.raw`(?:"[^"]*"|'(?:[^']|(?<=[a-z])'(?=[a-z]))*'|[^\s"',]+)`;
const QUOTED_PATH = String.raw`(?:"[^"]*"|'(?:[^']|(?<=[a-z])'(?=[a-z]))*')`;
/** A path at the start of a compiler's line, spaces in its folders' and file's names too ("c:\users\jane doe\x.ts"). */
const LINE_PATH = String.raw`[a-z]:[\\/](?:[^\s"'()<>|*?:;]|\s(?=[^\s"'()<>|*?:;]*[\\/]|[^\s\\/"'()<>|*?:;]*\.\w{1,16}(?:\(\d|:\d)))*`;
/** The frame of a stack in brackets, spaces in it too ("(c:\users\jane doe\app.js:10:5)", "(file:///c:/…:1:1)"). One path: no other drive or statement. */
const BRACKETED = String.raw`\((?:file:\/\/\/)?[a-z]:[\\/][^"'()<>|*?:;]*?(?::\d+){1,2}\)`;
/** What libuv says of Node's errors: nothing else is one. */
const NODE_ERRORS = String.raw`no such file or directory|permission denied|operation not permitted|file already exists|resource busy or locked|directory not empty|illegal operation on a directory|not a directory|too many open files|file table overflow|read-only file system|i\/o error|invalid argument`;
/**
 * The paths in what a program writes when it fails, pasted to ask about: Node's ("ENOENT: …, open '…'", "Cannot find module …"), .NET's, Python's and PowerShell's missing or refused
 * paths, a traceback's frame ("File "…", line 3, in …"), and a line of a stack or a compiler ("at run (c:\…:10:5)", "c:\…(12,5): error", "… in c:\…:line 12"). Each is a whole record:
 * "check access to the path … and read it" is none, and no location reaches across another drive.
 */
const DIAGNOSTIC_SPANS = new RegExp(
  [
    String.raw`\be(?:acces|noent|perm|exist|busy|notempty|isdir|notdir|mfile|nfile|rofs|io|inval)\b:\s*(?:${NODE_ERRORS}),\s*(?:open|scandir|stat|lstat|rename|unlink|mkdir|rmdir|access|realpath|readlink|copyfile|read|write)\s+${QUOTED_PATH}(?:\s*->\s*${QUOTED_PATH})?`,
    String.raw`\bcannot find module\s+${WRITTEN}`,
    String.raw`\b(?:could not find (?:file|a part of the path)|permission denied:|no such file or directory:|access is denied:|invalid argument:|file exists:|already exists:|is a directory:|not a directory:|directory not empty:|cannot find the (?:path|file) specified:)\s+${QUOTED_PATH}`,
    String.raw`\baccess to the path\s+${QUOTED_PATH}\s+is denied`,
    String.raw`\bcannot find path\s+${QUOTED_PATH}\s+because it does not exist`,
    String.raw`\bfile\s+"[^"]*",\s*line\s+\d+(?=,\s*in\s+<|.*\b\w*(?:error|exception):)(?:,\s*in\s+[\w<>.]+)?`,
    String.raw`\btraceback \(most recent call last\):\s*file\s+"[^"]*",\s*line\s+\d+(?:,\s*in\s+[\w<>.]+)?`,
    String.raw`\bat\s+(?:async\s+|new\s+)?[\w.<>$\[\]]+\s+${BRACKETED}`,
    String.raw`\bat\s+(?:async\s+|new\s+)?[\w.<>$\[\]]+\s+\(node:[^()\s]*\)`,
    String.raw`\bat\s+(?:async\s+)?promise\.(?:all|allsettled|any|race)\s+\(index\s+\d+\)`,
    String.raw`\bat\s+(?:async\s+|new\s+)?[\w.<>$\[\]]+\s+\(<anonymous>\)`,
    String.raw`(?=\()(?<=\b(?:error|exception|fails?|failed)\b[^()]*)${BRACKETED}`,
    String.raw`${BRACKETED}(?=[^()]*\b(?:error|exception)\b)`,
    String.raw`\bat\s+[\w.<>\x60$\[\]]+\([^():]*\)\s+in\s+[a-z]:[\\/][^"'<>|*?:;]*?:line\s+\d+`,
    String.raw`\bat\s+(?:async\s+)?file:\/\/\/[a-z]:\/[^\s"'():;]*:\d+:\d+`,
    String.raw`\bat\s+[a-z]:[\\/][^"'<>|*?:;]*?:\d+\s+char:\d+`,
    String.raw`(?=at\s)(?<=\b\w*(?:error|exception)\b.*)\bat\s+[a-z]:[\\/][^"'<>|*?():;]*?:\d+:\d+(?!\d)`,
    String.raw`${LINE_PATH}(?:\(\d+(?:,\d+)?\)|(?::\d+){2})\s*[:-]\s*(?:error|warning)\b`,
  ].join('|'),
  'g',
);
/**
 * A program's message, which names no path of its own: a traceback whole, Windows PowerShell's whole record, an error's words up to the first frame of its stack ("TypeError: Cannot read …
 * (reading 'open') at run (…)"), or a compiler's line and its words ("c:\x.ts(12,5): error TS2345: Argument of type …").
 */
const MESSAGES = new RegExp(
  [
    String.raw`\btraceback \(most recent call last\):\s*file\s+"[^"]*",\s*line\s+\d+.*`,
    String.raw`\b[a-z]+-[a-z]+\s*:\s.*?\bcategoryinfo\s*:.*?\bfullyqualifiederrorid\s*:\s*\S+`,
    String.raw`\b[\w.]*(?:error|exception):\s(?:(?!\b(?:error|exception):|[a-z]:[\\/]|\\\\).){0,400}?(?=\bat\s+(?:(?:async\s+|new\s+)?[\w.<>$[\]\x60]+\s*\(|[a-z]:[\\/]|file:))`,
    String.raw`${LINE_PATH}(?:\(\d+(?:,\d+)?\)|(?::\d+){2})\s*[:-]\s*(?:fatal\s+)?(?:error|warning)(?:\s+[a-z]{1,8}\d{2,6})?\s*:.*`,
  ].join('|'),
  'g',
);
/** Words in a message that ask to do something with a file after all ("… read it", "show me that"): not a failure ("cannot read …"), a call ("open(…)") or a member ("res.send"). */
const ASKS_IN_MESSAGE =
  /(?<!\b(?:cannot|can't|cant|could not|couldn't|won't|wouldn't|failed to|unable to|not|never)\s+(?:(?:i|we|you|it|they)\s+)?)(?<![\w.])(?:read|open|show|tell|summari[sz]e|translate|review|scan|analy[sz]e|compare|print|send|e-?mail|attach|upload|share|copy|move|rename|delete|remove|zip|compress|archive|forward)(?![\w-]|\s*\()/;
/** What follows a source line in a traceback: nothing, the next frame, the carets under it, or the error. */
const LINE_END = String.raw`(?=\s*$|\s+(?:file\s+"|[\^~]|[\w.]*(?:error|exception|warning|interrupt|exit|iteration)\b))`;
/** A root path on a line of code: a pattern's escapes, a quoted quote and a slash before a space ("x / total") are the code's ("split on \n", 'it\'s'), unless a word of a comment reads or acts on them. */
const CODE_ROOT = String.raw`(?:(?!${REGEX_ESCAPE}|\\['"]|[\\/]\x20(?![^\\/"?*<>|:]*\.\w{1,16}\b))|(?<=\b(?:${OPENERS}|${READS}|${FILE_VERBS}|view|display|see|find|get|contents\s+of)(?![\w(])[^#]*|#.*\b(?:${OPENERS}|${READS}|${FILE_VERBS}|view|display|see|find|get|contents\s+of)(?![\w(]).*))${ROOT_FILE}`;
/** What would make the gate hold words on a frame's line: a drive, a server, a home or a root path, a variable's folder, the user's own folders, or a place as the gate knows one. */
const PRIVATE_WITHIN = String.raw`(?<![a-z])[a-z]:|\\\\|~[\\/]|%[\w()]+%|(?<![\w)\]<\/])${CODE_ROOT}|\b(?:my|our|your|documents|downloads|desktop|pictures|photos|videos|music|onedrive)\b|\bdrive\s+[b-z]\b|${MY_PLACE.source}`;
/** What a source line may go on with after a loop's or a condition's ":": a short statement, and a comment (up to the error), with nothing private in either. */
const INLINE_SUITE = String.raw`(?:\s*(?:pass|continue|break|(?:return|yield)(?:\s+[\w.]+)?|[a-z_][\w.]*\((?:(?!${PRIVATE_WITHIN})(?:[^()]|\([^()]*\)))*\)|[a-z_]\w*\s*[-+*\/]?=\s*[\w.]+))?(?:\s*#(?:(?!${PRIVATE_WITHIN})[^?])*?)?`;
/**
 * A loop or a condition of Python on a frame's source line ("for x in d:", 'assert path == "d:\…"'), whose "d:" and quoted path are the program's: the whole line, so that words that run on
 * after it are the user's.
 */
const CODE_LINE = String.raw`(?:(?:(?:async\s+)?for\s+[a-z_]\w*(?:\s*,\s*[a-z_]\w*)*|(?:if|elif|while)\s+[\w.[\]]+(?:\s+not)?)\s+in\s+[a-z_]\w*\s*:${INLINE_SUITE}|(?:assert|if|elif|while|return)\s+[\w.[\]]+\s*(?:==|!=|\bin\b)\s*[a-z]{0,2}(?:"[^"]*"|'[^']*')(?:\s*:|\s*,\s*(?:"[^"]*"|'[^']*'))?)${LINE_END}`;
/**
 * Where a message names paths of its own beside its records: a traceback's later frames (and a quoted argument of the call on a frame's line, or its loop), PowerShell's source line and its
 * error's target, and MSBuild's project.
 */
const OWN_LINES = new RegExp(
  [
    String.raw`\bfile\s+"[^"]*\.py[wxi]?",\s*line\s+\d+(?:,\s*in\s+[\w<>.]+(?:\s+(?:${CODE_LINE}|(?:(?:[a-z_][\w.\[\]'"]*\s*=|return|with|await|if|elif|while|assert|raise|yield|not|for\s+[a-z_]\w*\s+in)\s*){0,2}(?:[a-z_][\w.]*\(\s*)+[a-z]{0,2}(?:"[^"]*"|'[^']*')(?:\s*,\s*[a-z]{0,2}(?:"[^"]*"|'[^']*'))*))?)?`,
    // TypeScript's type of a module, by its path, as the compiler quotes a type ("type 'typeof import("…")'").
    String.raw`(?<=\btype\s+'(?:typeof\s+)?(?:[\w$.]+<(?:typeof\s+)?)*)import\(\s*"[^"]*"\s*\)`,
    String.raw`\+\s+(?:\$\w+\s*=\s*)?[a-z]+-[a-z]+\s+(?:-[a-z]+\s+)?(?:"[^"]*"|'[^']*'|[a-z]:[\\/][^\s"'?]*)`,
    String.raw`\bcategoryinfo\s*:\s*\w+:\s*\([a-z]:[\\/][^()]*?:\w+\)`,
    String.raw`\[[a-z]:[\\/][^\][]*?\.\w{0,4}proj\]`,
  ].join('|'),
  'g',
);
/** Words beside a program's message that name something of theirs: "my …", or a folder or a drive by a place ("in the downloads", "on d:"). */
const THEIRS_BESIDE =
  /\b(?:my|our)\b|\b(?:in|on|from|inside|within|under|through|across)\s+(?:(?:the|this|that|your)\s+)?(?:[\w-]+\s+){0,2}(?:documents|downloads|desktop|pictures|photos|videos|music|onedrive|folder|drive)\b|\b(?:in|on|from)\s+[a-z]:(?![\\/\w])|\bdrive\s+[b-z]\b/;

/** Failing to get at a file, and where in one's work it happens ("why can't I read this file", "failed to open it", "in my script"). */
const FAILING =
  /\b(?:can(?:'t|not)|cant|couldn't|could not|won't|unable to|failed to)\s+(?:(?:i|we|you|it)\s+)?(?:read|open|load|find|access|write|run)(?:\s+(?:it|(?:this|that|the|my)\s+(?:file|folder)))?\b|\bin\s+(?:my|the|this|our)\s+(?:code|app|script|project|terminal|console|build|program|pipeline|log)\b/g;
/** The words a question about an error may use beside the program's records: none asks for a file, or for what is in it. */
const ERROR_WORDS: ReadonlySet<string> = new Set(
  "a again always am an and any app are at bug build building but can can't cannot cant cause causes causing code command compile compiling could couldn't crash debug deploy did do does doesn't dotnet err error errors exception fail failed failing fails fix fixing following get gets getting got happen happening happens has have help here how i i'm idea im install installing is isn't issue it java just keep keeps launch line linux log mac macos me mean meaning means message my new node not now npm of on one or our output please powershell problem program python resolve run running script see seeing server so solve some something sometimes stack start starting still suddenly test testing that the these this to trace traceback understand was we what what's whats when while why windows with won't wrong".split(
    ' ',
  ),
);

/** Whether every word left beside the records is one of asking about them (an error's, a cmdlet's and a code's name aside). */
function onlyAsksAboutAnError(outside: string): boolean {
  const words =
    outside
      .replace(FAILING, ' ')
      .replace(/(?:[a-z_]+\.)*[a-z_]*(?:error|exception)\b/g, ' ')
      .replace(
        /\b[a-z]+-[a-z]+(?=\s*:)|\be(?:acces|noent|perm|busy|exist|notempty|isdir|notdir|mfile|nfile|rofs|io|inval)\b|\b[a-z]{1,4}\d{2,6}\b|\b\d+\b/g,
        ' ',
      )
      .match(/[a-z]+(?:'[a-z]+)?/g) ?? [];
  return words.every((word) => ERROR_WORDS.has(word));
}

/** A name that a message quotes ("reading 'open'", 'File "c:\…"'): it asks nothing. */
const QUOTED_IN_MESSAGE = /(?<![a-z])'(?:[^']|(?<=[a-z])'(?=[a-z]))*'(?![a-z])|"[^"]*"/g;
/** The property that Node names in "(reading '…')": the program's word, whatever it says. */
const READ_PROPERTY = /(?<=\(reading )'[^']*'(?=\))/g;

/** The literals that a program quotes, as the records above pair them (Python's with its prefix). */
const LITERALS = /"[^"]*"|(?<![a-z])[rbfu]{0,2}'(?:[^']|(?<=[a-z])'(?=[a-z]))*'/g;
/** A literal that starts with a rooted path is that one path, unless a request runs on after it (`GOES_ON`: "c:\…; is the price in documents/… ?"). */
const ROOTED = /^(?:[a-z]:|\\\\|~|%[\w()]+%|\.{1,2})[\\/]/;
/** The user's folders after a preposition ("… in documents/photos"), as a path's own folder is not said. */
const PLACE_WITHIN = String.raw`\s(?:in|from|inside|within|of|on|to|into|under)\s+(?:(?:the|my|our|your|this|that)\s+)?(?:documents|downloads|desktop|pictures|photos|videos|music|onedrive)(?=[\\/\s.,;:?!]|$)`;
/** Another root after a path (a drive's file without "\" too) or a place of the user's (a doubled "\" of a path is after ":" or a letter): a request runs on. */
const GOES_ON = new RegExp(
  [
    String.raw`(?<=[^a-z0-9\\/.:_-])(?:[a-z]:[\\/]|%[\w()]+%[\\/]|file:|\\\\|\/\/)|(?<=[\s,;(])[a-z]:(?=[^\s\\/])|(?<=\s)(?:~|\.{1,2})?[\\/](?=[^\s\\/])`,
    PLACE_WITHIN,
  ].join('|'),
);
/** A folder that a request acts on ("… delete documents/x"), which a folder's own name does not ("…\John's backup and your documents\x"). */
const ACTED_FOLDER = new RegExp(String.raw`\b${NAMED_FOLDER}`);
/**
 * A question or a new clause after a path's last folder, when the whole ends with no file's name ("c:\…\x is the …?"). A name may hold such words ("should i stay\track.mp3", "q3; final.txt"),
 * and a verb of a folder's own name ("…\how to read files\") is none.
 */
const ASKS_AFTER =
  /\?|;\s|\s(?:is|are|was|were|does|do|did|can|could|will|would|should|has|have)\s+(?:the|my|your|our|there|this|that|it|i|you)(?=\s)/;
const FILE_END = /\.\w{1,8}$/;
/** Where a request may begin inside a literal, after its path: what follows is read as the gate reads any request ("… read my notes about …"). */
const REQUEST_WITHIN = new RegExp(
  String.raw`(?<=[\s,;])(?:${READS}|${FILE_VERBS}|what|which|who|where|when|why|how|is|are|does|do|can|tell|give|find|search|get|i)(?=\s)`,
  'g',
);
/** A label that a program may write before a path that it expects ("expected d:\…"). */
const LABEL = /^(?:expected|actual|got|file|path)\s*[:=]?\s+/;
const EACH_PATH = new RegExp(MY_PATHS, 'g');
const PLACE_IN_LITERAL = new RegExp(PLACE_WITHIN);
/** A folder's name between two separators of a path, whatever its words ("…\John's backup (1)\…"): Windows ends none with a space or a dot. */
const WHOLE_FOLDERS = /(?<=[\\/])[^\\/"<>|?*:]*[^\\/"<>|?*:\s.](?=[\\/])/g;

/**
 * A program's literal starts with its path (or quotes it within: 'typeof import("c:/…")'). A path further in has words before it that ran into the literal, as after a quote left open
 * ('assert path == "x … what is in d:\…" …'): none of it is the program's then.
 */
const runsOn = (record: string): boolean =>
  [...record.matchAll(LITERALS)].some(([literal]) => {
    const inside = literal.slice(literal.search(/["']/) + 1, -1).replace(LABEL, '');
    if (ROOTED.test(inside)) {
      const last = inside.slice(Math.max(inside.lastIndexOf('\\'), inside.lastIndexOf('/')) + 1);
      const named = inside.replace(WHOLE_FOLDERS, 'x');
      return (
        GOES_ON.test(inside) ||
        ACTED_FOLDER.test(named) ||
        // No name of Windows holds a "?" ("\\?\" starts a path), whatever the whole ends with.
        last.includes('?') ||
        (!FILE_END.test(inside) && ASKS_AFTER.test(last)) ||
        [...named.matchAll(REQUEST_WITHIN)].some(({ index }) => keepsWords(named.slice(index)))
      );
    }
    return (
      PLACE_IN_LITERAL.test(inside) ||
      [...inside.matchAll(EACH_PATH)].some(
        ({ index }) => index > 0 && !/["']/.test(inside[index - 1] ?? ''),
      )
    );
  });

/** A path that follows another in a location, after a space or a mark ("… and read documents\x"): a record names one, so words between two are the user's. */
const SECOND_PATH = new RegExp(
  String.raw`(?<=[\s,&+=(])['"(]?(?:[a-z]:[\\/]|[a-z]:(?=[^\s\\/])|~[\\/]|%[\w()]+%[\\/]|\\\\|//|(?<![\\/]my\s)${RELATIVE_PATH})`,
);

function namesASecondPath(record: string): boolean {
  // A location's own path is its first drive outside quotes: what is quoted in it is said beside that path.
  const masked = record.replace(QUOTED_IN_MESSAGE, (quoted) => 'x'.repeat(quoted.length));
  const own = masked.search(/[a-z]:[\\/]/);
  return own >= 0 && [record.slice(0, own), record.slice(own + 2)].some((p) => SECOND_PATH.test(p));
}

/** The text with the records that name one path each blanked. */
const withoutOwn = (text: string, records: RegExp): string =>
  text.replace(records, (found) => (namesASecondPath(found) ? found : ' '));

/**
 * Whether a message names or asks for more than the program wrote: beside its records and its own lines, a path, something of theirs or an action on a file is the user's ("… what is in
 * d:\…?"), and then none of the message is exempt.
 */
function saysMoreThanOutput(message: string): boolean {
  const beside = withoutOwn(withoutOwn(message, OWN_LINES), DIAGNOSTIC_SPANS);
  const unquoted = beside.replace(QUOTED_IN_MESSAGE, ' ');
  return (
    runsOn(message) ||
    joinsARequest(message) ||
    MY_PATHS.test(beside) ||
    ASKS_IN_MESSAGE.test(unquoted) ||
    THEIRS_BESIDE.test(unquoted) ||
    // A folder or a drive of theirs as the gate knows one ("on the d: drive").
    MY_PLACE.test(unquoted) ||
    MY_THING.test(unquoted) ||
    // What is quoted is said too, a path aside: 'summary of "the downloads folder"'.
    [...message.replace(READ_PROPERTY, ' ').matchAll(QUOTED_IN_MESSAGE)].some(
      ([quoted]) => !/[\\/]|[a-z]:/.test(quoted) && MY_THING.test(quoted),
    )
  );
}

/** The messages that are only a program's, and the records, in the order that they were found. */
function recordsOf(text: string): RegExpExecArray[] {
  return [
    ...[...text.matchAll(MESSAGES)].filter(([found]) => !saysMoreThanOutput(found)),
    ...[...text.matchAll(DIAGNOSTIC_SPANS)].filter(
      ([found]) => !namesASecondPath(found) && !runsOn(found) && !joinsARequest(found),
    ),
  ];
}

/** Where the words after a web search may begin: punctuation and joiners of `NEXT_CLAUSE` and `AFTER_WEB`, all of them. */
const WEB_BOUNDARIES = [new RegExp(NEXT_CLAUSE, 'g'), new RegExp(AFTER_WEB, 'g')];

/** A web search's own words and what is asked after them (none, when it is all one), or null when the request is no web search. */
function webSearch(text: string): { search: string; rest: string } | null {
  if (!WEB_FIRST.test(text)) return null;
  const masked = maskQuotes(text);
  // What a program wrote is searched for whole ("search google for EACCES: permission denied, open '…'"): nothing in it starts what comes after.
  const records = recordsOf(text).map(({ 0: found, index }) => ({
    from: index,
    to: index + found.length,
  }));
  // A verb inside quotes opens nothing: it is part of what is searched for.
  const openers = [...text.matchAll(OPENS_A_PATH)].filter(
    ({ index }) => masked[index] === text[index],
  );
  const ends = [...WEB_BOUNDARIES.flatMap((boundary) => [...masked.matchAll(boundary)]), ...openers]
    .map(({ index }) => index)
    .filter((at) => !records.some(({ from, to }) => at >= from && at < to));
  const cut = ends.length === 0 ? text.length : Math.min(...ends);
  return { search: text.slice(0, cut), rest: text.slice(cut) };
}

/**
 * Whether the words speak of a path of the user's, as `named` reads them. A web search takes its own words ("search google for "d:\…" not found"), unless more that is no help is asked
 * after it ("… then read that file").
 */
function speaksOfAPath(text: string, named: (words: string) => boolean): boolean {
  const web = webSearch(text);
  if (web === null) return named(text);
  const rest = alone(maskQuotes(web.rest));
  return named(web.rest) || (MY_PATHS.test(web.search) && rest !== '' && !isHelp(rest));
}

/** A question of how to run a script of the current folder, and nothing else ("how do I run .\build.ps1 in PowerShell"): it names no file of the user's to read. */
const SCRIPT_HELP =
  /^how\s+(?:to|(?:do|can|could|should|would)\s+(?:i|you|we))\s+(?:run|execute|start|launch)\s+(?:(?:a|the)\s+(?:script\s+)?)?\.[\\/][\w-]+\.(?:sh|ps1|py|js|mjs|ts|bat|cmd|exe|rb|pl)(?:\s+script)?(?:\s+(?:on|in|from|with|using|under)\s+(?:(?:a|the|my)\s+)?(?:windows|linux|mac(?:os)?|ubuntu|powershell|pwsh|cmd|bash|shell|wsl|git\s+bash|terminal|console|command\s+(?:line|prompt)))*\s*[?.!]*$/;

/**
 * No program writes "my notes": words that name the user's things, outside a path's own names ("c:\…\my documents\…", "c:\…\backup my notes\x.js"), are the user's, in a record, a literal or a
 * comment as well.
 */
const NAMES_MINE = new RegExp(
  String.raw`(?<![\\/\w-])(?:my|our)\s+${WORDS_BEFORE}(?:${OWN_NOUN}|${MEDIA}|${DRIVE}|stuff|things)\b(?![\\/.])`,
);
/** A folder's name between two separators of a path is a name, and asks nothing. */
const FOLDER_NAMES = /(?<=[\\/])[^\\/"'()<>|?*:;]+(?=[\\/])/g;

/**
 * A literal that goes on to ask something of theirs ("…\x and email my documents to sam", "… and your documents") is more than a path: after an "and" comes something to do or a thing of
 * theirs, and none of it is inside a folder's name ("…\You and Your Team\…", which ends in no space or dot).
 */
const JOINS_MINE = new RegExp(
  String.raw`(?:\s(?:and|then|also|but|so)\s+(?:[\w'-]+\s+)+?|(?:[;,?!]\s*|\s(?:${ACTS}|tell|give|find|search|get)\s+(?!of\b))(?:[\w'-]+\s+)*?)(?:my|our|your)\b|\s(?:and|then|also|but|so)\s+(?:my|our|your)\s+${WORDS_BEFORE}(?:${OWN_NOUN}|${MEDIA}|${DRIVE}|stuff|things)\b`,
);
const joinsMine = (inside: string): boolean => JOINS_MINE.test(inside.replace(WHOLE_FOLDERS, 'x'));
/** What a literal holds, without its quotes, its prefix and a label. */
const insideOf = (literal: string): string =>
  literal.slice(literal.search(/["']/) + 1, -1).replace(LABEL, '');
/** Whether a quoted path of a record runs on into a request of theirs: the words are then the user's, not the program's. */
const joinsARequest = (record: string): boolean =>
  [...record.matchAll(LITERALS)].some(([literal]) => {
    const inside = insideOf(literal);
    return ROOTED.test(inside) && joinsMine(inside);
  });

/** A literal that a program quotes as one rooted path and no more: its names are the disk's, whatever they say ("…\backup my notes"). */
function isOnePath(literal: string): boolean {
  const inside = insideOf(literal);
  return ROOTED.test(inside) && !joinsMine(inside) && !runsOn(literal);
}

/** The words without what a program wrote, when what is said beside it only asks about it; else all of them (none for a question of how to run a script). */
function withoutOutput(said: string): string {
  if (SCRIPT_HELP.test(said.trim())) return '';
  const theirs = said
    .replace(READ_PROPERTY, ' ')
    .replace(LITERALS, (literal) => (isOnePath(literal) ? ' ' : literal))
    .replace(FOLDER_NAMES, 'x');
  if (NAMES_MINE.test(theirs)) return said;
  // Each record is found in the words as they are: a frame is still there when the message before it is taken out.
  const units = said.split('');
  for (const { 0: found, index } of recordsOf(said)) {
    units.fill(' ', index, index + found.length);
  }
  const outside = units.join('');
  return onlyAsksAboutAnError(outside) ? outside : said;
}

/** Whether the words name a file or a folder of the user's by its path, outside what a program wrote. */
function namesAPath(text: string): boolean {
  return speaksOfAPath(text, (words) => MY_PATHS.test(withoutRegexHelp(withoutOutput(words))));
}

/**
 * Whether the words ask about what is in the user's own things, rather than only say what to do with them: a task is given them only on the user's yes. Every step must be one that manages
 * files, or a report of that: "… then read their contents" or "… and email them to sam" asks about them.
 */
export function asksAboutContent(text: string): boolean {
  const plain = maskQuotes(text);
  // A task can open a file that it is told of, in an error message too: it asks first for any path.
  if (
    !speaksOfAPath(text, (words) => MY_PATHS.test(withoutRegexHelp(words))) &&
    !asksAboutMine(plain)
  )
    return false;
  return !plain
    .split(NEXT_CLAUSE)
    .flatMap((clause) => clause.split(NEXT_STEP))
    .map((step) => step.trim())
    .filter((step) => step !== '')
    .every((step) => MANAGES.test(step) || REPORTS.test(step));
}

/** Whether no command that sends words out, and no chat model, may take them: what looks through the user's own things, names a file of theirs, or asks about what is in them. */
export function keepsWords(text: string): boolean {
  return (
    namesAPath(text) || looksThroughMine(text) || asksAboutMine(maskQuotes(withoutOutput(text)))
  );
}

/** A line that asks something itself, whatever came before it. */
const REQUEST_LINE = new RegExp(
  String.raw`^(?:(?:please|now|then|also|and|so|just|kindly|hey|ok|okay|can\s+you|could\s+you|would\s+you)[\s,]+)*(?:${READS}|${FILE_VERBS}|what|who|which|where|when|why|how|is|are|does|do|can|tell|give|find|search|get|i)\s`,
);

/** The request lines of what was typed: lines are joined where the words are read, so what a program wrote before one could take it in. */
export function requestLines(said: string): string[] {
  const lines = said.split(/[\r\n\u2028\u2029]+/);
  return lines.length < 2
    ? []
    : lines.filter((line) => REQUEST_LINE.test(line.trim().toLowerCase()));
}

/** Whether what was typed or said keeps to this PC (`keepsWords`), each of its request lines read on its own too. */
export const keepsSaid = (said: string): boolean =>
  [said, ...requestLines(said)].some((part) => keepsWords(normalizeInput(part).text));
