import { describe, expect, it } from 'vitest';
import { checkPageUrl, MAX_PAGE_URL_CHARS } from '@shared/hive/web/url';

function accepted(text: string) {
  const checked = checkPageUrl(text);
  if (!checked.ok) throw new Error(`refused: ${checked.message}`);
  return checked;
}

function refusal(text: string): string {
  const checked = checkPageUrl(text);
  if (checked.ok) throw new Error(`accepted as ${checked.url}`);
  return checked.message;
}

describe('the address of a page that may be read', () => {
  it.each([
    ['https://example.com', 'https://example.com/', 'example.com'],
    [
      'https://www.example.com/a/b?q=1&r=two',
      'https://www.example.com/a/b?q=1&r=two',
      'www.example.com',
    ],
    ['HTTPS://Example.COM/Path', 'https://example.com/Path', 'example.com'],
    ['https://example.com:443/', 'https://example.com/', 'example.com'],
    ['  https://example.com/x  ', 'https://example.com/x', 'example.com'],
    ['https://example.com/page#section', 'https://example.com/page', 'example.com'],
    [
      'https://sub.domain.example.co.uk/x',
      'https://sub.domain.example.co.uk/x',
      'sub.domain.example.co.uk',
    ],
    ['https://example.com./x', 'https://example.com/x', 'example.com'],
    ['https://example.com\\@evil.test/', 'https://example.com/@evil.test/', 'example.com'],
  ])('takes %s as %s', (text, url, host) => {
    expect(accepted(text)).toEqual({ ok: true, url, host });
  });

  it('shows an address with letters of other alphabets as the name that it really is, in the form that Windows uses', () => {
    expect(accepted('https://m\u00fcnchen.de/')).toEqual({
      ok: true,
      url: 'https://xn--mnchen-3ya.de/',
      host: 'xn--mnchen-3ya.de',
    });
    expect(accepted('https://\u0430pple.com/').host).toMatch(/^xn--/);
  });

  it.each([
    ['http://example.com/', /Only https addresses are read/],
    ['ftp://example.com/', /Only https addresses are read/],
    ['file:///C:/Users/me/secret.txt', /Only https addresses are read/],
    // eslint-disable-next-line no-script-url
    ['javascript:alert(1)', /Only https addresses are read/],
    ['data:text/html,<b>hi</b>', /Only https addresses are read/],
    ['example.com/page', /address/],
    ['//example.com/page', /address/],
    ['', /address/],
    ['   ', /address/],
    ['https://', /address/],
    ['https:example.com', /address/],
    ['https://example.123/', /address/],
  ])('refuses %j: it is not the address of a page that can be read', (text, why) => {
    expect(refusal(text)).toMatch(why);
  });

  it.each([
    'https://user:pass@example.com/',
    'https://user@example.com/',
    'https://example.com@evil.test/',
    'https://:pass@example.com/',
  ])('refuses %s: it has a user name or a password in it', (text) => {
    expect(refusal(text)).toMatch(/user name or a password/);
  });

  it.each([
    'https://localhost/',
    'https://LOCALHOST:443/',
    'https://127.0.0.1/',
    'https://127.1/',
    'https://2130706433/',
    'https://0x7f.0.0.1/',
    'https://017700000001/',
    'https://[::1]/',
    'https://[::ffff:7f00:1]/',
    'https://[2001:db8::1]/',
    'https://10.0.0.1/',
    'https://192.168.1.1/admin',
    'https://169.254.169.254/latest/meta-data/',
    'https://8.8.8.8/',
    'https://printer.local/',
    'https://nas/',
    'https://intranet.corp/',
    'https://files.internal/x',
    'https://router.lan/',
    'https://a.b.localhost/',
    'https://host.home.arpa/',
    'https://home.arpa/',
    'https://exa_mple.com/',
  ])('refuses %s: it is not a site on the internet', (text) => {
    expect(refusal(text)).toMatch(/sites on the internet/);
  });

  it.each(['https://example.com:8443/', 'https://example.com:80/', 'https://example.com:22/'])(
    'refuses %s: only the usual port of https is used',
    (text) => {
      expect(refusal(text)).toMatch(/usual port/);
    },
  );

  it.each([
    ['a space', 'https://example.com/a b'],
    ['a new line', 'https://example.com/a\nb'],
    ['a tab', 'https://example.com/a\tb'],
    ['a control character', 'https://example.com/a\u0007b'],
    ['an invisible character', 'https://exa\u200bmple.com/'],
    ['a sign that turns the text round', 'https://example.com/\u202egpj.exe'],
    ['a character of a tag', 'https://example.com/\u{e0041}'],
  ])('refuses an address with %s in it, which a question could not show', (_what, text) => {
    expect(refusal(text)).toMatch(/cannot be shown/);
  });

  it('refuses an address that is longer than a question can show whole, as it was given and as it is written out', () => {
    const long = `https://example.com/${'a'.repeat(MAX_PAGE_URL_CHARS)}`;
    expect(refusal(long)).toMatch(/300 characters/);
    const exact = `https://example.com/${'a'.repeat(MAX_PAGE_URL_CHARS - 'https://example.com/'.length)}`;
    expect(accepted(exact).url).toBe(exact);
    // Written out, a character that is not plain grows (to %XX): that is the address that is sent, and that is shown.
    const grows = `https://example.com/${'\u00e9'.repeat(100)}`;
    expect(grows.length).toBeLessThan(MAX_PAGE_URL_CHARS);
    expect(refusal(grows)).toMatch(/300 characters/);
  });

  it('keeps the address that is shown the address that is sent: nothing is added to it, and nothing is taken but the part after #', () => {
    const checked = accepted('https://example.com/search?q=a%20b&x=1#top');
    expect(checked.url).toBe('https://example.com/search?q=a%20b&x=1');
    expect(new URL(checked.url).hash).toBe('');
  });

  it('never throws, whatever it is given', () => {
    for (const text of [
      '\u0000',
      'https://[',
      'https://%',
      'https://a b',
      '\u{1F41D}',
      'x'.repeat(5_000),
    ]) {
      expect(() => checkPageUrl(text)).not.toThrow();
      expect(checkPageUrl(text).ok).toBe(false);
    }
  });
});
