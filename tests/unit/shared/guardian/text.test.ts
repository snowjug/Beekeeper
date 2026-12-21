import { describe, expect, it } from 'vitest';
import {
  LETTER_FORMS,
  asMatched,
  asRead,
  asShown,
  countHidden,
  hasUnseen,
  isInvisibleCodePoint,
  singleLine,
  singleLineEnds,
  stripHidden,
} from '@shared/guardian/text';

describe('hidden characters', () => {
  it.each([
    ['a zero-width space', '\u200b'],
    ['a right-to-left override', '\u202e'],
    ['a left-to-right isolate', '\u2066'],
    ['a word joiner', '\u2060'],
    ['a byte order mark', '\ufeff'],
    ['a soft hyphen', '\u00ad'],
    ['a variation selector', '\ufe0f'],
    ['a tag character used to smuggle text', String.fromCodePoint(0xe0041)],
    ['a supplementary variation selector', String.fromCodePoint(0xe0101)],
    ['a Mongolian free variation selector', '\u180b'],
    ['the second Mongolian free variation selector', '\u180c'],
    ['the third Mongolian free variation selector', '\u180d'],
    ['the fourth Mongolian free variation selector', '\u180f'],
    ['a Hangul choseong filler', '\u115f'],
    ['a Hangul jungseong filler', '\u1160'],
    ['a Khmer inherent vowel', '\u17b4'],
    ['the other Khmer inherent vowel', '\u17b5'],
    ['the Hangul filler', '\u3164'],
    ['the half-width Hangul filler', '\uffa0'],
    ['an interlinear annotation anchor', '\ufff9'],
    ['a musical symbol format character', String.fromCodePoint(0x1d173)],
    ['a language tag', String.fromCodePoint(0xe0001)],
    ['an Egyptian hieroglyph format control', String.fromCodePoint(0x13430)],
    ['a null byte', '\u0000'],
    ['a bell', '\u0007'],
    ['a C1 control', '\u0085'],
    ['a delete', '\u007f'],
  ])('finds %s', (_name, char) => {
    expect(countHidden(`a${char}b`)).toBe(1);
    expect(stripHidden(`a${char}b`)).toBe('ab');
  });

  it('leaves letters, emoji, accents, Hindi and ordinary whitespace alone', () => {
    const text =
      'Caf\u00e9 \u0928\u092e\u0938\u094d\u0924\u0947 \ud83d\udc1d\tline one\nline two\r\n';
    expect(countHidden(text)).toBe(0);
    expect(stripHidden(text)).toBe(text);
  });

  it('leaves the letters of the scripts whose fillers and selectors it removes alone', () => {
    const text = [
      '\ud55c\uad6d\uc5b4',
      '\u1780\u17b6\u179f\u17b6',
      '\u182e\u1823\u1829\u182d\u1823\u182f',
      '\u1112\u1161\u11ab',
    ].join(' ');
    expect(countHidden(text)).toBe(0);
    expect(stripHidden(text)).toBe(text);
  });

  it('knows the boundaries of the ranges it removes', () => {
    expect(isInvisibleCodePoint(0x200a)).toBe(false);
    expect(isInvisibleCodePoint(0x200b)).toBe(true);
    expect(isInvisibleCodePoint(0x200f)).toBe(true);
    expect(isInvisibleCodePoint(0x2010)).toBe(false);
    expect(isInvisibleCodePoint(0x180a)).toBe(false);
    expect(isInvisibleCodePoint(0x180b)).toBe(true);
    expect(isInvisibleCodePoint(0x180f)).toBe(true);
    expect(isInvisibleCodePoint(0x1810)).toBe(false);
    expect(isInvisibleCodePoint(0xe0fff)).toBe(true);
    expect(isInvisibleCodePoint(0xe1000)).toBe(false);
  });

  it('never throws for a number that is not a code point', () => {
    expect(isInvisibleCodePoint(-1)).toBe(false);
    expect(isInvisibleCodePoint(0x110000)).toBe(false);
    expect(isInvisibleCodePoint(1.5)).toBe(false);
    expect(isInvisibleCodePoint(Number.NaN)).toBe(false);
  });
});

// c-sec 055126 F1 (P1): the question to save a note shows the text with what is not seen left out, and the note that was kept had it in it. A text with such a character is refused; the
// few that writing needs (the joiners of emoji and of the letters of Hindi and Persian, the selectors of emoji and of ideographs) pass where they have a meaning.
describe('hasUnseen', () => {
  it.each([
    ['a zero-width space', '\u200b'],
    ['a left-to-right mark', '\u200e'],
    ['a right-to-left override', '\u202e'],
    ['a left-to-right isolate', '\u2066'],
    ['an Arabic letter mark', '\u061c'],
    ['an Arabic number sign, a format character', '\u0600'],
    ['an Egyptian hieroglyph format control', String.fromCodePoint(0x13430)],
    ['a word joiner', '\u2060'],
    ['an invisible times', '\u2062'],
    ['a byte order mark', '\ufeff'],
    ['a soft hyphen', '\u00ad'],
    ['a combining grapheme joiner', '\u034f'],
    ['a tag character used to smuggle text', String.fromCodePoint(0xe0041)],
    ['a language tag', String.fromCodePoint(0xe0001)],
    ['a Mongolian free variation selector', '\u180b'],
    ['the Mongolian vowel separator', '\u180e'],
    ['a Hangul filler', '\u3164'],
    ['a Khmer inherent vowel', '\u17b4'],
    ['a standardized variation selector', '\ufe00'],
    ['a bell', '\u0007'],
    ['a C1 control', '\u0085'],
  ])('finds %s in the middle of a word', (_name, char) => {
    expect(hasUnseen(`a${char}b`)).toBe(true);
    expect(hasUnseen(`${char}ab`)).toBe(true);
    expect(hasUnseen(`ab${char}`)).toBe(true);
  });

  it.each([
    ['an emoji of a family, with its joiners', '\u{1F468}\u200d\u{1F469}\u200d\u{1F467}'],
    ['an emoji with a selector before its joiner', '\u2764\ufe0f\u200d\u{1F525}'],
    ['an emoji drawn as a picture', '\u2764\ufe0f'],
    ['an emoji drawn as text', '\u2764\ufe0e'],
    ['a digit in a keycap', '1\ufe0f\u20e3'],
    ['letters of Persian with a half-space', '\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645'],
    ['letters of Persian with a half-space after a vowel sign', '\u0645\u064e\u200c\u0645'],
    ['letters of Arabic that a joiner joins', '\u0628\u200d\u0628'],
    ['letters of Hindi with a joiner after the virama', '\u0915\u094d\u200d\u0937'],
    ['letters of Hindi with a non-joiner after the virama', '\u0915\u094d\u200c\u0937'],
    ['letters of Sinhala with a joiner after the virama', '\u0dc1\u0dca\u200d\u0dbb'],
    ['a person with a skin tone and a job', '\u{1F469}\u{1F3FD}\u200d\u2695\ufe0f'],
    ['a flag with a joiner', '\u{1F3F3}\ufe0f\u200d\u{1F308}'],
    ['an ideograph with its selector', '\u8fbb\u{E0100}'],
    ['an ideograph with the last selector', '\u8fbb\u{E01EF}'],
  ])('leaves %s alone, which writing needs', (_name, text) => {
    expect(hasUnseen(text)).toBe(false);
    expect(hasUnseen(`note: ${text} and more`)).toBe(false);
  });

  // c-sec 070956 F4 (P1): a joiner was let through between any two characters that are seen, so `pay` and `load` with one between them were a text that the question shows as `payload` and that was
  // saved with the joiner in it: a model could carry hidden bits in the joiners between ordinary letters. A joiner is let through where it changes how the text is drawn, and nowhere else.
  it.each([
    ['two letters of Latin', 'pay\u200dload'],
    ['two letters of Latin, as a non-joiner', 'pay\u200cload'],
    ['two digits', '12\u200d34'],
    ['two letters with accents', 'caf\u00e9\u200dna\u00efve'],
    ['two letters of Cyrillic', '\u043f\u0440\u0438\u200d\u0432\u0435\u0442'],
    ['two ideographs', '\u4f60\u200d\u597d'],
    ['two letters of Hangul', '\ud55c\u200d\uad6d'],
    ['two letters of Hindi that no virama joins', '\u0915\u200d\u0937'],
    ['a vowel sign of Hindi and a letter', '\u0915\u093e\u200d\u0937'],
    ['a virama of Hindi and a letter of Latin', '\u0915\u094d\u200dx'],
    ['a letter of Arabic and a letter of Latin', '\u0645\u200cx'],
    ['a letter of Latin and a letter of Arabic', 'x\u200c\u0645'],
    ['two emoji, as a non-joiner', '\u{1F468}\u200c\u{1F469}'],
    ['a letter of Latin and an emoji', 'a\u200d\u{1F469}'],
    ['an emoji and a letter of Latin', '\u{1F469}\u200da'],
    ['a skin tone that has no emoji before it and an emoji', 'a\u{1F3FD}\u200d\u{1F469}'],
  ])(
    'finds a joiner between %s: it changes nothing that is drawn, and carries a message that no one sees',
    (_name, text) => {
      expect(hasUnseen(text)).toBe(true);
      expect(hasUnseen(`note: ${text} and more`)).toBe(true);
    },
  );

  it('finds a joiner or a non-joiner between any two printable characters of ASCII', () => {
    const found: string[] = [];
    for (let one = 0x21; one < 0x7f; one += 1) {
      for (let two = 0x21; two < 0x7f; two += 1) {
        for (const joiner of ['\u200c', '\u200d']) {
          const text = `${String.fromCharCode(one)}${joiner}${String.fromCharCode(two)}`;
          if (!hasUnseen(text)) found.push(text);
        }
      }
    }
    expect(found).toEqual([]);
  });

  it.each([
    ['a joiner at the start', '\u200dab'],
    ['a joiner at the end', 'ab\u200d'],
    ['a non-joiner at the start', '\u200cab'],
    ['a non-joiner at the end', 'ab\u200c'],
    ['a joiner after a blank', 'a \u200db'],
    ['a joiner before a blank', 'a\u200d b'],
    ['two joiners in a row', 'a\u200d\u200db'],
    ['a joiner and a non-joiner in a row', 'a\u200c\u200db'],
    ['a run of joiners that carries bits', 'a\u200d\u200c\u200d\u200cb'],
    ['a selector at the start', '\ufe0fab'],
    ['a selector after a letter', 'a\ufe0f'],
    ['a selector after a blank', '\u2764 \ufe0f'],
    ['two selectors in a row', '\u2764\ufe0f\ufe0f'],
    ['a joiner after a selector that has no emoji before it', 'a\ufe0f\u200db'],
    ['a selector of an ideograph after a letter', 'a\u{E0100}'],
    ['two selectors of an ideograph', '\u8fbb\u{E0100}\u{E0101}'],
    ['the code point after the last selector of an ideograph', '\u8fbb\u{E01F0}'],
    ['the code point before the first selector of an ideograph', '\u8fbb\u{E00FF}'],
  ])('finds %s: a message that no one sees', (_name, text) => {
    expect(hasUnseen(text)).toBe(true);
  });

  it('leaves letters, emoji, accents, Hindi, the scripts that have fillers, and ordinary whitespace alone', () => {
    for (const text of [
      'Caf\u00e9 \u0928\u092e\u0938\u094d\u0924\u0947 \ud83d\udc1d\tline one\nline two\r\n',
      '\ud55c\uad6d\uc5b4 \u1780\u17b6\u179f\u17b6 \u182e\u1823\u1829\u182d\u1823\u182f \u1112\u1161\u11ab',
      '',
    ]) {
      expect(hasUnseen(text)).toBe(false);
    }
  });
});

describe('asRead', () => {
  it('takes out what is not seen and writes look-alike forms plainly', () => {
    expect(asRead('P\u200bI\u034fN')).toBe('PIN');
    expect(asRead('\uff30\uff29\uff2e')).toBe('PIN');
    expect(asRead('\ufb01nd')).toBe('find');
  });

  it('writes the dotted capital I and the dotless i of Turkish as I and i, and touches no other letter of Turkish: what is matched is matched on this', () => {
    expect(asRead('P\u0130N')).toBe('PIN');
    expect(asRead('ap\u0131_key')).toBe('api_key');
    // The decomposed form of the dotted capital (an I and a combining dot) is the same letter.
    expect(asRead('P\u0130N'.normalize('NFD'))).toBe('PIN');
    expect(asRead('\u015e\u00e7\u011f\u00f6\u00fc')).toBe('\u015e\u00e7\u011f\u00f6\u00fc');
  });

  it('leaves the letters of Turkish as they are written when a text is shown, and still takes out what is not seen', () => {
    expect(asShown('P\u0130N')).toBe('P\u0130N');
    expect(asShown('kap\u0131 \u0130stanbul')).toBe('kap\u0131 \u0130stanbul');
    expect(asShown('\u015e\u00e7\u011f\u00f6\u00fc')).toBe('\u015e\u00e7\u011f\u00f6\u00fc');
    expect(asShown('kap\u200b\u0131 \ufb01nd')).toBe('kap\u0131 find');
  });

  it('keeps the accents of a text that is read, which is shown to nobody as it is matched: only asMatched takes them off', () => {
    expect(asRead('caf\u00e9 \u00f8re')).toBe('caf\u00e9 \u00f8re');
    expect(asShown('caf\u00e9 \u00f8re')).toBe('caf\u00e9 \u00f8re');
    expect(asMatched('caf\u00e9 \u00f8re')).toBe('cafe ore');
  });
});

describe('asMatched', () => {
  it('does what asRead does first: what is not seen is taken out, look-alike forms are written plainly, the I of Turkish is an I', () => {
    expect(asMatched('P\u200b\u0130\u034fN')).toBe('PIN');
    expect(asMatched('\uff30\uff29\uff2e')).toBe('PIN');
    expect(asMatched('ap\u0131_key')).toBe('api_key');
  });

  it('takes the marks off the letters, whether they are built into the letter or come after it', () => {
    expect(asMatched('p\u00e1ssword')).toBe('password');
    expect(asMatched('p\u0301assword')).toBe('password');
    expect(asMatched('s\u0301\u0302ecret')).toBe('secret');
    expect(asMatched('pas\u20ddsword')).toBe('password');
    expect(asMatched('\u00c5ngstr\u00f6m')).toBe('Angstrom');
  });

  it('writes the letters that carry a stroke, a bar or a hook, and the ligatures, as the letters that they are forms of', () => {
    expect(asMatched('t\u00f8ken')).toBe('token');
    expect(asMatched('\u0141\u00f3d\u017a')).toBe('Lodz');
    expect(asMatched('pa\u00dfword')).toBe('password');
    expect(asMatched('\u00c6on \u0153uvre')).toBe('AEon oeuvre');
    expect(asMatched('\u1d18\u1d00\ua731\ua731')).toBe('pass');
  });

  it('holds a list of forms in which each is one character that no normal form takes apart, with a letter or two for it, and none twice', () => {
    const pairs = LETTER_FORMS.split(' ').map((pair) => pair.split('='));
    expect(pairs.length).toBeGreaterThan(100);
    const seen = new Set<string>();
    for (const [code = '', letters = ''] of pairs) {
      expect(code).toMatch(/^[0-9A-F]{4}$/);
      expect(letters).toMatch(/^[A-Za-z]{1,2}$/);
      const form = String.fromCharCode(Number.parseInt(code, 16));
      expect(form.normalize('NFKD'), code).toBe(form);
      expect(seen.has(code), code).toBe(false);
      seen.add(code);
    }
  });

  it('leaves what it has no form for as it is: the letters of other alphabets, digits and signs', () => {
    expect(asMatched('\u043f\u0430\u0440\u043e\u043b\u044c 123 !')).toBe(
      '\u043f\u0430\u0440\u043e\u043b\u044c 123 !',
    );
    expect(asMatched('\u5bc6\u7801')).toBe('\u5bc6\u7801');
  });
});

describe('singleLine', () => {
  it('puts text on one line and collapses the whitespace', () => {
    expect(singleLine('  one\n\ntwo\t three  ', 50)).toBe('one two three');
  });

  it('cuts to the limit with an ellipsis and never splits an emoji', () => {
    expect(singleLine('abcdefghij', 6)).toBe('abcde\u2026');
    expect(singleLine('abcdef', 6)).toBe('abcdef');
    const bees = '\ud83d\udc1d'.repeat(10);
    const cut = singleLine(bees, 4);
    expect(cut).toBe('\ud83d\udc1d\ud83d\udc1d\ud83d\udc1d\u2026');
    expect(cut).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/);
  });

  it('removes hidden characters before it counts', () => {
    expect(singleLine('a\u200bb\u202ec', 3)).toBe('abc');
  });

  it('copes with a limit of zero', () => {
    expect(singleLine('abc', 0)).toBe('\u2026');
  });
});

describe('singleLineEnds', () => {
  it('leaves a text that fits as singleLine does', () => {
    expect(singleLineEnds('  one\n\ntwo\t three  ', 50)).toBe('one two three');
    expect(singleLineEnds('abcdef', 6)).toBe('abcdef');
  });

  it('keeps the beginning and the end of a longer text with one ellipsis between, in no more than the limit', () => {
    const text = `START ${'x'.repeat(300)} END`;
    const cut = singleLineEnds(text, 100);
    expect(Array.from(cut).length).toBeLessThanOrEqual(100);
    expect(cut.startsWith('START x')).toBe(true);
    expect(cut.endsWith('x END')).toBe(true);
    expect(cut.split('\u2026')).toHaveLength(2);
  });

  it('gives the beginning the larger share, since what it begins with says where the rest belongs', () => {
    const cut = singleLineEnds('a'.repeat(50) + 'b'.repeat(50), 21);
    expect(cut).toBe(`${'a'.repeat(12)}\u2026${'b'.repeat(8)}`);
  });

  it('removes hidden characters before it counts, and never splits an emoji', () => {
    expect(singleLineEnds('a\u200bb\u202ec', 3)).toBe('abc');
    const cut = singleLineEnds('\ud83d\udc1d'.repeat(20), 7);
    expect(cut).toBe(`${'\ud83d\udc1d'.repeat(4)}\u2026${'\ud83d\udc1d'.repeat(2)}`);
    expect(cut).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/);
  });

  it.each([0, 1, 2])('copes with a limit of %i', (max) => {
    expect(() => singleLineEnds('abcdefghij', max)).not.toThrow();
    expect(Array.from(singleLineEnds('abcdefghij', max)).length).toBeLessThanOrEqual(
      Math.max(1, max),
    );
  });
});
