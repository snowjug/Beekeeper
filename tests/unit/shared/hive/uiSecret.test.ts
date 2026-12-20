/**
 * The names that say that an edit box or a document holds a secret, told in TypeScript by the very cases that
 * `tests/unit/main/system/uiTreeLogic.test.ts` runs through the PowerShell of the helper: the list of words is one for both and
 * so are the cases, so that neither can lag behind. What is about the shell alone (the flag of a password box, half of a pair of
 * UTF-16 units) is left to it.
 */
import { describe, expect, it } from 'vitest';
import { asRead } from '@shared/guardian/text';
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
