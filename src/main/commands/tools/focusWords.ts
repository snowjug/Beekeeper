/**
 * The words of focus mode (TO-16): "focus for 25 minutes", "start focus mode", "do not disturb for an hour", "extend focus by 10 minutes", "how long is left in focus mode", "end focus". They are narrow on purpose: "focus
 * on notepad", "focus the window", "bring chrome into focus" and "start focus" (which may be the name of a program) are about something else, and so is a time that is no time. The words are read as
 * `normalizeInput` leaves them: lower case, without the polite words, and without what ends the sentence.
 */
import { parseDuration } from '../timeparse';

export interface ParsedFocus {
  action: 'start' | 'end' | 'status' | 'extend';
  /** How long: for a start, absent when none was said; for an extension, always there. */
  durationMs?: number;
  /** It was said as "do not disturb", which is the name of a feature of Windows that focus mode does not switch: the answer says so. */
  doNotDisturb?: true;
}

const A_OR_THE = String.raw`(?:(?:a|an|the|my)\s+)?`;
const MODE = String.raw`(?:\s+(?:mode|session|time))?`;
const FOCUS = String.raw`${A_OR_THE}focus${MODE}`;
const DND = String.raw`(?:do not disturb|don'?t disturb(?: me)?|do not disturb me)(?:\s+mode)?`;
const START_VERBS = String.raw`(?:start|begin|turn on|switch on|enable|activate|go into|enter|set)`;
const END_VERBS = String.raw`(?:end|stop|finish|exit|leave|cancel|quit|turn off|switch off|disable|deactivate)`;

/**
 * The time that a text says, or null when it is none. Only a hyphen that joins a word to what is before it is a space ("25-minute", "twenty-five"). Any other one is a sign ("-25 minutes", "-.5 hours", "(-25) minutes",
 * "-half an hour") or the dash of a range, and is left where it is, so that what is said is no time, and is never the time without it. (Another dash in front of a number is no time to `parseDuration` either.)
 */
function timeOf(text: string | undefined): number | null {
  if (text === undefined) return null;
  return parseDuration(text.replace(/(?<=[\p{L}\p{N}])-(?=\p{L})/gu, ' '));
}

const START_BARE = new RegExp(
  String.raw`^(?:${START_VERBS}\s+)?${A_OR_THE}focus(?:\s+(?:mode|session|time))(?:\s+on)?$`,
);
const START_FOR = new RegExp(
  String.raw`^(?:${START_VERBS}\s+)?${FOCUS}\s+(?:for|of)\s+(?<time>.+)$`,
);
const START_LONG = new RegExp(
  String.raw`^${START_VERBS}\s+${A_OR_THE}(?<time>.+?)\s+focus\s+(?:mode|session|time)$`,
);
const START_DND = new RegExp(
  String.raw`^(?:${START_VERBS}\s+)?${DND}(?:\s+(?:for|of)\s+(?<time>.+))?$`,
);
// "do not disturb" alone is said to a door as often as to a PC: it is a start only with a verb or a time.
const DND_ALONE = new RegExp(String.raw`^${DND}$`);

const END = [
  new RegExp(String.raw`^${END_VERBS}\s+${FOCUS}$`),
  new RegExp(String.raw`^${A_OR_THE}focus(?:\s+(?:mode|session))?\s+off$`),
  new RegExp(
    String.raw`^(?:i am|i'm|im)\s+done\s+(?:with\s+${A_OR_THE}focus(?:\s+(?:mode|session))?|focusing)$`,
  ),
];
const END_DND = new RegExp(String.raw`^${END_VERBS}\s+${DND}$`);

const STATUS = [
  new RegExp(
    String.raw`^how (?:long|much time) (?:is )?(?:left|remaining) (?:in|of|on) ${A_OR_THE}focus${MODE}$`,
  ),
  new RegExp(String.raw`^how much focus time (?:is )?(?:left|remaining)$`),
  new RegExp(
    String.raw`^(?:is|am i in) ${A_OR_THE}focus(?:\s+(?:mode|session))?(?:\s+(?:on|active|running))?$`,
  ),
  new RegExp(String.raw`^focus(?:\s+(?:mode|session))?\s+(?:status|time left|left|remaining)$`),
];

const EXTEND = [
  new RegExp(String.raw`^(?:extend|prolong|lengthen)\s+${FOCUS}\s+(?:by|for|with)\s+(?<time>.+)$`),
  new RegExp(String.raw`^add\s+(?<time>.+?)\s+to\s+${FOCUS}$`),
];

/** What the words ask of focus mode, or null when they are about something else. */
export function parseFocus(text: string): ParsedFocus | null {
  const words = text.trim().replace(/\s+/g, ' ');

  for (const pattern of EXTEND) {
    const found = pattern.exec(words);
    if (found === null) continue;
    const durationMs = timeOf(found.groups?.['time']);
    if (durationMs !== null) return { action: 'extend', durationMs };
  }

  if (END_DND.test(words)) return { action: 'end', doNotDisturb: true };
  if (END.some((pattern) => pattern.test(words))) return { action: 'end' };
  if (STATUS.some((pattern) => pattern.test(words))) return { action: 'status' };

  if (DND_ALONE.test(words)) return null;
  const dnd = START_DND.exec(words);
  if (dnd !== null) {
    const said = dnd.groups?.['time'];
    const durationMs = timeOf(said);
    if (said !== undefined && durationMs === null) return null;
    return {
      action: 'start',
      ...(durationMs === null ? {} : { durationMs }),
      doNotDisturb: true,
    };
  }
  if (START_BARE.test(words)) return { action: 'start' };
  for (const pattern of [START_FOR, START_LONG]) {
    const found = pattern.exec(words);
    if (found === null) continue;
    const durationMs = timeOf(found.groups?.['time']);
    if (durationMs !== null) return { action: 'start', durationMs };
  }
  return null;
}
