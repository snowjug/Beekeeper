import { describe, expect, it } from 'vitest';
import { looksSecret } from '@shared/looksSecret';

// `looksSecret` says whether a text looks like it holds a secret: a token of a shape that services give, a header that carries a credential, or the name of a credential with a value after it. It is a second signal for what the
// memory keeps and what a task types, and keeps nothing through it. The values here are made at run time (no literal of the shape of a key is committed).
const FAKE = 'NotARealCredential123456';
const dash = (...parts: string[]): string => parts.join('-');
const pem = (edge: 'BEGIN' | 'END', kind: string): string =>
  `${'-'.repeat(5)}${edge} ${kind}${'-'.repeat(5)}`;

describe('looksSecret, a name of a credential with a value after it', () => {
  it.each([
    `password=${FAKE}`,
    `password: ${FAKE}`,
    `Password = ${FAKE}`,
    `api_key=${FAKE}`,
    `API-KEY: ${FAKE}`,
    `apiKey=${FAKE}`,
    `client_secret=${FAKE}`,
    `refreshToken=${FAKE}`,
    `DB_PASSWORD=${FAKE}`,
    `db.password=${FAKE}`,
    `secret key: ${FAKE}`,
    `subscription-key: ${FAKE}`,
    `Ocp-Apim-Subscription-Key: 0123456789abcdef0123456789abcdef`,
    `Type this: token=${FAKE} and go on`,
    `https://example.test/path?access_token=${FAKE}&x=1`,
    `{"password":"${FAKE}"}`,
    `{ "api_key" : "${FAKE}", "user": "bob" }`,
    `{'password': '${FAKE}'}`,
    `"password": ${FAKE}`,
    `password="two words"`,
    `password='${FAKE}'`,
    `export TOKEN=${FAKE}`,
    `$env:SECRET="${FAKE}"`,
    `password=\n${FAKE}`,
    `password:\n  ${FAKE}`,
    // JSON written inside a string, with the quotes escaped, however many backslashes it has.
    `"{\\"password\\":\\"${FAKE}\\"}"`,
    `"{\\\\\\"api_key\\\\\\":\\\\\\"${FAKE}\\\\\\"}"`,
    // The name of two words, apart by a space, by a dash, by anything but an equals sign or a colon.
    `private key: ${FAKE}`,
    `private   key=${FAKE}`,
    `recovery phrase: ${FAKE}`,
    `seed phrase = ${FAKE}`,
    `security code: ${FAKE}`,
    `one-time password: ${FAKE}`,
    `my password=${FAKE}`,
    // The name goes on after its word, with a dot or a dash, and the value is still the value of the name.
    `password.hash=${FAKE}`,
    `api_key-v2: ${FAKE}`,
    `token.value=${FAKE}`,
    `secret-key.prod = ${FAKE}`,
    // A value of six characters is a value, and one of five is not.
    'api_key=abcdef',
    'token: 123456',
  ])('says yes of %j', (text) => {
    expect(looksSecret(text)).toBe(true);
  });

  it.each([
    'password=4937',
    'pin=4937',
    'PIN: 4937',
    'userPin=4937',
    'pinCode: 4937',
    'otp=482913',
    'cvv: 123',
    'cvc=123',
    'security code: 123',
    'Type pin=4937 to sign in',
    'Type otp: 482913 and the security code=123 to go on',
    'passcode: 1',
    'password: x',
  ])(
    'says yes of a value of any length for the name of what a person chooses or is sent: %j',
    (text) => {
      expect(looksSecret(text)).toBe(true);
    },
  );

  it.each([
    'shipping=4937',
    'opinion: great',
    'pins=4937',
    'spinning=12345678',
    'copyright: 2026',
    'api_key=abc',
    'api_key=abcde',
    'token: 12345',
    'api_key: none',
    'token: true',
    'secret=few',
    'password=',
    'password:',
    'password: ""',
    "password=''",
    'token: ""',
    'api_key:',
    'api_key= ',
    'Type your password:',
    'password=[redacted]',
    'api_key=[redacted],',
  ])(
    'says no of %j: no value, or one that is too short to be a key, or a word that is no name',
    (text) => {
      expect(looksSecret(text)).toBe(false);
    },
  );

  it.each(['token: "x"', "token: 'x'", 'api_key="abc"', "secret='ab'"])(
    'says yes of a value in quotes that is not empty, however short: %j',
    (text) => {
      expect(looksSecret(text)).toBe(true);
    },
  );

  it('says yes of a quote that is written twice and goes on, or that an escape wrote, and no of a pair with nothing in it', () => {
    expect(looksSecret(`{"password":""${FAKE}"}`)).toBe(true);
    expect(looksSecret(`password='''${FAKE}'`)).toBe(true);
    expect(looksSecret(`{\\u0022password\\u0022:\\u0022${FAKE}\\u0022}`)).toBe(true);
    expect(looksSecret('{"password":""}')).toBe(false);
    expect(looksSecret('{"api_key": "", "user": "bob"}')).toBe(false);
  });

  it('says yes of a name that has a value, wherever it stands in a text that has names that have none', () => {
    expect(looksSecret(`password:\napi_key: ${FAKE}`)).toBe(true);
    expect(looksSecret(`token=\npassword=${FAKE}`)).toBe(true);
    expect(looksSecret(`the password is long; api_key=${FAKE}`)).toBe(true);
    // A name whose value is too short is passed over, and the next name is looked at.
    expect(looksSecret(`token=abc, secret=${FAKE}`)).toBe(true);
    expect(looksSecret(`api_key=ab token=${FAKE}`)).toBe(true);
    expect(looksSecret(`token: true\napi_key: none\nsecret: ${FAKE}`)).toBe(true);
  });

  it('says yes of a quote that is not closed when something stands after it on its line, and no of one that ends its line', () => {
    expect(looksSecret('token="abcdef')).toBe(true);
    expect(looksSecret("secret='abcdef")).toBe(true);
    expect(looksSecret('token="')).toBe(false);
    expect(looksSecret('token="\nabcdef')).toBe(false);
  });
});

describe('looksSecret, a token of a shape that services give', () => {
  const OPENAI = dash('sk', 'abcdefghijklmnopqrstuvwxyz1234');
  const GITHUB = ['gh', 'p_', 'A'.repeat(36)].join('');
  const GITHUB_FINE = ['github', '_pat_', 'B'.repeat(30)].join('');
  const AWS = ['AK', 'IA', 'C'.repeat(16)].join('');
  const SLACK = ['xox', 'b-', '1234567890-abcdefghij'].join('');
  const GOOGLE = ['AI', 'za', 'D'.repeat(35)].join('');
  const JWT = ['eyJ', 'abcdefghij', '.eyJ', 'klmnopqrst', '.signature_part-1'].join('');

  it('reads a long run of the starts of tokens once, and still finds a token in it', () => {
    const run = '-eyJ'.repeat(30_000);
    const token = ['eyJ', 'abcdefghij', '.eyJ', 'klmnopqrst', '.sig'].join('');
    expect(looksSecret(run)).toBe(false);
    expect(looksSecret(`${run.slice(0, 12)} ${token}`)).toBe(true);
  }, 10_000);

  it.each([
    ['an OpenAI key', OPENAI],
    ['a GitHub token', GITHUB],
    ['a fine-grained GitHub token', GITHUB_FINE],
    ['an AWS key', AWS],
    ['a Slack token', SLACK],
    ['a Google key', GOOGLE],
    ['a JSON Web Token', JWT],
    [
      'a key of an Azure account',
      `DefaultEndpointsProtocol=https;AccountName=x;AccountKey=${'a'.repeat(30)}==`,
    ],
    ['a key of 32 hex characters', '0123456789abcdef0123456789abcdef'],
    ['a bearer token', 'Bearer AbCdEfGhIjKlMnOpQrStUv'],
    ['a basic credential', 'Basic YWxpY2U6cGFzc3dvcmQxMjM0'],
  ])('says yes of %s with no name beside it, alone and in a text', (_what, token) => {
    expect(looksSecret(token)).toBe(true);
    expect(looksSecret(`please use ${token} for the call`)).toBe(true);
    expect(looksSecret(`line one\n${token}\nline three`)).toBe(true);
  });

  it('says yes of the beginning of a private key in PEM form, whatever is written beside it, and of one that is cut off', () => {
    expect(
      looksSecret(
        `${pem('BEGIN', 'PRIVATE KEY')}\nMIIBVgIBADANBgkqhkiG9w0B\n${pem('END', 'PRIVATE KEY')}`,
      ),
    ).toBe(true);
    expect(looksSecret(`private_key=${pem('BEGIN', 'RSA PRIVATE KEY')}\\nMIIEow`)).toBe(true);
    expect(looksSecret(`key ${pem('BEGIN', 'ENCRYPTED PRIVATE KEY')} MIIE`)).toBe(true);
    expect(
      looksSecret(`${pem('BEGIN', 'PGP PRIVATE KEY BLOCK')}\nVersion: GnuPG v2.0.22 (GNU/Linux)`),
    ).toBe(true);
    expect(looksSecret(`${pem('BEGIN', 'PUBLIC KEY')}\nMIIBIjANBgkqhkiG9w0B`)).toBe(false);
  });

  it('says no of what only begins like a token: a short one, one inside a word, a hash that is not 32 characters', () => {
    expect(looksSecret(dash('sk', 'short'))).toBe(false);
    expect(looksSecret('task-force-one-two-three-four')).toBe(false);
    expect(looksSecret('0123456789abcdef0123456789abcde')).toBe(false);
    expect(looksSecret('0123456789abcdef0123456789abcdef0')).toBe(false);
    expect(looksSecret('Bearer short')).toBe(false);
  });
});

describe('looksSecret, the header that carries a credential', () => {
  it.each([
    'Authorization: Bearer t0ken',
    'authorization: Basic YWxp',
    'Proxy-Authorization: Negotiate abc',
    'X-Authorization: abc',
    'Authorization: Digest username="alice", response="a3f5b7c9"',
    'Authorization: abc',
    'Authorization="abc"',
    '{"Authorization": "Token abc"}',
    '  Authorization:\n  Bearer abc',
    'curl -H "Authorization: Bearer abc" https://example.test/',
    'curl -H \\"Authorization: Bearer abc\\" https://example.test/',
  ])('says yes of %j', (text) => {
    expect(looksSecret(text)).toBe(true);
  });

  it.each([
    'Authorization:',
    'Authorization header is missing',
    'the authorization code flow',
    'Authorization: ',
  ])('says no of %j', (text) => {
    expect(looksSecret(text)).toBe(false);
  });
});

describe('looksSecret, a secret that is written to look like something else', () => {
  it.each([
    ['a zero-width space in the name', `api_\u200bkey=${FAKE}`],
    ['a null character in the name', `pass\u0000word=${FAKE}`],
    ['a mark that turns the direction, in the name', `pass\u202eword=${FAKE}`],
    ['a soft hyphen in a token', `key ${dash('sk', 'abcdefghij')}\u00adklmnopqrstuvwxyz1234 end`],
    ['a byte order mark in the value', `api_key=NotARealCred\ufeffential123456`],
    ['full-width letters', `\uff41\uff50\uff49_key=${FAKE}`],
    ['the dotless i of Turkish', `ap\u0131_key=${FAKE}`],
    ['the dotted capital I of Turkish', `AP\u0130_KEY=${FAKE}`],
    ['an accent on a letter', `p\u00e1ssword=${FAKE}`],
    ['a mark apart from its letter', `pa\u0301ssword=${FAKE}`],
    ['a stroke through a letter', `acc\u00e9ss-t\u00f8ken=${FAKE}`],
    ['an escape for a letter of the name', `\\u0070assword=${FAKE}`],
    [
      'escapes for every letter of the name',
      '"\\u0070\\u0061\\u0073\\u0073\\u0077\\u006f\\u0072\\u0064": "x"',
    ],
    ['an escape in JSON written in a string', `"{\\"p\\u0061ssword\\":\\"${FAKE}\\"}"`],
  ])('says yes of %s', (_what, text) => {
    expect(looksSecret(text)).toBe(true);
  });

  it('says yes when the secret that is told as it is written and the one that is told with the accents off are in one text', () => {
    expect(looksSecret(`Gr\u00f6\u00dfe: p\u00e1ssword=${FAKE}`)).toBe(true);
    expect(looksSecret(`Caf\u00e9: password=${FAKE}`)).toBe(true);
  });

  it.each([
    'family \u{1f468}\u200d\u{1f469}\u200d\u{1f467}, soft\u00adhyphen and \u2460',
    'kap\u0131 \u0130stanbul, \u015fifre de\u011fil: \u00e7ok iyi',
    'Caf\u00e9 \u00f8re, r\u00e9sum\u00e9, \u00c5ngstr\u00f6m: p\u00e1ssport',
    'He said \\u0022hello\\u0022 and left',
    'It\\u0027s fine',
  ])('says no of a text that has such characters or escapes and no secret: %j', (text) => {
    expect(looksSecret(text)).toBe(false);
  });
});

describe('looksSecret, what people write every day', () => {
  it.each([
    'open Notepad',
    'what time is it',
    "what's the weather in New York?",
    'remember that my sister is called Maya',
    'type hello world then press enter',
    'The key is on the table and the token of my appreciation is a coffee',
    'My passport number is on the desk',
    'forgot my password again, I will reset it later',
    'secret santa is on Friday',
    'password manager',
    'Open the Password Safe app',
    'api key rotation is due next week',
    'https://example.test/docs/api-key-guide',
    'user: bob\nnext: kept',
    '',
    'रुको',
    'मौसम कैसा है?',
  ])('says no of %j', (text) => {
    expect(looksSecret(text)).toBe(false);
  });
});

describe('looksSecret, what it does not look for, which is said', () => {
  // The extent of a value, and the ways that YAML writes a node, are no concern of a test of whether a text has a secret in it, and are not read: a block scalar, an anchor or a tag stand before the scalar of a name that has no value of its own that is long enough.
  it('does not read the anchor, the tag or the header of a block that stand before the scalar of a name whose value has to be six characters', () => {
    expect(looksSecret(`api_key: |\n  ${FAKE}`)).toBe(false);
    expect(looksSecret(`api_key: &cred\n  ${FAKE}`)).toBe(false);
    expect(looksSecret(`api_key: !!str\n  ${FAKE}`)).toBe(false);
  });

  it('reads them for a name of what a person chooses or is sent, for any value is one', () => {
    expect(looksSecret(`password: |\n  ${FAKE}`)).toBe(true);
    expect(looksSecret(`password: &cred ${FAKE}`)).toBe(true);
    expect(looksSecret(`pin: !!str 4937`)).toBe(true);
  });

  it('does not find a secret that is plain words with no name beside it or a name that nobody knows, nor a name written with an escape at the inner level of a string in a string', () => {
    expect(looksSecret('type correcthorsebattery')).toBe(false);
    expect(looksSecret('xyz: correcthorsebattery')).toBe(false);
    expect(looksSecret(`p\\\\u0061ssword=${FAKE}`)).toBe(false);
    expect(
      looksSecret('my wallet phrase is witch collapse practice feed shame open despair creek road'),
    ).toBe(false);
  });
});

describe('looksSecret, a long text is read in time that grows with its length', () => {
  const FAST = 2_000;
  it.each([
    ['many names that have no value', 'password: \n'.repeat(60_000)],
    ['many names that have a value', 'token=abcdefg '.repeat(60_000)],
    ['one long run of the words of a name', 'password'.repeat(60_000)],
    ['one name and a value that is long', `password=${'x'.repeat(600_000)}`],
    ['a run of backslashes', `password=${'\\'.repeat(600_000)}`],
    ['a run of quotes', `password=${'"'.repeat(600_000)}`],
    ['names that are written with escapes', '\\u0070assword '.repeat(60_000)],
    ['hidden characters', `pass${'\u200b'.repeat(300_000)}word`],
    ['names with the short words', 'pin otp cvv cvc '.repeat(60_000)],
    ['a long line with no name', 'abcdefg '.repeat(100_000)],
  ])('is not made slow by %s', (_what, text) => {
    const started = performance.now();
    looksSecret(text);
    expect(performance.now() - started).toBeLessThan(FAST);
  });
});
