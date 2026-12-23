/**
 * AG-17: what a plug-in's manifest may say, and the address that a call of one of its tools becomes.
 */
import { describe, expect, it } from 'vitest';
import { canonicalManifest, fillUrl, ManifestSchema } from '@shared/hive/plugins/manifest';

const tool = (url: string, params: Record<string, unknown> = {}) => ({
  name: 'look',
  description: 'Looks a word up.',
  params,
  url,
});
const word = { word: { type: 'string', description: 'The word.' } };

const manifest = (change: Record<string, unknown> = {}) => ({
  format: 1,
  id: 'dictionary',
  name: 'Dictionary',
  description: 'Words and their meanings.',
  hosts: ['api.example.org'],
  tools: [tool('https://api.example.org/v1/{word}?lang=en', word)],
  ...change,
});

const parse = (value: unknown) => ManifestSchema.safeParse(value);

describe('a manifest', () => {
  it('is a list of https addresses of its hosts, with places for its parameters', () => {
    const parsed = parse(manifest());
    expect(parsed.success).toBe(true);
    expect(parsed.data?.tools[0]?.params['word']).toMatchObject({ maxLength: 100 });
  });

  it.each([
    ['a field that it does not have', manifest({ code: 'run.exe' })],
    ['a host that is a number', manifest({ hosts: ['10.0.0.1'] })],
    ['a host of this PC', manifest({ hosts: ['printer.local'] })],
    ['a host in capitals', manifest({ hosts: ['API.example.org'] })],
    ['http', manifest({ tools: [tool('http://api.example.org/x')] })],
    ['a host that it did not name', manifest({ tools: [tool('https://evil.example.com/x')] })],
    [
      'a host that starts with a named one',
      manifest({ tools: [tool('https://api.example.org.evil.com/x')] }),
    ],
    ['a port', manifest({ tools: [tool('https://api.example.org:8443/x')] })],
    ['a user name', manifest({ tools: [tool('https://api.example.org@evil.com/x')] })],
    ['a fragment', manifest({ tools: [tool('https://api.example.org/x#top')] })],
    [
      'a place for what is no parameter',
      manifest({ tools: [tool('https://api.example.org/{who}')] }),
    ],
    ['a parameter with no place', manifest({ tools: [tool('https://api.example.org/x', word)] })],
    ['a brace that is no place', manifest({ tools: [tool('https://api.example.org/{')] })],
    ['a place in the host', manifest({ tools: [tool('https://api.example.org{word}/x', word)] })],
    [
      'two tools of one name',
      manifest({ tools: [tool('https://api.example.org/a'), tool('https://api.example.org/b')] }),
    ],
    ['a description of two lines', manifest({ description: 'One\nTwo' })],
    ['a name with a mark that is not seen', manifest({ name: 'Dic\u200btionary' })],
    [
      'more than eight tools',
      manifest({
        tools: Array.from({ length: 9 }, (_, at) => ({
          ...tool('https://api.example.org/a'),
          name: `t${at}a`,
        })),
      }),
    ],
  ])('is refused with %s', (_what, value) => {
    expect(parse(value).success).toBe(false);
  });

  // c-cor 093831 F4: the first host that the address began with was taken, so a host that begins another one refused the address of the longer one, by the order of the list.
  it.each([[['example.com', 'example.com.au']], [['example.com.au', 'example.com']]])(
    'takes an address of a host that another one begins, with the hosts %j',
    (hosts) => {
      const value = manifest({ hosts, tools: [tool('https://example.com.au/x')] });
      expect(parse(value).success).toBe(true);
    },
  );

  it('is written the one way, whatever the order of its fields', () => {
    const a = ManifestSchema.parse(manifest());
    const b = ManifestSchema.parse(Object.fromEntries(Object.entries(manifest()).reverse()));
    expect(canonicalManifest(a)).toBe(canonicalManifest(b));
    expect(canonicalManifest(a)).not.toBe(
      canonicalManifest(ManifestSchema.parse(manifest({ name: 'Other' }))),
    );
  });
});

describe('the address of a call', () => {
  const look = (params: Record<string, unknown>, url: string) =>
    ManifestSchema.parse(manifest({ tools: [tool(url, params)] })).tools[0]!;

  it('has each value percent-encoded in its place, so that a value changes nothing but the value', () => {
    const one = look(word, 'https://api.example.org/v1/{word}?lang=en');
    expect(fillUrl(one, { word: 'a b&c=d/e?f#g' })).toEqual({
      ok: true,
      url: 'https://api.example.org/v1/a%20b%26c%3Dd%2Fe%3Ff%23g?lang=en',
    });
  });

  it('takes each kind of value', () => {
    const one = look(
      {
        n: { type: 'number', description: 'n' },
        b: { type: 'boolean', description: 'b' },
        e: { type: 'enum', description: 'e', values: ['en', 'fr'] },
      },
      'https://api.example.org/?n={n}&b={b}&e={e}',
    );
    expect(fillUrl(one, { n: 2.5, b: false, e: 'fr' })).toEqual({
      ok: true,
      url: 'https://api.example.org/?n=2.5&b=false&e=fr',
    });
  });

  it.each([
    ['nothing', {}],
    ['another name', { word: 'a', more: 'b' }],
    ['a number for a text', { word: 3 }],
    ['an empty text', { word: '' }],
    ['a text too long', { word: 'a'.repeat(101) }],
    ['only dots, which would lead elsewhere', { word: '..' }],
    ['a mark that is not seen', { word: 'a\u202eb' }],
    // c-adv 094924 F3: encodeURIComponent threw on these, outside Guardian's catch, and ended the task.
    ['half of a character at the start', { word: '\ud800' }],
    ['half of a character at the end', { word: '\udfff' }],
    ['half of a character inside', { word: 'z\ud800z' }],
  ])('is refused with %s', (_what, args) => {
    expect(fillUrl(look(word, 'https://api.example.org/v1/{word}'), args).ok).toBe(false);
  });

  it('is refused when it is longer than a question can show whole', () => {
    const one = look(
      { a: { type: 'string', description: 'a' }, b: { type: 'string', description: 'b' } },
      'https://api.example.org/{a}/{b}',
    );
    expect(fillUrl(one, { a: '\u00e9'.repeat(60), b: 'b' }).ok).toBe(false);
  });
});
