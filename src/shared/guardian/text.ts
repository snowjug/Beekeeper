/**
 * Text hygiene for anything Guardian shows or stores that a model or a web page could have shaped:
 * invisible and direction-changing characters are removed (they hide instructions and spoof labels)
 * and the text is cut to a fixed length on one line.
 *
 * A question about a step shows a text that the step also does (a note that is saved, a text that is typed), and the two must be the same text to
 * anyone who looks. `unseenPlaces` is the one answer to which characters of a text a reader does not see: `hasUnseen` (the check of a tool and of the
 * audit log) and `asAsked` (what a question shows) are made from it and from nothing else, and so cannot differ about what is hidden. `stripHidden`
 * takes out every hidden character, the ones that a reader sees by their effect included, and is for text that is matched or fed to a model.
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

const HIDDEN_ONE = /^[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Cc}]$/u;
/** A hidden character that is none of the three blanks that `stripHidden` keeps: a text that has none has nothing that is not seen. */
const HIDDEN_BESIDES_BLANKS = /(?![\t\n\r])[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Cc}]/u;
const HAN = /^\p{Script=Han}$/u;
/** What joins the letters of Indic and Arabic scripts, and the emoji that are made of several. */
const ZERO_WIDTH_NON_JOINER = 0x200c;
const ZERO_WIDTH_JOINER = 0x200d;
/** What says that the emoji before it is drawn as a text (15) or as a picture (16). */
const TEXT_STYLE = 0xfe0e;
const PICTURE_STYLE = 0xfe0f;
/** What picks, for an ideograph, the form that a font may have of it. */
const FIRST_IDEOGRAPH_SELECTOR = 0xe0100;
const LAST_IDEOGRAPH_SELECTOR = 0xe01ef;
/** The virama of each script of India and Sri Lanka that has one, with the letters of that script: the joiner right after a virama asks for the conjunct with the next letter, or for none. */
const VIRAMA_LETTERS: ReadonlyMap<number, RegExp> = new Map([
  [0x094d, /^(?=\p{L})\p{Script=Devanagari}$/u],
  [0x09cd, /^(?=\p{L})\p{Script=Bengali}$/u],
  [0x0a4d, /^(?=\p{L})\p{Script=Gurmukhi}$/u],
  [0x0acd, /^(?=\p{L})\p{Script=Gujarati}$/u],
  [0x0b4d, /^(?=\p{L})\p{Script=Oriya}$/u],
  [0x0bcd, /^(?=\p{L})\p{Script=Tamil}$/u],
  [0x0c4d, /^(?=\p{L})\p{Script=Telugu}$/u],
  [0x0ccd, /^(?=\p{L})\p{Script=Kannada}$/u],
  [0x0d4d, /^(?=\p{L})\p{Script=Malayalam}$/u],
  [0x0dca, /^(?=\p{L})\p{Script=Sinhala}$/u],
]);
/** A letter of the Arabic script (Arabic, Persian, Urdu, Pashto): the joiner between two asks for them joined and the non-joiner for them apart. */
const ARABIC_LETTER = /^(?=\p{L})\p{Script=Arabic}$/u;
/** A mark that sits on the letter before it, and whose joining is the letter's: the vowel signs and the stress of Arabic. */
const MARK = /^\p{Mn}$/u;
/** What decides whether the selector of a text form can change how the character before it is drawn. */
const EMOJI = /^\p{Emoji}$/u;
const EMOJI_PRESENTATION = /^\p{Emoji_Presentation}$/u;

let emojiSequences: RegExp | null | undefined;

/**
 * Every emoji that Unicode lists as one that keyboards and fonts have: a picture, a flag, a keycap, a skin tone on a person, and the ones that are joined
 * (a family, a person at a job, the heart on fire). Made at the first need, and from a string, as the flag `v` is for the engine that runs it and not for
 * the compiler that reads it; null where the engine does not have the property: no joiner of an emoji is let through then.
 */
function emojiPattern(): RegExp | null {
  if (emojiSequences === undefined) {
    try {
      emojiSequences = new RegExp('\\p{RGI_Emoji}', 'gv');
    } catch {
      emojiSequences = null;
    }
  }
  return emojiSequences;
}

/** The places, among the characters of `text`, that an emoji takes up. */
function emojiPlaces(text: string, characters: readonly string[]): ReadonlySet<number> {
  const places = new Set<number>();
  const pattern = emojiPattern();
  if (pattern === null) return places;
  let offset = 0;
  let at = 0;
  for (const match of text.matchAll(pattern)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    while (offset < start) {
      offset += characters[at]?.length ?? 1;
      at += 1;
    }
    while (offset < end) {
      places.add(at);
      offset += characters[at]?.length ?? 1;
      at += 1;
    }
  }
  return places;
}

/** A mark that a reader sees and that sits on the letter before it. */
function isSeenMark(character: string | undefined): boolean {
  return character !== undefined && MARK.test(character) && !HIDDEN_ONE.test(character);
}

/** Whether the joiner at `at` is between two letters of the Arabic script, which it joins or keeps apart (the half-space of Persian): the marks that sit on the first are looked through. */
function betweenArabicLetters(characters: readonly string[], at: number): boolean {
  let before = at - 1;
  while (before >= 0 && isSeenMark(characters[before])) before -= 1;
  const left = characters[before];
  const right = characters[at + 1];
  return (
    left !== undefined &&
    right !== undefined &&
    ARABIC_LETTER.test(left) &&
    ARABIC_LETTER.test(right)
  );
}

/** Whether the joiner at `at` comes right after the virama of an Indic script and right before a letter of that script. */
function afterVirama(characters: readonly string[], at: number): boolean {
  const virama = characters[at - 1];
  const right = characters[at + 1];
  if (virama === undefined || right === undefined) return false;
  return VIRAMA_LETTERS.get(virama.codePointAt(0) ?? 0)?.test(right) ?? false;
}

/** Whether the selector of a text form changes how the character before it is drawn: an emoji that has a text form, which is not a digit, and not a picture of the planes beyond the first that is one by default (a face, a skin tone, half of a flag: none has a text form). */
function takesTextStyle(base: string | undefined): boolean {
  if (base === undefined) return false;
  const code = base.codePointAt(0) ?? 0;
  return code > 0x7f && EMOJI.test(base) && (code <= 0xffff || !EMOJI_PRESENTATION.test(base));
}

/** Whether the hidden character at `at` is one that a reader sees by what it does to the text that is drawn, and so is a character that a question shows. */
function changesDrawing(
  characters: readonly string[],
  at: number,
  inEmoji: (place: number) => boolean,
): boolean {
  const code = characters[at]?.codePointAt(0) ?? 0;
  if (code === ZERO_WIDTH_JOINER) {
    return inEmoji(at) || afterVirama(characters, at) || betweenArabicLetters(characters, at);
  }
  if (code === ZERO_WIDTH_NON_JOINER) {
    return afterVirama(characters, at) || betweenArabicLetters(characters, at);
  }
  if (code === PICTURE_STYLE) return inEmoji(at);
  if (code === TEXT_STYLE) return takesTextStyle(characters[at - 1]);
  if (code >= FIRST_IDEOGRAPH_SELECTOR && code <= LAST_IDEOGRAPH_SELECTOR) {
    const base = characters[at - 1];
    return base !== undefined && HAN.test(base);
  }
  return false;
}

/**
 * Where, among the characters of the text as `Array.from` counts them, are the ones that a reader does not see: every hidden character (see `stripHidden`)
 * but the few that writing needs, and those only where a reader sees what they do. This is the one place that says it; `hasUnseen` and `asAsked` are made from it.
 * A joiner (U+200D) is seen in an emoji of several that Unicode lists (a family, a person with a skin tone and a job, the heart on fire), after the virama of
 * an Indic script and before a letter of the same script (the conjunct, or none), and between two letters of the Arabic script (joined, or apart: the
 * half-space of Persian), a non-joiner in the last two; between two letters of Latin, two digits, two ideographs, two pictures that are no emoji of several
 * (a heart, a joiner, a heart), or a character and a mark that sits on it, it changes nothing that is drawn, and carries a message that no one sees (c-sec 070956
 * F4, c-sec 112841 F2, c-cor 121453 F1). The selector of a picture is seen inside an emoji that Unicode lists; the selector of a text form right after an emoji that has one
 * (not after a digit, a skin tone, half a flag or a picture that has no text form); the selector of an ideograph right after one. A tag character, a run of
 * selectors or joiners, one at an end or beside a blank, is not seen. Line breaks, tabs and the blanks that are no control are not hidden at all.
 */
export function unseenPlaces(text: string): readonly number[] {
  if (!HIDDEN_BESIDES_BLANKS.test(text)) return [];
  const characters = Array.from(text);
  let emoji: ReadonlySet<number> | undefined;
  const inEmoji = (place: number): boolean => {
    emoji ??= emojiPlaces(text, characters);
    return emoji.has(place);
  };
  const unseen: number[] = [];
  characters.forEach((character, at) => {
    if (!HIDDEN_ONE.test(character) || WHITESPACE.has(character)) return;
    if (!changesDrawing(characters, at, inEmoji)) unseen.push(at);
  });
  return unseen;
}

/**
 * Whether the text has a character that a reader does not see (see `unseenPlaces`), other than line breaks and tabs: a text that is shown with them gone
 * (`asAsked`) is not the text that is kept with them in it, so a tool does not take it, and a question about it is not asked.
 */
export function hasUnseen(text: string): boolean {
  return unseenPlaces(text).length > 0;
}

/**
 * The text as a question shows it: what no reader sees is left out (see `unseenPlaces`), and what a reader sees by its effect (the joiners of a family of
 * emoji, the half-space of Persian) stays. It is the text itself when `hasUnseen` says no, and that is the point of both being made from the same places.
 */
export function asAsked(text: string): string {
  const unseen = new Set(unseenPlaces(text));
  if (unseen.size === 0) return text;
  return Array.from(text)
    .filter((_character, at) => !unseen.has(at))
    .join('');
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

/**
 * What every question does to a text by design, and nothing else: each run of blanks becomes one space, and there is none at either end. A hidden character is no
 * blank (U+FEFF, the vertical tab and the form feed are matched by `\s` and are not blanks here), so it is never swallowed by a run of them.
 */
const BLANKS = /[\t\n\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/g;
export function onOneLine(text: string): string {
  return text.replace(BLANKS, ' ').replace(/^ | $/g, '');
}

/** A text that is on one line and clean, cut to `max` characters with an ellipsis, and whether it was cut. */
function cutShort(flat: string, max: number): { text: string; cut: boolean } {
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

/** A text that is on one line and clean, cut in the middle to `max` characters: its end is kept as well as its beginning. */
function cutInTheMiddle(flat: string, max: number): string {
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

/** One short line: hidden characters gone, whitespace collapsed, cut to `max` with an ellipsis. */
export function singleLine(text: string, max: number): string {
  return singleLineCut(text, max).text;
}

/** The same as `singleLine`, and whether anything of the text was left off: what was cut cannot be read any more. */
export function singleLineCut(text: string, max: number): { text: string; cut: boolean } {
  return cutShort(onOneLine(stripHidden(text)), max);
}

/**
 * The same as `singleLineCut`, for what a question says: only what no reader sees is left out (`asAsked`), and what a reader sees by its effect stays. A cut can
 * leave a joiner at its edge that has nothing to join any more: it is not seen, and it is left out.
 */
export function askedLineCut(text: string, max: number): { text: string; cut: boolean } {
  const line = cutShort(onOneLine(asAsked(text)), max);
  return line.cut ? { text: asAsked(line.text), cut: true } : line;
}

/** The same as `singleLine`, for what a question says (see `askedLineCut`). */
export function askedLine(text: string, max: number): string {
  return askedLineCut(text, max).text;
}

/**
 * One short line like `askedLine`, but a text that is longer than `max` keeps its end as well as its beginning, with an ellipsis between them: the end of a text
 * can say as much as the start, and a cut that leaves only the start hides it.
 */
export function askedLineEnds(text: string, max: number): string {
  return asAsked(cutInTheMiddle(onOneLine(asAsked(text)), max));
}
