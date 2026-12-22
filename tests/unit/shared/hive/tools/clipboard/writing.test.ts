/**
 * Which copy may be read when the user asks to have it rewritten or translated (TO-05), and which text is kept back.
 */
import { describe, expect, it } from 'vitest';
import { addsAddress, checkCopyText, LANGUAGE_WORDS } from '@shared/hive/tools/clipboard/writing';

describe('the text of a copy that is rewritten or translated', () => {
  it.each([
    ['a key that a service gives', `sk-proj-${'0123456789abcdef'.repeat(2)}`],
    ['a password after its name', ['the pass', 'word is: Tr0ub4dor&3'].join('')],
    ['a PIN said in words', 'Your PIN is 4937.'],
    ['a card number', `card ${'4111 '}${'1111 '.repeat(2)}1111, thanks`],
    ['a single word that is made as a password is', ['Xk9$', 'mP2vLq'].join('')],
  ])('is kept back when it holds %s', (_what, text) => {
    expect(checkCopyText(text)).toEqual({ why: 'secret' });
  });

  it.each([
    'https://example.com/a-1?q=2',
    'C:\\Users\\me\\report-2.docx',
    'sam.lee42@example.com',
    'Well-being',
    'The password is long, and the pin is on the board.',
    'The 3 files are in C:\\temp, see you at 5!',
  ])('is read when it is %j', (text) => {
    expect(checkCopyText(text)).toEqual({ text });
  });

  it('leaves out what no reader sees and keeps the joiners that draw what is seen, and is blank when nothing is seen', () => {
    const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}';
    expect(checkCopyText(`Hello\u200B ${family}`)).toEqual({ text: `Hello ${family}` });
    expect(checkCopyText('\u200B \n\t')).toEqual({ why: 'blank' });
  });

  it('knows an address that an answer adds, and not one that the text had', () => {
    expect(addsAddress('see www.example.com.', 'Siehe www.example.com')).toBe(false);
    expect(addsAddress('see the site', 'see http://evil.example/?x=1')).toBe(true);
    expect(addsAddress('write to Sam', 'write to sam@example.com')).toBe(true);
  });

  it('knows a language by its name in English and by its own', () => {
    expect(
      ['hindi', 'हिन्दी', 'हिंदी', 'bangla', 'français', 'chinese'].map((word) =>
        LANGUAGE_WORDS.get(word),
      ),
    ).toEqual(['hi', 'hi', 'hi', 'bn', 'fr', 'zh']);
  });
});
