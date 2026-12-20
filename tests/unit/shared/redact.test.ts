import { describe, expect, it } from 'vitest';
import { stripHidden } from '@shared/guardian/text';
import { maskSecret, redactString, redactValue } from '@shared/redact';
import { property } from '../support/property';

describe('redactString', () => {
  it.each([
    ['key sk-abcdefghijklmnopqrstuvwxyz123456 end', 'key [redacted] end'],
    ['Authorization: Bearer abcdefghijklmnop.qrstuvwx.yz', 'Authorization: Bearer [redacted]'],
    ['api-key=supersecretvalue123', 'api-key=[redacted]'],
    ['apikey: "abc123def456"', 'apikey=[redacted]'],
    [
      'Ocp-Apim-Subscription-Key: 0123456789abcdef0123456789abcdef',
      'Ocp-Apim-Subscription-Key=[redacted]',
    ],
    ['hex 0123456789abcdef0123456789abcdef here', 'hex [redacted] here'],
    [
      'DefaultEndpointsProtocol=https;AccountKey=abcdefghijklmnopqrstuvwxyz0123==;',
      'DefaultEndpointsProtocol=https;AccountKey=[redacted];',
    ],
  ])('redacts secrets in %j', (input, expected) => {
    expect(redactString(input)).toBe(expected);
  });

  it('leaves ordinary text alone', () => {
    expect(redactString('Opening Notepad for the user at 3:30 PM')).toBe(
      'Opening Notepad for the user at 3:30 PM',
    );
  });
});

describe('redactString, against a secret that is written to look like something else', () => {
  it.each([
    ['api_\u200bkey=NotARealCredential123456', 'api_key=[redacted]'],
    ['pass\u202eword=NotARealCredential123456', 'password=[redacted]'],
    ['Bearer AbCdEfGh\u200bIjKlMnOpQr', 'Bearer [redacted]'],
    ['key sk-abcdefghij\u00adklmnopqrstuvwxyz1234 end', 'key [redacted] end'],
    ['api_key=NotARealCred\ufeffential123456', 'api_key=[redacted]'],
    ['\uff41\uff50\uff49_key=NotARealCredential123456', 'api_key=[redacted]'],
    [
      'Authorization: Bearer abcdefghijklmnop\u0000.qrstuvwx.yz',
      'Authorization: Bearer [redacted]',
    ],
  ])('redacts it: %j', (input, expected) => {
    expect(redactString(input)).toBe(expected);
  });

  it('leaves text that has such characters and no secret exactly as it was', () => {
    const text = 'family \u{1f468}\u200d\u{1f469}\u200d\u{1f467}, soft\u00adhyphen and \u2460';
    expect(redactString(text)).toBe(text);
  });

  // The name of a credential written with the dotless i or the dotted capital I of Turkish is the same name (c-cor 222328 F3).
  it.each([
    ['ap\u0131_key=NotARealCredential123456', 'api_key=[redacted]'],
    ['AP\u0130_KEY=NotARealCredential123456', 'API_KEY=[redacted]'],
    ['subscr\u0131pt\u0131on-key: NotARealCredential123456', 'subscription-key=[redacted]'],
    [
      'Ocp-Ap\u0131m-Subscr\u0131pt\u0131on-Key: 0123456789abcdef0123456789abcdef',
      'Ocp-Apim-Subscription-Key=[redacted]',
    ],
  ])('redacts a credential whose name has a letter of Turkish: %j', (input, expected) => {
    expect(redactString(input)).toBe(expected);
  });

  it('redacts under a sensitive key whose name is written with the dotless i of Turkish', () => {
    const result = redactValue({ 'subscr\u0131pt\u0131on': 'abc', 'credent\u0131al': 'abc' });
    expect(Object.values(result as Record<string, unknown>)).toEqual(['[redacted]', '[redacted]']);
  });

  it('leaves a text in Turkish that holds no secret exactly as it was written', () => {
    const text = 'kap\u0131 \u0130stanbul, \u015fifre de\u011fil: \u00e7ok iyi';
    expect(redactString(text)).toBe(text);
  });

  // The name of a credential written with an accent on a letter, or a stroke through it, is the same name.
  it.each([
    ['p\u00e1ssword=NotARealCredential123456', 'password=[redacted]'],
    ['api_k\u00e9y: NotARealCredential123456', 'api_key=[redacted]'],
    ['pa\u0301ssword=NotARealCredential123456', 'password=[redacted]'],
    ['s\u00e9cret=NotARealCredential123456', 'secret=[redacted]'],
    ['acc\u00e9ss-t\u00f8ken=NotARealCredential123456', 'access-token=[redacted]'],
  ])('redacts a credential whose name has an accent on a letter: %j', (input, expected) => {
    expect(redactString(input)).toBe(expected);
  });

  it('keeps the accents of a text in which it finds a secret as it is written, and changes none of a text that holds none', () => {
    expect(redactString('Gr\u00f6\u00dfe: password=NotARealCredential123456')).toBe(
      'Gr\u00f6\u00dfe: password=[redacted]',
    );
    const text = 'Caf\u00e9 \u00f8re, r\u00e9sum\u00e9, \u00c5ngstr\u00f6m: p\u00e1ssport';
    expect(redactString(text)).toBe(text);
  });

  // The two readings are not alternatives: a text can hold a secret that is told as it is written and one that is told only with
  // the accents off, and the first that is found must not hide the second (the audit log writes this text).
  const OPENAI_LIKE = ['sk', 'abcdefghijklmnopqrstuvwxyz1234'].join('-');
  it.each([
    'password=NotARealCredential123456 and p\u00e1ssword=AnotherFakeValue7890123',
    'p\u00e1ssword=AnotherFakeValue7890123 and password=NotARealCredential123456',
    'api_key=NotARealCredential123456; s\u00e9cret=AnotherFakeValue7890123',
    `${OPENAI_LIKE} then acc\u00e9ss-t\u00f8ken=AnotherFakeValue7890123`,
    'Bearer AbCdEfGhIjKlMnOpQrStUv, pa\u0301ssword=AnotherFakeValue7890123',
    'pass\u200bword=NotARealCredential123456 and p\u00e1ssword=AnotherFakeValue7890123',
  ])(
    'redacts every secret of a text that holds one with an accent and one without: %j',
    (input) => {
      const shown = redactString(input);
      expect(shown).not.toMatch(
        /NotARealCredential|AnotherFakeValue|AbCdEfGhIjKlMnOpQrStUv|abcdefghijklmnopqrstuvwxyz1234/,
      );
      expect(shown.match(/\[redacted\]/g)).toHaveLength(2);
    },
  );

  it('keeps the accents of a text whose secrets are all told as they are written, though it holds accents beside them', () => {
    expect(
      redactString(
        'Caf\u00e9: password=NotARealCredential123456, r\u00e9sum\u00e9 api_key=AnotherFakeValue7890123',
      ),
    ).toBe('Caf\u00e9: password=[redacted], r\u00e9sum\u00e9 api_key=[redacted]');
  });

  it('redacts under a sensitive key whose name has an accent on a letter', () => {
    const result = redactValue({
      'p\u00e1ssword': 'abc',
      'cr\u00e9dential': 'abc',
      'to\u0301ken': 'abc',
    });
    expect(Object.values(result as Record<string, unknown>)).toEqual([
      '[redacted]',
      '[redacted]',
      '[redacted]',
    ]);
  });

  // Built here, so that no key-shaped text is committed.
  const FILLER = 'abcdefghijklmnopqrstuvwxyz1234';
  const SECRETS = [
    { text: 'api_key=NotARealCredential123456', value: 'NotARealCredential123456' },
    { text: 'password: NotARealCredential123456', value: 'NotARealCredential123456' },
    { text: 'Bearer AbCdEfGhIjKlMnOpQrStUv', value: 'AbCdEfGhIjKlMnOpQrStUv' },
    { text: `sk-${FILLER}`, value: FILLER },
  ];
  const HIDDEN_ONES = [
    '\u200b',
    '\u200e',
    '\u202e',
    '\u00ad',
    '\ufeff',
    '\u2060',
    '\u0000',
    '\u007f',
    '\u180b',
    '\u180d',
    '\u115f',
    '\u1160',
    '\u17b4',
    '\u17b5',
    '\u3164',
    '\uffa0',
    String.fromCodePoint(0x1d173),
    String.fromCodePoint(0xe0001),
  ];

  // Not on the usual lists of tricks, yet drawn as nothing: Unicode says to ignore them (default ignorable) or they
  // are format characters.
  it.each([
    ['a Mongolian free variation selector', '\u180b'],
    ['another Mongolian free variation selector', '\u180c'],
    ['a Hangul choseong filler', '\u115f'],
    ['a Hangul jungseong filler', '\u1160'],
    ['a Khmer inherent vowel', '\u17b4'],
    ['the Hangul filler', '\u3164'],
    ['the half-width Hangul filler', '\uffa0'],
    ['an interlinear annotation anchor', '\ufff9'],
    ['a musical symbol format character', String.fromCodePoint(0x1d173)],
    ['a language tag', String.fromCodePoint(0xe0001)],
  ])('still finds a secret with %s inside it', (_name, hidden) => {
    for (const text of [
      `key sk-abcdefghij${hidden}klmnopqrstuvwxyz1234 end`,
      `Bearer AbCdEfGh${hidden}IjKlMnOpQrStUv`,
      `hex 0123456789abcdef${hidden}0123456789abcdef here`,
      `api_${hidden}key=NotARealCredential123456`,
    ]) {
      const shown = redactString(text);
      expect(shown, JSON.stringify(text)).toContain('[redacted]');
      expect(stripHidden(shown), JSON.stringify(text)).not.toMatch(
        /klmnopqrstuvwxyz1234|IjKlMnOpQrStUv|0123456789abcdef0123456789abcdef|NotARealCredential/,
      );
    }
  });

  property(
    'never leaves a secret readable, wherever invisible characters are put in it',
    (random) => {
      const secret = random.pick(SECRETS);
      const characters = Array.from(secret.text);
      for (let count = random.int(1, 4); count > 0; count -= 1) {
        characters.splice(random.int(0, characters.length), 0, random.pick(HIDDEN_ONES));
      }
      const written = characters.join('');
      const shown = redactString(written);
      expect(stripHidden(shown), JSON.stringify(written)).not.toContain(secret.value);
      expect(shown, JSON.stringify(written)).toContain('[redacted]');
    },
  );
});

describe('redactValue', () => {
  it('redacts values under sensitive keys at any depth without mutating the input', () => {
    const input = {
      ok: 'fine',
      apiKey: 'abc',
      nested: { token: 'xyz', list: [{ password: 'p' }, 'sk-abcdefghijklmnopqrstuvwxyz1234'] },
      empty: { secret: '' },
    };
    const result = redactValue(input) as typeof input;
    expect(result.ok).toBe('fine');
    expect(result.apiKey).toBe('[redacted]');
    expect(result.nested.token).toBe('[redacted]');
    expect(result.nested.list[0]).toEqual({ password: '[redacted]' });
    expect(result.nested.list[1]).toBe('[redacted]');
    expect(result.empty.secret).toBe('');
    expect(input.apiKey).toBe('abc');
  });

  it('redacts a value under a sensitive key whose name has invisible characters in it', () => {
    const result = redactValue({ 'pass\u200bword': 'hunter2', 'api\u202e_key': 'abc' }) as Record<
      string,
      unknown
    >;
    expect(Object.values(result)).toEqual(['[redacted]', '[redacted]']);
  });

  it('keeps error identity but scrubs message and stack', () => {
    const error = new TypeError('bad key sk-abcdefghijklmnopqrstuvwxyz1234');
    const result = redactValue(error) as Error;
    expect(result).toBeInstanceOf(Error);
    expect(result.name).toBe('TypeError');
    expect(result.message).toBe('bad key [redacted]');
    expect(result.stack).not.toContain('sk-abcdefghijklmnopqrstuvwxyz1234');
  });

  it('passes primitives through and bounds recursion', () => {
    expect(redactValue(42)).toBe(42);
    expect(redactValue(null)).toBeNull();
    const circularish: Record<string, unknown> = {};
    let cursor = circularish;
    for (let i = 0; i < 10; i += 1) {
      const next: Record<string, unknown> = {};
      cursor['child'] = next;
      cursor = next;
    }
    expect(JSON.stringify(redactValue(circularish))).toContain('[truncated]');
  });
});

describe('maskSecret', () => {
  it('shows only the last four characters', () => {
    expect(maskSecret('abcdefgh1234')).toBe('••••••••1234');
    expect(maskSecret('abc')).toBe('••••');
  });
});
