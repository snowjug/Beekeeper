/**
 * The names that say that an edit box or a document holds a secret, told in TypeScript by the very cases that
 * `tests/unit/main/system/uiTreeLogic.test.ts` runs through the PowerShell of the helper: the list of words is one for both and
 * so are the cases, so that neither can lag behind. What is about the shell alone (the flag of a password box, half of a pair of
 * UTF-16 units) is left to it.
 */
import { describe, expect, it } from 'vitest';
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
    ]) {
      expect(namesSecret(name), name).toBe(true);
    }
  });

  it('is not a name that only has the letters of such a word inside a longer word', () => {
    for (const name of ['Spinning', 'Pinned items', 'Mapping', 'Ping', 'Shopping list', 'Notes']) {
      expect(namesSecret(name), name).toBe(false);
    }
  });
});
