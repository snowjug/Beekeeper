/**
 * The texts that the tests of "which characters of a text does a reader not see" are made of: an alphabet of the cases that have broken it (letters of Latin, Arabic, Persian, Hindi
 * and other scripts of India; pictures, skin tones, selectors, flags, keycaps and tags; marks of every kind; viramas; joiners and non-joiners; hidden characters of every kind; blanks and line ends)
 * and a few ways to make a text of it: pieces put one after the other, a sequence that is whole with one change made to it, and a joiner or a selector between two pieces. Nothing here
 * knows what the code under test says is seen: that is for the test to ask, and for the examples to hold.
 */
import type { Random } from './property';

const LATIN = ['a', 'b', 'p', 'l', 'x', 'Z', '\u00e9', '\u00df'];
const DIGITS = ['0', '1', '7', '#', '*'];
/** Dual-joining and right-joining letters of Arabic and of Persian (beh, meem, Persian yeh, khah, peh, gaf, alef, dal, reh, waw). */
const ARABIC = [
  '\u0628',
  '\u0645',
  '\u06cc',
  '\u062e',
  '\u067e',
  '\u06af',
  '\u0627',
  '\u062f',
  '\u0631',
  '\u0648',
];
/** Letters of Hindi, and of the other scripts of India and Sri Lanka that have a virama. */
const HINDI = ['\u0915', '\u0937', '\u0928', '\u0924'];
const OTHER_INDIC = ['\u0b95', '\u0995', '\u09b7', '\u0dc1', '\u0dbb'];
const HAN = ['\u8fbb', '\u4f60', '\u597d'];
const PICTURES = [
  '\u2764',
  '\u{1F468}',
  '\u{1F469}',
  '\u{1F467}',
  '\u{1F466}',
  '\u{1F525}',
  '\u{1F3F3}',
  '\u{1F308}',
  '\u2695',
  '\u2640',
  '\u{1F600}',
  '\u{1F680}',
  '\u263a',
  '\u2600',
  '\u{1F41D}',
  '\u{1F3F4}',
  '\u2620',
];
const SKIN_TONES = ['\u{1F3FB}', '\u{1F3FD}', '\u{1F3FF}'];
const REGIONAL = ['\u{1F1E9}', '\u{1F1EA}', '\u{1F1FA}', '\u{1F1F8}'];
const SELECTORS = ['\ufe0e', '\ufe0f'];
const IDEOGRAPH_SELECTORS = ['\u{E0100}', '\u{E0101}', '\u{E01EF}'];
const TAGS = ['\u{E0067}', '\u{E0062}', '\u{E007F}', '\u{E0001}', '\u{E0041}'];
/** Marks of every kind: an acute, a grave, the fatha and the shadda of Arabic, a vowel sign that takes room, an anusvara, a cedilla, a circle around, a keycap. */
const MARKS = [
  '\u0301',
  '\u0300',
  '\u064e',
  '\u0651',
  '\u093e',
  '\u0902',
  '\u0327',
  '\u20dd',
  '\u20e3',
];
const VIRAMAS = ['\u094d', '\u09cd', '\u0bcd', '\u0dca'];
const JOINERS = ['\u200d', '\u200c'];
/** Characters that no reader sees, whatever stands beside them. */
export const ALWAYS_HIDDEN = [
  '\u2060',
  '\ufeff',
  '\u00ad',
  '\u200b',
  '\u200e',
  '\u200f',
  '\u202e',
  '\u2066',
  '\u034f',
  '\u180b',
  '\u3164',
  '\u17b4',
  '\u000b',
  '\u000c',
  '\u0085',
  '\u{E0041}',
];
const BLANKS = [' ', ' ', '\n', '\r', '\t', '\u00a0', '\u2003', '\u3000', '\u2028'];
const PUNCTUATION = ['.', ',', '-', '"', '('];

/** What no reader needs to be told is whole: nothing hidden in any of it. */
const PLAIN: readonly (readonly string[])[] = [
  LATIN,
  LATIN,
  DIGITS,
  ARABIC,
  ARABIC,
  HINDI,
  OTHER_INDIC,
  HAN,
  PICTURES,
  PICTURES,
  SKIN_TONES,
  REGIONAL,
  MARKS,
  VIRAMAS,
  BLANKS,
  BLANKS,
  PUNCTUATION,
];

/** What can be seen or not, by what stands beside it. */
const LOOSE: readonly (readonly string[])[] = [
  JOINERS,
  JOINERS,
  SELECTORS,
  SELECTORS,
  IDEOGRAPH_SELECTORS,
  TAGS,
  ALWAYS_HIDDEN,
];

/** Sequences that are whole: a reader sees every joiner and selector in them. */
export const WHOLE: readonly string[] = [
  '\u{1F468}\u200d\u{1F469}\u200d\u{1F467}',
  '\u{1F468}\u200d\u{1F469}\u200d\u{1F467}\u200d\u{1F466}',
  '\u{1F469}\u{1F3FD}\u200d\u2695\ufe0f',
  '\u2764\ufe0f\u200d\u{1F525}',
  '\u{1F3F3}\ufe0f\u200d\u{1F308}',
  '\u{1F3F4}\u200d\u2620\ufe0f',
  '\u{1F468}\u200d\u{1F680}',
  '\u{1F469}\u200d\u2764\ufe0f\u200d\u{1F468}',
  '1\ufe0f\u20e3',
  '\u2764\ufe0f',
  '\u2764\ufe0e',
  '\u2600\ufe0e',
  '\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645',
  '\u0645\u064e\u200c\u0645',
  '\u0628\u200d\u0628',
  '\u067e\u0651\u200c\u06af',
  '\u0915\u094d\u200d\u0937',
  '\u0915\u094d\u200c\u0937',
  '\u0995\u09cd\u200d\u09b7',
  '\u0dc1\u0dca\u200d\u0dbb',
  '\u8fbb\u{E0100}',
  '\u8fbb\u{E01EF}',
];

function atomOf(random: Random, kinds: readonly (readonly string[])[]): string {
  return random.pick(random.pick(kinds));
}

/** A text of pieces put one after the other: plain ones, whole sequences, and the ones that can be seen or not by what stands beside them. */
function pieces(random: Random, plain: number, whole: number, loose: number): string {
  const kinds: Array<'plain' | 'whole' | 'loose'> = [
    ...Array.from({ length: plain }, () => 'plain' as const),
    ...Array.from({ length: whole }, () => 'whole' as const),
    ...Array.from({ length: loose }, () => 'loose' as const),
  ];
  return random
    .list(0, 12, () => {
      const kind = random.pick(kinds);
      if (kind === 'plain') return atomOf(random, PLAIN);
      if (kind === 'whole') return random.pick(WHOLE);
      return atomOf(random, LOOSE);
    })
    .join('');
}

/** A whole sequence, or two, with a change made to it: one that no one wrote, and the near thing that a reviewer finds. */
function changed(random: Random): string {
  const characters = Array.from(
    random.chance(0.3) ? `${random.pick(WHOLE)}${random.pick(WHOLE)}` : random.pick(WHOLE),
  );
  for (let change = random.int(1, 3); change > 0; change -= 1) {
    const at = random.int(0, characters.length);
    const anything = (): string => atomOf(random, random.chance(0.5) ? PLAIN : LOOSE);
    switch (random.int(0, 4)) {
      case 0:
        characters.splice(at, 0, anything());
        break;
      case 1:
        characters.splice(at, 1);
        break;
      case 2:
        characters.splice(at, 0, characters[at] ?? anything());
        break;
      case 3:
        characters.splice(at, 1, anything());
        break;
      default: {
        const next = characters[at + 1];
        const here = characters[at];
        if (here !== undefined && next !== undefined) characters.splice(at, 2, next, here);
      }
    }
  }
  return characters.join('');
}

/** A joiner or a selector, or any hidden character, between two characters of any kind, with a mark or not on the first. */
function between(random: Random): string {
  const left = atomOf(random, [...PLAIN, ...LOOSE]);
  const mark = random.chance(0.3) ? random.pick(MARKS) : '';
  const middle = atomOf(random, LOOSE);
  const right = atomOf(random, [...PLAIN, ...LOOSE]);
  return `${left}${mark}${middle}${right}`;
}

/** Any text that the alphabet can make: the three ways of making one, in the same measure. */
export function anyText(random: Random): string {
  switch (random.int(0, 3)) {
    case 0:
      return pieces(random, 5, 2, 3);
    case 1:
      return changed(random);
    case 2:
      return between(random);
    default:
      return `${between(random)}${pieces(random, 3, 2, 2)}${between(random)}`;
  }
}

/** A text in which a reader sees everything: plain characters and whole sequences, and no other joiner or selector, and nothing hidden. */
export function seenText(random: Random): string {
  return pieces(random, 6, 3, 0);
}

/** A text with a hidden character in it that no reader sees whatever stands beside it, and where it is put is any place. */
export function hiddenText(random: Random): string {
  const characters = Array.from(seenText(random));
  characters.splice(random.int(0, characters.length), 0, random.pick(ALWAYS_HIDDEN));
  return characters.join('');
}

/** What can stand on either side of a joiner or a selector, for the tests that put one in every place. */
export const NEIGHBOURS: readonly string[] = [
  'a',
  '1',
  ' ',
  '\u0628',
  '\u0645',
  '\u0627',
  '\u0915',
  '\u0b95',
  '\u8fbb',
  '\u2764',
  '\u{1F468}',
  '\u{1F469}',
  '\u{1F600}',
  '\u{1F3FD}',
  '\u{1F1E9}',
  '\u064e',
  '\u0301',
  '\u094d',
  '\u0bcd',
  '\u20e3',
  '\u200d',
  '\ufe0f',
];

/** Every joiner, selector and hidden character that the tests put between two neighbours. */
export const LOOSE_CHARACTERS: readonly string[] = [
  ...JOINERS,
  ...SELECTORS,
  ...IDEOGRAPH_SELECTORS,
  '\u{E0067}',
  '\u2060',
  '\ufeff',
  '\u200b',
  '\u00ad',
];
