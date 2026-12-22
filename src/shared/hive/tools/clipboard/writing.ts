/**
 * Rewriting, summarizing and translating what was copied (TO-05): what may be asked, and what of the clipboard may be read when the user asks for it. The gate is not the one of the history: the history keeps
 * what is copied by itself, and this reads one copy because the user asked. So a copy of Beekeeper's own (an answer that was just copied) and one from a terminal are read, and what a password manager copied
 * or what looks like a secret is not. Pure.
 */
import { TRANSLATE_LANGUAGES, type TranslateCode } from '../../../circle/translate';
import { normalizeAppName } from '../../../guardian/policy';
import { asAsked, stripHidden } from '../../../guardian/text';
import { looksSecret } from '../../../looksSecret';
import { holdsCardNumber, type AppRef } from './capture';

export const TONES = [
  'polite',
  'formal',
  'friendly',
  'casual',
  'professional',
  'shorter',
  'simpler',
  'clearer',
] as const;
export type Tone = (typeof TONES)[number];

export type WritingTask =
  | { kind: 'summarize' }
  | { kind: 'rewrite'; tone: Tone | null }
  | { kind: 'proofread' }
  | { kind: 'translate'; to: TranslateCode };

/** Programs that keep or ask for passwords: a copy of one of them is never read, whether or not it says that it is not to be. */
export const PASSWORD_PROGRAMS: ReadonlySet<string> = new Set([
  '1password',
  'bitwarden',
  'dashlane',
  'enpass',
  'keepass',
  'keepassxc',
  'lastpass',
  'nordpass',
  'roboform',
  'credwiz',
  'consent',
  'credentialuibroker',
  'logonui',
  'lockapp',
]);

export type SourceRefusal = 'unreadable' | 'excluded' | 'unknown-source' | 'password-program';

export interface CopySource {
  /** Who put the copy on the clipboard; null when Windows cannot say. */
  owner: AppRef | null;
  /** The copy is marked as not to be recorded; null when that cannot be told. */
  excluded: boolean | null;
  /** The process of Beekeeper itself. */
  selfPid: number;
}

/** Why the copy that is on the clipboard is not to be read, or null when it may be. What cannot be told is a refusal. */
export function checkCopySource({ owner, excluded, selfPid }: CopySource): SourceRefusal | null {
  if (excluded === null) return 'unreadable';
  if (excluded) return 'excluded';
  if (owner !== null && owner.pid === selfPid) return null;
  if (owner === null || owner.app === null) return 'unknown-source';
  return PASSWORD_PROGRAMS.has(normalizeAppName(owner.app)) ? 'password-program' : null;
}

export type TextRefusal = 'blank' | 'secret';

/** A single word with letters, digits and signs in it is more likely a password than anything to translate or rewrite. A web address, an email address and a path are not one. */
function looksLikeAPassword(text: string): boolean {
  const word = text.trim();
  if (word.length < 8 || word.length > 128 || /\s/u.test(word)) return false;
  if (/^(?:https?:\/\/|www\.)|^[^@]+@[^@]+\.[^@]+$|^(?:[a-z]:)?[\\/]/iu.test(word)) return false;
  return /\p{L}/u.test(word) && /\p{N}/u.test(word) && /[^\p{L}\p{N}]/u.test(word);
}

/** "My password is hunter2", "the PIN is 4937": a secret said in words, which `looksSecret` does not take (it asks for `=` or `:` right after the name). The value has a digit, so "the password is long" is read. */
const SECRET_SAID =
  /\b(?:password|passcode|passphrase|pwd|pin|otp)\s+is\b\s*:?\s*(?=\S*\p{N})\S{4,}/iu;

/** The text of a copy as it is given to a model (what no reader sees is left out), or why it is not. */
export function checkCopyText(text: string): { text: string } | { why: TextRefusal } {
  const seen = asAsked(text);
  if (stripHidden(seen).trim() === '') return { why: 'blank' };
  if (
    looksSecret(text) ||
    SECRET_SAID.test(seen) ||
    holdsCardNumber(text) ||
    looksLikeAPassword(seen)
  ) {
    return { why: 'secret' };
  }
  return { text: seen };
}

/** The web and email addresses of a text, lower case, with the punctuation that ends a sentence taken off. */
function addressesOf(text: string): Set<string> {
  const found = text.match(
    /\bhttps?:\/\/[^\s<>"'()]+|\bwww\.[^\s<>"'()]+|[\w.+-]+@[\w-]+(?:\.[\w-]+)+/giu,
  );
  return new Set((found ?? []).map((address) => address.replace(/[.,;:!?]+$/u, '').toLowerCase()));
}

/** Whether an answer holds a web or email address that the text that was given did not: a text can tell a model to add one. */
export function addsAddress(given: string, answer: string): boolean {
  const before = addressesOf(given);
  return [...addressesOf(answer)].some((address) => !before.has(address));
}

/** The words that name each language that can be translated into: in English, and as the language calls itself (with the common other spellings). */
export const LANGUAGE_WORDS: ReadonlyMap<string, TranslateCode> = new Map(
  (Object.entries(TRANSLATE_LANGUAGES) as Array<[TranslateCode, { name: string; own: string }]>)
    .flatMap(([code, { name, own }]): Array<[string, TranslateCode]> => [
      [name.toLowerCase().replace(/\s*\(.*$/u, ''), code],
      [own.toLowerCase(), code],
    ])
    .concat([
      ['bangla', 'bn'],
      ['mandarin', 'zh'],
      ['simplified chinese', 'zh'],
      ['हिंदी', 'hi'],
    ]),
);
