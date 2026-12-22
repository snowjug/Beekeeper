/**
 * The words of meetings and of the routine of a day (TO-17): "start a meeting for 30 minutes", "meeting note ship on Friday", "action item send the report", "show the meeting notes", "end the meeting",
 * "wrap up my day". Narrow on purpose: "start meeting" alone may be about an app, and "action items" may be a question. The words are read as `normalizeInput` leaves them.
 */
import { parseDuration } from '../timeparse';

export type ParsedRoutine =
  | { action: 'start'; durationMs?: number }
  /** `body` is in lower case, as the words were read: the command gives the note its capitals back. */
  | { action: 'note' | 'action'; body: string }
  | { action: 'show' | 'end' | 'wrap' }
  /** The button of a meeting summary: a reminder for tomorrow of its action item number `item`, of the meeting that is named by `meeting` ("dec 22 3:00 pm #2-3fa9c2"). */
  | { action: 'remind'; item: number; meeting: string };

const THE_MEETING = String.raw`(?:(?:a|an|the|my|this|our)\s+)?meeting`;

const START = new RegExp(
  String.raw`^(?:(?:start|begin)\s+${THE_MEETING}(?:\s+(?:mode|notes))?|(?:start|begin)\s+taking\s+meeting\s+notes|meeting\s+mode|i(?:'m| am)\s+(?:now\s+)?(?:in|joining)\s+a\s+meeting)(?:\s+(?:for|lasting)\s+(?<time>.+))?$`,
);
const SEPARATOR = String.raw`(?:\s*[:,-]\s*|\s+)`;
const NOTE_WORDS = String.raw`^(?:add\s+(?:a\s+)?)?(?:meeting\s+note|note\s+(?:for|in)\s+(?:the|this)\s+meeting)`;
// After a colon, a comma or a spaced dash, any words are the note; without one, "meeting note taking apps" is a search (c-cor 161353 F3).
const NOTE_MARKED = new RegExp(String.raw`${NOTE_WORDS}(?:\s*[:,]\s*|\s+-\s*|-\s+)(?<body>\S.*)$`);
const NOTE = new RegExp(
  String.raw`${NOTE_WORDS}\s+(?!(?:taking|apps?|templates?|software)\b)(?<body>[^\s:,-].*)$`,
);
const NOTE_TO = /^(?:add|put|write)\s+(?<body>.+?)\s+(?:to|in|into)\s+(?:the\s+)?meeting\s+notes$/;
const ADD_TO_NOTES =
  /^(?:add|put|write)\s+(?:to|in|into)\s+(?:the\s+)?meeting\s+notes(?:\s*[:,-]\s*|\s+)(?<body>.+)$/;
const NOTES_COLON = /^meeting\s+notes\s*:\s*(?<body>.+)$/;
const ACTION = new RegExp(
  String.raw`^(?:add\s+(?:an?\s+)?)?(?:action\s+item|meeting\s+action(?:\s+item)?)(?:\s+for\s+(?:the|this)\s+meeting)?${SEPARATOR}(?<body>.+)$`,
);
const SHOW =
  /^(?:(?:show|read|list)\s+(?:me\s+)?|what(?:'s| is| are)\s+(?:in\s+)?)?(?:(?:the|my|this)\s+)?meeting\s+(?:notes|actions|action\s+items)(?:\s+so\s+far)?$/;
const END =
  /^(?:(?:end|finish|stop|wrap\s+up)\s+(?:(?:the|my|this|our)\s+)?meeting(?:\s+(?:mode|notes))?|(?:the\s+)?meeting(?:'s|\s+is)?\s+(?:over|done|finished|ended))$/;
const WRAP =
  /^(?:(?:wrap\s+up|sum\s+up|summari[sz]e)\s+(?:my\s+|the\s+)?day|(?:(?:give|show)\s+me\s+)?(?:(?:an?|my|the)\s+)?(?:end[\s-]of[\s-](?:the[\s-])?day|day[\s-]end)(?:\s+(?:summary|wrap[\s-]?up|review))?|(?:my\s+)?day\s+wrap[\s-]?up)$/;
// A button kept from an earlier build names its meeting by its time, perhaps with its day and seconds, with or without a number and a token. It names no meeting of this run, and must still
// not be read as a reminder at the time it names.
const REMIND =
  /^remind me about (?:the )?action item (\d{1,3}) of the ((?:[a-z]{3} \d{1,2} )?\d{1,2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)? ?[ap]\.?m\.?(?: #\d{1,6}(?:-[0-9a-f]{6})?)?) meeting$/;

export function parseRoutine(text: string): { slots: ParsedRoutine; score: number } | null {
  const remind = REMIND.exec(text);
  if (remind !== null) {
    // Above the reminder command, which would read the time of the meeting as the time of a reminder.
    return {
      slots: { action: 'remind', item: Number(remind[1]), meeting: remind[2] ?? '' },
      score: 0.99,
    };
  }
  const start = START.exec(text);
  if (start !== null) {
    const said = start.groups?.['time'];
    const durationMs = said === undefined ? null : parseDuration(said);
    if (said !== undefined && durationMs === null) return null;
    return {
      slots: { action: 'start', ...(durationMs === null ? {} : { durationMs }) },
      score: 0.96,
    };
  }
  if (END.test(text)) return { slots: { action: 'end' }, score: 0.96 };
  if (SHOW.test(text)) return { slots: { action: 'show' }, score: 0.96 };
  if (WRAP.test(text)) return { slots: { action: 'wrap' }, score: 0.96 };
  const action = ACTION.exec(text)?.groups?.['body'];
  if (action !== undefined) return { slots: { action: 'action', body: action }, score: 0.96 };
  const note = (
    NOTE_MARKED.exec(text) ??
    NOTE.exec(text) ??
    NOTE_TO.exec(text) ??
    ADD_TO_NOTES.exec(text) ??
    NOTES_COLON.exec(text)
  )?.groups?.['body'];
  return note === undefined ? null : { slots: { action: 'note', body: note }, score: 0.96 };
}
