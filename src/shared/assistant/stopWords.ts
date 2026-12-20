import { normalizeInput } from './normalize';

/**
 * A complete request to stop, once it is normalised (see `normalizeInput`): a word that ends what is going on, and at most one of the
 * few words that say what, and nothing more. "stop the music" is a request about the music, and "close the window" is about a window:
 * they are not this.
 */
const STOP_WORDS =
  /^(?:stop|cancel|never ?mind|nvm|forget (?:it|that|about it)|be quiet|quiet|silence|hush|shush|enough|that'?s (?:all|enough)|that will be all|that'?ll be all|dismiss|close)(?:\s+(?:that|it|this|now|listening|talking|speaking|everything))?$/;

/** Whether text that the command engine has already normalised is a complete request to stop. */
export function isStopText(normalized: string): boolean {
  return STOP_WORDS.test(normalized);
}

/**
 * Whether what was typed or said is, as the command engine reads it, a complete request to stop: the stop command takes it, whatever
 * capitals, full stops, politeness or wake phrase it comes with ("Stop.", "Hey Beekeeper, stop please"). A caller that must not
 * keep such words for itself (the answer to the question of a task) asks this, and sends them on as the request that they are.
 */
export function isStopRequest(text: string): boolean {
  return isStopText(normalizeInput(text).text);
}
