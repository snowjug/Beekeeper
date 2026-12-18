import { describe, expect, it } from 'vitest';
import { countHidden, isInvisibleCodePoint, singleLine, stripHidden } from '@shared/guardian/text';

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

  it('knows the boundaries of the ranges it removes', () => {
    expect(isInvisibleCodePoint(0x200a)).toBe(false);
    expect(isInvisibleCodePoint(0x200b)).toBe(true);
    expect(isInvisibleCodePoint(0x200f)).toBe(true);
    expect(isInvisibleCodePoint(0x2010)).toBe(false);
    expect(isInvisibleCodePoint(0xe007f)).toBe(true);
    expect(isInvisibleCodePoint(0xe0080)).toBe(false);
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
