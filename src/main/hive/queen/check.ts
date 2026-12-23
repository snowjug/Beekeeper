/**
 * The check that comes before a task that worked the screen may end well. A model that clicked and typed tends to
 * say "done" because it did what it had planned, not because the screen shows it. So before its answer is accepted
 * it is asked to look at the result and to say, in a form code can read, what it saw that shows the request is done,
 * or what is still missing. Code cannot judge a picture. What it does is make sure the question is asked, refuse a
 * bare "yes", send a model that says "not done" back to work, and tell the user when the result could not be checked.
 */

/** How often a task is checked: once, and once more after the model has finished what was missing. */
export const MAX_CHECKS = 2;
const MAX_DETAIL_CHARS = 300;

export const CHECK_REQUEST =
  'Before you tell the user that it is done, check it: look at the last picture of the screen (look at the screen again only if you must) and compare what it shows with what was asked. ' +
  'Answer in one line, with no tool call unless you must look again first: "CHECKED: " and what you can see that shows the request is done, or "NOT DONE: " and what is still missing.';

/** What the model is told after it said that something is missing. */
export const CONTINUE_REQUEST = 'Then do what is missing. When it is done, say so.';

/**
 * What the model is told when the last step that may have changed the screen left it no picture of what came of it
 * (it ended in doubt, or the picture could not be taken): the last picture that it has is older than the step, and a
 * check on it would check the screen as it was.
 */
export const CHECK_REQUEST_AFTER_UNSEEN_STEP =
  'Before you tell the user that it is done, look at the screen again: your last step may have changed it, and no picture was taken after it, so the last picture you have is older than the step. ' +
  'Then compare what it shows with what was asked. Answer in one line: "CHECKED: " and what you can see that shows the request is done, or "NOT DONE: " and what is still missing.';

export interface Verdict {
  kind: 'done' | 'not-done';
  /** What the model said it saw, or what it said is missing. May be empty. */
  detail: string;
}

// Quote marks, bullets and emphasis that a model puts before and between the words of its answer.
const LEAD = /^[\s>*_`"'#\u2022\u2013\u2014-]+/;
// The verdict word, then a colon or a dash and what the model saw, or nothing at all but marks: a word that goes on into
// a sentence ("Checked the screen and the file is not saved") is no verdict.
const DETAILED =
  /^(not\s+done|checked|done)\b[*_`"']*\s*[:\u2013\u2014-][\s:.*_`"'\u2013\u2014-]*(.*)$/i;
const BARE = /^(not\s+done|checked|done)\b[\s.!*_`"']*$/i;
// A not-done that a period, a comma, an exclamation mark or a semicolon sets off from its reason is believed as well: the
// other way would end a task as a success on work that the model itself said was not done. It is only for "not done": a
// "checked" or a "done" must be set off by a colon or a dash, as the check asked for.
const NOT_DONE_SET_OFF = /^(not\s+done)\b[*_`"']*\s*[.,!;][\s.,!;:*_`"'\u2013\u2014-]*(.*)$/i;
const TRAIL = /[\s*_`]+$/;

/** Reads the first line of what a model said after it was asked to check. Null when it is not in the form asked. */
export function readVerdict(text: string): Verdict | null {
  const first = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line !== '');
  if (first === undefined) return null;
  const plain = first.replace(LEAD, '');
  const match = DETAILED.exec(plain) ?? BARE.exec(plain) ?? NOT_DONE_SET_OFF.exec(plain);
  const word = match?.[1];
  if (match === null || word === undefined) return null;
  const flat = (match[2] ?? '').replace(/\s+/g, ' ').replace(TRAIL, '').trim();
  const detail =
    flat.length > MAX_DETAIL_CHARS ? `${flat.slice(0, MAX_DETAIL_CHARS - 1)}\u2026` : flat;
  return { kind: word.toLowerCase().startsWith('not') ? 'not-done' : 'done', detail };
}
