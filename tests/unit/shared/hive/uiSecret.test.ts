/**
 * The names that say that an edit box or a document holds a secret, told in TypeScript by the very cases that
 * `tests/unit/main/system/uiTreeLogic.test.ts` runs through the PowerShell of the helper: the list of words is one for both and
 * so are the cases, so that neither can lag behind. What is about the shell alone (the flag of a password box, half of a pair of
 * UTF-16 units) is left to it.
 */
import { describe, expect, it } from 'vitest';
import { LETTER_FORMS, asMatched, asRead } from '@shared/guardian/text';
import { namesSecret } from '@shared/hive/ui';
import { SECRET_CASES } from '../../support/uiTreeDriver';

describe('a name that says that a box holds a secret', () => {
  it.each(SECRET_CASES.filter((one) => one.shellOnly !== true))(
    '$key: secret is $secret',
    ({ name, id, help, labeledBy, secret }) => {
      const names = [name, id, help, labeledBy].filter((one): one is string => one !== undefined);
      expect(names.some(namesSecret)).toBe(secret);
    },
  );

  it('is a name as a person reads it: the words may be a line, a tab, a run of spaces or a mark apart, in any case', () => {
    for (const name of [
      'api key',
      'API-KEY',
      'api_key',
      'api.key',
      'apiKey',
      'Api\u2003\u2003Key',
      'security\ncode',
      'CARD\tNUMBER',
      'Pass\u00a0phrase',
      'My PIN',
      'pin1',
      'CVC',
      'txtPin',
      'PINCode',
      'pincode',
      'ApiKey',
      'userPIN',
      'cardNumber',
      'securityCode',
    ]) {
      expect(namesSecret(name), name).toBe(true);
    }
  });

  it.each([
    ['a two-em dash', '\u2e3a'],
    ['a three-em dash', '\u2e3b'],
    ['a double oblique hyphen', '\u2e17'],
    ['a double hyphen', '\u2e40'],
    ['an Armenian hyphen', '\u058a'],
    ['a Hebrew maqaf', '\u05be'],
    ['a minus sign', '\u2212'],
  ])('is a secret when the words of its name are apart by %s', (_what, dash) => {
    for (const name of [`API${dash}key`, `Pass${dash}word`, `One${dash}time${dash}code`]) {
      expect(namesSecret(name), name).toBe(true);
    }
  });

  it('keeps no list of what may stand between the words of a secret: anything that is no letter and no digit, once the name is written plainly, does', () => {
    const missed: string[] = [];
    for (let codePoint = 0; codePoint <= 0x10ffff; codePoint += 1) {
      if (codePoint >= 0xd800 && codePoint <= 0xdfff) continue;
      const apart = String.fromCodePoint(codePoint);
      // What a name is matched on is `asRead` of it: a character that comes out as a letter or a digit is one of the words.
      if (/[\p{L}\p{N}]/u.test(asRead(apart))) continue;
      // Between marks of its own, so that what it is made of stays what it is (a combining mark would join the letter before it).
      if (!namesSecret(`API_${apart}_key`) || !namesSecret(`Security_${apart}${apart}_code`)) {
        missed.push(`U+${codePoint.toString(16).toUpperCase()}`);
        if (missed.length === 10) break;
      }
    }
    expect(missed).toEqual([]);
  }, 60_000);

  it('does not take words that stand between two words of a secret for a gap: a letter is a word of its own', () => {
    for (const name of ['API of the key', 'Pass the word']) {
      expect(namesSecret(name), name).toBe(false);
    }
  });

  it('writes the dotted capital I and the dotless i of Turkish as I and i, to tell a name, and nothing else of the name changes', () => {
    for (const name of [
      'P\u0130N',
      'p\u0131n',
      'PI\u0307N',
      'SECUR\u0130TY CODE',
      'API KEY'.replace('I', '\u0130'),
    ]) {
      expect(namesSecret(name), name).toBe(true);
    }
    // The letters of Turkish that are no I or i are not touched, and a name that is no secret stays none.
    expect(namesSecret('\u015eifre')).toBe(false);
    expect(namesSecret('TAB\u0130LE')).toBe(false);
  });

  it('takes any mark off a letter of the words of a secret: a mark of Unicode, after the first letter of a word, inside it and after its last letter', () => {
    const missed: string[] = [];
    const words = ['password', 'secret', 'token', 'api key', 'security code', 'credential'];
    for (let codePoint = 0; codePoint <= 0x10ffff; codePoint += 1) {
      if (codePoint >= 0xd800 && codePoint <= 0xdfff) continue;
      const mark = String.fromCodePoint(codePoint);
      if (!/^\p{M}$/u.test(mark)) continue;
      for (const word of words) {
        for (const at of [1, Math.floor(word.length / 2), word.length]) {
          const name = `${word.slice(0, at)}${mark}${word.slice(at)}`;
          if (!namesSecret(name))
            missed.push(`U+${codePoint.toString(16).toUpperCase()} in ${word}`);
        }
      }
      if (missed.length >= 10) break;
    }
    expect(missed).toEqual([]);
  }, 60_000);

  it('writes every letter that Unicode builds of a letter and a mark as the letter, in every place of the words of a secret', () => {
    const built = new Map<string, string[]>();
    for (let codePoint = 0x80; codePoint <= 0x10ffff; codePoint += 1) {
      if (codePoint >= 0xd800 && codePoint <= 0xdfff) continue;
      const letter = String.fromCodePoint(codePoint);
      const apart = /^([A-Za-z])\p{M}*$/u.exec(letter.normalize('NFKD'));
      if (apart === null || letter.normalize('NFKD') === letter) continue;
      const base = (apart[1] ?? '').toLowerCase();
      built.set(base, [...(built.get(base) ?? []), letter]);
    }
    // Hundreds of them: every Latin letter that has an accent has at least a few.
    expect([...built.keys()].sort().join('')).toBe('abcdefghijklmnopqrstuvwxyz');
    const missed: string[] = [];
    for (const word of ['my pin', 'cvv', 'password', 'secret', 'api key', 'token', 'private key']) {
      for (let at = 0; at < word.length; at += 1) {
        for (const letter of built.get(word[at] ?? '') ?? []) {
          const name = `${word.slice(0, at)}${letter}${word.slice(at + 1)}`;
          if (!namesSecret(name)) missed.push(`${name} (U+${letter.codePointAt(0)?.toString(16)})`);
        }
      }
    }
    expect(missed.slice(0, 10)).toEqual([]);
  }, 60_000);

  it('writes the letters with a stroke, a bar or a hook, the small capitals and the ligatures as the letters that they are forms of', () => {
    expect(namesSecret('t\u00f8ken')).toBe(true);
    expect(namesSecret('pa\u00dfword')).toBe(true);
    expect(namesSecret('\ua731ecret')).toBe(true);
    const missed: string[] = [];
    for (const pair of LETTER_FORMS.split(' ')) {
      const [code = '', letters = ''] = pair.split('=');
      const form = String.fromCharCode(Number.parseInt(code, 16));
      // Each form is a letter that no normal form takes apart, and it reads as the letters that it is a form of.
      if (form.normalize('NFKD') !== form || asMatched(form) !== letters) missed.push(pair);
      // In the words of a secret: a form of a letter that is in one is that letter there, in the place where it stands.
      const word = ['password', 'secret', 'token', 'api key', 'credential', 'security code'].find(
        (one) => one.includes(letters.toLowerCase()),
      );
      if (word !== undefined && letters.length === 1) {
        const at = word.indexOf(letters.toLowerCase());
        if (!namesSecret(`${word.slice(0, at)}${form}${word.slice(at + 1)}`)) missed.push(pair);
      }
    }
    expect(missed).toEqual([]);
  });

  it('is not a name that has accents, and no word of a secret in it', () => {
    for (const name of [
      'R\u00e9sum\u00e9',
      'P\u00e1ssport',
      'Na\u00efve',
      'Zo\u00eb',
      'Caf\u00e9 menu',
      '\u00c5ngstr\u00f6m',
      'S\u00f8ren',
      '\u0141\u00f3d\u017a',
      'M\u00fcller',
      '\u0110or\u0111e',
      'Sm\u00f6rg\u00e5sbord',
      'Escrito en espa\u00f1ol',
    ]) {
      expect(namesSecret(name), name).toBe(false);
    }
  });

  it('is not a name that only has the letters of such a word inside a longer word', () => {
    for (const name of [
      'Spinning',
      'Pinned items',
      'Mapping',
      'Ping',
      'Shopping list',
      'Notes',
      'txtSpinningWheel',
      'PinterestSearch',
      'TOPINFO',
    ]) {
      expect(namesSecret(name), name).toBe(false);
    }
  });
});
