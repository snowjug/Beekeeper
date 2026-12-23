import { describe, expect, it } from 'vitest';
import {
  describeHidden,
  hideJoined,
  hidePicture,
  hideSensitive,
  linesOfWrappedValues,
} from '@main/guardian/mask';
import { looksSecret } from '@shared/looksSecret';

// The lines of a key are made here and not written out, so that no secret-like literal is committed.
const DASHES = '-'.repeat(5);
const begin = (kind: string): string => `${DASHES}BEGIN ${kind}${DASHES}`;
const end = (kind: string): string => `${DASHES}END ${kind}${DASHES}`;
const KEY = [
  begin('RSA PRIVATE KEY'),
  'MIIEowIBAAKCAQEA7',
  'q1w2e3r4t5y6u7i8o9p0',
  end('RSA PRIVATE KEY'),
].join('\n');

describe('hideSensitive: card numbers', () => {
  it.each([
    ['a Visa card', 'Visa 4111 1111 1111 1111 expires 12/29'],
    ['a Visa card with dashes', 'Card: 4111-1111-1111-1111.'],
    ['an Amex card in groups of four, six and five', 'Amex 3782 822463 10005 on file'],
    ['a MasterCard', 'pay with 5555555555554444 today'],
    ['a Discover card', 'Discover 6011 1111 1111 1117'],
    ['a JCB card', 'JCB 3530 1113 3330 0000'],
  ])('hides %s', (_what, text) => {
    const hidden = hideSensitive(text);
    expect(hidden.text).toContain('[card number hidden]');
    expect(hidden.text).not.toMatch(/\d{4}[ -]?\d{4}[ -]?\d{4}/);
    expect(hidden.hidden).toEqual({ card: 1 });
    expect(hidden.count).toBe(1);
  });

  it('keeps the words around the number', () => {
    expect(hideSensitive('Visa 4111 1111 1111 1111 expires 12/29').text).toBe(
      'Visa [card number hidden] expires 12/29',
    );
  });

  it('does not take a digit that goes on with a decimal number for a part of the number of the card', () => {
    expect(hideSensitive('Visa 4111 1111 1111 1111 3.5 stars').text).toBe(
      'Visa [card number hidden] 3.5 stars',
    );
    expect(hideSensitive('numbers 123-45-6789 12 123-45-6789').count).toBe(2);
  });

  it.each([
    ['a number that fails the checksum', 'order 4111 1111 1111 1112'],
    ['a number that no card starts with', 'ref 1234 5678 9012 3452'],
    ['a long number of a timestamp', 'at 1700000000000 ms'],
    ['a phone number', 'call +1 415 555 2671 or 415-555-2671'],
    ['a date and a version', 'on 2024-12-21, version 3.11.2'],
    ['a number that is too short', 'ref 4111 1111 11'],
  ])('leaves %s alone', (_what, text) => {
    expect(hideSensitive(text)).toEqual({ text, hidden: {}, count: 0 });
  });
});

describe('hideSensitive: keys, tokens and passwords', () => {
  it('finds a token whose header holds the start of another one, which base64url may spell', () => {
    // {"alg":"HS256","x":"xxϞȐ"} is "…4eM-eyJAifQ" in base64url.
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', x: 'xx\u03de\u0210' })).toString(
      'base64url',
    );
    expect(header).toContain('-eyJ');
    const payload = Buffer.from(JSON.stringify({ sub: 'someone' })).toString('base64url');
    const token = `${header}.${payload}.not_a_real_signature`;
    expect(hideSensitive(`Authorization ${token}`).text).not.toContain(header.slice(0, 20));
    expect(looksSecret(token)).toBe(true);
  });

  it('reads a long run of the starts of tokens once, and still finds a token that stands in one', () => {
    expect(hideSensitive('-eyJ'.repeat(30_000)).count).toBe(0);
    const jwt = ['eyJ', 'abcdefghij', '.eyJ', 'klmnopqrst', '.signature1'].join('');
    expect(hideSensitive(`id-${jwt}`).text).toBe('id-[key hidden]');
  }, 10_000);

  it.each([
    ['a private key', `before\n${KEY}\nafter`, 'before\n[key hidden]\nafter'],
    [
      'a private key that was cut off',
      [begin('PRIVATE KEY'), 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASC'].join('\n'),
      '[key hidden]',
    ],
    ['an AWS key', 'id AKIAIOSFODNN7EXAMPLE here', 'id [key hidden] here'],
    ['a GitHub token', `token ghp_${'a1B2c3D4e5'.repeat(4)} ok`, 'token [key hidden] ok'],
    ['a Slack token', 'xoxb-123456789012-abcdefghijkl', '[key hidden]'],
    ['a Stripe key', `sk_live_${'Ab3dEf6hIj'.repeat(3)}`, '[key hidden]'],
    ['an OpenAI key', `sk-${'Zy9xWv8uTs'.repeat(5)}`, '[key hidden]'],
    ['a Google key', `AIza${'SyA-9_abcdEFGH1234'.repeat(2).slice(0, 35)}`, '[key hidden]'],
    [
      'a JWT',
      'jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r',
      'jwt [key hidden]',
    ],
    [
      'a bearer token',
      'Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123456789',
      'Authorization: Bearer [key hidden]',
    ],
    [
      'a password in an address',
      'postgres://admin:s3cr3t-pw@db.example.com:5432/app',
      'postgres://admin:[password hidden]@db.example.com:5432/app',
    ],
    ['a password after its name', 'password: hunter2', 'password: [password hidden]'],
    ['a password in JSON', '{"password": "abc123xyz"}', '{"password": "[password hidden]"}'],
    ['a PIN after a sign', 'PIN = 4821', 'PIN = [password hidden]'],
    ['a security code', 'CVV: 123', 'CVV: [password hidden]'],
    ['an API key after its name', 'api_key=abcd1234efgh5678', 'api_key=[key hidden]'],
    ['a secret after its name', 'client secret: Xy12ab34', 'client secret: [key hidden]'],
    ['a password that is said', 'the password is hunter2.', 'the password is [password hidden].'],
  ])('hides %s', (_what, text, expected) => {
    expect(hideSensitive(text).text).toBe(expected);
  });

  // c-sec 223730 F1: the body of a long key went on past what was looked at for its last line, and was told.
  const body = `${'MIIEvQIBADANBgkqhkiG9w0BAQEFAASC'.repeat(2)}\n`.repeat(510);
  const tail = body.slice(-200);
  it.each([
    [
      'is longer than what is looked at for its end',
      `${begin('PRIVATE KEY')}\n${body}${end('PRIVATE KEY')}\nafter`,
    ],
    ['is that long and was cut off', `${begin('PRIVATE KEY')}\n${body}`],
    ['lost its first line', `${body.slice(1_000)}${end('PRIVATE KEY')}\nafter`],
    [
      'is encrypted and long',
      `${begin('RSA PRIVATE KEY')}\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-256-CBC,0123\n\n${body}${end('RSA PRIVATE KEY')}\nafter`,
    ],
  ])('hides the whole of a key that %s', (_what, text) => {
    const hidden = hideSensitive(text, { keepLines: true });
    expect(hidden.text).not.toContain(tail.slice(0, 40));
    expect(hidden.text).not.toContain('MIIE');
    expect(hidden.text).toContain('[key hidden]');
    expect(hidden.text.split('\n')).toHaveLength(text.split('\n').length);
  });

  it('hides each of two keys, and a first line that stands inside a key is a part of it', () => {
    expect(hideSensitive(`${KEY}\n${KEY}`).text).toBe('[key hidden]\n[key hidden]');
    const nested = hideSensitive(
      [begin('PRIVATE KEY'), begin('PRIVATE KEY'), 'AAA', end('PRIVATE KEY'), 'after'].join('\n'),
    );
    expect(nested).toEqual({ text: '[key hidden]\nafter', hidden: { key: 1 }, count: 1 });
  });

  it.each([
    'Your password is incorrect',
    'Password: Required',
    'password is too weak',
    'Forgot your password?',
    'Enter a password of at least 8 characters.',
    'The token expires in 5 minutes.',
    'api key: none',
    'pin: ----',
    'Secret agent Smith',
  ])('leaves %j alone', (text) => {
    expect(hideSensitive(text).text).toBe(text);
  });
});

describe('hideSensitive: numbers of accounts and of people', () => {
  it.each([
    ['a Social Security number', 'SSN 123-45-6789 on file', 'SSN [ID number hidden] on file'],
    ['an Aadhaar number', 'Aadhaar 2345 6789 0123', 'Aadhaar [ID number hidden]'],
    [
      'an IBAN with spaces',
      'pay GB82 WEST 1234 5698 7654 32 today',
      'pay [account number hidden] today',
    ],
    ['an IBAN without spaces', 'DE89370400440532013000', '[account number hidden]'],
  ])('hides %s', (_what, text, expected) => {
    expect(hideSensitive(text).text).toBe(expected);
  });

  it.each([
    ['an IBAN that fails its check', 'GB82 WEST 1234 5698 7654 33'],
    ['a number of the wrong shape', '000-12-3456 and 666-12-3456 and 900-12-3456'],
    ['a reference', 'ref AB12 CD34 EF56'],
    ['a phone number of India', '+91 98765 43210'],
  ])('leaves %s alone', (_what, text) => {
    expect(hideSensitive(text).text).toBe(text);
  });
});

describe('hideSensitive: names, quotes and markup around a value', () => {
  it.each([
    ['a name that has a prefix', 'DB_PASSWORD=demo-only', 'DB_PASSWORD=[password hidden]'],
    ['a name in camel case', 'dbPassword: x123yz', 'dbPassword: [password hidden]'],
    ['a name of a header', 'X-API-Key: abcdef123456', 'X-API-Key: [key hidden]'],
    [
      'a name in a list of settings',
      'user=bee\nMY_SECRET_TOKEN=abc123xyz\nport=1',
      'user=bee\nMY_SECRET_TOKEN=[key hidden]\nport=1',
    ],
    [
      'a value that is quoted and has spaces',
      '{"password": "blue bicycle 7"}',
      '{"password": "[password hidden]"}',
    ],
    [
      'a value in single quotes with spaces',
      "password = 'two words 12'",
      "password = '[password hidden]'",
    ],
    [
      'a value that is said in quotes',
      'The password is "coffee7".',
      'The password is "[password hidden]".',
    ],
    [
      'a value that is said in curly quotes',
      'the pin is \u201c4821\u201d',
      'the pin is \u201c[password hidden]\u201d',
    ],
    [
      'a value that stands in a paragraph',
      '<p>Password: demo-only</p><p>Ready</p>',
      '<p>Password: [password hidden]</p><p>Ready</p>',
    ],
    [
      'a value in a cell of a table',
      '<td>PIN: 4821</td><td>ok</td>',
      '<td>PIN: [password hidden]</td><td>ok</td>',
    ],
  ])('hides %s', (_what, text, expected) => {
    expect(hideSensitive(text).text).toBe(expected);
  });

  it.each([
    'spin: 3 turns',
    'ping: 12ms',
    'shipping: tracking123',
    'secretary: Jane Smith',
    'The tokenizer: fast',
    'mypassword is mine',
    'Password: ****',
    'password: "required"',
  ])('leaves %j alone', (text) => {
    expect(hideSensitive(text).text).toBe(text);
  });

  it.each([
    [
      'a header with a short credential',
      'Authorization: Bearer mF_9.B5f-4.1JqM',
      'Authorization: Bearer [key hidden]',
    ],
    [
      'a header with a short credential of the basic kind',
      'Authorization: Basic dGVzdDp0ZXN0',
      'Authorization: Basic [key hidden]',
    ],
    ['a header with no kind', 'authorization=abcdef', 'authorization=[key hidden]'],
    [
      'a header that stands in a line of headers',
      'Host: a.org\nAuthorization: Bearer abc\nAccept: */*',
      'Host: a.org\nAuthorization: Bearer [key hidden]\nAccept: */*',
    ],
    [
      'a header for a proxy',
      'Proxy-Authorization: Basic Zm9vOmJhcg==',
      'Proxy-Authorization: Basic [key hidden]',
    ],
  ])('hides %s', (_what, text, expected) => {
    expect(hideSensitive(text).text).toBe(expected);
    expect(hideSensitive(expected).text).toBe(expected);
  });
});

describe('hideSensitive: numbers in the middle of other numbers and of words', () => {
  it.each([
    [
      'a number of a year before it',
      'YEAR CARD\n2026 4111 1111 1111 1111',
      'YEAR CARD\n2026 [card number hidden]',
    ],
    ['two numbers before it', '12 2026 4111-1111-1111-1111', '12 2026 [card number hidden]'],
    [
      'spaces that do not break',
      'Card 4111\u00a01111\u00a01111\u00a01111',
      'Card [card number hidden]',
    ],
    [
      'narrow spaces that do not break',
      'Card 4111\u202f1111\u202f1111\u202f1111.',
      'Card [card number hidden].',
    ],
    [
      'an Amex with spaces that do not break',
      'Amex 3782\u00a0822463\u00a010005',
      'Amex [card number hidden]',
    ],
    [
      'an IBAN and a code of a currency',
      'Pay ES91 2100 0418 4502 0005 1332 EUR',
      'Pay [account number hidden] EUR',
    ],
    [
      'an IBAN and a word',
      'ES91 2100 0418 4502 0005 1332 EURO today',
      '[account number hidden] EURO today',
    ],
    [
      'an IBAN of France',
      'FR76 3000 6000 0112 3456 7890 189 is mine',
      '[account number hidden] is mine',
    ],
    ['an IBAN of the Netherlands', 'NL91 ABNA 0417 1643 00.', '[account number hidden].'],
    [
      'an IBAN with spaces that do not break',
      'DE89\u00a03704\u00a00044\u00a00532\u00a00130\u00a000',
      '[account number hidden]',
    ],
  ])('hides %s', (_what, text, expected) => {
    expect(hideSensitive(text).text).toBe(expected);
  });

  it('leaves a code that is no IBAN, and the digits of a year and of a price, alone', () => {
    for (const text of [
      'ref AB12 CD34 EF56 GH78',
      'In 2026 4111 pages at 1111 each',
      'ES91 2100 0418 4502 0005 1333 EUR',
    ]) {
      expect(hideSensitive(text).text, text).toBe(text);
    }
  });

  it('hides a key that is cut off, and not what comes after it that is not a part of it', () => {
    const clipped = [
      begin('PRIVATE KEY'),
      'YWJj',
      '',
      '### Server certificate',
      begin('CERTIFICATE'),
      'ZGVm',
      end('CERTIFICATE'),
      'Status: ready',
    ].join('\n');
    expect(hideSensitive(clipped).text).toBe(
      [
        '[key hidden]',
        '',
        '### Server certificate',
        begin('CERTIFICATE'),
        'ZGVm',
        end('CERTIFICATE'),
        'Status: ready',
      ].join('\n'),
    );
  });

  it('ends a key at its own last line, and not at the last line of another kind', () => {
    const text = [
      begin('RSA PRIVATE KEY'),
      'AAAA',
      end('CERTIFICATE'),
      'after',
      end('RSA PRIVATE KEY'),
      'tail',
    ].join('\n');
    expect(hideSensitive(text).text).toBe('[key hidden]\ntail');
  });
});

describe('hideSensitive: a value is hidden to its end', () => {
  it.each([
    ['a quoted password with spaces', 'password: "FirstWord7 SecretRemainder8"'],
    ['a quoted value with a sign in it', 'password: "FirstWord7,SecretRemainder8"'],
    ['a quoted value with an apostrophe in it', 'password: "FirstWord7\'SecretRemainder8"'],
    [
      'a quoted value with a quote of the other kind in it',
      "password: 'FirstWord7\"SecretRemainder8'",
    ],
    ['a quoted value that is not closed', 'password: "FirstWord7 SecretRemainder8'],
    [
      'a quoted value of a few hundred characters',
      `password: "${'A'.repeat(300)} SecretRemainder8"`,
    ],
    ['a recovery phrase', 'seed phrase: FirstWord7 SecretRemainder8'],
    [
      'a recovery phrase with an equals sign',
      'Recovery phrase = FirstWord7 second SecretRemainder8',
    ],
    ['a mnemonic', 'mnemonic: FirstWord7 SecretRemainder8'],
    ['a recovery phrase in quotes', 'seed phrase: "FirstWord7 SecretRemainder8"'],
    ['a token of a hundred characters and more', `api_key: ${'A'.repeat(100)}SecretRemainder8`],
    ['a token of thousands of characters', `api_key=${'A'.repeat(5_000)}SecretRemainder8`],
    [
      'a password that is said, of a hundred characters and more',
      `the password is ${'a1'.repeat(60)}SecretRemainder8`,
    ],
    ['a header with a long credential', `Authorization: Bearer ${'A'.repeat(700)}SecretRemainder8`],
    [
      'a quoted value with an escaped quote in it (JSON)',
      '{"password":"FirstWord7\\"SecretRemainder8"}',
    ],
    [
      'a quoted value with an escaped backslash and then an escaped quote',
      'password: "FirstWord7\\\\\\"SecretRemainder8"',
    ],
    [
      'a quoted value with an escaped quote of the other kind',
      "password: 'FirstWord7\\'SecretRemainder8'",
    ],
    [
      'a recovery phrase in quotes with an escaped quote in it',
      '{"seed phrase": "FirstWord7 \\" SecretRemainder8"}',
    ],
    [
      'a password that is said, in quotes, with an escaped quote in it',
      'the password is "FirstWord7\\"SecretRemainder8"',
    ],
    ['a name and a space that does not break a line', 'password:\u00a0FirstWord7SecretRemainder8'],
    [
      'a name, an equals sign and spaces of other widths',
      'api_key\u00a0=\u202fFirstWord7SecretRemainder8',
    ],
    ['a name in quotes and a wide space', '"password"\u3000:\u2009"FirstWord7 SecretRemainder8"'],
    [
      'a header with spaces that do not break a line',
      'Authorization:\u00a0Bearer\u00a0FirstWord7SecretRemainder8',
    ],
    [
      'a password that is said with spaces that do not break a line',
      'the password\u00a0is\u00a0FirstWord7SecretRemainder8',
    ],
    [
      'a recovery phrase after a space that does not break a line',
      'seed phrase:\u00a0FirstWord7 SecretRemainder8',
    ],
  ])('leaves nothing of %s', (_what, text) => {
    const hidden = hideSensitive(text);
    expect(hidden.count).toBe(1);
    expect(hidden.text).not.toContain('SecretRemainder8');
    expect(hidden.text).not.toContain('FirstWord7');
  });

  it.each([
    [
      'at the end of its line',
      'seed phrase: abandon ability able\nNext line stays',
      'seed phrase: [key hidden]\nNext line stays',
    ],
    [
      'at the end of its tag',
      '<p>Seed phrase: abandon ability able</p><p>ok</p>',
      '<p>Seed phrase: [key hidden]</p><p>ok</p>',
    ],
  ])('hides a phrase to where it ends, %s, and no further', (_where, text, expected) => {
    expect(hideSensitive(text).text).toBe(expected);
  });

  it.each([
    'Write down your seed phrase.',
    'seed phrase: none',
    'Recovery phrase: Required',
    'A mnemonic device helps you remember.',
  ])('leaves %j alone', (text) => {
    expect(hideSensitive(text).text).toBe(text);
  });

  it.each([
    ['an IBAN on its own', 'ES9121000418450200051332', '[account number hidden]'],
    [
      'an IBAN and a word in capitals',
      'ES9121000418450200051332 PAID',
      '[account number hidden] PAID',
    ],
    [
      'an IBAN in groups and a word in capitals',
      'ES91 2100 0418 4502 0005 1332 PAID',
      '[account number hidden] PAID',
    ],
    [
      'an IBAN in groups and a code of a currency',
      'ES91 2100 0418 4502 0005 1332 EUR 120.00',
      '[account number hidden] EUR 120.00',
    ],
  ])('hides %s', (_what, text, expected) => {
    expect(hideSensitive(text).text).toBe(expected);
  });
});

describe('hideSensitive: spaces that do not break a line', () => {
  it.each([
    [
      'a short credential after a header, with spaces that do not break a line',
      'Authorization:\u00a0Bearer\u00a0Short7Key',
      'Authorization:\u00a0Bearer [key hidden]',
    ],
    [
      'a short credential after a header and a space of another width',
      'Authorization\u2009=\u3000Basic\u00a0Short7Key',
      'Authorization\u2009=\u3000Basic [key hidden]',
    ],
    [
      'the words of a recovery phrase after a space that does not break a line',
      'seed phrase:\u00a0abandon ability able',
      'seed phrase:\u00a0[key hidden]',
    ],
    [
      'a password after a name and wide spaces',
      'password\u2003:\u202fHunter2x',
      'password\u2003:\u202f[password hidden]',
    ],
  ])('hides %s, and keeps the spaces as they were', (_what, text, expected) => {
    expect(hideSensitive(text).text).toBe(expected);
  });

  it('does not take a line break for a space between a name and its value', () => {
    expect(hideSensitive('password:\nHunter2x').text).toBe('password:\nHunter2x');
  });
});

describe('hideSensitive: a value that an earlier pass hid in part, and a value that only looks hidden', () => {
  // The key is made here and not written out, so that no secret-like literal is committed.
  const key = `ghp_${'a1B2'.repeat(10)}`;

  it('hides the whole password when a key inside it was hidden before: what is left of the value is not a label', () => {
    expect(hideSensitive(`password: "${key} PrivatePasswordSuffix987"`).text).toBe(
      'password: "[password hidden]"',
    );
    expect(hideSensitive(`password: ${key}.PrivatePasswordSuffix987`).text).toBe(
      'password: [password hidden]',
    );
    expect(hideSensitive(`the password is ${key}.PrivatePasswordSuffix987`).text).toBe(
      'the password is [password hidden]',
    );
  });

  it('does not take a leading bracket for a value that was hidden', () => {
    expect(hideSensitive('password: "[demo]PrivatePassword987"').text).toBe(
      'password: "[password hidden]"',
    );
    expect(hideSensitive('password: [demo]PrivatePassword987').text).toBe(
      'password: [password hidden]',
    );
    expect(hideSensitive('api_key = [x]PrivateSuffix9876').text).toBe('api_key = [key hidden]');
    expect(hideSensitive('the password is [demo]PrivatePassword987').text).toBe(
      'the password is [password hidden]',
    );
  });

  it('leaves a number of one or two signs after "the password is" alone: it is a number in a sentence, not a password', () => {
    for (const text of ['the password is 5 characters long', 'the PIN is 42 here']) {
      expect(hideSensitive(text), text).toEqual({ text, hidden: {}, count: 0 });
    }
  });

  it.each(['redacted', 'removed', 'filtered', '[REDACTED]', '[removed]', '[Required]'])(
    'leaves the word that says that a value is not there as it is, bare or in brackets: %s',
    (word) => {
      for (const text of [`password: ${word}`, `api_key = ${word}`]) {
        expect(hideSensitive(text), text).toEqual({ text, hidden: {}, count: 0 });
      }
    },
  );

  it.each([
    'password: "[password hidden]"',
    'password: [password hidden]',
    "password = '[password hidden]'",
    'api_key = [key hidden]',
    'seed phrase: [key hidden]',
    'the password is [password hidden]',
    'pin: [card number hidden]',
  ])('leaves a value that is a label as it is, and says nothing was hidden: %s', (text) => {
    expect(hideSensitive(text)).toEqual({ text, hidden: {}, count: 0 });
  });
});

describe('hideSensitive: the credential of a header of authorization in JSON', () => {
  it.each(['Bearer demo123', 'Basic Zm9vOmJhcg==', 'Short7Key', 'token abc'])(
    'hides the value of a JSON member that is quoted: %s',
    (credential) => {
      const text = JSON.stringify({ Authorization: credential });
      const hidden = hideSensitive(text);
      expect(hidden.text).not.toContain(credential.split(' ').pop() ?? credential);
      expect(hidden.text).toMatch(/^\{"Authorization":"(?:\w+ )?\[key hidden\]"\}$/);
      expect(hidden.hidden).toEqual({ key: 1 });
    },
  );

  it('hides it in a header that is written as a line, with the value in quotes', () => {
    expect(hideSensitive("Proxy-Authorization: 'Basic Zm9vOmJhcg=='").text).toBe(
      "Proxy-Authorization: 'Basic [key hidden]'",
    );
    expect(hideSensitive('authorization="Bearer demo123"').text).toBe(
      'authorization="Bearer [key hidden]"',
    );
  });

  it('leaves a header that is already hidden as it is, quoted or not', () => {
    for (const text of [
      '{"Authorization":"Bearer [key hidden]"}',
      '{"Authorization":"[key hidden]"}',
      'Authorization: Bearer [key hidden]',
    ]) {
      expect(hideSensitive(text), text).toEqual({ text, hidden: {}, count: 0 });
    }
  });
});

describe('hideSensitive: what it counts and says', () => {
  it('keeps the lines of a private key when it is asked to, so that what follows stays on its own line, and hides as much', () => {
    const key = [
      begin('RSA PRIVATE KEY'),
      'QUJD'.repeat(16),
      'QUJD'.repeat(16),
      end('RSA PRIVATE KEY'),
    ];
    for (const ending of ['\n', '\r\n']) {
      const text = ['before', ...key, 'after'].join(ending);
      const kept = hideSensitive(text, { keepLines: true });
      expect(kept.text.split('\n').length, ending).toBe(text.split('\n').length);
      expect(kept.text.split(/\r?\n/)).toEqual(['before', '[key hidden]', '', '', '', 'after']);
      expect(kept.hidden).toEqual({ key: 1 });
      // Without the option the key is one label, as it has been.
      expect(hideSensitive(text).text).toBe(`before${ending}[key hidden]${ending}after`);
    }
  });
  it('counts each kind, and says what was hidden without saying what it was', () => {
    const hidden = hideSensitive(
      'card 4111 1111 1111 1111, other 5555 5555 5555 4444, password: hunter2, ssn 123-45-6789',
    );
    expect(hidden.hidden).toEqual({ card: 2, password: 1, id: 1 });
    expect(hidden.count).toBe(4);
    expect(describeHidden(hidden.hidden)).toBe(
      '4 values hidden (2 card numbers, 1 password, 1 ID number)',
    );
    expect(describeHidden({ key: 1 })).toBe('1 value hidden (1 key)');
    expect(describeHidden({})).toBe('nothing hidden');
  });

  it('is the same when it is done twice, and does not touch text with nothing in it', () => {
    const once = hideSensitive(`${KEY} and password: hunter2 and 4111 1111 1111 1111`).text;
    expect(hideSensitive(once)).toEqual({ text: once, hidden: {}, count: 0 });
    expect(hideSensitive('')).toEqual({ text: '', hidden: {}, count: 0 });
  });
});

/** A seeded generator, so that a failure can be run again: the seed is in the message. */
function generator(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('hideSensitive: text of every kind', () => {
  const SECRETS: ReadonlyArray<[string, RegExp]> = [
    ['4111 1111 1111 1111', /4111/],
    ['AKIAIOSFODNN7EXAMPLE', /AKIAIOSFODNN7/],
    ['password: hunter2', /hunter2/],
    ['123-45-6789', /123-45-6789/],
    ['DE89370400440532013000', /DE8937/],
  ];
  const WORDS = [
    'the',
    'report',
    'was',
    'sent',
    'on',
    'Monday',
    '12',
    '3.5',
    'to',
    'Priya',
    '-',
    ':',
  ];

  it.each([1, 2, 3, 4, 5, 6, 7, 8])(
    'hides every secret that is put in words and changes nothing else (seed %i)',
    (seed) => {
      const random = generator(seed);
      for (let round = 0; round < 60; round += 1) {
        const parts: string[] = [];
        const planted: Array<[string, RegExp]> = [];
        for (let at = 0; at < 6; at += 1) {
          const word = WORDS[Math.floor(random() * WORDS.length)] ?? '';
          parts.push(word);
          if (random() < 0.4) {
            const secret = SECRETS[Math.floor(random() * SECRETS.length)];
            if (secret !== undefined) {
              parts.push(secret[0]);
              planted.push(secret);
            }
          }
        }
        const text = parts.join(' ');
        const hidden = hideSensitive(text);
        for (const [, shape] of planted) {
          expect(hidden.text, `seed ${seed}, round ${round}: ${text}`).not.toMatch(shape);
        }
        if (planted.length === 0) {
          expect(hidden.text, `seed ${seed}, round ${round}`).toBe(text);
        }
        expect(
          hidden.count,
          `seed ${seed}, round ${round}: ${text} => ${hidden.text}`,
        ).toBeGreaterThanOrEqual(planted.length);
      }
    },
  );

  it.each([
    ['digits and spaces', '1 '.repeat(100_000)],
    ['dashes between digits', '1-'.repeat(100_000)],
    ['the name of a password again and again', 'password: '.repeat(20_000)],
    ['the start of a key again and again', begin('PRIVATE KEY').repeat(5_000)],
    ['one long word', 'A'.repeat(200_000)],
    ['a long value after a name', `password: ${'a'.repeat(190_000)}`],
    ['a long quoted value that does not end', `password: "${'a'.repeat(190_000)}`],
    ['a recovery phrase of very many words', `seed phrase: ${'word '.repeat(38_000)}`],
    ['the name of a phrase again and again', 'seed phrase: '.repeat(14_000)],
    ['an opening quote after a name again and again', 'password:"'.repeat(19_000)],
    ['a header with a long credential', `Authorization: Bearer ${'A'.repeat(190_000)}`],
    ['a long run of open brackets after a name', `password: ${'['.repeat(190_000)}`],
    ['the end of a key again and again', `${end('PRIVATE KEY')}\n`.repeat(5_000)],
    [
      'a long body and ends after it',
      `${`${'A'.repeat(64)}\n`.repeat(3_000)}${`${end('PRIVATE KEY')}\n`.repeat(3_000)}`,
    ],
    ['a key and header-like lines', `${begin('PRIVATE KEY')}\n${'Abc-def\n'.repeat(20_000)}`],
    ['a long blank line before the end of a key', `${' '.repeat(150_000)}!\n${end('PRIVATE KEY')}`],
    ['an open bracket after a name again and again', 'password: ['.repeat(19_000)],
    [
      'a long bracketed value with a tail',
      `password: [${'a'.repeat(100_000)}]${'b'.repeat(90_000)}`,
    ],
    ['labels one after the other after a name', `password: ${'[key hidden]'.repeat(15_000)}`],
    ['the said password and a label again and again', 'the password is [key hidden]'.repeat(6_000)],
    ['a header and a label again and again', 'Authorization: "[key hidden]'.repeat(7_000)],
    ['a header with a long quoted credential', `{"Authorization":"${'A'.repeat(190_000)}`],
  ])('finishes on %s', (_name, text) => {
    const started = Date.now();
    hideSensitive(text);
    expect(Date.now() - started).toBeLessThan(3000);
  });
});

describe('hideSensitive: a name and its value on two lines, as JSON may be written', () => {
  it.each([
    ['{"password":\n"DemoPasswordOnly987"}', 'DemoPasswordOnly987'],
    ['{"apiKey" :\r\n   "abc123def456ghi"}', 'abc123def456ghi'],
    ['{\n  "db_password"\n  : "correct horse battery"\n}', 'horse'],
    ['{"recovery phrase":\n"apple banana cherry"}', 'banana'],
  ])('hides the value in %j', (text, value) => {
    expect(hideSensitive(text).text).not.toContain(value);
  });

  it.each([
    '{"password":\n"required"}',
    '{"password":\n{"minLength": 8}}',
    'Forgot your password:\nClick the link we send you.',
  ])('leaves %j as it is', (text) => {
    expect(hideSensitive(text).text).toBe(text);
  });
});

describe('hidePicture', () => {
  // c-adv 020100 F3: hiding the first lines of a key that the screen cut off took away what tells that the rest of it is one.
  it('keeps the body of a private key that the screen cut off hidden', () => {
    const body = 'AbCd1234'.repeat(8);
    const text = [begin('PRIVATE KEY'), ...Array<string>(12).fill(body)].join('\n');

    expect(hideJoined(text)).not.toContain(body);
    expect(hideSensitive(hidePicture(text)).text).not.toContain(body);
  });
});

describe('linesOfWrappedValues', () => {
  // Built here, so that no file holds what looks like a key.
  const key = `ghp_${'aB3'.repeat(12)}`;
  const line = `token: ${key}`;

  it('flags both lines of a key that is wrapped anywhere past a full line', () => {
    for (let at = 12; at < line.length; at += 1) {
      const lines = [line.slice(0, at), line.slice(at), 'then it was saved'];
      expect([...linesOfWrappedValues(lines)].sort(), `wrapped at ${at}`).toEqual([0, 1]);
    }
  });

  it('flags the three lines of a key that is wrapped twice', () => {
    const lines = [line.slice(0, 20), line.slice(20, 33), line.slice(33), 'then it was saved'];
    expect([...linesOfWrappedValues(lines)].sort()).toEqual([0, 1, 2]);
  });

  it('flags nothing of ordinary lines, or of a value with more than one word under it', () => {
    expect(
      linesOfWrappedValues([
        'The report of the month was sent on Monday',
        'and the numbers of the last quarter were fine',
        'password: hunter2swordfish',
        'press the button to go on',
      ]),
    ).toEqual(new Set());
  });
});
