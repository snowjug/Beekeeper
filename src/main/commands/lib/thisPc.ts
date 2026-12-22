/**
 * Words that say that a search is of the user's own things on this PC ("search my pc for ...", "search everything for ...", "find ... everywhere"). Whatever else the words say, such a
 * request never goes to the web: neither the web search nor the answer that opens the browser takes it, so nothing of it leaves the PC.
 */

/** "my pc", "all my stuff": the user's own, whatever the words after say. */
const MY_OWN =
  /^(?:search|look)\s+(?:through\s+|in\s+)?(?:all\s+(?:of\s+)?my\s+(?:stuff|things)|(?:my|this)\s+(?:pc|computer|laptop))(?=\s|$)/;
const EVERY_PLACE =
  /^(?:search|look)\s+(?:through\s+|in\s+)?(?:everything|everywhere)(?=\s|$)|^universal\s+search\b|^(?:search(?:\s+for)?|find|look\s+for)\s+.+\s+everywhere$/;
/** A place on the web said at the end, outside quotes: "search everything for cats on youtube" is a request for the web. */
const WEB_AT_END =
  /\s(?:on|in|using|with|via|through)\s+(?:the\s+)?(?:web|internet|google|bing|youtube)$|\s\S+\s+online$/;

/** Whether the words (lower case, as the commands read them) ask for a search of this PC. */
export const asksThisPc = (text: string): boolean =>
  MY_OWN.test(text) || (EVERY_PLACE.test(text) && !WEB_AT_END.test(text));
