/**
 * Whether a copy is worth keeping, for the smart clipboard history (TO-04). A history of what the user copies is the most sensitive thing that Beekeeper keeps, so the decision is
 * made to fail closed: a copy is kept only when every question about where it came from and what it holds is answered, and a question that cannot be answered says no. Pure: the
 * facts are read by the caller (see `ClipboardSource`), and nothing here reads the clipboard, the windows or the clock.
 */
import {
  isBuiltinBlockedApp,
  matchAppAccess,
  normalizeAppName,
  type AppRule,
} from '../../../guardian/policy';
import { asShown, stripHidden } from '../../../guardian/text';
import { looksSecret } from '../../../looksSecret';
import { CLIPBOARD_LIMITS } from './item';

/** A program, as far as Windows says: the process (to tell Beekeeper's own copies), its name and the caption of its window when that is asked. */
export interface AppRef {
  pid: number | null;
  /** The file of the program, or the name that Windows gives it; null when it cannot be told. */
  app: string | null;
  title?: string;
  /** The caption was longer than `title`: a rule that names a word of a caption cannot be held to a part of it. */
  titleCut?: boolean;
}

export interface CaptureInput {
  /** The text on the clipboard, or null when there is none (a picture, a list of files). */
  text: string | null;
  /** Who put it there (`GetClipboardOwner`); null when nobody owns the clipboard or the owner cannot be told. */
  owner: AppRef | null;
  /** The window in front; null when there is none. */
  foreground: AppRef | null;
  /** A format of the clipboard says that the copy is not to be recorded (a password manager sets one). */
  excluded: boolean;
  /** The process of Beekeeper itself: what it copies is not a copy of the user. */
  selfPid: number;
  /** The rules of the user for apps (Settings > Guardian). */
  rules: readonly AppRule[];
}

export const SKIP_REASONS = [
  'excluded',
  'unknown-source',
  'own',
  'off-limits',
  'not-text',
  'blank',
  'too-long',
  'secret',
] as const;
export type SkipReason = (typeof SKIP_REASONS)[number];

export type CaptureDecision =
  { keep: true; text: string; app: string } | { keep: false; why: SkipReason };

const skip = (why: SkipReason): CaptureDecision => ({ keep: false, why });

type NamedApp = AppRef & { app: string };

/** The program as one that is named, or nothing when Windows would not say which program it is. */
function named(ref: AppRef): NamedApp | undefined {
  return ref.app === null ? undefined : { ...ref, app: ref.app };
}

/**
 * A program that nobody can be asked about: one of the never-touch list (password managers, shells, Task Manager), or one that the rules of the user say never or ask (a copy
 * is no step that a question can be put about, so a rule that asks before an agent touches the program keeps the copies of it out as well).
 */
function offLimits(rules: readonly AppRule[], ref: NamedApp): boolean {
  if (isBuiltinBlockedApp(ref.app)) return true;
  const access = matchAppAccess(rules, {
    app: ref.app,
    title: ref.title,
    titleCut: ref.titleCut,
  });
  return access === 'never' || access === 'ask';
}

/**
 * A copy is made in the window that is in front, so when the owner of the clipboard and that window are one process the caption of the window is the caption of the owner as well
 * (the owner is often a hidden window of its own, with no caption of its own): a rule that names a word of a caption is then held to the real one. An owner that is another process than the
 * window in front has no caption, and a rule that names a caption is held to it as the strictest reading. (A caption that was cut is held to by the window in front, which is looked at on its
 * own with the flag that says so.)
 */
function withCaption(owner: NamedApp, front: NamedApp | null): NamedApp {
  if (
    owner.title !== undefined ||
    front === null ||
    front.pid === null ||
    front.pid !== owner.pid
  ) {
    return owner;
  }
  return { ...owner, title: front.title };
}

/** What is known of a copy before its text is read: where it came from and what the clipboard says of it. */
export type SourceFacts = Pick<
  CaptureInput,
  'owner' | 'foreground' | 'excluded' | 'selfPid' | 'rules'
>;

/**
 * Whether a copy may be looked at: where it came from is known, and is no program that is never touched. It is asked before the text is read, so that the text of a copy that is not to be
 * recorded is never read at all. Gives the program that it came from, as Windows names a program, or why not.
 */
export function checkSource(facts: SourceFacts): { app: string } | { why: SkipReason } {
  // A format that says "do not record" is believed before anything else is looked at.
  if (facts.excluded) return { why: 'excluded' };
  // A copy whose owner cannot be told is a copy of unknown origin: it could be from a program that is never touched. So is one made while a program that cannot be told is in front.
  const owner = facts.owner === null ? undefined : named(facts.owner);
  const front = facts.foreground === null ? null : named(facts.foreground);
  if (owner === undefined || front === undefined) return { why: 'unknown-source' };
  if (owner.pid !== null && owner.pid === facts.selfPid) return { why: 'own' };
  if (
    offLimits(facts.rules, withCaption(owner, front)) ||
    (front !== null && offLimits(facts.rules, front))
  ) {
    return { why: 'off-limits' };
  }
  return { app: normalizeAppName(owner.app) };
}

/**
 * The shapes in which the number of a payment card is written: solid (13 to 19 digits), in groups of four apart by a space or a dash (the two may be mixed: a person writes it so, and a number that is
 * held back by mistake costs less than one that is kept by mistake), and the groups of 4, 6 and 5 (or 4) of Amex and Diners. Each is held to be the whole of a run of digits, so that a longer number
 * that happens to end in one is not taken for one.
 */
const CARD_SHAPES: readonly RegExp[] = [
  /(?<!\d)\d{13,19}(?!\d)/g,
  /(?<!\d)\d{4}[ -]\d{4}[ -]\d{4}[ -]\d{1,7}(?!\d)/g,
  /(?<!\d)\d{4}[ -]\d{6}[ -]\d{4,5}(?!\d)/g,
];

/** The check that the numbers of payment cards pass (Luhn): the digits from the right, every second one doubled. (Capture Studio has the same check in the main process, which shared code cannot reach.) */
function passesCardCheck(digits: string): boolean {
  let sum = 0;
  for (let at = 0; at < digits.length; at += 1) {
    let digit = digits.charCodeAt(digits.length - 1 - at) - 48;
    if (at % 2 === 1) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
  }
  return sum % 10 === 0;
}

/**
 * The text as the numbers of cards are looked for in it: a run of blanks of any kind (a tab, a line break, a non-breaking space) is one space, and a dash of any kind (a non-breaking hyphen, an en dash, a minus) is a
 * hyphen, with the blank that a person leaves beside it taken away. A number that was copied from a table, a page of a PDF or a mail has these as often as plain spaces. (The small and the full-width forms of the
 * hyphen are written plainly by `asShown`, and the shapes hold only digits and one blank or hyphen between two groups of them: what is done beside a hyphen that no digit is beside makes no difference to them.)
 */
function asLookedForCards(text: string): string {
  return asShown(text)
    .replace(/\s+/g, ' ')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/ ?- ?/g, '-');
}

/**
 * Whether a text holds the number of a payment card: digits of the length of one, written in one of the shapes of one, that pass the check that card numbers pass. A history of what the user copies keeps
 * no such number, whatever else the text says (a card number is not on the list of what `looksSecret` knows, and a password manager's own copy is left out by the format that it sets, not by this).
 */
export function holdsCardNumber(text: string): boolean {
  const plain = asLookedForCards(text);
  return CARD_SHAPES.some((shape) =>
    [...plain.matchAll(shape)].some((found) => passesCardCheck(found[0].replace(/\D/g, ''))),
  );
}

/** Whether a text is worth keeping: there is one, it holds more than blanks, it is not longer than what is kept, and it does not look like a secret or hold a card number. */
export function checkText(text: string | null): { text: string } | { why: SkipReason } {
  if (text === null) return { why: 'not-text' };
  if (stripHidden(text).trim() === '') return { why: 'blank' };
  if (text.length > CLIPBOARD_LIMITS.itemChars) return { why: 'too-long' };
  if (looksSecret(text) || holdsCardNumber(text)) return { why: 'secret' };
  return { text };
}

export function decideCapture(input: CaptureInput): CaptureDecision {
  const source = checkSource(input);
  if ('why' in source) return skip(source.why);
  const checked = checkText(input.text);
  if ('why' in checked) return skip(checked.why);
  return { keep: true, text: checked.text, app: source.app };
}
