import { describe, expect, it } from 'vitest';
import { stripHidden } from '@shared/guardian/text';
import { maskSecret, redactString, redactValue } from '@shared/redact';
import { property, type Random } from '../support/property';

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

describe('redactString, against a credential whose name is quoted or has more in it', () => {
  const VALUE = 'FakeCredential123456';
  const OTHER = 'AnotherFakeValue7890123';

  // c-cor 121346 F1 (P0): `"password":"..."`, the shape of any JSON that a task is asked to save or type, had a quote between the name and the
  // colon, and the pattern wanted the separator right after the name: the value went into the audit log with the instruction of the task.
  it('redacts the value of a credential in JSON, and says what is redacted by its name', () => {
    expect(redactString(`Save {"password":"${VALUE}"}`)).toBe('Save {"password=[redacted]}');
  });

  it.each([
    ['a quoted name with spaces about the colon', `{ "password" : "${VALUE}" }`],
    ['single quotes', `{'api_key': '${VALUE}'}`],
    ['a name with something before it', `{"client_secret":"${VALUE}","refresh_token":"${OTHER}"}`],
    ['a name in camel case', `{"clientSecret":"${VALUE}","accessToken":"${OTHER}"}`],
    ['JSON inside a string, with escaped quotes', `{\\"password\\":\\"${VALUE}\\"}`],
    [
      'JSON inside a string, with escaped quotes and a value that has spaces in it',
      `{\\"password\\":\\"my pass phrase ${VALUE}\\"}`,
    ],
    ['the name of an environment variable', `DB_PASSWORD=${VALUE} REFRESH_TOKEN=${OTHER}`],
    ['a name with a dot', `user.password=${VALUE} service.token: ${OTHER}`],
    ['a name that goes on after the word', `secret_key=${VALUE}; password_hash: ${OTHER}`],
    ['a name in an address', `https://example.test/cb?client_secret=${VALUE}&state=1`],
    [
      'the other words of a credential',
      `passwd=${VALUE} passphrase: ${OTHER} private_key=${VALUE} access-key=${OTHER} credential=${VALUE}`,
    ],
    ['a name quoted and a value that is not', `{"password": ${VALUE}}`],
    ['a quote that is not closed', `{"password":"${VALUE}`],
  ])('redacts every credential that is written with %s', (_what, text) => {
    const shown = redactString(text);
    expect(shown, JSON.stringify(text)).not.toContain(VALUE);
    expect(shown, JSON.stringify(text)).not.toContain(OTHER);
    expect(shown, JSON.stringify(text)).toContain('[redacted]');
  });

  it('redacts a value in quotes that has spaces in it, all of it', () => {
    const shown = redactString('password="my pass phrase with spaces" and more');
    expect(shown).toBe('password=[redacted] and more');
  });

  // c-cor 130719 F2 (P1): the value in quotes ended at the first quote, escaped or not, and was read no further than 200 characters: what was
  // left of it was the next thing in the text.
  describe('a value in quotes that has a quote in it, or is long', () => {
    const SECRET = 'def-secret';

    it.each([
      [
        'a quote that is escaped, in JSON',
        JSON.stringify({ password: `abc"${SECRET}`, user: 'bob' }),
      ],
      [
        'a quote that is escaped, in single quotes',
        `{'password': 'abc\\'${SECRET}', 'user': 'bob'}`,
      ],
      [
        'a quote that is escaped, in JSON inside a string',
        JSON.stringify(JSON.stringify({ password: `abc"${SECRET}`, user: 'bob' })),
      ],
      [
        'a quote that is escaped, in JSON inside JSON inside a string',
        JSON.stringify(JSON.stringify(JSON.stringify({ password: `abc"${SECRET}`, user: 'bob' }))),
      ],
      ['a quote that is escaped, in a line of a program', `password="abc\\"${SECRET}" user=bob`],
    ])('redacts all of it, with %s, and none of what comes after it', (_what, text) => {
      const shown = redactString(text);
      expect(shown, JSON.stringify(text)).not.toMatch(new RegExp(`abc|${SECRET}`));
      expect(shown, JSON.stringify(text)).toContain('bob');
      expect(shown, JSON.stringify(text)).toContain('[redacted]');
    });

    it('ends the value at the quote that closes it, which stands behind a backslash that is itself escaped', () => {
      expect(redactString(JSON.stringify({ password: 'abc\\', user: 'bob' }))).toBe(
        '{"password=[redacted],"user":"bob"}',
      );
    });

    it('redacts a value of more than two hundred characters that has spaces in it, all of it, and keeps what comes after it', () => {
      const phrase = Array.from({ length: 80 }, (_, word) => `word${word}`).join(' ');
      expect(phrase.length).toBeGreaterThan(400);
      const shown = redactString(`{"passphrase":"${phrase}${SECRET}","user":"bob"}`);
      expect(shown).toBe('{"passphrase=[redacted],"user":"bob"}');
    });

    it('goes on to the end of the line for a value whose quote is not closed, and not to the lines after it', () => {
      expect(redactString('password="abc def and more\nnext line')).toBe(
        'password=[redacted]\nnext line',
      );
    });

    // c-cor 142909 F1 (P0): a standard YAML serializer doubles an apostrophe inside a value in single quotes, and the first of the two was
    // taken for the end of the value: `password: 'alpha''bravo'` kept `'bravo'`. A value in quotes may also go over several lines.
    it.each([
      ['an apostrophe that is doubled, in YAML', "password: 'alpha''bravo'", 'password=[redacted]'],
      ['an apostrophe at its end', "password: 'alpha'''", 'password=[redacted]'],
      ['a lone apostrophe', "password: ''''", 'password=[redacted]'],
      [
        'a quote that is doubled, as in SQL and CSV',
        'password="alpha""bravo"',
        'password=[redacted]',
      ],
      [
        'doubled apostrophes among the fields of a file',
        "user: bob\npassword: 'alpha''bravo''charlie'\nhost: example.test",
        'user: bob\npassword=[redacted]\nhost: example.test',
      ],
      [
        'doubled apostrophes in a name of single quotes',
        "{'client_secret': 'alpha''bravo', 'user': 'bob'}",
        "{'client_secret=[redacted], 'user': 'bob'}",
      ],
    ])('redacts all of a value with %s, and keeps what is around it', (_what, text, expected) => {
      expect(redactString(text)).toBe(expected);
    });

    it.each([
      [
        'a value in double quotes that goes on over a line break',
        'password: "alpha bravo\n  charlie delta"\nnext: kept',
        'password=[redacted]\nnext: kept',
      ],
      [
        'a value in single quotes that goes on over several lines',
        "password: 'alpha\n\n  bravo\r\n  charlie'\nnext: kept",
        'password=[redacted]\nnext: kept',
      ],
      [
        'a value in quotes that begins on the next line',
        'password: "\n  alpha bravo"\nnext: kept',
        'password=[redacted]\nnext: kept',
      ],
      [
        'a value that goes over twenty line breaks, the most that it may',
        `password: "alpha${'\nline'.repeat(20)}"\nnext: kept`,
        'password=[redacted]\nnext: kept',
      ],
      [
        'a value that goes over twenty line breaks of Windows, which are twenty and not forty',
        `password: "alpha${'\r\nline'.repeat(20)}"\nnext: kept`,
        'password=[redacted]\nnext: kept',
      ],
    ])('redacts all of %s', (_what, text, expected) => {
      expect(redactString(text)).toBe(expected);
    });

    // c-adv 044757 F2 (P0): a value that went over more than twenty lines was hidden to the end of its first line, and its secret tail (and the closing quote)
    // went into the audit log. No count of lines ends a value: the quote that closes it ends it, wherever that is.
    it.each([19, 20, 21, 22, 100, 2000])(
      'takes a quote that closes %i lines on for the end of the value, and not the end of its first line',
      (count) => {
        const text = `Type this configuration:\npassword: "first\n${'  x\n'.repeat(count)}  FakeSecretTail"\nnext: kept`;
        expect(redactString(text)).toBe(
          'Type this configuration:\npassword=[redacted]\nnext: kept',
        );
      },
    );

    it('takes a quote that closes after many lines of Windows, and one in single quotes, as the end of the value', () => {
      expect(
        redactString(`password: "first${'\r\n  x'.repeat(40)}\r\n  FakeSecretTail"\r\nnext: kept`),
      ).toBe('password=[redacted]\r\nnext: kept');
      expect(
        redactString(`password: 'first${'\n  x'.repeat(40)}\n  FakeSecretTail'\nnext: kept`),
      ).toBe('password=[redacted]\nnext: kept');
    });

    it('takes the lines of a quote that is not closed anywhere as far in as the value stands, and not the lines after them', () => {
      expect(redactString('password: "first\n  FakeSecretTail')).toBe('password=[redacted]');
      expect(redactString(`password: "first${'\n  x'.repeat(40)}\nnext: kept`)).toBe(
        'password=[redacted]\nnext: kept',
      );
      expect(redactString('password: "first\nnext: kept\n  more: kept')).toBe(
        'password=[redacted]\nnext: kept\n  more: kept',
      );
      expect(redactString('- password: "first\n    FakeSecretTail\n  user: bob')).toBe(
        '- password=[redacted]\n  user: bob',
      );
    });

    it('takes no more of a quote that is not closed than its first line when the lines below are not as far in as the name', () => {
      const lines = Array.from({ length: 30 }, (_, line) => `line ${line}`).join('\n');
      expect(redactString(`password: "alpha\n${lines}`)).toBe(`password=[redacted]\n${lines}`);
    });

    it('takes no value from a quote that opens and has nothing after it on its line, nor a closing quote', () => {
      for (const text of ['password="\nnext line, which is no secret', 'password: "']) {
        expect(redactString(text)).toBe(text);
      }
    });

    it('closes the value of a string inside a string at its own quote, though the quote of the outer string is next to it', () => {
      expect(redactString('{"a":"{\\"password\\":\\"abc123def\\""},"b":"visible"}')).toBe(
        '{"a":"{\\"password=[redacted]"},"b":"visible"}',
      );
    });

    it('is not made slow by many lines that each begin a value that is never closed', () => {
      for (const text of [
        'password:"x\n'.repeat(60_000),
        `password:"${'a'.repeat(4_000)}\n`.repeat(200),
      ]) {
        const started = performance.now();
        expect(redactString(text)).toContain('[redacted]');
        expect(performance.now() - started).toBeLessThan(4_000);
      }
    });

    it('does not read again what a value has taken: a name inside it is a part of it, and a name after it is read', () => {
      expect(redactString('password="x token=abcdefg y" and token=hijklmn')).toBe(
        'password=[redacted] and token=[redacted]',
      );
    });

    it.each(['password: ""', '{"password":""}', "api_key: ''"])(
      'leaves an empty value alone: %j',
      (text) => {
        expect(redactString(text)).toBe(text);
      },
    );

    it('is not made slow by many values whose quotes are never closed: what a value reads, the next one does not read again', () => {
      for (const text of [
        'password:"x '.repeat(50_000),
        `password:"${'a '.repeat(150_000)}`,
        `{"password":"${'\\'.repeat(100_000)}`,
      ]) {
        const started = performance.now();
        expect(redactString(text)).toContain('[redacted]');
        expect(performance.now() - started).toBeLessThan(4_000);
      }
    });
  });

  it.each([
    ['an accent on a letter of the name', `{"p\u00e1ssword":"${VALUE}"}`],
    ['an accent on a letter before the word', `{"cl\u00efent_secret":"${VALUE}"}`],
    ['a mark that is a code point of the second plane', `{"pa\ud834\udd65ssword":"${VALUE}"}`],
    ['a letter of Turkish', `{"ap\u0131_key":"${VALUE}"}`],
  ])('redacts a quoted credential whose name is written with %s', (_what, text) => {
    const shown = redactString(text);
    expect(shown, JSON.stringify(text)).not.toContain(VALUE);
    expect(shown, JSON.stringify(text)).toContain('[redacted]');
  });

  it.each([
    'Reset your password.',
    'Opening Notepad: the token is valid',
    'the secret garden: a story',
    'tokens=few',
    '{"title":"A long walk","count":123456789}',
    'key: value',
  ])('leaves text that only mentions a credential alone: %j', (text) => {
    expect(redactString(text)).toBe(text);
  });

  it('is not made slow by a long run of what a name is made of: the work grows with the length of the text and not with its square', () => {
    for (const unit of ['a.', 'a_', 'a-', 'ab']) {
      const text = unit.repeat(100_000);
      const started = performance.now();
      expect(redactString(text)).toBe(text);
      expect(performance.now() - started, JSON.stringify(unit)).toBeLessThan(4_000);
    }
  });
});

describe('redactString, against the tokens that services give, which are no less secret for having no name beside them', () => {
  // Built here, so that no token-shaped text is committed.
  const run = (length: number, alphabet: string): string =>
    alphabet.repeat(Math.ceil(length / alphabet.length)).slice(0, length);
  const TOKENS = [
    ['a GitHub token', ['ghp', run(36, 'AbCd1234')].join('_')],
    ['a GitHub token of another kind', ['gho', run(36, 'XyZ9876')].join('_')],
    ['a fine-grained GitHub token', ['github', 'pat', run(22, 'Ab1'), run(59, 'Cd2')].join('_')],
    ['an AWS access key id', ['AKIA', run(16, 'ABCDEF0123456789')].join('')],
    ['an AWS temporary key id', ['ASIA', run(16, 'QRSTUV0123456789')].join('')],
    ['a Slack token', ['xoxb', '123456789012', run(13, '1234567890'), run(24, 'AbCd')].join('-')],
    ['a Google API key', ['AIza', run(35, 'Ab_-1x')].join('')],
    [
      'a JSON Web Token',
      [
        `eyJ${run(20, 'hbGciOiJIUzI1')}`,
        `eyJ${run(30, 'zdWIiOiIxMjM0')}`,
        run(43, 'SflKxwRJSMeKKF2QT4'),
      ].join('.'),
    ],
  ] as const;

  it.each(TOKENS)('redacts %s wherever it stands in a text', (_what, token) => {
    for (const text of [
      token,
      `paste ${token} into the box`,
      `{"value": "${token}"}`,
      `${token}, then press Enter`,
      `line one\n${token}\nline three`,
    ]) {
      const shown = redactString(text);
      expect(shown, JSON.stringify(text)).not.toContain(token);
      expect(shown, JSON.stringify(text)).toContain('[redacted]');
    }
  });

  it('redacts a private key in PEM form, the body of it also when the end of it was cut off', () => {
    const body = run(200, 'MIIEowIBAAKCAQEA0123+/');
    const block = ['-----BEGIN RSA', 'PRIVATE KEY-----'].join(' ');
    const end = ['-----END RSA', 'PRIVATE KEY-----'].join(' ');
    for (const text of [`${block}\n${body}\n${end}`, `${block}\n${body}`]) {
      const shown = redactString(`before ${text}`);
      expect(shown).not.toContain(body.slice(0, 40));
      expect(shown).toContain('[redacted]');
      expect(shown.startsWith('before ')).toBe(true);
    }
  });

  it.each([
    'ghp is the prefix that GitHub gives to a token',
    'the key AKIAIOSF is too short to be one',
    'eyJhbGci.short.parts are not a token',
    'xoxb-short',
    'github_pat_ is not a token either',
    'Slack said xox in the middle of a word: boxoxb-1',
  ])('leaves text that only looks a little like one alone: %j', (text) => {
    expect(redactString(text)).toBe(text);
  });
});

describe('redactString, against a private key in PEM form, whatever is written beside it', () => {
  // Built here, so that no key-shaped text is committed. Every line of the body is another one, so that a line that is left shows.
  const run = (length: number, alphabet: string): string =>
    alphabet.repeat(Math.ceil(length / alphabet.length)).slice(0, length);
  const mark = (edge: 'BEGIN' | 'END', kind = ''): string =>
    [`-----${edge}`, kind, 'PRIVATE KEY-----'].filter((part) => part !== '').join(' ');
  const LINES = Array.from({ length: 26 }, (_, line) => run(64, `K${line}z+/Qw9`));
  const BODY = LINES.join('\n');
  const BLOCK = `${mark('BEGIN')}\n${BODY}\n${mark('END')}\n`;
  /** The line breaks as JSON writes them inside a string. */
  const escaped = (text: string): string => text.replaceAll('\n', '\\n');
  const leftOf = (shown: string): string[] =>
    LINES.filter((line) => shown.includes(line.slice(0, 24)));

  // c-cor 130719 F1 (P0): `KEY_VALUE` ran before the PEM pattern, and its value stops at the first space: only `-----BEGIN` of a block that
  // a name is written beside was replaced, and the rest of it ("PRIVATE KEY-----" and the body) no longer looked like a block.
  it.each([
    ['a name and an equals sign', `private_key=${BLOCK}`],
    ['a name and a colon', `private_key: ${BLOCK}`],
    ['a name in camel case', `{ privateKey: ${BLOCK} }`],
    ['a name that goes on after the word', `private_key_pem=${BLOCK}`],
    ['the line breaks written as \\n', `private_key=${escaped(BLOCK)}`],
    [
      'a name in JSON, as a file of a service account holds it',
      JSON.stringify({ type: 'service_account', private_key: BLOCK }),
    ],
    ['JSON inside a string', JSON.stringify(JSON.stringify({ private_key: BLOCK }))],
    ['a name in quotes and the line breaks as they are', `"private_key": "${BLOCK}"`],
    ['no name, and the line breaks written as \\n', `a note ${escaped(BLOCK)} and more`],
    ['no name, and the block on lines of its own', `a note\n${BLOCK}and more`],
    ['a name, and the end of the block cut off', `private_key=${mark('BEGIN')}\n${BODY}`],
    [
      'a name, the end cut off and the line breaks written as \\n',
      `private_key=${escaped(`${mark('BEGIN')}\n${BODY}`)}`,
    ],
  ])('leaves none of a key that is written with %s', (_what, text) => {
    const shown = redactString(text);
    expect(leftOf(shown), JSON.stringify(shown).slice(0, 200)).toEqual([]);
    expect(shown).toContain('[redacted]');
  });

  it.each([
    ['an RSA key', 'RSA'],
    ['an EC key', 'EC'],
    ['a key in the form of OpenSSH', 'OPENSSH'],
    ['an encrypted key', 'ENCRYPTED'],
  ])('redacts the whole block of %s', (_what, kind) => {
    const shown = redactString(`key: ${mark('BEGIN', kind)}\n${BODY}\n${mark('END', kind)}`);
    expect(leftOf(shown)).toEqual([]);
    expect(shown).toContain('[redacted]');
  });

  it('redacts a key whose block has headers before its body, as an old encrypted one does', () => {
    const headers =
      'Proc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,1A2B3C4D5E6F7A8B9C0D1E2F3A4B5C6D\n\n';
    for (const text of [
      `private_key=${mark('BEGIN', 'RSA')}\n${headers}${BODY}\n${mark('END', 'RSA')}`,
      `${mark('BEGIN', 'RSA')}\n${headers}${BODY}`,
      escaped(`${mark('BEGIN', 'RSA')}\n${headers}${BODY}\n${mark('END', 'RSA')}`),
    ]) {
      const shown = redactString(text);
      expect(leftOf(shown), JSON.stringify(shown).slice(0, 200)).toEqual([]);
      expect(shown).not.toContain('DEK-Info');
      expect(shown).not.toContain('1A2B3C4D5E6F7A8B9C0D1E2F3A4B5C6D');
    }
  });

  it('redacts the armour of a PGP private key, which is called a block', () => {
    const armour = (edge: 'BEGIN' | 'END'): string => `-----${edge} PGP PRIVATE KEY BLOCK-----`;
    const shown = redactString(
      `${armour('BEGIN')}\nVersion: Test 1.0\n\n${BODY}\n=AbCd\n${armour('END')}`,
    );
    expect(leftOf(shown)).toEqual([]);
    expect(shown).not.toContain('Version: Test');
  });

  // A text is cut to a length before it is kept (the instruction of a task to 2,000 characters), and the end of a key that is longer is
  // not there: what the headers of the armour hold (a version with dots, a system in brackets, an address) is no reason to leave the body.
  it.each([
    ['a version with dots and a system in brackets', 'Version: GnuPG v2.0.22 (GNU/Linux)\n\n'],
    ['a comment with an address and a query', 'Comment: https://example.test/key?a=1&b=2\n\n'],
    ['a comment with names and a date', 'Comment: Alice <alice@example.test>, 2026-12-20\n\n'],
  ])(
    'redacts a block whose end was cut off, to the end of what there is: armour with %s',
    (_what, headers) => {
      const armour = '-----BEGIN PGP PRIVATE KEY BLOCK-----';
      for (const text of [
        `${armour}\n${headers}${BODY}`,
        escaped(`${armour}\n${headers}${BODY}`),
      ]) {
        const shown = redactString(`key: ${text}`);
        expect(leftOf(shown), JSON.stringify(shown).slice(0, 200)).toEqual([]);
        expect(shown).not.toMatch(/GnuPG|example\.test/);
      }
    },
  );

  it('redacts a block whose end was cut off after a body as long as that of a key of 4,096 bits in PGP', () => {
    const long = Array.from({ length: 150 }, (_, line) => run(64, `L${line}y+/Qw9`));
    const text = `key: -----BEGIN PGP PRIVATE KEY BLOCK-----\nVersion: GnuPG v2.0.22 (GNU/Linux)\n\n${long.join('\n')}`;
    const shown = redactString(text);
    expect(long.filter((line) => shown.includes(line.slice(0, 24)))).toEqual([]);
    expect(shown).not.toContain('GnuPG');
  });

  it('stops where the block ends: the words after it, and the fields after it in JSON, are kept', () => {
    const shown = redactString(`private_key=${BLOCK.trimEnd()} and then ordinary words, 12345.`);
    expect(leftOf(shown)).toEqual([]);
    expect(shown).toContain('and then ordinary words, 12345.');
    const json = redactString(
      JSON.stringify({ private_key: BLOCK, client_email: 'svc@example.test', note: 'kept' }),
    );
    expect(leftOf(json)).toEqual([]);
    expect(json).toContain('svc@example.test');
    expect(json).toContain('"note":"kept"');
  });

  it('leaves a public key and a certificate alone, which are no secret', () => {
    for (const kind of ['PUBLIC KEY', 'CERTIFICATE']) {
      const text = `-----BEGIN ${kind}-----\n${BODY}\n-----END ${kind}-----`;
      expect(redactString(text)).toBe(text);
    }
  });

  it('redacts every key of a text, and not the first one only', () => {
    const shown = redactString(
      `first: private_key=${BLOCK}\nsecond: ${BLOCK}\nthird: ${escaped(BLOCK)}`,
    );
    expect(leftOf(shown)).toEqual([]);
    expect(shown.match(/\[redacted\]/g)?.length).toBeGreaterThanOrEqual(3);
  });

  it('is not made slow by many starts of a block that never ends', () => {
    for (const text of [
      `${mark('BEGIN')} `.repeat(4_000),
      `${mark('BEGIN')}\n${run(60, 'abc')}\n`.repeat(2_000),
    ]) {
      const started = performance.now();
      expect(redactString(text)).toContain('[redacted]');
      expect(performance.now() - started).toBeLessThan(4_000);
    }
  });
});

describe('redactString, against a name that is written with \\u escapes', () => {
  // SR#5 of the security review: JSON may write any letter of a name as \uXXXX, and what reads the JSON has the name that it spells.
  it.each([
    [
      'a letter of the name',
      '{"\\u0070assword":"FakeCredential123456","user":"bob"}',
      '{"password=[redacted],"user":"bob"}',
    ],
    [
      'every letter of the name',
      '{"\\u0070\\u0061\\u0073\\u0073\\u0077\\u006f\\u0072\\u0064":"FakeCredential123456"}',
      '{"password=[redacted]}',
    ],
    [
      'a capital letter written in capitals',
      '{"\\u0050ASSWORD":"FakeCredential123456"}',
      '{"PASSWORD=[redacted]}',
    ],
    [
      'the underscore of the name, in capital hex',
      '{"api\\u005Fkey":"FakeCredential123456"}',
      '{"api_key=[redacted]}',
    ],
    [
      'the name in a string that was put in a string',
      '{\\"\\\\u0070assword\\":\\"FakeCredential123456\\"}',
      '{\\"\\password=[redacted]}',
    ],
    [
      'a backslash that is an escape too, which makes two levels',
      '{"\\u005cu0070assword":"FakeCredential123456"}',
      '{"password=[redacted]}',
    ],
    [
      'three levels of them',
      '{"\\u005cu005cu0070assword":"FakeCredential123456"}',
      '{"password=[redacted]}',
    ],
    [
      'a zero-width character in the name',
      '{"pass\\u200bword":"FakeCredential123456"}',
      '{"password=[redacted]}',
    ],
    [
      'an accent on a letter of the name',
      '{"p\\u00e1ssword":"FakeCredential123456"}',
      '{"password=[redacted]}',
    ],
    [
      'the colon that follows the name',
      'password\\u003a FakeCredential123456 and more',
      'password=[redacted] and more',
    ],
  ])('redacts the value of a name with %s', (_what, text, expected) => {
    expect(redactString(text)).toBe(expected);
  });

  it('redacts a secret that is not hidden, in the same text as a name that is', () => {
    expect(
      redactString('{"\\u0070assword":"FakeCredential123456","token":"AnotherFake7890123"}'),
    ).toBe('{"password=[redacted],"token=[redacted]}');
  });

  it('shows a text that holds no secret as it was written, escapes and all', () => {
    for (const text of [
      'it\\u0027s fine, with \\u00e9 and \\u001b[0m and C:\\users\\bob',
      '{"title":"It\\u0027s a \\u003cb\\u003e test","count":3}',
      '\\u0041\\u00zz and \\u12 and \\uD83D\\uDE00',
    ]) {
      expect(redactString(text)).toBe(text);
    }
  });

  it('shows a secret that was found as it was written without reading the escapes beside it', () => {
    expect(redactString('password=FakeCredential123456 and \\u0027x\\u0027')).toBe(
      'password=[redacted] and \\u0027x\\u0027',
    );
  });

  it('is not made slow by a long text of escapes, or by many names that are written with them', () => {
    for (const text of ['\\u0041'.repeat(50_000), '{"\\u0070assword":"x"} '.repeat(10_000)]) {
      const started = performance.now();
      redactString(text);
      expect(performance.now() - started).toBeLessThan(4_000);
    }
    expect(redactString('{"\\u0070assword":"x"} '.repeat(10_000))).toContain('[redacted]');
  });
});

describe('redactString, against a quote or a line break that is written as a \\u escape', () => {
  const VALUE = 'FakeCredential123456';

  // c-sec 154610 F1 and c-cor 153838 F1 (P0): the text read with its escapes taken out was shown wherever it differed from the first reading, and
  // a quote that an escape wrote ended, in that reading, a value that the first reading had hidden whole: what came after it was left in the log.
  it.each([
    [
      'at the start of the value',
      `save {"password":"\\u0022${VALUE}"}`,
      'save {"password=[redacted]}',
    ],
    ['in the middle of the value', `password: "ok\\u0022${VALUE}"`, 'password=[redacted]'],
    [
      'at the start of a value in a line of a program',
      `password="\\u0022${VALUE}"`,
      'password=[redacted]',
    ],
    [
      'at the end of the value',
      `password="${VALUE}\\u0022" and more`,
      'password=[redacted] and more',
    ],
    ['twice in the value', `password="a\\u0022b\\u0022${VALUE}"`, 'password=[redacted]'],
    ['as a single quote', `password='ok\\u0027${VALUE}'`, 'password=[redacted]'],
    [
      'as a single quote at the start of a value in single quotes',
      `{'password': '\\u0027${VALUE}'}`,
      "{'password=[redacted]}",
    ],
    [
      'as a double quote in a value in single quotes',
      `token='\\u0022${VALUE}'`,
      'token=[redacted]',
    ],
  ])(
    'keeps a credential hidden when a quote of its value is written as an escape, %s',
    (_what, text, expected) => {
      expect(redactString(text)).toBe(expected);
    },
  );

  it.each([
    ['a line feed', 'line\\u000a'],
    ['a carriage return', 'line\\u000d'],
  ])(
    'keeps a credential hidden when the value has more line breaks written as escapes than a value may have lines, %s',
    (_what, piece) => {
      const value = `${piece.repeat(30)}${VALUE}`;
      expect(redactString(`{"password":"${value}"}`)).toBe('{"password=[redacted]}');
      expect(redactString(`password: "${value}" next`)).toBe('password=[redacted] next');
    },
  );

  // What the reviewers' own fix points to: the name is written with escapes too, so that only the text read with its escapes taken out finds it,
  // and the value of it must be read as the string that it is.
  it.each([
    ['at the start of the value', `{"\\u0070assword":"\\u0022${VALUE}"}`],
    ['in the middle of the value', `{"\\u0070assword":"ab\\u0022${VALUE}"}`],
    ['at the end of the value', `{"\\u0070assword":"${VALUE}\\u0022"}`],
    ['as a single quote', `{'\\u0070assword':'ab\\u0027${VALUE}'}`],
    [
      'behind a backslash that is written as an escape',
      `{"\\u0070assword":"ab\\u005c\\u0022${VALUE}"}`,
    ],
    ['behind a backslash that is written as itself', `{"\\u0070assword":"ab\\\\\\u0022${VALUE}"}`],
    ['in the instruction of a task', `save {"\\u0070assword":"\\u0022${VALUE}"} in the file`],
  ])(
    'redacts the value of a name written with escapes when a quote of the value is written as an escape, %s',
    (_what, text) => {
      const shown = redactString(text);
      expect(shown).not.toContain(VALUE);
      expect(shown).toContain('[redacted]');
    },
  );

  it('keeps the shape of the text when the name is written with escapes and a quote of its value is', () => {
    expect(redactString(`{"\\u0070assword":"\\u0022${VALUE}","user":"bob"}`)).toBe(
      '{"password=[redacted],"user":"bob"}',
    );
  });

  it.each([
    ['a line feed', 'line\\u000a'],
    ['a carriage return', 'line\\u000d'],
  ])(
    'redacts the value of a name written with escapes when the line breaks of the value are written as escapes, %s',
    (_what, piece) => {
      const value = `${piece.repeat(30)}${VALUE}`;
      expect(redactString(`{"\\u0070assword":"${value}"}`)).toBe('{"password=[redacted]}');
    },
  );

  // A JSON text that is held in a string has its quotes written as escapes by some serializers (.NET writes a quote as \u0022): they are
  // the quotes of that text, and the value in it is one string.
  it.each([
    [
      'a JSON text in a string, with its quotes written as escapes',
      `{"body":"{\\u0022password\\u0022:\\u0022${VALUE}\\u0022}"}`,
    ],
    [
      'the same, with a quote in the value that the JSON text writes as an escaped quote',
      `{"body":"{\\u0022password\\u0022:\\u0022ab\\\\\\u0022${VALUE}\\u0022}"}`,
    ],
    [
      'the same, with the name written with an escape',
      `{"body":"{\\u0022\\u0070assword\\u0022:\\u0022${VALUE}\\u0022}"}`,
    ],
    [
      'the same, with a plain quote in the value',
      `{"body":"{\\u0022password\\u0022:\\u0022ab\\"${VALUE}\\u0022}"}`,
    ],
  ])('redacts the value in %s', (_what, text) => {
    const shown = redactString(text);
    expect(shown).not.toContain(VALUE);
    expect(shown).toContain('[redacted]');
  });

  it('shows a JSON text in a string that has its quotes written as escapes as it was written, with the value hidden', () => {
    expect(redactString(`{"body":"{\\u0022password\\u0022:\\u0022${VALUE}\\u0022}"}`)).toBe(
      '{"body":"{\\u0022password=[redacted]}"}',
    );
  });

  it('does not give back a credential that the first reading hid because the text holds another that only the second reading finds', () => {
    const text = `password="\\u0022${VALUE}" and {"\\u0070assword":"AnotherFake7890123"}`;
    expect(redactString(text)).toBe('password=[redacted] and {"password=[redacted]}');
  });

  it('shows the quotes that escapes write as plain quotes in a text that the second reading hid a credential in', () => {
    expect(
      redactString(`{"\\u0070assword":"${VALUE}","note":"say \\u0022hi\\u0022, it\\u0027s"}`),
    ).toBe('{"password=[redacted],"note":"say "hi", it\'s"}');
  });

  it('shows a secret that was found as written with the quote beside it written as it was', () => {
    // A quote that an escape writes is, in a password with no quotes round it, a character of the password like any other: it ends nothing.
    expect(redactString(`password=${VALUE}\\u0027 and more`)).toBe('password=[redacted] and more');
    expect(redactString(`api_key=${VALUE}\\u0027 and more`)).toBe(
      'api_key=[redacted]\\u0027 and more',
    );
  });

  it('is not led by the characters that stand for the quotes of the escapes when the text holds them', () => {
    // U+FDD0 and U+FDD1 are noncharacters, which the readings use for the quotes that escapes write.
    const text = `{"body":"{\\u0022\\u0070assword\\u0022:\\u0022Fake\ufdd0 ${VALUE}\\u0022}"}`;
    expect(redactString(text)).not.toContain(VALUE);
    expect(redactString(`password="a\ufdd0b ${VALUE}"`)).toBe('password=[redacted]');
    // One in the run of a value that has no quote to end it does not split it.
    expect(redactString(`password=Fake\ufdd1${VALUE}`)).toBe('password=[redacted]');
  });

  it('shows a text that holds one of those characters and no secret as it was written', () => {
    for (const text of ['a \ufdd0 and \ufdd1 here', 'it\\u0027s \ufdd0 fine']) {
      expect(redactString(text)).toBe(text);
    }
  });

  // The value of a name that a quote that an escape writes opens is a value in quotes: hidden to the quote that closes it, however many
  // backslashes there are in it (the first reading took it for a run of characters and hid it as far as the first backslash).
  it.each([
    [
      'in a line of a program, with the backslashes of a path',
      `run --password=\\u0022C:\\\\Users\\\\${VALUE}\\u0022 --verbose`,
      'run --password=[redacted] --verbose',
    ],
    [
      'with a single quote',
      `run --password=\\u0027C:\\\\Users\\\\${VALUE}\\u0027 --verbose`,
      'run --password=[redacted] --verbose',
    ],
    [
      'in a JSON text that is held in a string, with a backslash in the value',
      `{"body":"{\\u0022password\\u0022:\\u0022C:\\\\\\\\Users\\\\\\\\${VALUE}\\u0022}"}`,
      '{"body":"{\\u0022password=[redacted]}"}',
    ],
  ])(
    'hides a value that a quote written as an escape opens to the quote that closes it, %s',
    (_what, text, expected) => {
      expect(redactString(text)).toBe(expected);
    },
  );

  // `\u005c` is a backslash that an escape writes, and a quote that is written escaped, behind it, is an escaped quote: it does not end the value.
  it.each([
    ['an escape', `{"body":"{\\u0022password\\u0022:\\u0022ab\\u005c\\u0022 ${VALUE}\\u0022}"}`],
    [
      'an escape, in capitals',
      `{"body":"{\\u0022password\\u0022:\\u0022ab\\u005C\\u0022 ${VALUE}\\u0022}"}`,
    ],
    ['a backslash', `{"body":"{\\"password\\":\\"ab\\u005c\\" ${VALUE}\\"}"}`],
  ])(
    'does not end a value in a string at a quote that is escaped by a backslash that is written as an escape, the quote written by %s',
    (_what, text) => {
      const shown = redactString(text);
      expect(shown).not.toContain(VALUE);
      expect(shown).toContain('[redacted]');
    },
  );

  it('ends a value in plain quotes at a quote that follows a backslash that an escape wrote: the escape is a whole character', () => {
    expect(redactString(`password="${VALUE}\\u005c" and more`)).toBe(
      'password=[redacted] and more',
    );
    expect(redactString(`{"\\u0070assword":"${VALUE}\\u005c","user":"bob"}`)).toBe(
      '{"password=[redacted],"user":"bob"}',
    );
  });

  it('reads a backslash that is written as an escape, in front of a quote that is written escaped, as a backslash of the string', () => {
    // Read as a backslash by itself it would escape the quote that follows it, and the value would end at the one after.
    expect(redactString(`{"\\u0070assword":"ab\\u005c\\"${VALUE}"}`)).toBe(
      '{"password=[redacted]}',
    );
  });

  it('keeps hidden a key that only the first reading finds, when an escape that writes a letter stands behind it', () => {
    // The key is 20 characters of a fixed shape: a letter that follows it makes it another word to the second reading.
    const key = ['AKIA', 'ABCDEF0123456789'].join('');
    for (const text of [`token ${key}\\u0041 end`, `{"k":"${key}\\u0041"}`]) {
      const shown = redactString(text);
      expect(shown).not.toContain(key);
      expect(shown).toContain('[redacted]');
    }
  });

  // The marks that the first reading leaves are read by the second as a value that was taken: not taken again, and not made longer by the
  // bracket that ended the structure that the value was in (the quote that ended it is gone with it).
  it('shows a text that has a mark in it as it is, with the bracket after the mark', () => {
    for (const text of [
      'password=[redacted]}',
      '{"password=[redacted]}',
      'api_key=[redacted])',
      'token=[redacted]]',
    ]) {
      expect(redactString(text)).toBe(text);
    }
  });

  it('does not strip the accents of a text, or take a bracket from it, because a credential in it was hidden', () => {
    expect(redactString(`{"title":"caf\u00e9","password":"${VALUE}"}`)).toBe(
      '{"title":"caf\u00e9","password=[redacted]}',
    );
    expect(redactString(`{"title":"caf\\u00e9","password":"${VALUE}"}`)).toBe(
      '{"title":"caf\\u00e9","password=[redacted]}',
    );
  });

  it('hides the characters of a value that go on from a mark that the text holds', () => {
    expect(redactString(`password=[redacted]${VALUE} next`)).toBe('password=[redacted] next');
    expect(redactString(`password\\u003a[redacted]${VALUE} next`)).toBe('password=[redacted] next');
  });

  // Every way that the syntax allows to write the name and what is in the value: whatever the way, no part of the value is left.
  describe('whatever the way that a string writes its characters (random)', () => {
    const NAMES = ['password', 'passwd', 'api_key', 'client_secret', 'access_token', 'private-key'];
    const hex = (random: Random, char: string): string => {
      const digits = char.charCodeAt(0).toString(16).padStart(4, '0');
      return `\\u${random.chance() ? digits : digits.toUpperCase()}`;
    };
    const spelledName = (random: Random, name: string): string =>
      [...name].map((char) => (random.chance(0.4) ? hex(random, char) : char)).join('');

    // How each character that has to be written with care is written, in a string in double quotes and in one in single quotes.
    const CHARACTERS: Record<'"' | "'", Array<[string, readonly string[]]>> = {
      '"': [
        ['"', ['\\"', '\\u0022']],
        ["'", ["'", '\\u0027']],
        ['\\', ['\\\\', '\\u005c', '\\u005C']],
        ['\n', ['\\n', '\\u000a']],
        ['\r', ['\\r', '\\u000d']],
        [' ', [' ', '\\u0020']],
        [':', [':', '\\u003a']],
        [',', [',', '\\u002c']],
        ['=', ['=', '\\u003d']],
      ],
      "'": [
        ['"', ['"', '\\u0022']],
        ["'", ["\\'", '\\u0027']],
        ['\\', ['\\\\', '\\u005c', '\\u005C']],
        ['\n', ['\\n', '\\u000a']],
        ['\r', ['\\r', '\\u000d']],
        [' ', [' ', '\\u0020']],
        [':', [':', '\\u003a']],
        [',', [',', '\\u002c']],
        ['=', ['=', '\\u003d']],
      ],
    };

    const FRAMES: Array<[string, '"' | "'", (name: string, value: string) => string]> = [
      ['JSON', '"', (name, value) => `{"user":"bob","${name}":"${value}","count":3}`],
      ['JSON with spaces', '"', (name, value) => `{ "${name}" : "${value}" }`],
      ['YAML', '"', (name, value) => `${name}: "${value}"`],
      ['a line of a program', '"', (name, value) => `run --${name}="${value}" --verbose`],
      ['a line of Python', "'", (name, value) => `{'${name}': '${value}', 'n': 1}`],
      ['an assignment', "'", (name, value) => `${name} = '${value}'`],
    ];

    property(
      'leaves no part of a value that has a name, quotes, backslashes and line breaks written in any of the ways that allow it',
      (random) => {
        const [frame, quote, make] = random.pick(FRAMES);
        const markers = random.list(
          2,
          4,
          () => `Zq${random.text(7, 10, [...'abcdefghijklmnopqrstuvwxyz0123456789'])}`,
        );
        const items = markers.flatMap((marker) => {
          const specials = random.list(0, 2, () => random.pick(CHARACTERS[quote]));
          return [marker, ...specials.map(([, ways]) => random.pick(ways))];
        });
        // A character with care may also come first.
        if (random.chance(0.5)) items.unshift(random.pick(random.pick(CHARACTERS[quote])[1]));
        const name = spelledName(random, random.pick(NAMES));
        const written = `note: ${make(name, items.join(''))} end`;
        const shown = redactString(written);
        for (const marker of markers) {
          expect(shown, `${frame}: ${written}`).not.toContain(marker);
        }
        expect(shown, `${frame}: ${written}`).toContain('[redacted]');
      },
      { runs: 600 },
    );

    // A JSON text that is held in a string: the inner text writes the characters of its value in the ways that JSON allows, and the string
    // that holds it writes each backslash and each quote of that text, plainly or as an escape (.NET writes every quote as \u0022).
    const INNER: Array<[string, readonly string[]]> = [
      ['"', ['\\"', '\\u0022']],
      ['\\', ['\\\\', '\\u005c']],
      ['\n', ['\\n', '\\u000a']],
      ["'", ["'", '\\u0027']],
      [' ', [' ', '\\u0020']],
      [':', [':', '\\u003a']],
    ];

    property(
      'leaves no part of a value in a JSON text that a string holds, whatever the way that the text and the string write their characters',
      (random) => {
        const markers = random.list(
          2,
          3,
          () => `Zq${random.text(7, 9, [...'abcdefghijklmnopqrstuvwxyz0123456789'])}`,
        );
        const value = markers
          .flatMap((marker) => [
            marker,
            ...random.list(0, 2, () => random.pick(random.pick(INNER)[1])),
          ])
          .join('');
        const text = `{"${random.pick(NAMES)}":"${value}","n":1}`;
        const withEscapes = random.chance();
        const held = [...text]
          .map((char) => {
            if (char === '\\') return withEscapes ? random.pick(['\\\\', '\\u005c']) : '\\\\';
            if (char === '"') return withEscapes ? random.pick(['\\"', '\\u0022']) : '\\"';
            return char === "'" && withEscapes && random.chance() ? '\\u0027' : char;
          })
          .join('');
        const written = `{"body":"${held}"}`;
        const shown = redactString(written);
        for (const marker of markers) expect(shown, written).not.toContain(marker);
        expect(shown, written).toContain('[redacted]');
      },
      { runs: 600 },
    );
  });
});

// c-adv 191843 F1 (P0): `Set API key: ...` kept its value in the audit log. The words of a name were joined by a dash, an underscore or
// nothing (`api-key`, `api_key`, `apiKey`), and a person writes a space between them.
describe('redactString, against the name of a credential that has more than one word, as a person writes it', () => {
  const VALUE = 'FakeCredentialForTest987654';

  it.each([
    'API key',
    'api key',
    'Private Key',
    'subscription key',
    'access key',
    'secret key',
    'signing key',
    'encryption key',
    'master key',
    'auth key',
    'account key',
    'shared key',
    'license key',
    'product key',
    'client key',
    'consumer key',
  ])('hides the value of a credential that is named %j', (name) => {
    expect(redactString(`Set ${name}: ${VALUE} in the box`)).toBe(
      `Set ${name}=[redacted] in the box`,
    );
  });

  // The words of a name may be apart by any run of what is no letter and no digit (the dashes of Unicode alone are dozens), or not apart.
  it.each([
    ['two spaces', 'API  key'],
    ['a tab', 'API\tkey'],
    ['a line break', 'API\nkey'],
    ['a dot', 'api.key'],
    ['a slash', 'api/key'],
    ['a dash with a space on each side', 'api - key'],
    ['a non-breaking space', 'API\u00a0key'],
    ['a non-breaking hyphen', 'API\u2011key'],
    ['a two-em dash', 'API\u2e3akey'],
    ['a middle dot', 'API\u00b7key'],
    ['a full-width space', 'API\u3000key'],
    ['eight spaces, the most that a gap has', `API${' '.repeat(8)}key`],
  ])('hides the value of a credential whose words are apart by %s', (_what, name) => {
    const shown = redactString(`Set ${name}: ${VALUE} in the box`);
    expect(shown, JSON.stringify(name)).not.toContain(VALUE);
    expect(shown, JSON.stringify(name)).toContain('[redacted] in the box');
  });

  it.each([
    ['a name in quotes that has a space in it', `{"API key":"${VALUE}","user":"bob"}`],
    ['a name in single quotes', `{'private key': '${VALUE}', 'user': 'bob'}`],
    ['the flag of a program', `run --api-key=${VALUE} --verbose`],
    [
      'a name that is written with a space, in JSON in a string',
      JSON.stringify({ body: `{"API key":"${VALUE}"}` }),
    ],
  ])('hides the value of a name of two words that is written as %s', (_how, text) => {
    const shown = redactString(text);
    expect(shown, text).not.toContain(VALUE);
    expect(shown, text).toContain('[redacted]');
  });

  // The first word of a value is no word of the name: a name and its value are apart by an equals sign or a colon, which a gap between the words
  // of a name has none of.
  it.each([
    ['secret=keyboard123456', 'secret=[redacted]'],
    ['secret: key-12345678', 'secret=[redacted]'],
    ['client_secret="keycloak-secret-123"', 'client_secret=[redacted]'],
    ['{"secret":"keystone987654"}', '{"secret=[redacted]}'],
  ])('does not take the first word of the value for a word of the name: %j', (text, expected) => {
    expect(redactString(text)).toBe(expected);
  });

  it.each([
    'Reset your API key.',
    'the private key is kept safe: ask the owner',
    'API key rotation: scheduled for Monday',
    'Registry key: HKEY_LOCAL_MACHINE',
    'The primary key: user_id',
    'the api and the key: both are needed',
    'access to the key: denied by policy',
    '{"api":"1","key":"2"}',
  ])('leaves text that only mentions a key alone: %j', (text) => {
    expect(redactString(text)).toBe(text);
  });
});

// c-adv 191843 F2 (P0): `password=4937` and `password=FakePrefix\PrivateSuffix987654` kept the whole value, and the end of it, in the audit log:
// a value that was not in quotes was taken only if it had six characters, and ended at a backslash.
describe('redactString, against a password that is short, or that has a backslash in it, and is not in quotes', () => {
  // What a value that is not in quotes may hold besides letters and digits, whatever its name.
  const SPECIALS = [
    '\\',
    '\\\\',
    '/',
    ':',
    '=',
    '.',
    '-',
    '_',
    '!',
    '@',
    '#',
    '$',
    '%',
    '*',
    '(',
    ')',
    '|',
    '~',
  ];

  it.each([
    ['password=4937', 'password=[redacted]'],
    ['PASSWORD: 4937', 'PASSWORD=[redacted]'],
    ['passwd=ab', 'passwd=[redacted]'],
    ['passphrase = x', 'passphrase=[redacted]'],
    ['db.password=1 next', 'db.password=[redacted] next'],
    ['user_password: abc', 'user_password=[redacted]'],
    ['run --password=1234 --verbose', 'run --password=[redacted] --verbose'],
    // What stands after the name of a password is taken for the password, whatever the word is: a password may be any word.
    ['password: n/a', 'password=[redacted]'],
    ['{"user":"bob","password": 4937 }', '{"user":"bob","password=[redacted] }'],
  ])('hides a password of fewer than six characters: %j', (text, expected) => {
    expect(redactString(text)).toBe(expected);
  });

  it.each(['token=abc', 'api_key: 12345', 'secret=few', 'credential: none'])(
    'keeps a short value of a name that is no password: %j',
    (text) => {
      expect(redactString(text)).toBe(text);
    },
  );

  it.each([
    ['a backslash in it', 'password=FakePrefix\\PrivateSuffix987654', 'password=[redacted]'],
    ['a path', 'password=C:\\Users\\bob\\FakeTail987654 next', 'password=[redacted] next'],
    [
      'two backslashes in a row',
      'password=Fake\\\\Private987654 and more',
      'password=[redacted] and more',
    ],
    ['backslashes before it', 'password=\\\\server\\share\\FakeTail987654', 'password=[redacted]'],
    ['a backslash at its end', 'password=abcdefgh\\', 'password=[redacted]'],
    ['nothing but backslashes', 'password=\\\\\\\\ next', 'password=[redacted] next'],
    ['a name of another kind', 'api_key=Fake\\Prefix\\Private987654', 'api_key=[redacted]'],
    ['a mark before it', 'password=[redacted]Fake\\Private987654', 'password=[redacted]'],
  ])(
    'takes a backslash for a part of a value that is not in quotes: %s',
    (_what, text, expected) => {
      expect(redactString(text)).toBe(expected);
    },
  );

  it('ends a value that is not in quotes, and is no password, at the backslash of the quote that ends the string that holds it', () => {
    const held = JSON.stringify({
      body: JSON.stringify({ cmd: 'set api_key=hunter2abcdef', n: 1 }),
    });
    expect(redactString(held)).toBe(
      '{"body":"{\\"cmd\\":\\"set api_key=[redacted]\\",\\"n\\":1}"}',
    );
  });

  it.each([
    ['client_secret=FakeSecret123456,user=bob next', 'client_secret=[redacted],user=bob next'],
    ['token=FakeToken1234567;user=bob', 'token=[redacted];user=bob'],
    ['?api_key=FakeKey1234567&user=bob', '?api_key=[redacted]&user=bob'],
  ])('ends the value of a name that is no password at what ends a field: %j', (text, expected) => {
    expect(redactString(text)).toBe(expected);
  });

  // A password that is not in quotes is as long as the run of what is no space: a comma, a semicolon, an ampersand, a quote or a bracket is
  // as likely to stand in a password as a letter is. What goes with it that is no password is hidden too (the price of a rule that does not guess).
  it.each([
    ['a comma', 'password=Fake,Private987654 next'],
    ['a semicolon', 'password=Fake;Private987654 next'],
    ['an ampersand', 'password=Fake&Private987654 next'],
    ['an apostrophe', "password=it's-Private987654 next"],
    ['a double quote', 'password=Fake"Private987654 next'],
    ['brackets', 'password=Fake]})>Private987654 next'],
    ['the quote of an escape', 'password=Fake\\u0022Private987654 next'],
  ])(
    'takes a password that is not in quotes to the space after it, whatever it has in it: %s',
    (_what, text) => {
      expect(redactString(text)).toBe('password=[redacted] next');
    },
  );

  it.each([
    [
      'a comma',
      'password=Fake987654, api_key=FakeKey1234567',
      'password=[redacted], api_key=[redacted]',
    ],
    ['a semicolon', 'Password=Fake987654; User=bob', 'Password=[redacted]; User=bob'],
    ['two commas', 'password=Fake987654,, next', 'password=[redacted],, next'],
  ])(
    'leaves a comma or a semicolon that ends a password that is not in quotes: %s',
    (_what, text, expected) => {
      expect(redactString(text)).toBe(expected);
    },
  );

  it.each([
    ['password=,', 'password=[redacted]'],
    ['password=;;;', 'password=[redacted]'],
    ['password=, next', 'password=[redacted] next'],
  ])(
    'takes a password that is nothing but commas and semicolons for what it is (c-cor 212413 F1): %j',
    (text, expected) => {
      expect(redactString(text)).toBe(expected);
    },
  );

  it('takes the fields that follow a password in an address, and the quote that ends the string that holds it, for a part of it', () => {
    expect(redactString('https://example.test/login?password=abc&user=bob next')).toBe(
      'https://example.test/login?password=[redacted] next',
    );
    expect(redactString('{"cmd":"set password=hunter2abc","n":1}')).not.toContain('hunter2abc');
  });

  // A line break that JSON writes as `\n` is a backslash and a letter to the redaction, and what a secret may hold is not told by what
  // comes after it: the value goes on, and what is in it that is no secret is lost to the log, not the other way.
  it('takes a value that a line break written as \\n follows as far as the quote or the space after it', () => {
    expect(redactString('{"cmd":"password=hunter2abc\\nnext=1"}')).not.toContain('hunter2abc');
  });

  property(
    'hides all of a value that is not in quotes, whatever it holds besides quotes, spaces and what ends a value',
    (random) => {
      const markers = random.list(
        2,
        4,
        () => `Zq${random.text(6, 9, [...'abcdefghijklmnopqrstuvwxyz0123456789'])}`,
      );
      const name = random.pick([
        'password',
        'passwd',
        'api_key',
        'API key',
        'private key',
        'client_secret',
      ]);
      // A password may hold what ends the value of another name (and a quote, when it does not begin with one).
      const specials = /pass/i.test(name)
        ? [...SPECIALS, ',', ';', '&', "'", '"', '[', ']', '{', '}', '<', '>']
        : SPECIALS;
      const value = markers
        .flatMap((marker) => [marker, ...random.list(0, 2, () => random.pick(specials))])
        .join('');
      const written = `note: ${name}${random.pick(['=', ': ', ' = '])}${value} end`;
      const shown = redactString(written);
      for (const marker of markers) expect(shown, written).not.toContain(marker);
      expect(shown, written).toContain('[redacted]');
      expect(shown.endsWith(' end'), written).toBe(true);
    },
    { runs: 400 },
  );
});

// c-cor 212413 F1 (P0): a password that is nothing but commas and semicolons (`password=;;;`) was taken for no password, and one that begins with
// the word that the redaction writes in the place of a value (`password=[redacted]&PrivateSuffix987654`) was taken for a value that was taken
// already, and what went on from it was left in the text unless it was made of the characters that a value is made of (an ampersand is not one).
// A password is whatever a person types up to the space after it. The marks that the redaction itself leaves in a text are another thing, and
// they are told apart by a character that no text holds: the word `[redacted]` that a person wrote is only a word.
describe('redactString, against a password that is only punctuation, and one that begins with the word of the mark (c-cor 212413 F1)', () => {
  const SUFFIX = 'PrivateSuffix987654';

  it.each([
    'password=[redacted]&',
    'password=[redacted],',
    'password=[redacted];',
    'password=[redacted]}',
    'password=[redacted])',
    'password=[redacted]"',
    'password=[redacted]\\',
  ])(
    'leaves the word of the mark with only what closes or ends a field after it alone, as the marks of a text that was hidden before: %j',
    (text) => {
      expect(redactString(text)).toBe(text);
      expect(redactString(`${text} next`)).toBe(`${text} next`);
    },
  );

  it.each([
    `password=[redacted]&${SUFFIX}`,
    `password=[redacted],${SUFFIX}`,
    `password=[redacted];${SUFFIX}`,
    `password=[redacted]}${SUFFIX}`,
    `password=[redacted])${SUFFIX}`,
    `password=[redacted]"${SUFFIX}`,
    `password=[redacted]'${SUFFIX}`,
    `password=[redacted]\\${SUFFIX}`,
    `password=[redacted]${SUFFIX}`,
    `password=[redacted]&&&${SUFFIX}&&&`,
  ])('hides all of a password that begins with the word of the mark: %j', (text) => {
    expect(redactString(text)).toBe('password=[redacted]');
    expect(redactString(`${text} next`)).toBe('password=[redacted] next');
    expect(redactString(`run --${text} --verbose`)).toBe('run --password=[redacted] --verbose');
  });

  it('ends the value of any other name at the field that follows the word of the mark, as it ends every value', () => {
    expect(redactString('api_key=[redacted]&state=1')).toBe('api_key=[redacted]&state=1');
    expect(redactString(`api_key=[redacted]${SUFFIX}&state=1`)).toBe('api_key=[redacted]&state=1');
  });

  it('is not told a mark by a text that holds the character that the redaction writes its own marks with: it is taken out first', () => {
    expect(redactString(`password=[redacted]\ufdd2&${SUFFIX}`)).toBe('password=[redacted]');
    expect(redactString(`password=\ufdd2[redacted]&${SUFFIX}`)).toBe('password=[redacted]');
    expect(redactString('a\ufdd2b')).toBe('ab');
  });

  // c-sec 233454 F1 (P0): the characters of the readings (the mark, the two quotes of escapes) were taken out of the text as it was written, and then
  // the reading that takes the escapes out made them again from `\ufdd2`, `\ufdd0` and `\ufdd1` of the text: with the name written as an escape too
  // (`\u0070assword`), which the first reading does not match, the mark that was made from the text was trusted, the field after it was shown, and the
  // text came back as it was written. A character that no text holds is not made by an escape: the escape stays as it was written.
  it.each([
    ['the mark', `\\u0070assword=[redacted]\\ufdd2&${SUFFIX}`],
    ['the mark, with capital letters', `\\u0070assword=[redacted]\\uFDD2&${SUFFIX}`],
    ['the mark, in a string in a string', `\\u0070assword=[redacted]\\u005cufdd2&${SUFFIX}`],
    ['the mark, before the word', `\\u0070assword=\\ufdd2[redacted]&${SUFFIX}`],
    ['the quote of a value that an escape opens', `\\u0070assword=\\ufdd0ab\\ufdd0&${SUFFIX}`],
    ['the other quote', `\\u0070assword=\\ufdd1ab\\ufdd1&${SUFFIX}`],
    ['the mark, with the name in a JSON text', `{"\\u0070assword":"[redacted]\\ufdd2&${SUFFIX}"}`],
  ])(
    'hides all of a password that is written with %s as an escape, and not as far as that escape: the escape makes no character of the readings',
    (_what, text) => {
      expect(redactString(text)).not.toContain(SUFFIX);
      expect(redactString(`${text} next`)).not.toContain(SUFFIX);
      expect(redactString(`run --${text} --verbose`)).not.toContain(SUFFIX);
    },
  );

  it('ends the value of any other name that is written with an escape at the field that follows, as it does for the name that is not', () => {
    expect(redactString(`\\u0074oken=[redacted]\\ufdd2&${SUFFIX}`)).toBe(
      redactString(`token=[redacted]\\ufdd2&${SUFFIX}`),
    );
    expect(redactString(`\\u0074oken=[redacted]\\ufdd2&${SUFFIX}`)).not.toBe(
      `\\u0074oken=[redacted]\\ufdd2&${SUFFIX}`,
    );
  });

  it('shows a text that has such an escape in it and no secret as it was written', () => {
    for (const text of ['it is \\ufdd2 fine', 'a \\ufdd0 and \\ufdd1 and \\uFDD2 here']) {
      expect(redactString(text)).toBe(text);
    }
  });

  // The marks that the first reading leaves are read by the second as values that were taken, whatever stands after them: the fields of a
  // JSON text that has a password in quotes and a letter beyond ASCII in it keep their place.
  it('keeps the fields that follow a password in quotes, in a text that has a letter beyond ASCII in it', () => {
    const value = 'FakeCredential123456';
    expect(redactString(`{"password":"${value}","title":"caf\u00e9"}`)).toBe(
      '{"password=[redacted],"title":"caf\u00e9"}',
    );
    expect(redactString(`{"password":"${value}","title":"caf\\u00e9"}`)).toBe(
      '{"password=[redacted],"title":"caf\\u00e9"}',
    );
    expect(redactString(`password="${value}"&title=caf\u00e9 next`)).toBe(
      'password=[redacted]&title=caf\u00e9 next',
    );
  });

  property(
    'hides all of a password that is written after the word of the mark, whatever it holds',
    (random) => {
      const marker = `Zq${random.text(6, 9, [...'abcdefghijklmnopqrstuvwxyz0123456789'])}`;
      const specials = [
        ',',
        ';',
        '&',
        "'",
        '"',
        '[',
        ']',
        '{',
        '}',
        '<',
        '>',
        ')',
        '(',
        '\\',
        '/',
        '!',
        '$',
      ];
      const before = random.list(0, 3, () => random.pick(specials)).join('');
      const after = random.list(0, 3, () => random.pick(specials)).join('');
      const written = `note: password${random.pick(['=', ': ', ' = '])}[redacted]${before}${marker}${after} end`;
      const shown = redactString(written);
      expect(shown, written).not.toContain(marker);
      expect(shown, written).toContain('password=[redacted]');
      expect(shown.endsWith(' end'), written).toBe(true);
    },
    { runs: 300 },
  );
});

// c-adv 191843 F4 (P0): the quoted value that was read for its closing quote as far as 100,000 characters, and the private key that was taken as
// far as 12,000, were ended there, as if the limit were the end of the secret. What is read for its end and has none is all of it.
describe('redactString, against a secret that is longer than what is read to find its end', () => {
  const SUFFIX = 'PrivateSuffix987654';
  const begin = ['-----BEGIN RSA', 'PRIVATE KEY-----'].join(' ');
  const end = ['-----END RSA', 'PRIVATE KEY-----'].join(' ');

  it.each([99_999, 100_000, 100_001, 250_000])(
    'hides a value in quotes of %i characters to the quote that closes it, and keeps what is after it',
    (size) => {
      const written = JSON.stringify({ password: `${'x'.repeat(size)}${SUFFIX}`, user: 'bob' });
      expect(redactString(written)).toBe('{"password=[redacted],"user":"bob"}');
    },
  );

  it.each([
    ['at the end of the text', ''],
    ['and a line after it', '\nnext line'],
  ])(
    'hides all of the line of a value in quotes that is never closed and is longer than what is read, %s',
    (_what, after) => {
      const written = `password="${'x'.repeat(150_000)}${SUFFIX}${after}`;
      expect(redactString(written)).toBe(`password=[redacted]${after}`);
    },
  );

  it.each([12_000, 13_000, 100_000, 1_000_000])(
    'hides a private key of %i characters whole, and not what comes after its end',
    (size) => {
      const block = `${begin}\n${'A'.repeat(size)}${SUFFIX}\n${end}`;
      expect(redactString(`${block}\nthe next step`)).toBe('[redacted]\nthe next step');
    },
  );

  it.each([12_000, 13_000, 100_000, 1_000_000])(
    'hides all that there is after the beginning of a private key of %i characters whose end is cut off',
    (size) => {
      expect(redactString(`note ${begin}\n${'A'.repeat(size)}${SUFFIX}`)).toBe('note [redacted]');
    },
  );

  // c-adv 191843 F3 (P0, not reproduced: the range ended before the PEM pattern took any character, and a version header has dots in it).
  it.each([true, false])(
    'hides the body of the armour of a PGP private key whose header holds a version, the end of the block there: %s',
    (closed) => {
      const pgpBegin = ['-----BEGIN PGP', 'PRIVATE KEY BLOCK-----'].join(' ');
      const pgpEnd = ['-----END PGP', 'PRIVATE KEY BLOCK-----'].join(' ');
      const body = 'FakePrivateKeyBody987654'.repeat(8);
      const written = `${pgpBegin}\nVersion: GnuPG v2.4.5\n\n${body}${closed ? `\n${pgpEnd}` : ''}`;
      expect(redactString(written)).toBe('[redacted]');
    },
  );

  // A string in a string in a string, as deep as the text has them: the quotes of the innermost one stand behind 2^n - 1 backslashes. A name
  // that is no password's is tried too: the value of a password that is not in quotes goes to the next space, and would hide the end of a bound.
  it.each([1, 2, 3, 4, 5, 6, 7].flatMap((levels) => [`password:${levels}`, `api_key:${levels}`]))(
    'hides a value in JSON that is held in strings, however many backslashes its quotes stand behind: %s levels',
    (which) => {
      const [name = 'password', depth = '1'] = which.split(':');
      let wrapped = JSON.stringify({ [name]: SUFFIX, user: 'bob' });
      let nested = wrapped;
      for (let level = 0; level < Number(depth); level += 1) {
        wrapped = JSON.stringify({ body: wrapped });
        nested = JSON.stringify(nested);
      }
      for (const text of [wrapped, nested]) {
        expect(redactString(text), text).not.toContain(SUFFIX);
        expect(redactString(text), text).toContain('[redacted]');
      }
    },
  );

  it('is not made slow by many beginnings of a private key that has no end, or by many blocks that each have one', () => {
    for (const text of [begin.repeat(20_000), `${begin}\nAAAA\n${end}\n`.repeat(5_000)]) {
      const started = performance.now();
      expect(redactString(text)).toContain('[redacted]');
      expect(performance.now() - started).toBeLessThan(4_000);
    }
  });

  it('is not made slow by a value that is not in quotes and has a very long run of backslashes in it, or by many that have a few', () => {
    for (const [text, hidden] of [
      [`password=${'\\'.repeat(500_000)}x`, true],
      ['password=ab\\cd '.repeat(50_000), true],
      [`${'password'.repeat(20_000)}${'\\'.repeat(300_000)}`, false],
    ] as const) {
      const started = performance.now();
      expect(redactString(text).includes('[redacted]')).toBe(hidden);
      expect(performance.now() - started).toBeLessThan(4_000);
    }
  });
});

// c-adv 191843 F4 (P0), the bounds of the names: a name was read for forty characters before its word and forty after it, and a name that was
// longer was not a name, whatever stood after it. What is read for a name is the run of the characters that a name is made of, as long as it is.
describe('redactString, against a name that is longer than what was read of a name', () => {
  const VALUE = 'FakeCredentialForTest987654';

  it.each([
    ['sixty letters before the word', `${'a'.repeat(60)}password`],
    ['sixty characters after the word', `password${'a'.repeat(60)}`],
    [
      'a hundred letters before the word and a hundred characters after it',
      `${'a'.repeat(100)}password${'b_'.repeat(50)}`,
    ],
    ['a hundred thousand characters', `${'a'.repeat(50_000)}token${'b'.repeat(50_000)}`],
    ['nothing but words of names', 'password'.repeat(50_000)],
  ])('hides the value of a credential whose name has %s', (_what, name) => {
    expect(redactString(`${name}=${VALUE} next`)).toBe(`${name}=[redacted] next`);
  });

  it('finds the name that begins inside the end of a name that has no value', () => {
    expect(redactString(`tokenaccess key: ${VALUE}`)).toBe('tokenaccess key=[redacted]');
  });

  it('is not made slow by a long run of words of names, or by many names that have a long rest or a long space after them', () => {
    for (const [text, hidden] of [
      ['password'.repeat(50_000), false],
      [`${'password'.repeat(50_000)}=${VALUE}`, true],
      ['apikey'.repeat(100_000), false],
      ['api key '.repeat(100_000), false],
      ['token.'.repeat(100_000), false],
      ['token '.repeat(100_000), false],
      [`password${'a'.repeat(1_000_000)}`, false],
      [`password${' '.repeat(1_000_000)}`, false],
      [`password${' '.repeat(1_000)}`.repeat(1_000), false],
    ] as const) {
      const started = performance.now();
      expect(redactString(text).includes('[redacted]'), text.slice(0, 24)).toBe(hidden);
      expect(performance.now() - started, text.slice(0, 24)).toBeLessThan(4_000);
    }
  });
});

// c-adv 235415 F1 (P0): `BEARER` hid a credential of twelve characters or more, and no name of a credential was `Authorization`: a Basic credential of a short password (the
// base64 of `ali:pw` is eight characters) and a Bearer token of five went into the audit log whole. The header that carries a credential hides the credential however short it is:
// the scheme stays, for it says what kind of credential it was, and the name and the separator stay as they were written.
describe('redactString, against the header that carries a credential, whatever the length of the credential (c-adv 235415 F1)', () => {
  const BASIC = Buffer.from('ali:pw').toString('base64');

  it.each([
    ['Basic', BASIC],
    ['Bearer', 't0ken'],
    ['bearer', 'T0KEN'],
    ['Token', 'abc'],
    ['ApiKey', 'k'],
    ['Basic', `${BASIC}${BASIC}${BASIC}`],
  ])(
    'hides the credential of an Authorization header of %s, short or long: %j',
    (scheme, credential) => {
      const header = `Authorization: ${scheme} ${credential}`;
      expect(redactString(header)).toBe(`Authorization: ${scheme} [redacted]`);
      expect(redactString(`Proxy-${header}`)).toBe(`Proxy-Authorization: ${scheme} [redacted]`);
      expect(redactString(`authorization=${scheme} ${credential}`)).toBe(
        `authorization=${scheme} [redacted]`,
      );
    },
  );

  it.each([
    [
      `curl -H "Authorization: Bearer t0ken" https://api.example.com/x`,
      `curl -H "Authorization: Bearer [redacted]" https://api.example.com/x`,
    ],
    [
      `curl -H 'Authorization: Basic ${BASIC}' https://api.example.com/x`,
      `curl -H 'Authorization: Basic [redacted]' https://api.example.com/x`,
    ],
    [`{"Authorization": "Bearer t0ken"}`, `{"Authorization": "Bearer [redacted]"}`],
    [`{"authorization":"Basic ${BASIC}","x":1}`, `{"authorization":"Basic [redacted]","x":1}`],
    [`{\\"Authorization\\":\\"Bearer t0ken\\"}`, `{\\"Authorization\\":\\"Bearer [redacted]\\"}`],
    [
      `GET /x HTTP/1.1\nAuthorization: Bearer t0ken\nHost: example.com`,
      `GET /x HTTP/1.1\nAuthorization: Bearer [redacted]\nHost: example.com`,
    ],
    [`Authorization: Bearer t0ken, then retry`, `Authorization: Bearer [redacted] then retry`],
  ])('keeps what stands round the header as it was written: %j', (text, hidden) => {
    expect(redactString(text)).toBe(hidden);
  });

  it.each([
    ['a credential with no scheme', 'Authorization: t0ken', 'Authorization: [redacted]'],
    [
      'a scheme that is not known, and what follows it',
      'Authorization: Foo secret1 secret2',
      'Authorization: [redacted]',
    ],
    [
      'a scheme of several parameters, to the end of the line',
      'Authorization: Digest username="Mufasa", realm="x", nonce="n0nce", response="r3sp0nse"',
      'Authorization: Digest [redacted]',
    ],
  ])('hides %s', (_what, text, hidden) => {
    expect(redactString(text)).toBe(hidden);
  });

  it('hides a credential that is written with escapes, and is not led by the mark that an escape writes', () => {
    expect(redactString(`{\\u0022Authorization\\u0022:\\u0022Bearer t0ken\\u0022}`)).not.toContain(
      't0ken',
    );
    expect(redactString(`\\u0041uthorization: Basic ${BASIC}`)).not.toContain(BASIC);
    expect(redactString(`Authorization: Bearer t0ken\\ufdd2&Suffix987654`)).not.toContain('t0ken');
  });

  it('does not touch the word where it is no header: no colon and no equals sign follow it, or nothing does', () => {
    for (const text of [
      'The Authorization header is described in the docs',
      'Authorization is required for this page',
      'Authorization:',
      'Authorization: ',
      'unauthorized: Bearer is a word',
    ]) {
      expect(redactString(text)).toBe(text);
    }
  });

  it('says the same again of what it said before: it is read once more as it was left', () => {
    for (const text of [
      `Authorization: Bearer t0ken`,
      `Authorization: Basic ${BASIC}`,
      `Authorization: [redacted]`,
    ]) {
      const once = redactString(text);
      expect(redactString(once)).toBe(once);
    }
    expect(redactString('Authorization: Bearer [redacted]')).toBe(
      'Authorization: Bearer [redacted]',
    );
  });
});

// c-cor 003954 F1 (P0) and c-sec 004618 F1 (P0): the header was read from a scheme followed by a space and a credential that ends at a space, a quote or a backslash. The scheme alone
// was taken (and `BEARER` no longer saw it) when a line break, a fold or a quote stood between it and its credential, and the credential stopped at a backslash, so that its end stayed in
// the text: a credential on the line below its scheme, folded as HTTP folds a header, in quotes, or with a backslash in it was written into the audit log.
describe('redactString, against a credential that is folded, quoted or has a backslash in it (c-cor 003954 F1, c-sec 004618 F1)', () => {
  const BASIC = Buffer.from('ali:pw').toString('base64');
  const TWELVE = 'abcdefghijkl';
  // The response of a Digest header with SHA-256 is 64 hexadecimal digits, which no other rule of the redaction takes (`HEX_KEY` takes 32).
  const SHA256 = 'a3f5b7c9d1e3f50718293a4b5c6d7e8f9a0b1c2d3e4f5061728394a5b6c7d8e9';

  it.each([
    ['a line break', `Authorization: Bearer\n${TWELVE}`, `Authorization: Bearer\n[redacted]`],
    ['a short credential below', `Authorization: Bearer\nt0k`, `Authorization: Bearer\n[redacted]`],
    [
      'a carriage return and a line feed',
      `Authorization: Bearer\r\n${TWELVE}`,
      `Authorization: Bearer\r\n[redacted]`,
    ],
    [
      'a fold of HTTP (a line break and a space)',
      `Authorization: Basic\r\n ${BASIC}`,
      `Authorization: Basic\r\n [redacted]`,
    ],
    ['a fold with a tab', `Authorization: Basic\n\t${BASIC}`, `Authorization: Basic\n\t[redacted]`],
    [
      'spaces before the line break',
      `Authorization: Bearer  \n  t0ken`,
      `Authorization: Bearer  \n  [redacted]`,
    ],
  ])('hides the credential that stands below its scheme: %s', (_what, text, hidden) => {
    expect(redactString(text)).toBe(hidden);
    expect(redactString(`Proxy-${text}`)).toBe(`Proxy-${hidden}`);
    expect(redactString(`authorization=${text.slice('Authorization:'.length)}`)).toBe(
      `authorization=${hidden.slice('Authorization:'.length)}`,
    );
  });

  it.each([
    [
      'a fold before the scheme',
      `Authorization:\r\n Bearer t0ken`,
      `Authorization:\r\n Bearer [redacted]`,
    ],
    [
      'a fold before a Basic credential',
      `Authorization:\n\tBasic ${BASIC}`,
      `Authorization:\n\tBasic [redacted]`,
    ],
    [
      'a fold before a credential that has no scheme',
      `Authorization:\r\n t0ken`,
      `Authorization:\r\n [redacted]`,
    ],
    [
      'a fold before the scheme and one after it',
      `Authorization:\r\n Bearer\r\n t0ken`,
      `Authorization:\r\n Bearer\r\n [redacted]`,
    ],
  ])(
    'hides the credential of a header whose value begins on the line below: %s',
    (_what, text, hidden) => {
      expect(redactString(text)).toBe(hidden);
    },
  );

  it.each([
    ['double quotes', `Authorization: Basic "${BASIC}"`, `Authorization: Basic "[redacted]"`],
    ['single quotes', `Authorization: Bearer 't0ken'`, `Authorization: Bearer '[redacted]'`],
    [
      'quotes and a comma after them',
      `Authorization: Bearer "t0ken", retry`,
      `Authorization: Bearer "[redacted]", retry`,
    ],
    [
      'quotes that are escapes',
      `Authorization: Bearer \\u0022t0ken\\u0022`,
      `Authorization: Bearer \\u0022[redacted]\\u0022`,
    ],
    [
      'escaped quotes in a JSON text',
      `{\\"Authorization\\": \\"Basic \\"${BASIC}\\"\\"}`,
      `{\\"Authorization\\": \\"Basic \\"[redacted]\\"\\"}`,
    ],
  ])('hides a credential that is in quotes and keeps the quotes: %s', (_what, text, hidden) => {
    expect(redactString(text)).toBe(hidden);
  });

  it('hides the lines that a scheme with parameters is folded over', () => {
    const folded =
      'Authorization: Digest username="Mufasa",\r\n realm="x",\r\n response="r3sp0nse"\r\nHost: example.com';
    expect(redactString(folded)).toBe('Authorization: Digest [redacted]\r\nHost: example.com');
  });

  // c-cor 014445 F1 (P0): a scheme with parameters (Hawk, Digest, OAuth, AWS4-HMAC-SHA256) read its parameters only after a space or a tab, so a header whose parameters
  // begin on the line below its scheme (a fold) was taken for a scheme alone, and the parameters stayed.
  it.each([
    ['Hawk', 'Authorization: Hawk\r\n mac="FakeMac987"', 'Authorization: Hawk\r\n [redacted]'],
    [
      'Hawk, with a line feed and a tab',
      'Authorization: Hawk\n\tmac="FakeMac987"',
      'Authorization: Hawk\n\t[redacted]',
    ],
    [
      'Digest, with two blanks before the first parameter',
      'Authorization: Digest\r\n  username="Mufasa",\r\n response="FakeMac987"',
      'Authorization: Digest\r\n  [redacted]',
    ],
    [
      'OAuth, of the proxy',
      'Proxy-Authorization: OAuth\n oauth_token="FakeMac987"',
      'Proxy-Authorization: OAuth\n [redacted]',
    ],
    [
      'AWS4-HMAC-SHA256, in three lines',
      'Authorization: AWS4-HMAC-SHA256\r\n Credential=AKIDEXAMPLE/20150830/us-east-1/s3/aws4_request,\r\n SignedHeaders=host;x-amz-date,\r\n Signature=FakeMac987',
      'Authorization: AWS4-HMAC-SHA256\r\n [redacted]',
    ],
    [
      'a value that begins on the line below the name, and a scheme folded again',
      'Authorization:\r\n Hawk\r\n id="FakeId987", mac="FakeMac987"',
      'Authorization:\r\n Hawk\r\n [redacted]',
    ],
    [
      'a text that was wrapped, with nothing before the parameter',
      'Authorization: Hawk\nmac="FakeMac987"',
      'Authorization: Hawk\n[redacted]',
    ],
    [
      'two folds, one of them a line of blanks',
      'Authorization: Digest\r\n \r\n username="x", response="FakeMac987"',
      'Authorization: Digest\r\n \r\n [redacted]',
    ],
  ])(
    'hides the parameters of a scheme that begin on the line below it: %s',
    (_what, text, hidden) => {
      expect(redactString(text)).toBe(hidden);
    },
  );

  it('hides the parameters that stand after blanks and a fold, as it does the parameters on the line of the scheme', () => {
    const out = redactString('Authorization: Hawk  \r\n mac="FakeMac987"');
    expect(out).not.toContain('FakeMac987');
    expect(out).toContain('Authorization: Hawk');
    expect(redactString('Authorization: Digest FakeCred987')).toBe(
      'Authorization: Digest [redacted]',
    );
  });

  it('does not take the line below a scheme for its parameters when it holds none, and does not read past the empty line that ends the headers', () => {
    // A line that a blank begins below a header is a fold of it (c-sec 032628 F1: the credential itself may be folded), and so is hidden, whatever it holds.
    expect(redactString('Authorization: Hawk\r\n  Host: example.com')).toBe(
      'Authorization: [redacted]',
    );
    expect(redactString('headers:\n  Authorization: Digest\n  Host: example.com')).toBe(
      'headers:\n  Authorization: [redacted]\n  Host: example.com',
    );
    expect(redactString('Authorization: Digest\r\n\r\n mac="FakeMac987"')).toBe(
      'Authorization: [redacted]\r\n\r\n mac="FakeMac987"',
    );
  });

  // code review of the phase 5 delta, P0: the response of a Digest header that is folded: below its scheme, before a comma, or inside the quotes of a value.
  it.each([
    [
      'below its scheme',
      `Authorization: Digest\r\n username="alice", algorithm=SHA-256, response="${SHA256}"\r\nHost: example.com`,
      'Authorization: Digest\r\n [redacted]\r\nHost: example.com',
    ],
    [
      'before a comma',
      `Authorization: Digest username="alice"\r\n , response="${SHA256}"\r\nHost: example.com`,
      'Authorization: Digest [redacted]\r\nHost: example.com',
    ],
    [
      'inside the quotes of a value',
      `Authorization: Digest username="alice", response="${SHA256.slice(0, 20)}\r\n ${SHA256.slice(20)}"\r\nHost: example.com`,
      'Authorization: Digest [redacted]\r\nHost: example.com',
    ],
  ])('hides the response of a Digest header that is folded %s', (_what, text, hidden) => {
    expect(redactString(text)).toBe(hidden);
    expect(redactString(text)).not.toContain(SHA256.slice(0, 20));
  });

  it('hides the lines below a scheme with parameters that are indented deeper than its header, and not the lines that stand as far in', () => {
    expect(
      redactString(
        `GET / HTTP/1.1\r\nHost: x\r\nAuthorization: Digest username="x",\r\n , response="${SHA256}"\r\n\t realm="r"\r\nAccept: */*\r\n\r\nbody`,
      ),
    ).toBe(
      'GET / HTTP/1.1\r\nHost: x\r\nAuthorization: Digest [redacted]\r\nAccept: */*\r\n\r\nbody',
    );
    expect(
      redactString(
        'headers:\n  Authorization: Digest username="x",\n    response="FakeMac987"\n  Host: example.com',
      ),
    ).toBe('headers:\n  Authorization: Digest [redacted]\n  Host: example.com');
    expect(
      redactString(
        '  Authorization: Hawk id="x",\n      mac="FakeMac987"\n  Host: example.com\n      deeper: later',
      ),
    ).toBe('  Authorization: Hawk [redacted]\n  Host: example.com\n      deeper: later');
    // A carriage return alone ends a line as well, and a header that does not begin its line is as deep as the line that it is on.
    expect(
      redactString(
        'headers:\r  Authorization: Digest username="x",\r    response="FakeMac987"\r  Host: example.com',
      ),
    ).toBe('headers:\r  Authorization: Digest [redacted]\r  Host: example.com');
    expect(
      redactString(
        'curl -H \'Authorization: Digest username="x",\n  response="FakeMac987"\' https://example.com',
      ),
    ).toBe("curl -H 'Authorization: Digest [redacted]");
  });

  // c-sec 032628 F1 (P0): a credential that is itself folded (HTTP folds a value over lines that a blank begins): Basic and Bearer hid the part of it on the line of the scheme, and the
  // rest of it, on the lines below, stayed in the audit log. The lines that a header is folded over are hidden whatever the scheme (or none) is.
  it.each([
    [
      'a Basic credential',
      'Authorization: Basic YWxp\n OnB3c2VjcmV0\nHost: x',
      'Authorization: Basic [redacted]\nHost: x',
      'OnB3c2VjcmV0',
    ],
    [
      'a Bearer token that is a JWT',
      'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY\n 3ODkwIn0.FakeSig987\nHost: x',
      'Authorization: Bearer [redacted]\nHost: x',
      '3ODkwIn0',
    ],
    [
      'a Bearer token with a 64-hex tail, in three parts, with CRLF and a tab',
      `Authorization: Bearer ${SHA256.slice(0, 8)}\r\n\t${SHA256.slice(8, 40)}\r\n ${SHA256.slice(40)}\r\nHost: x`,
      'Authorization: Bearer [redacted]\r\nHost: x',
      SHA256.slice(40),
    ],
    [
      'the credential of the proxy',
      'Proxy-Authorization: Basic YWxp\n OnB3c2VjcmV0\nHost: x',
      'Proxy-Authorization: Basic [redacted]\nHost: x',
      'OnB3c2VjcmV0',
    ],
    [
      'a scheme that is not known',
      'Authorization: Foo FakeCred987\n FakeTail654\nHost: x',
      'Authorization: [redacted]\nHost: x',
      'FakeTail654',
    ],
    [
      'a value with no scheme',
      'Authorization: FakeCred987\n FakeTail654\nHost: x',
      'Authorization: [redacted]\nHost: x',
      'FakeTail654',
    ],
    [
      'a credential in quotes that is folded',
      'Authorization: Bearer "FakeCred987\n FakeTail654"\nHost: x',
      'Authorization: Bearer "[redacted]\nHost: x',
      'FakeTail654',
    ],
    [
      'blanks after the credential, before the fold',
      'Authorization: Basic YWxp  \n OnB3c2VjcmV0\nHost: x',
      'Authorization: Basic [redacted]\nHost: x',
      'OnB3c2VjcmV0',
    ],
  ])('hides what is left of a folded credential: %s', (_what, text, hidden, tail) => {
    expect(redactString(text)).toBe(hidden);
    expect(redactString(text)).not.toContain(tail);
  });

  it('does not hide what comes after the empty line that ends the headers, or a line that no blank begins, after a credential that is not folded', () => {
    expect(redactString('Authorization: Bearer t0ken\n\n  body of the request')).toBe(
      'Authorization: Bearer [redacted]\n\n  body of the request',
    );
    expect(redactString('Authorization: Bearer t0ken\nHost: x\n  deeper')).toBe(
      'Authorization: Bearer [redacted]\nHost: x\n  deeper',
    );
    expect(redactString('Authorization: Basic YWxpOnB3\r\nAccept: */*')).toBe(
      'Authorization: Basic [redacted]\r\nAccept: */*',
    );
  });

  // c-sec 032628 F2 (P0): a fold that is not deeper than the line of the header was put back with the header's own hidden credential: a tab for the header and a space for the fold, or
  // a fold that is shallower. A line that begins with the very blanks that the header's line begins with is the next header of the block, and only that one is left.
  it.each([
    [
      'a tab for the header and a space for the fold',
      `\tAuthorization: Digest username="alice",\n response="${SHA256}"`,
      '\tAuthorization: Digest [redacted]',
    ],
    [
      'four spaces for the header and one for the fold',
      `    Authorization: Digest username="alice",\n response="${SHA256}"\n    Host: x`,
      '    Authorization: Digest [redacted]\n    Host: x',
    ],
    [
      'two spaces for the header and a tab for the fold',
      '  Authorization: Hawk id="x",\n\tmac="FakeMac987"\n  Host: example.com',
      '  Authorization: Hawk [redacted]\n  Host: example.com',
    ],
    [
      'a credential of a token scheme, a space for the fold and a tab for the header',
      '\tAuthorization: Bearer FakeCred987\n FakeTail654\n\tHost: x',
      '\tAuthorization: Bearer [redacted]\n\tHost: x',
    ],
  ])('hides a fold that is not deeper than the line of the header: %s', (_what, text, hidden) => {
    expect(redactString(text)).toBe(hidden);
    expect(redactString(text)).not.toMatch(/FakeMac987|FakeTail654|a3f5b7c9/);
  });

  // c-cor 042713 F1 (P0): a line that stands as far in as the line of the header was taken for the next header of the block, whatever it held. A value that was wrapped keeps the
  // depth of its line (the tail of a Basic credential, the next parameter of a Digest header), and it went into the audit log: only a line that begins a header ends the fold.
  it.each([
    [
      'the tail of a Basic credential',
      '  Authorization: Basic YWxp\n  OnB3c2VjcmV0',
      '  Authorization: Basic [redacted]',
      'OnB3c2VjcmV0',
    ],
    [
      'the response of a Digest header',
      `  Authorization: Digest username="alice",\n  response="${SHA256}"`,
      '  Authorization: Digest [redacted]',
      SHA256.slice(0, 16),
    ],
    [
      'a Hawk header with a tab for both lines, and the header that follows it',
      '\tAuthorization: Hawk id="x",\n\tmac="FakeMac987"\n\tHost: example.com',
      '\tAuthorization: Hawk [redacted]\n\tHost: example.com',
      'FakeMac987',
    ],
    [
      'a Bearer credential that is wrapped three times',
      '    Authorization: Bearer FakeCred987\n    FakeA111\n    FakeB222\n    FakeC333\n    Host: x',
      '    Authorization: Bearer [redacted]\n    Host: x',
      'FakeC333',
    ],
    [
      'a tail that has a colon in it that no blank follows',
      '  Authorization: ApiKey FakeId111\n  id:FakeSecret987\n  Host: x',
      '  Authorization: ApiKey [redacted]\n  Host: x',
      'FakeSecret987',
    ],
    [
      'a tail that begins with a number and a colon',
      '  Authorization: Bearer FakeCred987\n  12: FakeTail654\n  Host: x',
      '  Authorization: Bearer [redacted]\n  Host: x',
      'FakeTail654',
    ],
    [
      'a line that ends with a carriage return alone',
      '  Authorization: Basic YWxp\r  OnB3c2VjcmV0\r  Host: x',
      '  Authorization: Basic [redacted]\r  Host: x',
      'OnB3c2VjcmV0',
    ],
    [
      'the header of the proxy, and a credential in the header that follows the tail',
      '  Proxy-Authorization: Basic YWxp\n  OnB3c2VjcmV0\n  Authorization: Token FakeTk987',
      '  Proxy-Authorization: Basic [redacted]\n  Authorization: Token [redacted]',
      'OnB3c2VjcmV0',
    ],
    [
      'a line that is blanks and nothing else between the credential and its tail',
      '  Authorization: Basic YWxp\n  \n  OnB3c2VjcmV0',
      '  Authorization: Basic [redacted]',
      'OnB3c2VjcmV0',
    ],
    [
      'a parameter line that has a colon and a blank later in it',
      '  Authorization: Hawk id="x",\n  mac="FakeMac987", ext: a\n  Host: x',
      '  Authorization: Hawk [redacted]\n  Host: x',
      'FakeMac987',
    ],
    [
      'a line that is deeper than the header and looks like one',
      '  Authorization: Basic YWxp\n    tail: FakeTail654\n  Host: x',
      '  Authorization: Basic [redacted]\n  Host: x',
      'FakeTail654',
    ],
    // c-sec 044119 F1 (P0), the same fault: the head of a token that ends the line and its tail on the line below, as far in as the header.
    [
      'a token whose head ends its line, and its tail as far in as the header',
      '  Authorization: Bearer sk-\n  FakeOpaqueCredentialTail789',
      '  Authorization: Bearer [redacted]',
      'FakeOpaqueCredentialTail789',
    ],
  ])(
    'hides a line of a value that was wrapped, and that begins no header of the block: %s',
    (_what, text, hidden, secret) => {
      expect(redactString(text)).toBe(hidden);
      expect(redactString(text)).not.toContain(secret);
    },
  );

  it.each([
    ['a name with a dash', '  Authorization: Basic YWxp\n  Content-Type: application/json'],
    [
      'a name with a digit, a dot and an underscore',
      '  Authorization: Basic YWxp\n  X_Trace.Id2: 7',
    ],
    [
      'a name that is padded to align the colons',
      '  Authorization: Basic YWxp\n  Accept       : */*',
    ],
    ['a tab after the colon', '  Authorization: Basic YWxp\n  Accept:\t*/*'],
    ['no value', '  Authorization: Basic YWxp\n  Accept:'],
  ])('leaves a line that stands as far in as the header and begins a header: %s', (_what, text) => {
    const next = text.split('\n')[1];
    expect(redactString(text)).toBe(`  Authorization: Basic [redacted]\n${next}`);
  });

  // c-cor 032508 F1 (P0): the lines that were not hidden (those of the headers around it) were put back as they were, and the replacement was not read again: a second header
  // of the same block that carries a credential (a Token, a short Basic, another Digest) went into the audit log with its credential.
  it.each([
    [
      'a Token',
      `  Authorization: Digest username="alice",\n    response="${SHA256}"\n  Authorization: Token s3cr3t\n  Host: x`,
      '  Authorization: Digest [redacted]\n  Authorization: Token [redacted]\n  Host: x',
      's3cr3t',
    ],
    [
      'a short Basic',
      '  Authorization: Hawk id="x",\n      mac="FakeMac987"\n  Authorization: Basic YWxpOnB3',
      '  Authorization: Hawk [redacted]\n  Authorization: Basic [redacted]',
      'YWxpOnB3',
    ],
    [
      'another Digest with a response of its own',
      `  Authorization: Digest username="a",\n    response="${SHA256}"\n  Authorization: Digest username="b",\n    response="${SHA256.replaceAll('a', 'b')}"\n  Host: x`,
      '  Authorization: Digest [redacted]\n  Authorization: Digest [redacted]\n  Host: x',
      SHA256.replaceAll('a', 'b').slice(0, 20),
    ],
    [
      'the header of the proxy, behind a header that is not a credential',
      `\tAuthorization: Digest username="a",\n\t response="${SHA256}"\n\tAccept: */*\n\tProxy-Authorization: Bearer t0ken`,
      '\tAuthorization: Digest [redacted]\n\tAccept: */*\n\tProxy-Authorization: Bearer [redacted]',
      't0ken',
    ],
    [
      'three of them in a row',
      'x\n  Authorization: Token one11\n  Authorization: Token two22\n  Authorization: Token thr33',
      'x\n  Authorization: Token [redacted]\n  Authorization: Token [redacted]\n  Authorization: Token [redacted]',
      'thr33',
    ],
    [
      'a header that stands in a fold of the first, which is hidden with it and is not said twice',
      'Authorization: Digest username="a",\n Authorization: Token s3cr3t\nHost: x',
      'Authorization: Digest [redacted]\nHost: x',
      's3cr3t',
    ],
    [
      'a header that stands in a fold of a credential of a token scheme, which is hidden with it and is not said twice',
      'Authorization: Bearer FakeCred987\n Authorization: Token s3cr3t\nHost: x',
      'Authorization: Bearer [redacted]\nHost: x',
      's3cr3t',
    ],
    [
      'a credential that is folded over four lines (the text is read again, and a mark that was left is not a reason to stop at the second)',
      'Authorization: Bearer FakeCred987\n FakeA111\n FakeB222\n FakeC333\nHost: x',
      'Authorization: Bearer [redacted]\nHost: x',
      'FakeC333',
    ],
  ])(
    'reads the headers that stand as far in as a credential again: %s',
    (_what, text, hidden, secret) => {
      expect(redactString(text)).toBe(hidden);
      expect(redactString(text)).not.toContain(secret);
    },
  );

  // The security review and c-sec 020336 F1 (P0): a header that is folded over more than one line before its scheme or before its credential (a line of blanks is a fold, too).
  it.each([
    [
      'before the scheme',
      'Authorization:\r\n \r\n Bearer t0ken',
      'Authorization:\r\n \r\n Bearer [redacted]',
    ],
    [
      'between the scheme and the credential',
      'Authorization: Bearer\r\n \r\n t0ken',
      'Authorization: Bearer\r\n \r\n [redacted]',
    ],
    [
      'of a Basic credential, between the scheme and the credential',
      'Authorization: Basic\r\n \r\n YWxpOnB3',
      'Authorization: Basic\r\n \r\n [redacted]',
    ],
    [
      'of the proxy, behind three of them',
      'Proxy-Authorization: Bearer\r\n \r\n \r\n t0ken\r\nHost: x',
      'Proxy-Authorization: Bearer\r\n \r\n \r\n [redacted]\r\nHost: x',
    ],
    [
      'before and after the scheme, with tabs and line feeds',
      'Authorization:\n\t\n\t Basic\n \n\t YWxpOnB3\nHost: x',
      'Authorization:\n\t\n\t Basic\n \n\t [redacted]\nHost: x',
    ],
  ])('hides a credential that stands behind several folds: %s', (_what, text, hidden) => {
    expect(redactString(text)).toBe(hidden);
  });

  it('does not read a credential that stands behind the empty line that ends the headers', () => {
    expect(redactString('Authorization:\r\n\r\n Bearer t0ken')).toBe(
      'Authorization:\r\n\r\n Bearer t0ken',
    );
    expect(redactString('Authorization: Bearer\r\n\r\nt0ken')).toBe(
      'Authorization: Bearer\r\n\r\nt0ken',
    );
  });

  it.each([
    [
      'a backslash in the middle',
      'Authorization: Bearer FakePrefix\\PrivateSuffix987654',
      'Authorization: Bearer [redacted]',
    ],
    [
      'two backslashes in a row',
      'Authorization: Basic ab\\\\cd',
      'Authorization: Basic [redacted]',
    ],
    ['a backslash at the end', 'Authorization: Bearer t0ken\\', 'Authorization: Bearer [redacted]'],
    [
      'no scheme and two backslashes',
      'Authorization: Fake\\Prefix\\Suffix',
      'Authorization: [redacted]',
    ],
    [
      'a scheme that is not known, words and a backslash',
      'Authorization: Foo sec\\ret and more',
      'Authorization: [redacted]',
    ],
  ])('hides all of a credential that is written with %s', (_what, text, hidden) => {
    expect(redactString(text)).toBe(hidden);
  });

  it.each([
    ['a space', 'Bearer\\u0020TOKEN987'],
    ['a tab', 'Bearer\\u0009TOKEN987'],
    ['a line break', 'Bearer\\u000aTOKEN987'],
    ['a space that does not break', 'Basic\\u00a0TOKEN987'],
    ['a space after a space', 'Bearer \\u0020TOKEN987'],
  ])(
    'hides a credential after a scheme that is followed by an escape that is %s',
    (_what, value) => {
      for (const text of [
        `Authorization: ${value}`,
        `Proxy-Authorization: ${value}`,
        `{"Authorization":"${value}"}`,
      ]) {
        expect(redactString(text), text).not.toContain('TOKEN987');
      }
    },
  );

  it('ends a credential at the escaped quote that closes it, and not at any other backslash', () => {
    expect(redactString('{\\"Authorization\\":\\"Bearer ab\\cd\\",\\"x\\":1}')).toBe(
      '{\\"Authorization\\":\\"Bearer [redacted]\\",\\"x\\":1}',
    );
    expect(redactString("{\\'Authorization\\':\\'Bearer ab\\cd\\',\\'x\\':1}")).toBe(
      "{\\'Authorization\\':\\'Bearer [redacted]\\',\\'x\\':1}",
    );
  });

  it('is not led to a word by a scheme that has no credential: a blank line after it ends the header', () => {
    expect(redactString('Authorization: Bearer\n\nSee the docs')).toBe(
      'Authorization: Bearer\n\nSee the docs',
    );
    expect(redactString('Authorization: Basic \n\nSee the docs')).toBe(
      'Authorization: Basic \n\nSee the docs',
    );
    // What `BEARER` hid before (a long token under a blank line) is still hidden.
    expect(redactString(`Authorization: Bearer\n\n${TWELVE}`)).not.toContain(TWELVE);
  });

  it('takes a credential that begins with a word of a scheme and no space as a credential with no scheme', () => {
    expect(redactString('Authorization: Token-abc123')).toBe('Authorization: [redacted]');
    expect(redactString('Authorization: Bearer_abc123 and more')).toBe('Authorization: [redacted]');
  });

  it.each([
    ['a line separator', '\u2028'],
    ['a paragraph separator', '\u2029'],
    ['an Ogham space mark', '\u1680'],
  ])('hides a credential that is set apart from its scheme, or its name, by %s', (_what, space) => {
    for (const text of [
      `Authorization: Bearer${space}TOKEN987`,
      `Authorization: Basic ${space}TOKEN987`,
      `Authorization:${space}Bearer TOKEN987`,
      `Proxy-Authorization${space}: Bearer TOKEN987`,
      `Authorization: Digest${space}username="TOKEN987"`,
    ]) {
      expect(redactString(text), JSON.stringify(text)).not.toContain('TOKEN987');
    }
  });

  it('hides a credential below its scheme when the line break is a carriage return alone, as it does with a line feed', () => {
    expect(redactString('Authorization: Bearer\rTOKEN987')).toBe(
      'Authorization: Bearer\r[redacted]',
    );
    expect(redactString('Authorization: Basic \r TOKEN987')).toBe(
      'Authorization: Basic \r [redacted]',
    );
    expect(redactString('Authorization:\r\n Bearer\rTOKEN987')).toBe(
      'Authorization:\r\n Bearer\r[redacted]',
    );
  });

  it('keeps the lines below a scheme with parameters that are no parameters of it, and the line that follows a name with no value', () => {
    expect(
      redactString(
        'headers:\n  Authorization: Digest username="x"\n  Host: example.com\n  Accept: */*',
      ),
    ).toBe('headers:\n  Authorization: Digest [redacted]\n  Host: example.com\n  Accept: */*');
    expect(redactString('Authorization:\nSomething else')).toBe('Authorization:\nSomething else');
  });

  it('says the same again of what it said before', () => {
    for (const text of [
      `Authorization: Bearer\n${TWELVE}`,
      `Authorization:\r\n Basic ${BASIC}`,
      `Authorization: Basic "${BASIC}"`,
      'Authorization: Bearer FakePrefix\\PrivateSuffix987654',
      'Authorization: Digest username="Mufasa",\r\n response="r3sp0nse"',
      'Authorization: Hawk\r\n mac="FakeMac987"',
      'Authorization: Hawk\nmac="FakeMac987"',
      `Authorization: Digest\r\n username="alice", response="${SHA256}"\r\nHost: example.com`,
      'Authorization:\r\n \r\n Bearer t0ken',
      'headers:\n  Authorization: Digest username="x",\n    response="FakeMac987"\n  Host: example.com',
    ]) {
      const once = redactString(text);
      expect(redactString(once), text).toBe(once);
    }
  });

  it('is not made slow by a very long run of spaces or of folds after the name or after the scheme', () => {
    for (const text of [
      `Authorization: Bearer${' '.repeat(100_000)}"`,
      `Authorization:${'\n '.repeat(50_000)}`,
      `Authorization:${' \r\n'.repeat(50_000)}`,
      `Authorization: Bearer${'\n '.repeat(50_000)}`,
      `Authorization: Hawk${'\r\n '.repeat(50_000)}mac=x`,
      `Authorization: Hawk${'\r\n '.repeat(50_000)}zzz`,
      `Authorization: Digest x${'\r\n y'.repeat(50_000)}`,
      `Authorization: Digest a=b${'\r\n  '.repeat(50_000)}`,
      `    Authorization: Digest a=b${'\r\n      c=d'.repeat(50_000)}\r\n    Host: x`,
      `Authorization: Bearer ${'\\'.repeat(200_000)}`,
      'Authorization: '.repeat(50_000),
    ]) {
      const started = performance.now();
      redactString(text);
      expect(performance.now() - started).toBeLessThan(4_000);
    }
  });
});

// c-adv 044757 F1 (P0): the body of a block scalar of YAML (`password: |` and the lines that are indented under it) was left in the text, and the audit log wrote it with the
// instruction of the task: `valueEnd` took the indicator for the password.
describe('redactString, against the body of a block scalar of YAML (c-adv 044757 F1)', () => {
  const BODY = '  FakeSecretPartA\n  FakeSecretPartB';

  it.each(['|', '|-', '|+', '>', '>-', '>+'])(
    'hides the body of the block that `%s` opens under a password',
    (style) => {
      const text = `Type this configuration:\npassword: ${style}\n${BODY}`;
      expect(redactString(text)).toBe('Type this configuration:\npassword=[redacted]');
    },
  );

  it.each(['|2', '|2-', '|+1', '>-2', '|  # a comment', '|-\t', '>   # FakeComment'])(
    'hides the body of a block whose header is written `%s`: an indentation, a way to keep its end, blanks, a comment',
    (header) => {
      expect(redactString(`password: ${header}\n${BODY}`)).toBe('password=[redacted]');
      // A name whose value has to be six characters has nothing but the header to say that this is a block: it is read as one, and not as a value that is too short.
      expect(redactString(`api_key: ${header}\n${BODY}`)).toBe('api_key=[redacted]');
    },
  );

  it.each(['api_key', 'secret', 'token', 'client_secret', 'access-token', 'pin', 'passcode'])(
    'hides the body of a block under the name %s, as under a password',
    (name) => {
      expect(redactString(`${name}: |\n${BODY}`)).toBe(`${name}=[redacted]`);
    },
  );

  it('ends the body at the first line that is not as far in as it, and keeps what follows', () => {
    expect(redactString(`password: |\n${BODY}\nnext: kept\n  deeper: kept`)).toBe(
      'password=[redacted]\nnext: kept\n  deeper: kept',
    );
    expect(redactString(`db:\n  password: |\n      A\n      B\n  user: bob`)).toBe(
      'db:\n  password=[redacted]\n  user: bob',
    );
    expect(redactString('- password: |\n    A\n    B\n- other: kept')).toBe(
      '- password=[redacted]\n- other: kept',
    );
    expect(redactString('- password: |\n    A\n    B\n  user: bob')).toBe(
      '- password=[redacted]\n  user: bob',
    );
  });

  it('goes on over the empty lines and the lines of blanks that stand inside the body, and does not take those that end it', () => {
    expect(redactString('password: |\n  A\n\n  \n  B\n\nnext: kept')).toBe(
      'password=[redacted]\n\nnext: kept',
    );
    expect(redactString('password: |\n  A\n   \nnext: kept')).toBe(
      'password=[redacted]\n   \nnext: kept',
    );
  });

  it('reads a line break of Windows, and a carriage return alone, as one that ends a line', () => {
    expect(redactString('password: |\r\n  A\r\n  B\r\nnext: kept')).toBe(
      'password=[redacted]\r\nnext: kept',
    );
    expect(redactString('password: |\r  A\r  B\rnext: kept')).toBe(
      'password=[redacted]\rnext: kept',
    );
  });

  it('hides the indicator alone when no body comes after it, for a password, and nothing for another name: there is nothing in it', () => {
    expect(redactString('password: |\nnext: kept')).toBe('password=[redacted]\nnext: kept');
    expect(redactString('password: >-')).toBe('password=[redacted]');
    expect(redactString('token: |\nnext: kept')).toBe('token: |\nnext: kept');
    expect(redactString('api_key: >')).toBe('api_key: >');
  });

  it('does not take a body for a block under a name that is followed by an equals sign: it is a block of YAML', () => {
    expect(redactString('password=|\n  kept')).toBe('password=[redacted]\n  kept');
  });

  it('reads the block of a second name that stands in the first, and the names after it', () => {
    expect(
      redactString('password: |\n  token: FakeInnerToken987\n  more\napi_key: FakeApiKey987654'),
    ).toBe('password=[redacted]\napi_key=[redacted]');
  });

  it('is not made slow by a long body, or by many blocks', () => {
    for (const text of [
      `password: |\n${'  FakeSecretLine\n'.repeat(100_000)}next: kept`,
      'password: |\n  x\n'.repeat(50_000),
      `password: |\n${'\n'.repeat(100_000)}  x`,
      `password: |${' \n'.repeat(100_000)}`,
    ]) {
      const started = performance.now();
      redactString(text);
      expect(performance.now() - started).toBeLessThan(4_000);
    }
  });
});

// c-cor 063705 F2 (P0): a node of YAML may have an anchor and a tag before its scalar (`password: &cred |`, `password: !!str "two words"`). The anchor was taken for the password, and the scalar after it,
// a block, a value in quotes or a word, was left in the text, and the audit log wrote it with the instruction of the task.
describe('redactString, against the anchor and the tag of a node of YAML (c-cor 063705 F2)', () => {
  const BODY = '  FakeSecretPartA\n  FakeSecretPartB';

  it.each([
    ['an anchor', '&cred'],
    ['a tag', '!!str'],
    ['the tag of a binary', '!!binary'],
    ['a local tag', '!secret'],
    ['a tag that is written out', '!<tag:yaml.org,2002:str>'],
    ['an anchor and a tag', '&cred !!str'],
    ['a tag and an anchor', '!!str &cred'],
    ['an anchor that is a mark alone', '&'],
    ['two blanks after it', '&cred  '],
  ])('hides the body of a block that has %s before its indicator', (_what, properties) => {
    for (const style of ['|', '|-', '>', '>+', '|2']) {
      const header = `${properties} ${style}`;
      expect(redactString(`password: ${header}\n${BODY}`), header).toBe('password=[redacted]');
      // A name whose value has to be six characters has nothing but the header to say that this is a block.
      expect(redactString(`api_key: ${header}\n${BODY}`), header).toBe('api_key=[redacted]');
    }
  });

  it.each([
    ['a value in double quotes', '!!str "two words FakeSecretTail"'],
    ['a value in single quotes', "&cred 'two words FakeSecretTail'"],
    ['a value in quotes after an anchor and a tag', '&cred !!str "two words FakeSecretTail"'],
    ['a word', '&cred FakeSecretTail987'],
    ['a word after a tag', '!!str FakeSecretTail987'],
  ])('hides a scalar that is %s after the properties of its node', (_what, value) => {
    expect(redactString(`password: ${value}`)).toBe('password=[redacted]');
    expect(redactString(`api_key: ${value}`)).toBe('api_key=[redacted]');
    expect(redactString(`Type this:\npassword: ${value}\nnext: kept`)).toBe(
      'Type this:\npassword=[redacted]\nnext: kept',
    );
  });

  it.each([
    ['a tag', 'api_key: !!str\n  FakeApiKey987654', 'api_key=[redacted]'],
    [
      'an anchor',
      'secret: &cred\n  FakeSecretValue987\nnext: kept',
      'secret=[redacted]\nnext: kept',
    ],
    [
      'a tag, with a line break of Windows',
      'api_key: !!str\r\n  FakeApiKey987654\r\nnext: kept',
      'api_key=[redacted]\r\nnext: kept',
    ],
    ['a tag, with a carriage return', 'api_key: !!str\r  FakeApiKey987654', 'api_key=[redacted]'],
    [
      'an anchor, over more than one line',
      'token: &cred\n  FakeTokenPartA\n    FakeTokenPartB\nnext: kept',
      'token=[redacted]\nnext: kept',
    ],
    [
      'an anchor and a block, which begins on the next line',
      'password:\n  &cred |\n    FakeSecretPartA\n    FakeSecretPartB\nnext: kept',
      'password=[redacted]\nnext: kept',
    ],
  ])('hides the scalar that stands on the lines below %s', (_what, text, expected) => {
    expect(redactString(text)).toBe(expected);
  });

  it('keeps what is not the value: the next key, the lines that are not deeper, and a name that has no secret', () => {
    expect(redactString(`password: &cred |\n${BODY}\nnext: kept\n  deeper: kept`)).toBe(
      'password=[redacted]\nnext: kept\n  deeper: kept',
    );
    expect(redactString('user: &anchor bob\npassword: x1y2z3\nnext: kept')).toBe(
      'user: &anchor bob\npassword=[redacted]\nnext: kept',
    );
    // A value in quotes ends at its quote, and the lines that are deeper than its name are not a part of it.
    expect(redactString('password: &cred "two words"\n  extra: kept')).toBe(
      'password=[redacted]\n  extra: kept',
    );
    // The properties and nothing after them: there is no scalar, and what a password name is given is hidden as it was.
    expect(redactString('password: &cred\nnext: kept')).toBe('password=[redacted]\nnext: kept');
    expect(redactString('api_key: !!str\nnext: kept')).toBe('api_key: !!str\nnext: kept');
    // The properties are of YAML, which has a colon: a name that is followed by an equals sign has its first word for its value, as it had.
    expect(redactString('password=&cred |\n  kept')).toBe('password=[redacted] |\n  kept');
    expect(redactString('password=!Pa55 and more')).toBe('password=[redacted] and more');
  });

  it.each(['!Passw0rd', '&Secret99x', '!!!!!!!!', '&&&&&&&&', '!Pa55 w0rd'])(
    'still hides a password that begins with a mark of YAML: %s',
    (value) => {
      for (const text of [`password: ${value}`, `my password: ${value} is for the wifi`]) {
        expect(redactString(text), text).not.toMatch(/Passw0rd|Secret99x|!!!!|&&&&|Pa55/);
      }
    },
  );

  it('is not made slow by many properties, or many names with them', () => {
    for (const text of [
      `password: ${'&a '.repeat(50_000)}|\n  x`,
      `password: ${'!x '.repeat(50_000)}`,
      'password: &a |\n  x\n'.repeat(30_000),
      'api_key: !!str\n  x\n'.repeat(30_000),
    ]) {
      const started = performance.now();
      redactString(text);
      expect(performance.now() - started).toBeLessThan(4_000);
    }
  });
});

describe('redactString, against a value of YAML that goes on over the lines below it', () => {
  it.each([
    [
      'a plain value and one line deeper',
      'password: hunter2\n  FakeTailLine',
      'password=[redacted]',
    ],
    [
      'a plain value and lines deeper, then the next key',
      'password: hunter2\n  FakeTail\n    deeper\nnext: kept',
      'password=[redacted]\nnext: kept',
    ],
    [
      'a plain value that begins on the next line',
      'password:\n  hunter2\n  FakeTail\nnext: kept',
      'password=[redacted]\nnext: kept',
    ],
    [
      'a plain value in a list item, and its sibling key',
      '- password: hunter2\n    FakeTail\n  user: bob',
      '- password=[redacted]\n  user: bob',
    ],
    [
      'a plain value with blanks after it',
      'password: hunter2   \n  FakeTail\nnext: kept',
      'password=[redacted]\nnext: kept',
    ],
    [
      'a secret that is not a password',
      'api_key: FakeApiKey987654\n  FakeTail\nnext: kept',
      'api_key=[redacted]\nnext: kept',
    ],
    [
      'a line that is one blank deeper than the name',
      'password: hunter2\n FakeTail\nnext: kept',
      'password=[redacted]\nnext: kept',
    ],
  ])('hides %s', (_what, text, expected) => {
    expect(redactString(text)).toBe(expected);
  });

  it.each([
    ['a line as far in as the name', 'password: hunter2\nuser: bob\nnext: kept'],
    ['a line that is not as far in as the name', '  password: hunter2\n user: bob'],
    ['an equals sign', 'password=hunter2\n  kept'],
    ['a value in quotes that is closed', 'password: "hunter2"\n  kept'],
    ['a value after which the line goes on', 'password: hunter2 and the rest\n  kept'],
  ])('keeps the line below, for %s', (_what, text) => {
    const hidden = redactString(text);
    expect(hidden.split('\n').slice(1).join('\n')).toBe(text.split('\n').slice(1).join('\n'));
  });

  it('is not made slow by many values that are each followed by lines that are deeper', () => {
    for (const text of [
      'password: x\n  y\n'.repeat(50_000),
      `password: x\n${'  y\n'.repeat(100_000)}`,
      `${'  password: x\n'.repeat(50_000)}`,
    ]) {
      const started = performance.now();
      redactString(text);
      expect(performance.now() - started).toBeLessThan(4_000);
    }
  });
});

// c-sec 070956 F1 (P0): the lines of the value of a key are the ones that are deeper than the key, and the key was taken to begin at the word that names the secret and not at its first
// character: a key in quotes (`"password": |`) began after its quote and a key of several words (`database password: |`) after its first, so that a body that stood one blank in, or two, was
// not deeper than that and was left in the text, and the audit log wrote it with the instruction of the task.
describe('redactString, against the column of the key of YAML (c-sec 070956 F1)', () => {
  it.each([
    ['a key in double quotes', '"password": |\n FakeSecretBody987654', '"password=[redacted]'],
    ['a key in single quotes', "'password': |\n FakeSecretBody987654", "'password=[redacted]"],
    [
      'a key in quotes whose name is not a password',
      '"api_key": >-\n FakeSecretBody987654',
      '"api_key=[redacted]',
    ],
    [
      'a key in quotes with a plain value that goes on',
      '"password": hunter2\n FakeSecretTail987',
      '"password=[redacted]',
    ],
    [
      'a key in quotes, a body over more than one line',
      '"password": |\n FakeSecretPartA\n   FakeSecretPartB\n FakeSecretPartC',
      '"password=[redacted]',
    ],
    ['a key of two words', 'my password: |\n  FakeSecretBody987654', 'my password=[redacted]'],
    [
      'a key of three words',
      'the database password: |\n  FakeSecretBody987654',
      'the database password=[redacted]',
    ],
    [
      'a key of words with a plain value that goes on',
      'database password: hunter2\n  FakeSecretTail987',
      'database password=[redacted]',
    ],
    [
      'a key of words in quotes',
      '"my password": |\n FakeSecretBody987654',
      '"my password=[redacted]',
    ],
    [
      'a key in quotes in a list',
      '- "password": |\n   FakeSecretBody987654',
      '- "password=[redacted]',
    ],
    [
      'a key in quotes in a list in a list',
      '- - "password": |\n     FakeSecretBody987654',
      '- - "password=[redacted]',
    ],
    [
      'a key in quotes below the key that holds it',
      'db:\n  "password": |\n   FakeSecretBody987654',
      'db:\n  "password=[redacted]',
    ],
    [
      'a key in quotes, with a line break of Windows',
      '"password": |\r\n FakeSecretBody987654\r\nnext: kept',
      '"password=[redacted]\r\nnext: kept',
    ],
    [
      'a name that begins with a dash that is no mark of a list',
      '-password: |\n FakeSecretBody987654',
      '-password=[redacted]',
    ],
  ])('hides the lines of the value under %s', (_what, text, expected) => {
    expect(redactString(text)).toBe(expected);
  });

  it.each([
    [
      'a key in quotes',
      '"password": |\n FakeSecretBody987654\n"next": kept\n deeper: kept',
      '"password=[redacted]\n"next": kept\n deeper: kept',
    ],
    [
      'a key of words',
      'my password: |\n  FakeSecretBody987654\nnext: kept',
      'my password=[redacted]\nnext: kept',
    ],
    [
      'a key in quotes in a list, and its sibling',
      '- "password": |\n   FakeSecretBody987654\n  "user": bob',
      '- "password=[redacted]\n  "user": bob',
    ],
    [
      'a key in quotes that has a value of its own line',
      '  "password": hunter2\n "user": bob',
      '  "password=[redacted]\n "user": bob',
    ],
    [
      'a key in quotes after a line that ends with a line break',
      'x: y\n  "password": |\n   FakeSecretBody987654\n  "user": bob',
      'x: y\n  "password=[redacted]\n  "user": bob',
    ],
    [
      'a key in quotes after a line that ends with a carriage return alone',
      'x: y\r  "password": |\r   FakeSecretBody987654\r  "user": bob',
      'x: y\r  "password=[redacted]\r  "user": bob',
    ],
  ])(
    'ends the value at the first line that is not deeper than the key: %s',
    (_what, text, expected) => {
      expect(redactString(text)).toBe(expected);
    },
  );

  it('keeps what is not the value of a name that has no secret, however the key is written', () => {
    expect(redactString('"user": |\n FakeBody987654\n"next": kept')).toBe(
      '"user": |\n FakeBody987654\n"next": kept',
    );
    expect(redactString('my notes: |\n  FakeBody987654')).toBe('my notes: |\n  FakeBody987654');
  });
});

// c-sec 070956 F2 (P0): YAML lets a comment stand between a key and its scalar, and the scalar is on the lines below it. A comment after the anchor of a node (`api_key: &cred # where it came
// from`) was not a property and the properties stopped before it, and the comment was read as the value: the scalar below was left in the text. The same for a comment right after the colon,
// and for comments of a line of their own between the key and the scalar, whatever their depth.
describe('redactString, against a comment between the key of YAML and its value (c-sec 070956 F2)', () => {
  const SCALARS: ReadonlyArray<readonly [string, string]> = [
    ['a plain scalar', '  FakeSecretValue987654'],
    ['a value in quotes', '  "FakeSecret Value987654"'],
    ['a block', '  |\n  FakeSecretBlockA\n  FakeSecretBlockB'],
    ['a plain scalar over two lines', '  FakeSecretPartA\n    FakeSecretPartB'],
  ];
  const HEADS = [
    'api_key: &cred # a note',
    'api_key: !!str # a note',
    'api_key: &cred !!str # a note',
    'api_key: # a note',
    'password: &cred # a note',
    'password: # a note',
    '"api_key": &cred # a note',
    'api_key: &cred\t# a note',
    'api_key: &cred #a note',
    'api_key: &cred # a note # and another',
  ];

  it.each(HEADS.flatMap((head) => SCALARS.map(([what, scalar]) => [head, what, scalar] as const)))(
    'hides the scalar below `%s`, when it is %s',
    (head, _what, scalar) => {
      for (const text of [`${head}\n${scalar}`, `Type this:\n${head}\n${scalar}\nnext: kept`]) {
        const hidden = redactString(text);
        expect(hidden).not.toContain('FakeSecret');
        expect(hidden).toContain('[redacted]');
      }
      expect(
        redactString(`Type this:\n${head}\n${scalar}\nnext: kept`).endsWith('\nnext: kept'),
      ).toBe(true);
    },
  );

  it.each([
    [
      'a comment of a line of its own, as far in as the scalar',
      'api_key: &cred\n  # a note\n  FakeSecretValue987654',
    ],
    [
      'a comment of a line of its own, deeper than the scalar',
      'api_key: &cred\n      # a note\n  FakeSecretValue987654',
    ],
    [
      'a comment of a line of its own, at the left margin',
      'api_key: &cred\n# a note\n  FakeSecretValue987654',
    ],
    [
      'comments of lines of their own, at any depth, and an empty line',
      'api_key: &cred\n# a\n\n    # b\n  FakeSecretValue987654',
    ],
    [
      'a comment after the colon and a comment of a line of its own',
      'api_key: # a note\n# another\n  FakeSecretValue987654',
    ],
    ['a comment after the colon of a password', 'password: # a note\n  FakeSecretValue987654'],
    [
      'a comment of a line of its own after the colon of a password',
      'password:\n# a note\n  FakeSecretValue987654',
    ],
    [
      'a comment, with a line break of Windows',
      'api_key: &cred # a note\r\n# another\r\n  FakeSecretValue987654',
    ],
    ['a comment, with a carriage return', 'api_key: &cred # a note\r  FakeSecretValue987654'],
    ['a key in quotes in a list', '- "api_key": &cred # a note\n    FakeSecretValue987654'],
    [
      'properties and a comment right after the colon',
      'api_key:&cred # a note\n  FakeSecretValue987654',
    ],
  ])('hides the scalar below %s', (_what, text) => {
    const hidden = redactString(text);
    expect(hidden).not.toContain('FakeSecret');
    expect(hidden).toContain('[redacted]');
    expect(redactString(`${text}\nnext: kept`).endsWith('\nnext: kept')).toBe(true);
  });

  // c-cor 073139 F1 (P0): the same fault, found again by another reviewer, with the strings of its report.
  it.each([
    ['password: &cred # note\n  FakeSecretValue987\nnext: kept', 'password=[redacted]\nnext: kept'],
    ['password: # note\n  hunter2\nnext: kept', 'password=[redacted]\nnext: kept'],
    ['api_key: !!str # note\n  |\n    FakeApiKey987654', 'api_key=[redacted]'],
  ])(
    'hides the secret below the comment in the strings of the second report: %j',
    (text, expected) => {
      expect(redactString(text)).toBe(expected);
    },
  );

  it('takes the comment with the value: a comment that is a secret is not left behind', () => {
    expect(redactString('password: # FakeSecretNote987\n  FakeSecretValue987654')).toBe(
      'password=[redacted]',
    );
    expect(redactString('api_key: &cred # FakeSecretNote987\n  FakeSecretValue987654')).toBe(
      'api_key=[redacted]',
    );
  });

  it('hides a comment that is all of the value of a password, as it did', () => {
    expect(redactString('password: #FakeSecretNote987')).toBe('password=[redacted]');
    expect(redactString('password: &cred #FakeSecretNote987')).toBe('password=[redacted]');
    expect(redactString('password: #FakeSecretNote987\nnext: kept')).toBe(
      'password=[redacted]\nnext: kept',
    );
  });

  it('keeps what is not the value: no scalar below, the next key, a name that has no secret', () => {
    expect(redactString('api_key: &cred # a note\nnext: kept')).toBe(
      'api_key: &cred # a note\nnext: kept',
    );
    expect(redactString('api_key: # a note\nnext: kept')).toBe('api_key: # a note\nnext: kept');
    expect(redactString('api_key: &cred # a note\n# another\nnext: kept')).toBe(
      'api_key: &cred # a note\n# another\nnext: kept',
    );
    expect(redactString('api_key: # set it in the environment')).toBe(
      'api_key: # set it in the environment',
    );
    expect(redactString('  api_key: &cred # a note\n  next: kept')).toBe(
      '  api_key: &cred # a note\n  next: kept',
    );
    expect(redactString('user: &cred # a note\n  bob12345')).toBe(
      'user: &cred # a note\n  bob12345',
    );
    // A hash that no blank stands before is a character of the value, and not a comment.
    expect(redactString('password:#FakeSecretNote987\nnext: kept')).toBe(
      'password=[redacted]\nnext: kept',
    );
    // A key that is not at the left margin: the lines that are as far in as the key are its siblings, and are not below its properties.
    expect(redactString('  api_key: !!str\n  next: kept')).toBe('  api_key: !!str\n  next: kept');
    expect(redactString('db:\n  password: &cred\n  user: bob')).toBe(
      'db:\n  password=[redacted]\n  user: bob',
    );
  });

  it('is not made slow by many comments, or many names that have them', () => {
    for (const text of [
      'api_key: &a # c\n  x\n'.repeat(30_000),
      `api_key: &a\n${'# c\n'.repeat(100_000)}  x`,
      `api_key: # c\n${'  # c\n'.repeat(100_000)}  x`,
      'password: # c\n'.repeat(50_000),
    ]) {
      const started = performance.now();
      redactString(text);
      expect(performance.now() - started).toBeLessThan(4_000);
    }
  });
});

// c-sec 082655 F2 (P0): a comment of a line of its own between the header of a block scalar and its body, at the left margin: the line that is not deeper than the key ended the lines of the body, and the body was left (and for a name
// whose value has to be six characters, `api_key: |` had no value at all, so that nothing was hidden). A comment that is not deeper than the key is no part of the body and no end of it; one that is deeper is a line of the body, which
// may begin with a hash as a secret may.
describe('redactString, against a comment between the header of a block scalar of YAML and its body (c-sec 082655 F2)', () => {
  const BODY = '  FakeSecretBodyA\n  FakeSecretBodyB';
  const HEADERS = ['|', '|-', '|+', '>', '>-', '|2', '|  # a comment'];
  const PROPERTIES = ['', '&cred ', '!!str ', '&cred !!str '];
  const NAMES = ['password', 'api_key'];

  it.each(
    NAMES.flatMap((name) =>
      PROPERTIES.flatMap((properties) =>
        HEADERS.map((header) => [name, properties, header] as const),
      ),
    ),
  )(
    'hides the body of `%s: %s%s` below a comment at the left margin',
    (name, properties, header) => {
      const head = `${name}: ${properties}${header}`;
      for (const text of [
        `${head}\n# a note\n${BODY}`,
        `Type this:\n${head}\n# a note\n${BODY}\nnext: kept`,
      ]) {
        const hidden = redactString(text);
        expect(hidden).not.toContain('FakeSecret');
        expect(hidden).toContain(`${name}=[redacted]`);
      }
      expect(
        redactString(`Type this:\n${head}\n# a note\n${BODY}\nnext: kept`).endsWith('\nnext: kept'),
      ).toBe(true);
    },
  );

  it.each([
    [
      'the string of the report, for a password',
      'password: |\n# note\n  FakeSecretBody987654',
      'password=[redacted]',
    ],
    [
      'the string of the report, for a key',
      'api_key: |\n# note\n  FakeSecretBody987654',
      'api_key=[redacted]',
    ],
    [
      'several comments and an empty line',
      'password: |\n# a\n\n# b\n  FakeSecretBody987654',
      'password=[redacted]',
    ],
    [
      'a line break of Windows',
      'password: |\r\n# a note\r\n  FakeSecretBody987654',
      'password=[redacted]',
    ],
    [
      'a carriage return alone',
      'password: |\r# a note\r  FakeSecretBody987654',
      'password=[redacted]',
    ],
    [
      'a key that is not at the left margin, a comment that is as far in as the key',
      'db:\n  password: |\n  # a note\n    FakeSecretBody987654',
      'db:\n  password=[redacted]',
    ],
    [
      'a key that is not at the left margin, a comment at the left margin',
      'db:\n  api_key: |\n# a note\n    FakeSecretBody987654\n  next: kept',
      'db:\n  api_key=[redacted]\n  next: kept',
    ],
    [
      'a key in a list',
      '- password: |\n# a note\n    FakeSecretBody987654\n- next: kept',
      '- password=[redacted]\n- next: kept',
    ],
    ['a key in quotes', '"api_key": |\n# a note\n  FakeSecretBody987654', '"api_key=[redacted]'],
    [
      'a comment between two lines of the body',
      'password: |\n  FakeSecretBodyA\n# a note\n  FakeSecretBodyB\nnext: kept',
      'password=[redacted]\nnext: kept',
    ],
  ])('hides the body of a block below %s', (_what, text, expected) => {
    expect(redactString(text)).toBe(expected);
  });

  it('keeps what the comment is not part of: the comment after the body, the next key, a block with no body', () => {
    expect(redactString('password: |\n  FakeSecretBodyA\n# a note\nnext: kept')).toBe(
      'password=[redacted]\n# a note\nnext: kept',
    );
    expect(redactString('api_key: |\n# a note\nnext: kept')).toBe(
      'api_key: |\n# a note\nnext: kept',
    );
    expect(redactString('password: |\n# a note\nnext: kept')).toBe(
      'password=[redacted]\n# a note\nnext: kept',
    );
    expect(redactString('  api_key: |\n  # a note\n  next: kept')).toBe(
      '  api_key: |\n  # a note\n  next: kept',
    );
  });

  it('takes a line of the body that begins with a hash for a line of the body, and not for a comment: it is deeper than the key', () => {
    expect(redactString('password: |\n  #FakeSecretHash987')).toBe('password=[redacted]');
    expect(redactString('api_key: |\n  #FakeSecretHash987')).toBe('api_key=[redacted]');
    expect(redactString('password: |\n  FakeSecretBodyA\n  # FakeSecretBodyB')).toBe(
      'password=[redacted]',
    );
    expect(redactString('password: |\n # FakeSecretBodyA\n  FakeSecretBodyB\nnext: kept')).toBe(
      'password=[redacted]\nnext: kept',
    );
    expect(redactString('password: |\n# a note\n  #FakeSecretHash987\nnext: kept')).toBe(
      'password=[redacted]\nnext: kept',
    );
  });

  it('is not made slow by many comments between the header and the body', () => {
    for (const text of [
      `password: |\n${'# c\n'.repeat(100_000)}  x`,
      `api_key: |\n${'# c\n'.repeat(100_000)}`,
      'password: |\n# c\n'.repeat(30_000),
    ]) {
      const started = performance.now();
      redactString(text);
      expect(performance.now() - started).toBeLessThan(4_000);
    }
  });
});

// c-adv 044757 F3 (P0): `pin` was no word of a name in the redaction of a string or of a value, though the classifier of the boxes of a window knows it (`SECRET_NAME`),
// and a value that is short and not in quotes was not hidden unless the name was a password's: `Type pin=4937 to sign in` went into the audit log whole.
describe('redactString and redactValue, against the words that name a secret that is short (c-adv 044757 F3)', () => {
  it('hides the PIN of the report, in a string and as the field of a value', () => {
    expect(redactString('Type pin=4937 to sign in')).toBe('Type pin=[redacted] to sign in');
    expect(redactValue({ pin: '4937' })).toEqual({ pin: '[redacted]' });
  });

  it.each([
    ['pin: 4937', 'pin=[redacted]'],
    ['PIN: 4937', 'PIN=[redacted]'],
    ['my_pin=4937', 'my_pin=[redacted]'],
    ['userPin=4937', 'userPin=[redacted]'],
    ['user.PIN = 4937', 'user.PIN=[redacted]'],
    ['pin2=4937', 'pin2=[redacted]'],
    ['pin code: 4937', 'pin code=[redacted]'],
    ['pincode=4937', 'pincode=[redacted]'],
    ['PINCode: 4937', 'PINCode=[redacted]'],
    ['pin_number=4937', 'pin_number=[redacted]'],
    ['atm-pin: 4937', 'atm-pin=[redacted]'],
    ['otp=123456', 'otp=[redacted]'],
    ['otp: 12', 'otp=[redacted]'],
    ['cvv=123', 'cvv=[redacted]'],
    ['CVC: 123', 'CVC=[redacted]'],
    ['passcode=1234', 'passcode=[redacted]'],
    ['security code: 123', 'security code=[redacted]'],
    ['verification_code=482913', 'verification_code=[redacted]'],
    ['one-time code: 482913', 'one-time code=[redacted]'],
    ['one time password=482913', 'one time password=[redacted]'],
    ['backup code=ab12', 'backup code=[redacted]'],
    ['recovery-code: ab12', 'recovery-code=[redacted]'],
    ['auth code=ab12', 'auth code=[redacted]'],
    ['{"pin":"4937","user":"bob"}', '{"pin=[redacted],"user":"bob"}'],
    ['pin=4937, then', 'pin=[redacted], then'],
    ['userPinX=4937', 'userPinX=[redacted]'],
    ['PINField: 4937', 'PINField=[redacted]'],
    ['otpField=482913', 'otpField=[redacted]'],
    ['seed phrase=abandonability', 'seed phrase=[redacted]'],
    ['recovery words: abandonability', 'recovery words=[redacted]'],
    ['recovery phrase: abandonability', 'recovery phrase=[redacted]'],
    ['mnemonic=abandonability', 'mnemonic=[redacted]'],
    ['backup key=abcdef123456', 'backup key=[redacted]'],
    ['recovery_key: abcdef123456', 'recovery_key=[redacted]'],
    ['authentication code=ab12', 'authentication code=[redacted]'],
  ])('hides the short value of %s', (text, expected) => {
    expect(redactString(text)).toBe(expected);
  });

  it.each([
    'opinion=4937',
    'shipping: 4937',
    'spinning=4937 more',
    'pinned=true',
    'pins=4937',
    'Pinterest: 4937',
    'zip code=12345',
    'promo code=SAVE10',
    'error code: 404',
    'the otpion=4937',
    'cvvs=1',
    'spin=4937',
    'tvotp: 123456',
    'xcvv=123',
    'ocvc: 12',
    'enter your pin and wait',
    'pin',
  ])('leaves %j alone: no word of a secret that is short stands in it', (text) => {
    expect(redactString(text)).toBe(text);
  });

  it('still wants six characters of a value that is not short: a word like true or none is more likely a word than a secret', () => {
    expect(redactString('token=abc')).toBe('token=abc');
    expect(redactString('secret: none')).toBe('secret: none');
    expect(redactString('api_key=Abc123456')).toBe('api_key=[redacted]');
  });

  it.each([
    'pin',
    'PIN',
    'userPin',
    'user_pin',
    'pinCode',
    'pin_code',
    'PINCode',
    'otp',
    'cvv',
    'cvc',
    'passcode',
    'securityCode',
    'security code',
    'verificationCode',
    'recoveryPhrase',
    'backup_code',
    'cardNumber',
    'one-time code',
  ])('hides the value of a field called %s', (key) => {
    expect(redactValue({ [key]: 'FakeValue4937' })).toEqual({ [key]: '[redacted]' });
  });

  it.each([
    'opinion',
    'shipping',
    'pins',
    'spinner',
    'description',
    'code',
    'zip_code',
    'name',
    'optional',
  ])('does not hide the value of a field called %s', (key) => {
    expect(redactValue({ [key]: 'FakeValue4937' })).toEqual({ [key]: 'FakeValue4937' });
  });

  it('does not read again, for the short words, what stands after a name that was read: many names are read in time that grows with their number', () => {
    for (const text of [
      'password=x '.repeat(100_000),
      'pin=x '.repeat(100_000),
      `${'password=x '.repeat(50_000)}pin=1`,
      'opin '.repeat(200_000),
      'secret: '.repeat(100_000),
    ]) {
      const started = performance.now();
      redactString(text);
      expect(performance.now() - started).toBeLessThan(4_000);
    }
  });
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

  // c-cor 153838 F1 (P0): the logger redacts what it is given with this, and a quote that `\u0022` writes ended a value that was hidden whole.
  it('redacts a credential whose value has a quote written as an escape in it, in what is logged', () => {
    const value = 'FakeCredential123456';
    const result = redactValue({
      line: `password="\\u0022${value}"`,
      list: [`{"password":"\\u0022${value}"}`],
      error: new Error(`failed: password: "ok\\u0022${value}"`),
    }) as { line: string; list: string[]; error: Error };
    expect(result.line).toBe('password=[redacted]');
    expect(result.list).toEqual(['{"password=[redacted]}']);
    expect(result.error.message).toBe('failed: password=[redacted]');
    expect(result.error.stack).not.toContain(value);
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
