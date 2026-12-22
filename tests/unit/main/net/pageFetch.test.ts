import { EventEmitter } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type https from 'node:https';
import { PassThrough } from 'node:stream';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPageFetcher, ownNetworks, type PageFetchDeps } from '@main/net/pageFetch';

// The reader of pages is run against a server on this PC, as the real one is run against a site: what is under test is what it asks for, what it refuses to ask for and what it does with the
// answer. The name of the site is a made-up one that the "resolver" turns into this PC, so that a test can make a request, which a name that points at this PC never gets from the real one.

const servers: http.Server[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  }
});

interface Served {
  port: number;
  seen: http.IncomingMessage[];
}

async function serve(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
): Promise<Served> {
  const seen: http.IncomingMessage[] = [];
  const server = http.createServer((req, res) => {
    seen.push(req);
    handler(req, res);
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return { port: (server.address() as AddressInfo).port, seen };
}

const HOST = 'pages.example.org';
const URL_OF = (path = '/') => `https://${HOST}${path}`;
const THIS_PC = [{ address: '127.0.0.1', family: 4 }];

function reader(port: number, extra: Partial<PageFetchDeps> = {}) {
  const requests: http.RequestOptions[] = [];
  const request = ((
    options: http.RequestOptions,
    listener: (res: http.IncomingMessage) => void,
  ) => {
    requests.push(options);
    return http.request(options, listener);
  }) as unknown as typeof https.request;
  let looked = 0;
  const page = createPageFetcher({
    resolve: () => {
      looked += 1;
      return Promise.resolve(THIS_PC);
    },
    request,
    port,
    isPublic: () => true,
    ...extra,
  });
  return { page, requests, looked: () => looked };
}

const never = new AbortController().signal;

describe('reading a page', () => {
  it('asks for the page and for nothing else, and says what it was given', async () => {
    const served = await serve((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<p>Hello</p>');
    });
    const { page } = reader(served.port);

    const result = await page.fetch(URL_OF('/a/b?q=1&r=two'), never);

    expect(result).toEqual({
      ok: true,
      url: URL_OF('/a/b?q=1&r=two'),
      status: 200,
      contentType: 'text/html',
      body: '<p>Hello</p>',
      truncated: false,
    });
    const asked = served.seen[0];
    expect(asked?.method).toBe('GET');
    expect(asked?.url).toBe('/a/b?q=1&r=two');
    // The name of the site is the Host that is asked for, and what the site is not given: no cookie, no sign-in, no Referer, no Origin, and nothing that says what the task is.
    expect(asked?.headers['host']).toBe(HOST);
    expect(asked?.headers['accept-encoding']).toBe('identity');
    expect(asked?.headers['user-agent']).toMatch(/^Beekeeper/);
    for (const name of ['cookie', 'authorization', 'referer', 'origin', 'proxy-authorization']) {
      expect(asked?.headers[name], name).toBeUndefined();
    }
  });

  it('connects to the address that it checked and keeps the name for the certificate, and looks the name up once', async () => {
    const served = await serve((_req, res) => res.end('x'));
    const { page, requests, looked } = reader(served.port);

    await page.fetch(URL_OF(), never);

    expect(looked()).toBe(1);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      host: '127.0.0.1',
      servername: HOST,
      method: 'GET',
      agent: false,
      rejectUnauthorized: true,
      minVersion: 'TLSv1.2',
    });
    expect(requests[0]?.headers).toMatchObject({ Host: HOST });
  });

  it('is never given an address that is not the one that was checked and shown, nor one that may not be read', async () => {
    const served = await serve((_req, res) => res.end('x'));
    const { page, looked } = reader(served.port);

    for (const bad of [
      'http://pages.example.org/',
      `${URL_OF()}#fragment`,
      'https://pages.example.org:8443/',
      'https://user@pages.example.org/',
      'https://127.0.0.1/',
      'https://localhost/',
      URL_OF('/a b'),
      '',
    ]) {
      expect(await page.fetch(bad, never), bad).toEqual({ ok: false, reason: 'address' });
    }
    expect(looked()).toBe(0);
    expect(served.seen).toHaveLength(0);
  });

  it('does not connect when the task was stopped before it began', async () => {
    const served = await serve((_req, res) => res.end('x'));
    const { page, looked } = reader(served.port);
    const stopped = new AbortController();
    stopped.abort();

    expect(await page.fetch(URL_OF(), stopped.signal)).toEqual({ ok: false, reason: 'stopped' });
    expect(looked()).toBe(0);
  });
});

describe('the addresses that a name has', () => {
  const cases: Array<[string, string[]]> = [
    ['this PC', ['127.0.0.1']],
    ['a network', ['192.168.1.20']],
    ['the address that cloud machines are told their secrets at', ['169.254.169.254']],
    ['IPv6 of this PC', ['::1']],
    ['IPv4 in IPv6 clothes', ['::ffff:10.0.0.1']],
    ['one that is public and one that is not', ['93.184.216.34', '10.0.0.1']],
    ['one that is not and one that is', ['10.0.0.1', '93.184.216.34']],
  ];

  it.each(cases)('are not connected to when the name leads to %s', async (_what, addresses) => {
    const served = await serve((_req, res) => res.end('x'));
    const page = createPageFetcher({
      resolve: () => Promise.resolve(addresses.map((address) => ({ address, family: 4 }))),
      port: served.port,
      request: http.request,
      networks: () => [],
    });

    expect(await page.fetch(URL_OF(), never)).toEqual({ ok: false, reason: 'private-address' });
    expect(served.seen).toHaveLength(0);
  });

  it.each([
    ['IPv4', ['93.184.216.77'], '93.184.216.34/24', '93.185.216.34/24'],
    [
      'IPv6',
      ['2606:2800:220:1:248:1893:25c8:1946'],
      '2606:2800:220:1:1::5/64',
      '2606:2800:220:2::5/64',
    ],
    [
      'IPv4, when it is the second of the addresses that the name has',
      ['8.8.8.8', '93.184.216.77'],
      '93.184.216.34/24',
      '93.185.216.34/24',
    ],
  ])(
    'are not connected to when the name leads onto a network that this PC is on, though the number is public (%s), and are when it is on another one',
    async (_what, addresses, mine, another) => {
      const requests: http.RequestOptions[] = [];
      const through = (network: string) =>
        createPageFetcher({
          resolve: () =>
            Promise.resolve(
              addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })),
            ),
          networks: () => [network],
          request: ((options: http.RequestOptions) => {
            requests.push(options);
            throw new Error('nothing is there');
          }) as unknown as typeof https.request,
        });

      expect(await through(mine).fetch(URL_OF(), never)).toEqual({
        ok: false,
        reason: 'private-address',
      });
      expect(requests).toHaveLength(0);
      // On a PC that is on another network the same name goes on to the connection (which fails here, as nothing is there).
      expect(await through(another).fetch(URL_OF(), never)).toEqual({
        ok: false,
        reason: 'connect',
      });
      expect(requests).toHaveLength(addresses.length);
    },
  );

  it('asks the adapters of this PC for their networks, each time, as address/bits, and leaves out what has none', () => {
    let asked = 0;
    const adapters = () => {
      asked += 1;
      return {
        eth0: [{ cidr: '10.0.0.5/24' }, { cidr: 'fe80::1/64' }, { cidr: null }],
        gone: undefined,
        lo: [{ cidr: '127.0.0.1/8' }],
      };
    };
    expect(ownNetworks(adapters)).toEqual(['10.0.0.5/24', 'fe80::1/64', '127.0.0.1/8']);
    expect(asked).toBe(1);
    // Whatever PC runs the test, the real list is made of networks that have the form that `isOnLink` reads, and holds the loopback of the PC.
    const real = ownNetworks();
    expect(real).toContain('127.0.0.1/8');
    for (const network of real) expect(network).toMatch(/^[0-9a-f:.]+\/\d{1,3}$/i);
  });

  it('are public ones all, and the first of them is the one that is connected to', async () => {
    const served = await serve((_req, res) => res.end('x'));
    const { requests } = reader(served.port, {
      resolve: () =>
        Promise.resolve([
          { address: '93.184.216.34', family: 4 },
          { address: '2606:2800:220:1:248:1893:25c8:1946', family: 6 },
        ]),
      isPublic: undefined,
      networks: () => [],
    });
    // The default test of an address is the real one: the first address is public, so the request is made to it (here it fails, as nothing is there).
    const page = createPageFetcher({
      resolve: () => Promise.resolve([{ address: '93.184.216.34', family: 4 }]),
      networks: () => [],
      request: ((options: http.RequestOptions) => {
        requests.push(options);
        throw new Error('nothing is there');
      }) as unknown as typeof https.request,
    });
    expect(await page.fetch(URL_OF(), never)).toEqual({ ok: false, reason: 'connect' });
    expect(requests[0]).toMatchObject({ host: '93.184.216.34', port: 443, servername: HOST });
  });

  it('say that the name cannot be looked up, when it cannot, when there is no address and when the look-up takes too long', async () => {
    const served = await serve((_req, res) => res.end('x'));
    const failing = reader(served.port, { resolve: () => Promise.reject(new Error('ENOTFOUND')) });
    expect(await failing.page.fetch(URL_OF(), never)).toEqual({ ok: false, reason: 'dns' });
    const empty = reader(served.port, { resolve: () => Promise.resolve([]) });
    expect(await empty.page.fetch(URL_OF(), never)).toEqual({ ok: false, reason: 'dns' });
    const slow = reader(served.port, {
      resolve: () => new Promise(() => undefined),
      limits: { resolveMs: 60 },
    });
    expect(await slow.page.fetch(URL_OF(), never)).toEqual({ ok: false, reason: 'dns' });
    expect(served.seen).toHaveLength(0);
  });

  describe('when an address leads nowhere', () => {
    const V6 = (n: number) => ({ address: `2606:2800:220:${n}::1`, family: 6 });
    const V4 = (n: number) => ({ address: `93.184.216.${n}`, family: 4 });

    /** A request that fails or stalls for the addresses that it is told of, and goes to the server on this PC for the others. A `late` one answers after the time that it is told, whatever became of it. */
    function routed(
      broken: Record<string, 'refused' | 'stalled' | NodeJS.ErrnoException | { lateMs: number }>,
    ) {
      const made: http.RequestOptions[] = [];
      const request = ((
        options: http.RequestOptions,
        listener: (res: http.IncomingMessage) => void,
      ) => {
        made.push(options);
        const how = broken[String(options.host)];
        if (how === undefined) return http.request({ ...options, host: '127.0.0.1' }, listener);
        const fake = Object.assign(new EventEmitter(), {
          end: () => {
            if (how === 'stalled') return;
            if (typeof how === 'object' && 'lateMs' in how) {
              setTimeout(() => {
                const res = Object.assign(new PassThrough(), {
                  statusCode: 200,
                  headers: { 'content-type': 'text/plain' },
                });
                listener(res as unknown as http.IncomingMessage);
                res.end('from the first, late');
              }, how.lateMs);
              return;
            }
            const error =
              how === 'refused'
                ? Object.assign(new Error('ENETUNREACH'), { code: 'ENETUNREACH' })
                : how;
            setImmediate(() => fake.emit('error', error));
          },
          destroy: vi.fn(),
        });
        return fake;
      }) as unknown as typeof https.request;
      return { request, made };
    }

    const fetcher = (
      port: number,
      addresses: Array<{ address: string; family: number }>,
      broken: Parameters<typeof routed>[0],
      limits: PageFetchDeps['limits'] = {},
    ) => {
      const { request, made } = routed(broken);
      const page = createPageFetcher({
        resolve: () => Promise.resolve(addresses),
        request,
        port,
        isPublic: () => true,
        limits,
      });
      return { page, made };
    };

    it('reads the page from the next address that was checked, with the name kept for the certificate and the Host line, and keeps the certificate to be checked', async () => {
      const served = await serve((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('from the second');
      });
      const { page, made } = fetcher(served.port, [V6(1), V4(7)], {
        [V6(1).address]: 'refused',
      });

      expect(await page.fetch(URL_OF(), never)).toMatchObject({
        ok: true,
        body: 'from the second',
      });

      expect(made.map((options) => options.host)).toEqual([V6(1).address, V4(7).address]);
      for (const options of made) {
        expect(options).toMatchObject({
          servername: HOST,
          rejectUnauthorized: true,
          minVersion: 'TLSv1.2',
          headers: { Host: HOST },
        });
      }
    });

    it('goes on to the next address when the first does not answer in the time that it has, and not before', async () => {
      const served = await serve((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('from the second');
      });
      const { page, made } = fetcher(
        served.port,
        [V6(1), V4(7)],
        { [V6(1).address]: 'stalled' },
        { connectMs: 60, totalMs: 5_000 },
      );
      const began = Date.now();

      expect(await page.fetch(URL_OF(), never)).toMatchObject({
        ok: true,
        body: 'from the second',
      });

      expect(Date.now() - began).toBeGreaterThanOrEqual(55);
      expect(made).toHaveLength(2);
    });

    it('does not take the answer of an address that was given up, when it comes late: the page is the one that the next address gives', async () => {
      const served = await serve((_req, res) => {
        setTimeout(() => {
          res.writeHead(200, { 'Content-Type': 'text/plain' });
          res.end('from the second');
        }, 250);
      });
      const { page, made } = fetcher(
        served.port,
        [V6(1), V4(7)],
        { [V6(1).address]: { lateMs: 100 } },
        { connectMs: 40, totalMs: 5_000 },
      );

      expect(await page.fetch(URL_OF(), never)).toMatchObject({
        ok: true,
        body: 'from the second',
      });
      expect(made).toHaveLength(2);
    });

    it('goes on after a certificate that cannot be checked, since each address is checked on its own', async () => {
      const served = await serve((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('checked');
      });
      const expired = Object.assign(new Error('CERT_HAS_EXPIRED'), { code: 'CERT_HAS_EXPIRED' });
      const { page } = fetcher(served.port, [V6(1), V4(7)], { [V6(1).address]: expired });

      expect(await page.fetch(URL_OF(), never)).toMatchObject({ ok: true, body: 'checked' });
    });

    it('says why the last one failed when none of them works, each address once and at most four', async () => {
      const served = await serve((_req, res) => res.end('never'));
      const addresses = [V6(1), V6(2), V6(3), V6(4), V4(5), V4(6)];
      const broken = Object.fromEntries(addresses.map((one) => [one.address, 'refused' as const]));
      const { page, made } = fetcher(served.port, addresses, broken);

      expect(await page.fetch(URL_OF(), never)).toEqual({ ok: false, reason: 'connect' });

      // The two kinds take turns, starting with the kind that the resolver put first.
      expect(made.map((options) => options.host)).toEqual([
        V6(1).address,
        V4(5).address,
        V6(2).address,
        V4(6).address,
      ]);
      const certificate = Object.assign(new Error('CERT_HAS_EXPIRED'), {
        code: 'CERT_HAS_EXPIRED',
      });
      const last = fetcher(served.port, [V6(1), V4(5)], {
        [V6(1).address]: 'refused',
        [V4(5).address]: certificate,
      });
      expect(await last.page.fetch(URL_OF(), never)).toEqual({ ok: false, reason: 'tls' });
    });

    it('tries an address once, even when the resolver gives it twice', async () => {
      const served = await serve((_req, res) => res.end('never'));
      const { page, made } = fetcher(served.port, [V4(5), V4(5), V4(5)], {
        [V4(5).address]: 'refused',
      });

      expect(await page.fetch(URL_OF(), never)).toEqual({ ok: false, reason: 'connect' });
      expect(made).toHaveLength(1);
    });

    it('does not go on to another address once an answer has begun: a page that is not one is told as it is', async () => {
      const served = await serve((_req, res) => {
        res.writeHead(404);
        res.end();
      });
      const { page, made } = fetcher(served.port, [V4(5), V4(6)], {});

      expect(await page.fetch(URL_OF(), never)).toEqual({
        ok: false,
        reason: 'status',
        status: 404,
      });
      expect(made).toHaveLength(1);
    });

    it('is stopped by a stop that comes while the next address is tried, and no other request is made', async () => {
      const served = await serve((_req, res) => res.end('never'));
      const stop = new AbortController();
      const { page, made } = fetcher(
        served.port,
        [V6(1), V4(7)],
        { [V6(1).address]: 'stalled', [V4(7).address]: 'stalled' },
        { connectMs: 40, totalMs: 5_000 },
      );
      const reading = page.fetch(URL_OF(), stop.signal);
      setTimeout(() => stop.abort(), 120);

      expect(await reading).toEqual({ ok: false, reason: 'stopped' });
      expect(made).toHaveLength(2);
    });
  });

  it('does not make the request when the task was stopped as the look-up ended: the stop is not lost between the look-up and the request', async () => {
    const stop = new AbortController();
    let answer: (addresses: typeof THIS_PC) => void = () => undefined;
    const looked = new Promise<typeof THIS_PC>((resolve) => {
      answer = resolve;
    });
    const requested = vi.fn(() => {
      throw new Error('a request must not be made');
    });
    const page = createPageFetcher({
      resolve: () => looked,
      request: requested as unknown as typeof https.request,
      isPublic: () => true,
    });

    const reading = page.fetch(URL_OF(), stop.signal);
    answer(THIS_PC);
    await Promise.resolve();
    await Promise.resolve();
    stop.abort();

    expect(await reading).toEqual({ ok: false, reason: 'stopped' });
    expect(requested).not.toHaveBeenCalled();
  });
});

describe('what the site answers', () => {
  it('is not followed when it says that the page is somewhere else: the address is told, as one that may be read, and nothing is asked of it', async () => {
    const served = await serve((req, res) => {
      const where: Record<string, string> = {
        '/same': '/elsewhere',
        '/other': 'https://other.example.net/x?y=1',
        '/plain': 'http://other.example.net/x',
        '/near': 'https://192.168.0.1/admin',
        // eslint-disable-next-line no-script-url
        '/script': 'javascript:alert(1)',
      };
      res.writeHead(302, { Location: where[req.url ?? ''] ?? '/' });
      res.end();
    });
    const { page } = reader(served.port);

    expect(await page.fetch(URL_OF('/same'), never)).toEqual({
      ok: false,
      reason: 'moved',
      status: 302,
      moved: URL_OF('/elsewhere'),
    });
    expect(await page.fetch(URL_OF('/other'), never)).toMatchObject({
      reason: 'moved',
      moved: 'https://other.example.net/x?y=1',
    });
    for (const path of ['/plain', '/near', '/script']) {
      const moved = await page.fetch(URL_OF(path), never);
      expect(moved, path).toEqual({ ok: false, reason: 'moved', status: 302 });
    }
    expect(served.seen).toHaveLength(5);
  });

  it.each([404, 403, 410, 500, 503, 204])('is not a page when the status is %i', async (status) => {
    const served = await serve((_req, res) => {
      res.writeHead(status, { 'Content-Type': 'text/html' });
      res.end('<p>nothing</p>');
    });
    const { page } = reader(served.port);

    expect(await page.fetch(URL_OF(), never)).toEqual({ ok: false, reason: 'status', status });
  });

  it.each([
    'image/png',
    'application/pdf',
    'application/octet-stream',
    'video/mp4',
    'font/woff2',
    '',
  ])('is not read when it says that it is %j: only text is', async (type) => {
    const served = await serve((_req, res) => {
      res.writeHead(200, type === '' ? {} : { 'Content-Type': type });
      res.end('not text');
    });
    const { page } = reader(served.port);

    expect(await page.fetch(URL_OF(), never)).toEqual({ ok: false, reason: 'type', status: 200 });
  });

  it.each([
    ['text/plain', 'text/plain'],
    ['text/markdown; charset=UTF-8', 'text/markdown'],
    ['application/json', 'application/json'],
    ['application/ld+json', 'application/ld+json'],
    ['application/rss+xml', 'application/rss+xml'],
    ['application/xhtml+xml', 'application/xhtml+xml'],
    ['TEXT/HTML', 'text/html'],
  ])('reads %s', async (header, type) => {
    const served = await serve((_req, res) => {
      res.writeHead(200, { 'Content-Type': header });
      res.end('words');
    });
    const { page } = reader(served.port);

    expect(await page.fetch(URL_OF(), never)).toMatchObject({ ok: true, contentType: type });
  });

  it('reads the letters as the page says that they are written, and as its first lines say, and as UTF-8 otherwise', async () => {
    const latin = Buffer.from([0x63, 0x61, 0x66, 0xe9]);
    const served = await serve((req, res) => {
      if (req.url === '/header')
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=iso-8859-1' });
      else if (req.url === '/meta') res.writeHead(200, { 'Content-Type': 'text/html' });
      else res.writeHead(200, { 'Content-Type': 'text/plain; charset=made-up' });
      res.end(
        req.url === '/meta'
          ? Buffer.concat([Buffer.from('<meta charset="iso-8859-1">'), latin])
          : latin,
      );
    });
    const { page } = reader(served.port);

    expect(await page.fetch(URL_OF('/header'), never)).toMatchObject({ body: 'caf\u00e9' });
    expect(await page.fetch(URL_OF('/meta'), never)).toMatchObject({
      body: '<meta charset="iso-8859-1">caf\u00e9',
    });
    expect(await page.fetch(URL_OF('/odd'), never)).toMatchObject({ body: 'caf\ufffd' });
  });

  describe('the letters of a page', () => {
    // The letters are made here, one byte at a time, as the servers that these tests stand for send them.
    const utf8 = (text: string) => Buffer.from(text, 'utf8');
    const utf16le = (text: string, mark = true) =>
      Buffer.concat([
        mark ? Buffer.from([0xff, 0xfe]) : Buffer.alloc(0),
        Buffer.from(text, 'utf16le'),
      ]);
    const utf16be = (text: string) =>
      Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(text, 'utf16le').swap16()]);

    async function bodyOf(type: string, bytes: Buffer): Promise<string | undefined> {
      const served = await serve((_req, res) => {
        res.writeHead(200, { 'Content-Type': type });
        res.end(bytes);
      });
      const result = await reader(served.port).page.fetch(URL_OF(), never);
      return result.ok ? result.body : undefined;
    }

    it.each([
      [
        'JSON that holds an example of a tag',
        'application/json',
        '{"example":"<meta charset=windows-1252>","word":"caf\u00e9"}',
      ],
      [
        'plain text that has one',
        'text/plain',
        'Write <meta charset=windows-1252> first. caf\u00e9',
      ],
      [
        'HTML with the tag in a comment, and the real one after it',
        'text/html',
        '<!-- <meta charset=windows-1252> --><meta charset=utf-8><p>caf\u00e9</p>',
      ],
      [
        'HTML with the tag in a script that stands before the real one',
        'text/html',
        '<script>var a = "<meta charset=windows-1252>";</script><meta charset=utf-8><p>caf\u00e9</p>',
      ],
      [
        'HTML with the tag in a title, a style and a box of text',
        'text/html',
        '<title><meta charset=windows-1252></title><style>/* <meta charset=windows-1252> */</style><textarea><meta charset=windows-1252></textarea><p>caf\u00e9</p>',
      ],
      [
        'HTML with the tag in the value of an attribute',
        'text/html',
        '<p title="<meta charset=windows-1252>">caf\u00e9</p>',
      ],
    ])('are not taken from an example of a tag: %s', async (_what, type, text) => {
      expect(await bodyOf(type, utf8(text))).toBe(text);
    });

    it('are taken from the first tag of the page that says them, in either way that HTML has', async () => {
      const latin = Buffer.from([0x63, 0x61, 0x66, 0xe9]);
      const withMeta = (meta: string) => Buffer.concat([Buffer.from(meta), latin]);
      for (const meta of [
        '<meta charset="iso-8859-1">',
        "<META CHARSET='iso-8859-1'/>",
        '<meta http-equiv="Content-Type" content="text/html; charset=iso-8859-1">',
        '<meta name="x" content="y"><meta charset=iso-8859-1>',
      ]) {
        expect(await bodyOf('text/html', withMeta(meta)), meta).toBe(`${meta}caf\u00e9`);
      }
      // The first one that says it is the one: a later tag does not change it.
      const twice = '<meta charset=iso-8859-1><meta charset=utf-8>';
      expect(await bodyOf('text/html', withMeta(twice))).toBe(`${twice}caf\u00e9`);
    });

    it('are taken from the tag only among the first 1024 bytes, and only for HTML', async () => {
      const latin = Buffer.from([0x63, 0x61, 0x66, 0xe9]);
      const late = Buffer.concat([
        Buffer.from(`${' '.repeat(1100)}<meta charset="iso-8859-1">`),
        latin,
      ]);
      expect(await bodyOf('text/html', late)).toBe(
        `${' '.repeat(1100)}<meta charset="iso-8859-1">caf\ufffd`,
      );
      const plain = Buffer.concat([Buffer.from('<meta charset="iso-8859-1">'), latin]);
      expect(await bodyOf('text/plain', plain)).toBe('<meta charset="iso-8859-1">caf\ufffd');
    });

    it('are taken from the first of the two attributes of one name, as a browser does: the second is ignored', async () => {
      const latin = Buffer.from([0x63, 0x61, 0x66, 0xe9]);
      const meta = '<meta charset="iso-8859-1" charset="utf-8">';
      expect(await bodyOf('text/html', Buffer.concat([Buffer.from(meta), latin]))).toBe(
        `${meta}caf\u00e9`,
      );
    });

    it('do not take a tag that stands after a tag that never ends: what is there is the value of an attribute, as a browser reads it', async () => {
      const latin = Buffer.from([0x63, 0x61, 0x66, 0xe9]);
      const broken = Buffer.concat([
        Buffer.from('<p title="never closed><meta charset="iso-8859-1">'),
        latin,
      ]);
      expect(await bodyOf('text/html', broken)).toBe(
        '<p title="never closed><meta charset="iso-8859-1">caf\ufffd',
      );
    });

    it('are UTF-8 when a tag of the page says UTF-16: it is read as ASCII, so that is not what is there', async () => {
      const text = '<meta charset="utf-16"><p>caf\u00e9</p>';
      expect(await bodyOf('text/html', utf8(text))).toBe(text);
    });

    it.each([
      ['UTF-16 with the low byte first', utf16le],
      ['UTF-16 with the high byte first', utf16be],
    ])(
      'are read from the mark that begins a page of %s, with no letters said',
      async (_what, make) => {
        const text = 'caf\u00e9 \u4e2d\u6587 and more';
        expect(await bodyOf('text/plain', make(text))).toBe(text);
        const markup = '<p>caf\u00e9 <b>\u4e2d\u6587</b></p>';
        expect(await bodyOf('text/html', make(markup))).toBe(markup);
      },
    );

    it('are read from the mark before what the header says: a page that Windows PowerShell wrote is UTF-16 whatever the server says', async () => {
      const text = 'caf\u00e9 \u4e2d\u6587';
      expect(await bodyOf('text/plain; charset=utf-8', utf16le(text))).toBe(text);
      expect(await bodyOf('text/plain; charset=iso-8859-1', utf16be(text))).toBe(text);
    });

    it('are UTF-8 without the mark that begins them, when a mark of UTF-8 is there', async () => {
      const text = 'caf\u00e9';
      const marked = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), utf8(text)]);
      expect(await bodyOf('text/plain', marked)).toBe(text);
      expect(await bodyOf('text/plain; charset=iso-8859-1', marked)).toBe(text);
    });

    it('are not UTF-16 for a page that merely has bytes that look like the mark in the middle, nor for one with no mark', async () => {
      const text = 'caf\u00e9';
      expect(await bodyOf('text/plain', utf16le(text, false))).not.toBe(text);
      expect(
        await bodyOf('text/plain', Buffer.concat([utf8('x'), Buffer.from([0xff, 0xfe])])),
      ).toBe('x\ufffd\ufffd');
    });
  });
});

describe('a page that is long, or packed', () => {
  it('is read as far as the cap and no further, and says that the rest was not read', async () => {
    let sent = 0;
    const served = await serve((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      const write = (): void => {
        while (sent < 5_000_000) {
          sent += 10_000;
          if (!res.write('a'.repeat(10_000))) {
            res.once('drain', write);
            return;
          }
        }
        res.end();
      };
      write();
    });
    const { page } = reader(served.port, { limits: { maxBytes: 50_000 } });

    const result = await page.fetch(URL_OF(), never);

    expect(result).toMatchObject({ ok: true, truncated: true });
    expect(result.ok && result.body.length).toBe(50_000);
    // The rest was not read: the site was cut off long before it had sent it all.
    expect(sent).toBeLessThan(5_000_000);
  });

  it('is not marked as cut when it is exactly as long as the cap, nor when it is shorter, and is cut when it is one byte longer', async () => {
    const served = await serve((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('b'.repeat(req.url === '/exact' ? 1_000 : req.url === '/over' ? 1_001 : 10));
    });
    const { page } = reader(served.port, { limits: { maxBytes: 1_000 } });

    expect(await page.fetch(URL_OF('/exact'), never)).toMatchObject({ truncated: false });
    expect(await page.fetch(URL_OF('/short'), never)).toMatchObject({ truncated: false });
    const over = await page.fetch(URL_OF('/over'), never);
    expect(over).toMatchObject({ ok: true, truncated: true });
    expect(over.ok && over.body.length).toBe(1_000);
  });

  it('is unpacked when the site packs it with gzip or deflate although it was asked not to, and what unpacks to more than the cap is cut where the cap is', async () => {
    const served = await serve((req, res) => {
      const packed =
        req.url === '/gzip'
          ? zlib.gzipSync('hello gzip')
          : req.url === '/deflate'
            ? zlib.deflateSync('hello deflate')
            : zlib.gzipSync(Buffer.alloc(30_000_000));
      res.writeHead(200, {
        'Content-Type': 'text/plain',
        'Content-Encoding': req.url === '/deflate' ? 'deflate' : 'gzip',
      });
      res.end(packed);
    });
    const { page } = reader(served.port, { limits: { maxBytes: 100_000 } });

    expect(await page.fetch(URL_OF('/gzip'), never)).toMatchObject({
      body: 'hello gzip',
      truncated: false,
    });
    expect(await page.fetch(URL_OF('/deflate'), never)).toMatchObject({ body: 'hello deflate' });
    const bomb = await page.fetch(URL_OF('/bomb'), never);
    expect(bomb).toMatchObject({ ok: true, truncated: true });
    expect(bomb.ok && bomb.body.length).toBe(100_000);
  });

  it('is not read when it is packed in a way that is not read, nor when what is said to be gzip is not', async () => {
    const served = await serve((req, res) => {
      res.writeHead(200, {
        'Content-Type': 'text/plain',
        'Content-Encoding': req.url === '/brotli' ? 'br' : 'gzip',
      });
      res.end('this is not gzip at all');
    });
    const { page } = reader(served.port);

    expect(await page.fetch(URL_OF('/brotli'), never)).toEqual({
      ok: false,
      reason: 'encoding',
      status: 200,
    });
    expect(await page.fetch(URL_OF('/fake'), never)).toEqual({ ok: false, reason: 'encoding' });
  });
});

describe('a site that is slow, a task that is stopped and a connection that fails', () => {
  it('gives up when the site does not answer in time, and when it sends the page too slowly', async () => {
    const served = await serve((req, res) => {
      if (req.url === '/silent') return;
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.write('a');
      // Never ends.
    });
    const { page } = reader(served.port, { limits: { totalMs: 150 } });

    expect(await page.fetch(URL_OF('/silent'), never)).toEqual({ ok: false, reason: 'timeout' });
    expect(await page.fetch(URL_OF('/slow'), never)).toEqual({ ok: false, reason: 'timeout' });
  });

  describe('with the time that it is given for the whole of it', () => {
    // A request that is never answered, made to nothing: only the clock is under test.
    const unanswered = (() =>
      Object.assign(new EventEmitter(), {
        end: () => undefined,
        destroy: () => undefined,
      })) as unknown as typeof https.request;
    const afterMs = (ms: number, addresses: Array<{ address: string; family: number }>) =>
      new Promise<Array<{ address: string; family: number }>>((resolve) => {
        setTimeout(() => resolve(addresses), ms);
      });

    it('holds the look-up of the name to the same time as the rest: what the look-up took is not given again to the page', async () => {
      vi.useFakeTimers();
      try {
        const page = createPageFetcher({
          resolve: () => afterMs(3_000, [{ address: '93.184.216.34', family: 4 }]),
          request: unanswered,
          networks: () => [],
          limits: { totalMs: 5_000, resolveMs: 4_000 },
        });
        let settled = false;
        const reading = page.fetch(URL_OF(), never).then((result) => {
          settled = true;
          return result;
        });

        // The name was found after 3 s, and the page has the 2 s that are left of the 5, and not 5 more.
        await vi.advanceTimersByTimeAsync(4_999);
        expect(settled).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        expect(settled).toBe(true);
        expect(await reading).toEqual({ ok: false, reason: 'timeout' });
      } finally {
        vi.useRealTimers();
      }
    });

    it('does not make the request at all when the look-up of the name took all of the time', async () => {
      vi.useFakeTimers();
      try {
        let asked = 0;
        const page = createPageFetcher({
          resolve: () => afterMs(1_000, [{ address: '93.184.216.34', family: 4 }]),
          request: ((...args: unknown[]) => {
            asked += 1;
            return (unanswered as (...more: unknown[]) => unknown)(...args);
          }) as unknown as typeof https.request,
          networks: () => [],
          limits: { totalMs: 1_000, resolveMs: 4_000 },
        });
        const reading = page.fetch(URL_OF(), never);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(await reading).toEqual({ ok: false, reason: 'timeout' });
        expect(asked).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    });

    it('gives the look-up of the name no more than what is left of the whole, when that is less than its own time', async () => {
      vi.useFakeTimers();
      try {
        const page = createPageFetcher({
          resolve: () => new Promise(() => undefined),
          request: unanswered,
          networks: () => [],
          limits: { totalMs: 1_000, resolveMs: 4_000 },
        });
        let settled = false;
        const reading = page.fetch(URL_OF(), never).then((result) => {
          settled = true;
          return result;
        });
        await vi.advanceTimersByTimeAsync(999);
        expect(settled).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        expect(settled).toBe(true);
        expect(await reading).toEqual({ ok: false, reason: 'dns' });
      } finally {
        vi.useRealTimers();
      }
    });

    it('gives the look-up of the name no more than its own time when there is more of the whole left', async () => {
      vi.useFakeTimers();
      try {
        const page = createPageFetcher({
          resolve: () => new Promise(() => undefined),
          request: unanswered,
          networks: () => [],
          limits: { totalMs: 10_000, resolveMs: 4_000 },
        });
        let settled = false;
        const reading = page.fetch(URL_OF(), never).then((result) => {
          settled = true;
          return result;
        });
        await vi.advanceTimersByTimeAsync(3_999);
        expect(settled).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        expect(await reading).toEqual({ ok: false, reason: 'dns' });
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it('stops at once when the task is stopped while it waits, and the site is cut off', async () => {
    const served = await serve(() => undefined);
    const { page } = reader(served.port, { limits: { totalMs: 5_000 } });
    const stop = new AbortController();

    const reading = page.fetch(URL_OF(), stop.signal);
    setTimeout(() => stop.abort(), 30);

    expect(await reading).toEqual({ ok: false, reason: 'stopped' });
  });

  it('says that the site could not be reached, and that the certificate could not be checked, and never throws', async () => {
    const reachless = createPageFetcher({
      resolve: () => Promise.resolve(THIS_PC),
      isPublic: () => true,
      request: ((_options: unknown, _listener: unknown) => {
        throw new Error('boom');
      }) as unknown as typeof https.request,
    });
    expect(await reachless.fetch(URL_OF(), never)).toEqual({ ok: false, reason: 'connect' });

    const closed = reader(1, { limits: { totalMs: 2_000 } });
    expect(await closed.page.fetch(URL_OF(), never)).toEqual({ ok: false, reason: 'connect' });

    for (const [code, reason] of [
      ['CERT_HAS_EXPIRED', 'tls'],
      ['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'tls'],
      ['DEPTH_ZERO_SELF_SIGNED_CERT', 'tls'],
      ['ERR_TLS_CERT_ALTNAME_INVALID', 'tls'],
      ['ECONNRESET', 'connect'],
      ['ENOTFOUND', 'connect'],
    ] as const) {
      const failing = createPageFetcher({
        resolve: () => Promise.resolve(THIS_PC),
        isPublic: () => true,
        request: (() => {
          // A request that connects to nothing, and fails as it is told to.
          const fake = Object.assign(new EventEmitter(), {
            end: () => undefined,
            destroy: () => undefined,
          });
          setImmediate(() => fake.emit('error', Object.assign(new Error(code), { code })));
          return fake;
        }) as unknown as typeof https.request,
      });
      expect(await failing.fetch(URL_OF(), never), code).toEqual({ ok: false, reason });
    }
  });
});
