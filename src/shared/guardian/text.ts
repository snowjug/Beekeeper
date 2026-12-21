/**
 * Text hygiene for anything Guardian shows or stores that a model or a web page could have shaped:
 * invisible and direction-changing characters are removed (they hide instructions and spoof labels)
 * and the text is cut to a fixed length on one line.
 */

// What a reader does not see, as Unicode defines it and not as a list of known tricks: the characters to be ignored
// when text is drawn (zero-width and direction controls, variation selectors, the Hangul and Khmer fillers, tags),
// the format characters (which also hold the interlinear marks) and the control characters.
const HIDDEN = /[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Cc}]/gu;
const INVISIBLE = /^[\p{Default_Ignorable_Code_Point}\p{Cf}]$/u;
const WHITESPACE = new Set(['\n', '\r', '\t']);

/** Characters that render as nothing or that reorder the text around them. */
export function isInvisibleCodePoint(codePoint: number): boolean {
  return (
    Number.isInteger(codePoint) &&
    codePoint >= 0 &&
    codePoint <= 0x10ffff &&
    INVISIBLE.test(String.fromCodePoint(codePoint))
  );
}

/** A control character of the first block (below the space), the delete character or one of the second block. */
export function isControlCodePoint(codePoint: number): boolean {
  return codePoint < 0x20 || (codePoint >= 0x7f && codePoint <= 0x9f);
}

/** How many invisible or control characters (other than ordinary whitespace) the text contains. */
export function countHidden(text: string): number {
  let count = 0;
  for (const match of text.matchAll(HIDDEN)) {
    if (!WHITESPACE.has(match[0])) count += 1;
  }
  return count;
}

/** Removes invisible and control characters, keeping line breaks and tabs as they are. */
export function stripHidden(text: string): string {
  return text.replace(HIDDEN, (char) => (WHITESPACE.has(char) ? char : ''));
}

const UNSEEN = /^[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Cc}]$/u;
const BLANK = /^\s$/u;
const HAN = /^\p{Script=Han}$/u;
const EMOJI = /^\p{Emoji}$/u;
/** What joins the letters of Indic and Arabic scripts, and the emoji that are made of several. */
const JOINERS: ReadonlySet<number> = new Set([0x200c, 0x200d]);
const ZERO_WIDTH_JOINER = 0x200d;
/** What says that the emoji before it is drawn as a picture or as text. */
const FORM_SELECTORS: ReadonlySet<number> = new Set([0xfe0e, 0xfe0f]);
/** The pictures that an emoji of several is made of, and the skin tone that may stand between one of them and its joiner. */
const PICTOGRAPH = /^\p{Extended_Pictographic}$/u;
const SKIN_TONE = /^\p{Emoji_Modifier}$/u;
/** The letters of the scripts of India and Sri Lanka, whose letters a virama joins, and the viramas that they have: the joiner after one asks for the conjunct or for none. */
const INDIC_LETTER =
  /^(?=\p{L})[\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Gurmukhi}\p{Script=Gujarati}\p{Script=Oriya}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Kannada}\p{Script=Malayalam}\p{Script=Sinhala}]$/u;
const VIRAMAS: ReadonlySet<number> = new Set([
  0x094d, 0x09cd, 0x0a4d, 0x0acd, 0x0b4d, 0x0bcd, 0x0c4d, 0x0ccd, 0x0d4d, 0x0dca,
]);
/** A letter of the Arabic script (Arabic, Persian, Urdu, Pashto): the joiner between two asks for them joined and the non-joiner for them apart. */
const ARABIC_LETTER = /^(?=\p{L})\p{Script=Arabic}$/u;
/** A mark that sits on the character before it and is not the one that a joiner joins: the vowel signs and the stress of Arabic, and the selector of a form of an emoji, which is one too. */
const MARK = /^\p{Mn}$/u;

/** A character that a reader sees: not one of the hidden characters, and not a blank. */
function isSeen(character: string | undefined): character is string {
  return character !== undefined && !UNSEEN.test(character) && !BLANK.test(character);
}

/**
 * Whether the text has a character that a reader does not see and that `stripHidden` would take out, other than line breaks and tabs: a text that is
 * shown with them gone is not the text that is kept with them in it. The few that writing needs are let through where they have a meaning and nowhere
 * else. A joiner has one where it changes how the text is drawn: in an emoji of several (a family, a person with a skin tone and a job), after the virama
 * of an Indic script and before a letter of it (the conjunct, or none), and between two letters of the Arabic script (joined, or apart: the half-space of
 * Persian); between two letters of Latin, two digits, two ideographs or any other two characters it changes nothing, and it is a message that no one sees
 * (c-sec 070956 F4: `pay` and `load` with one between them were let through, since both sides are seen). The selector of a picture or of a text form is let
 * through right after an emoji, and the selector of an ideograph right after one. A run of them, or one at an end or beside a blank, is a message that no one sees.
 */
export function hasUnseen(text: string): boolean {
  const characters = Array.from(text);
  /** Whether the form selector at `at` has a meaning: it comes right after an emoji. */
  const selects = (at: number): boolean => {
    const base = characters[at - 1];
    return isSeen(base) && EMOJI.test(base);
  };
  /**
   * The character before the one at `at`, as the one that a joiner joins: what sits on a character is looked through, a mark that is no virama (the vowel signs and the stress of Arabic, and the form
   * selector of an emoji: the emoji "heart on fire" has one before its joiner; whether it has a meaning is looked at where it stands) and a skin tone, as the one that is joined is what they sit on.
   */
  const joined = (at: number): string | undefined => {
    for (let index = at - 1; index >= 0; index -= 1) {
      const one = characters[index];
      if (one === undefined) return undefined;
      const sitsOn =
        SKIN_TONE.test(one) || (MARK.test(one) && !VIRAMAS.has(one.codePointAt(0) ?? 0));
      if (!sitsOn) return one;
    }
    return undefined;
  };
  /** Whether the joiner at `at` changes how the text is drawn, which is all that a joiner is for. */
  const joins = (at: number, code: number): boolean => {
    const left = joined(at);
    const right = characters[at + 1];
    if (!isSeen(left) || !isSeen(right)) return false;
    if (code === ZERO_WIDTH_JOINER && PICTOGRAPH.test(left) && PICTOGRAPH.test(right)) return true;
    if (VIRAMAS.has(left.codePointAt(0) ?? 0) && INDIC_LETTER.test(right)) return true;
    return ARABIC_LETTER.test(left) && ARABIC_LETTER.test(right);
  };
  return characters.some((character, at) => {
    if (!UNSEEN.test(character) || WHITESPACE.has(character)) return false;
    const code = character.codePointAt(0) ?? 0;
    if (JOINERS.has(code)) return !joins(at, code);
    if (FORM_SELECTORS.has(code)) return !selects(at);
    if (code >= 0xe0100 && code <= 0xe01ef) {
      const base = characters[at - 1];
      return !(isSeen(base) && HAN.test(base));
    }
    return true;
  });
}

/**
 * The text as a person reads it, for showing it: hidden characters gone and look-alike forms (full-width letters,
 * ligatures) written plainly. The letters of Turkish and of other alphabets are kept as they are written, so a text in
 * Turkish is shown as it is. What is matched against a word list is matched on `asRead`, not on this.
 */
export function asShown(text: string): string {
  return stripHidden(text).normalize('NFKC');
}

/** The dotted capital I and the dotless i of Turkish, which a person reads as I and i in a word such as "PIN" or "key". */
const TURKISH_I = /[\u0130\u0131]/g;

/**
 * The text as it is read: what `asShown` gives, and the dotted capital I and the dotless i of Turkish written as I and
 * i. A word of a list that is matched against a text is matched on `asMatched`, which goes on from this (the marks off the
 * letters, the letters with a stroke written plainly), so that a word cannot be made to slip past by a character that is not
 * seen, or by one that looks like a letter of it. This keeps the accents: it is for what is compared as it was written (two
 * texts of a window, a phrase that was said) and for the letters of Turkish. Look-alike letters of other alphabets (a
 * Cyrillic "a") are not made plain by either. A text that is shown is not read through this: it would turn a Turkish
 * "kapı" into "kapi".
 */
export function asRead(text: string): string {
  return asShown(text).replace(TURKISH_I, (letter) => (letter === '\u0130' ? 'I' : 'i'));
}

/**
 * What sits on a letter and is no letter itself, as Unicode names it: an accent, a ring, a hook below, a stroke through it, a mark
 * that encloses it, a stem of a musical sign. The helper script holds a pattern of its own, written out by code point and in UTF-16
 * (the category M of .NET does not see a mark beyond the first plane, which this one does); a test holds it to this one over every
 * code point of Unicode.
 */
const MARKS_PATTERN = /\p{M}+/gu;

/**
 * The Latin letters that carry a stroke, a bar or a hook, the small capitals and the ligatures: no normal form takes them apart
 * into a letter and a mark, so each is written as the letter, or the two letters, that it is a form of ("ø" is "o", "ß" is
 * "ss"). The pairs are a code point in hex and the letters. The list is made from the look-alike table of Unicode (UTS #39,
 * the Latin letters of it that no normal form takes apart) and from the names of the small capitals; the helper script holds
 * this very text, and a test holds the two to each other. The letters of other alphabets that look like a Latin one (a Cyrillic
 * "a") are not in it.
 */
export const LETTER_FORMS = [
  '00C6=AE 00D0=D 00D8=O 00DF=ss 00E6=ae 00F0=d 00F8=o 0110=D 0111=d 0126=H 0127=h 0141=L 0142=l 014B=n 0152=OE 0153=oe',
  '0166=T 0167=t 0180=b 0182=B 0183=b 0184=B 0189=D 018B=D 018C=d 0191=F 0192=f 0196=I 0197=I 0199=k 019A=l 019D=N 019E=n',
  '019F=O 01A5=p 01A6=R 01AB=t 01AD=t 01AE=T 01B4=y 01B5=Z 01B6=z 01E4=G 01E5=g 0224=Z 0225=z 0237=j 023C=c 023E=T 0244=U',
  '0246=E 0247=e 0248=J 0249=j 024C=R 024D=r 024E=Y 024F=y 0251=a 0253=b 0256=d 0257=d 025F=j 0260=g 0261=g 0262=g 0263=y',
  '0266=h 0268=i 0269=i 026A=i 026B=l 026D=l 026F=w 0272=n 0273=n 0274=n 0275=o 027C=r 027D=r 0280=r 0282=s 0284=f 028B=u',
  '028F=y 0290=z 0299=b 029C=h 029F=l 02A0=q 1D00=a 1D04=c 1D05=d 1D07=e 1D0A=j 1D0B=k 1D0D=m 1D0F=o 1D11=o 1D18=p 1D1B=t',
  '1D1C=u 1D20=v 1D21=w 1D22=z 1D6E=f 1D70=n 1D72=r 1D74=s 1D75=t 1D76=z 1D7B=i 1D7C=i 1D7D=p 1D7E=u 1D83=g 1D8C=y 1E9D=f',
  '1E9E=SS 1EFF=y 2C67=H 2C69=K 2C6B=Z 2C6C=z A730=f A731=s A740=K A74A=O A74B=o A761=w A781=l A798=F A799=f A79F=u A7AE=I',
  'A7B2=J A7B3=X A7B4=B A7C5=S A7FA=w A7FE=i AB32=e AB35=f AB3D=o AB3E=o AB47=r AB48=r AB4E=u AB52=u AB5A=y AB64=a',
].join(' ');

const FORMS = new Map<string, string>(
  LETTER_FORMS.split(' ').map((pair) => {
    const [code = '', letters = ''] = pair.split('=');
    return [String.fromCharCode(Number.parseInt(code, 16)), letters] as const;
  }),
);
const FORMS_PATTERN = new RegExp(`[${[...FORMS.keys()].join('')}]`, 'g');

/**
 * The text as the letters of a word list are matched: what `asRead` gives, with the marks that sit on a letter taken off
 * ("pássword" and "p" with an acute after it are "password") and the letters that carry a stroke, a bar or a hook written as the
 * letters they are forms of ("tøken" is "token"). Only for telling a name, a label or a title from a word of a list: it is never
 * shown, and never compared as the words of a window (a letter with its accent is not the same word as the letter without).
 * Look-alike letters of other alphabets (a Cyrillic "a") are not made plain by it either.
 */
export function asMatched(text: string): string {
  return asRead(text)
    .normalize('NFKD')
    .replace(MARKS_PATTERN, '')
    .replace(FORMS_PATTERN, (letter) => FORMS.get(letter) ?? letter);
}

/** One short line: hidden characters gone, whitespace collapsed, cut to `max` with an ellipsis. */
export function singleLine(text: string, max: number): string {
  return singleLineCut(text, max).text;
}

/**
 * One short line like `singleLine`, but a text that is longer than `max` keeps its end as well as its beginning, with an
 * ellipsis between them: the end of a text can say as much as the start, and a cut that leaves only the start hides it.
 */
export function singleLineEnds(text: string, max: number): string {
  const flat = stripHidden(text).replace(/\s+/g, ' ').trim();
  const characters = Array.from(flat);
  if (characters.length <= max) return flat;
  const room = Math.max(0, max - 1);
  // What a text begins with says where the rest of it belongs: the beginning gets the larger share.
  const head = Math.ceil(room * 0.6);
  const tail = room - head;
  return `${characters.slice(0, head).join('').trimEnd()}\u2026${characters
    .slice(characters.length - tail)
    .join('')
    .trimStart()}`;
}

/** The same as `singleLine`, and whether anything of the text was left off: what was cut cannot be read any more. */
export function singleLineCut(text: string, max: number): { text: string; cut: boolean } {
  const flat = stripHidden(text).replace(/\s+/g, ' ').trim();
  const characters = Array.from(flat);
  if (characters.length <= max) return { text: flat, cut: false };
  return {
    text: `${characters
      .slice(0, Math.max(0, max - 1))
      .join('')
      .trimEnd()}\u2026`,
    cut: true,
  };
}
