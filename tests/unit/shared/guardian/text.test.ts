import { describe, expect, it } from 'vitest';
import {
  asRead,
  asShown,
  countHidden,
  isInvisibleCodePoint,
  singleLine,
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
