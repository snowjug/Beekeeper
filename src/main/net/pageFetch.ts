/**
 * The connection that reads one web page (AG-03): the part of the Hive that touches the internet, held to the few things that a reader of pages needs and nothing more. The address is
 * checked (`checkPageUrl`), the name of the site is turned into addresses by the resolver of the PC and EVERY one of them must be an address of the public internet (`isPublicAddress`) that is on no network that this PC is
 * on (`isOnLink`), and the connection is made to the address that was checked, with the name kept for the certificate and the `Host` line: the name is never looked up again, so a name that changes its
 * answer between the check and the connection (DNS rebinding) leads nowhere. Then: https only, the usual port, no cookie, no sign-in, no `Referer`, no proxy, no redirect (the answer that
 * a page is elsewhere is told, with the address, and the task asks for that one in its turn, and the user is asked again), text only (never run, never saved), a cap on the bytes after they are
 * unpacked, and a time for the whole of it.
 */
import { promises as dns } from 'node:dns';
import type { ClientRequest, IncomingHttpHeaders, IncomingMessage } from 'node:http';
import https from 'node:https';
import os from 'node:os';
import type { Readable } from 'node:stream';
import zlib from 'node:zlib';
import { checkPageUrl } from '@shared/hive/web/url';
import type { PageFailure, PageFetcher, PageFetchResult } from '../hive/web/ports';
import { isOnLink, isPublicAddress } from './address';

export interface PageFetchLimits {
  /** The most bytes of a page that are read, after they were unpacked: the rest is not read. */
  maxBytes: number;
  /** The most time for the whole of it, in milliseconds. */
  totalMs: number;
  /** The most time for the name to be turned into addresses. */
  resolveMs: number;
  /** The most time that an address has to answer when there is another one to try after it. */
  connectMs: number;
}

export const DEFAULT_PAGE_LIMITS: PageFetchLimits = {
  maxBytes: 1_048_576,
  totalMs: 10_000,
  resolveMs: 4_000,
  connectMs: 3_000,
};

/** The most addresses of a name that are tried for one page. */
const MAX_ATTEMPTS = 4;

export interface PageFetchDeps {
  /** The addresses of a name, in the order that the resolver gave them. Default: the resolver of the PC. */
  resolve?: (host: string) => Promise<ReadonlyArray<{ address: string; family: number }>>;
  /** Makes the request. Default: `https.request`. The tests' one makes it to a server on this PC. */
  request?: typeof https.request;
  /** The port. Default: the usual one of https; only the tests say another. */
  port?: number;
  /** Whether an address is one that may be connected to. Default: one of the public internet (`isPublicAddress`) that is on none of the networks of this PC (`networks`); only the tests that make the request to this PC say another. */
  isPublic?: (address: string) => boolean;
  /** The networks that this PC is on, as `address/bits`, asked once for each page. Default: those of the adapters of this PC (`ownNetworks`). */
  networks?: () => readonly string[];
  limits?: Partial<PageFetchLimits>;
}

/** The networks that the adapters of this PC are on, as `address/bits` (the LAN, the VPN): asked of Windows each time, as an adapter comes and goes. */
export function ownNetworks(
  adapters: () => NodeJS.Dict<ReadonlyArray<{ cidr: string | null }>> = os.networkInterfaces,
): string[] {
  return Object.values(adapters()).flatMap((list) =>
    (list ?? []).flatMap((entry) => (entry.cidr === null ? [] : [entry.cidr])),
  );
}

const USER_AGENT = 'Beekeeper (reads the page for a task you asked for)';

/** What a page may say that it is: text of any kind, and the data that is text (JSON, XML, feeds). */
const TEXT_TYPE =
  /^(?:text\/[a-z0-9.+-]+|application\/(?:json|xml|xhtml\+xml|rss\+xml|atom\+xml|[a-z0-9.+-]+\+(?:json|xml)))$/;

const TLS_FAILURE = /^(?:CERT_|UNABLE_TO_|DEPTH_ZERO|SELF_SIGNED|ERR_TLS|ERR_SSL|EPROTO)/;

const fail = (
  reason: PageFailure,
  extra: { status?: number; moved?: string } = {},
): PageFetchResult => ({
  ok: false,
  reason,
  ...extra,
});

/** The type that a page says that it is, with no parameters and in lower case, or an empty string. */
function typeOf(header: string | undefined): string {
  return (header ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
}

/** The encoding that the first bytes of a page announce with a byte order mark: it comes above all that the header or the page itself says, as it does for a browser. */
function markOf(bytes: Buffer): 'utf-8' | 'utf-16le' | 'utf-16be' | undefined {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return 'utf-8';
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le';
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return 'utf-16be';
  return undefined;
}

/** The tags that hold text and not markup, and the comments: what is written in them is not a `<meta>` of the page, whatever it looks like. */
const INERT_MARKUP =
  /<!--[\s\S]*?(?:-->|$)|<(script|style|title|textarea|xmp|noscript)(?=[\s/>])[\s\S]*?(?:<\/\1\s*>|$)/gi;
/** A tag read from its `<` to its `>`: a value in quotes may have a `>` in it, or a tag, and is part of the tag. */
const TAG_AT = /<(\/?)([a-z][^\s/>]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/iy;
const ATTRIBUTE = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]*)))?/g;

/**
 * The letters that a page of HTML says that it is written in, in a `<meta>` among its first 1024 bytes (`charset`, or the type of a `http-equiv`), as the first of them says. The tags are read one
 * after another, each to its end, so that the tag that is written in the value of another is not one. A comment is passed over, and so is the text of a script, a style, a title or a box: what
 * an example of a tag in them says is not what the page says. A tag that does not end among the bytes ends what is read. A page that is not HTML says nothing of itself that is read.
 */
function charsetOfMeta(bytes: Buffer): string | undefined {
  const head = bytes.subarray(0, 1024).toString('latin1').replace(INERT_MARKUP, ' ');
  let at = head.indexOf('<');
  while (at !== -1) {
    TAG_AT.lastIndex = at;
    const found = TAG_AT.exec(head);
    if (found === null) {
      if (/^<\/?[a-z]/i.test(head.slice(at, at + 3))) return undefined;
      at = head.indexOf('<', at + 1);
      continue;
    }
    at = head.indexOf('<', TAG_AT.lastIndex);
    const [, closing, name = '', body = ''] = found;
    if (closing === '/' || name.toLowerCase() !== 'meta') continue;
    const attributes = new Map<string, string>();
    for (const [, key = '', double, single, bare] of body.matchAll(ATTRIBUTE)) {
      const word = key.toLowerCase();
      if (!attributes.has(word)) attributes.set(word, double ?? single ?? bare ?? '');
    }
    const direct = attributes.get('charset')?.trim();
    if (direct !== undefined && direct !== '') return direct;
    if (attributes.get('http-equiv')?.trim().toLowerCase() === 'content-type') {
      const named = /charset\s*=\s*["']?\s*([^\s"';]+)/i.exec(attributes.get('content') ?? '')?.[1];
      if (named !== undefined) return named;
    }
  }
  return undefined;
}

/** The text of bytes of UTF-16 with the high byte first. */
function utf16Backwards(bytes: Buffer): string {
  const even = bytes.subarray(0, bytes.length - (bytes.length % 2));
  return new TextDecoder('utf-16le').decode(Buffer.from(even).swap16());
}

/**
 * The words of a page: as a byte order mark says (a Windows tool writes UTF-16 with one), or as its type says (`charset`), or, for a page of HTML, as the first of its markup says (`<meta charset>`),
 * or as UTF-8. A page of HTML that says UTF-16 in a tag that is read as ASCII is written in UTF-8, as a browser takes it.
 */
function decode(bytes: Buffer, header: string | undefined, html: boolean): string {
  const mark = markOf(bytes);
  const fromHeader = /charset\s*=\s*["']?([\w.:-]+)/i.exec(header ?? '')?.[1];
  const fromPage =
    mark === undefined && fromHeader === undefined && html ? charsetOfMeta(bytes) : undefined;
  const label =
    mark ?? fromHeader ?? (/^utf-?16/i.test(fromPage ?? '') ? 'utf-8' : fromPage) ?? 'utf-8';
  try {
    return label === 'utf-16be' ? utf16Backwards(bytes) : new TextDecoder(label).decode(bytes);
  } catch {
    return new TextDecoder('utf-8').decode(bytes);
  }
}

/** The addresses that a name has, in the order that they are tried: as the resolver gave them, but the two kinds (IPv4 and IPv6) take turns, so that an address of one kind that leads nowhere is not followed by every other of its kind before the first of the other kind is tried, and no more than `MAX_ATTEMPTS`, each once. */
function attemptsOf(
  addresses: ReadonlyArray<{ address: string; family: number }>,
): Array<{ address: string; family: number }> {
  const first = addresses[0];
  if (first === undefined) return [];
  const seen = new Set<string>();
  const distinct = addresses.filter((entry) => {
    if (seen.has(entry.address)) return false;
    seen.add(entry.address);
    return true;
  });
  const same = distinct.filter((entry) => entry.family === first.family);
  const other = distinct.filter((entry) => entry.family !== first.family);
  const order: Array<{ address: string; family: number }> = [];
  for (
    let at = 0;
    order.length < MAX_ATTEMPTS && (at < same.length || at < other.length);
    at += 1
  ) {
    const one = same[at];
    if (one !== undefined) order.push(one);
    const another = other[at];
    if (another !== undefined && order.length < MAX_ATTEMPTS) order.push(another);
  }
  return order;
}

/** Where a page that moved is, as an address that may be read in its turn, or undefined when it is not one. */
function movedTo(location: string | undefined, from: string): string | undefined {
  if (location === undefined) return undefined;
  try {
    const checked = checkPageUrl(new URL(location, from).href);
    return checked.ok ? checked.url : undefined;
  } catch {
    return undefined;
  }
}

/** The result of the work, or the word for why there is none: the time ran out, or the task was stopped. */
function raced<T>(
  work: Promise<T>,
  ms: number,
  signal: AbortSignal,
): Promise<T | 'timeout' | 'stopped'> {
  return new Promise((settle) => {
    let over = false;
    const end = (value: T | 'timeout' | 'stopped'): void => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      settle(value);
    };
    const timer = setTimeout(() => end('timeout'), ms);
    const onAbort = (): void => end('stopped');
    signal.addEventListener('abort', onAbort, { once: true });
    work.then(end, () => end('timeout'));
  });
}

export function createPageFetcher(deps: PageFetchDeps = {}): PageFetcher {
  const limits: PageFetchLimits = { ...DEFAULT_PAGE_LIMITS, ...deps.limits };
  const resolve =
    deps.resolve ?? (async (host: string) => dns.lookup(host, { all: true, verbatim: true }));
  const request = deps.request ?? https.request;
  const networks = deps.networks ?? ownNetworks;
  const port = deps.port ?? 443;

  async function read(url: string, signal: AbortSignal): Promise<PageFetchResult> {
    const checked = checkPageUrl(url);
    // The address that is sent is the one that was checked and shown, and no other.
    if (!checked.ok || checked.url !== url) return fail('address');
    if (signal.aborted) return fail('stopped');
    const { host } = checked;
    // One clock for the whole of it, from here: the look-up of the name and the page share the time that there is.
    const begun = Date.now();
    const left = (): number => Math.max(0, limits.totalMs - (Date.now() - begun));

    const addresses = await raced(
      resolve(host).catch(() => null),
      Math.min(limits.resolveMs, left()),
      signal,
    );
    if (addresses === 'timeout') return fail('dns');
    if (addresses === 'stopped') return fail('stopped');
    if (addresses === null || addresses.length === 0) return fail('dns');
    // Every address that the name has must be public, and on none of the networks that this PC is on (a number that looks public may be the printer of the same /64 or a service behind a
    // VPN): one that is not makes the name one that points into a network, and it is not connected to at all.
    const mine = networks();
    const mayConnect =
      deps.isPublic ?? ((address: string) => isPublicAddress(address) && !isOnLink(address, mine));
    if (!addresses.every((entry) => mayConnect(entry.address))) return fail('private-address');
    // A stop that came as the look-up ended is not lost: the listener of the look-up was taken off when it ended, and the request would put its own on a signal that has already said it.
    if (signal.aborted) return fail('stopped');
    const targets = attemptsOf(addresses);
    if (targets.length === 0) return fail('dns');
    // What the look-up took is spent: a page is asked for only with the time that is left of the whole.
    const timeLeft = left();
    if (timeLeft <= 0) return fail('timeout');
    const parsed = new URL(url);

    return await new Promise<PageFetchResult>((settle) => {
      let over = false;
      let current: ClientRequest | null = null;
      let connecting: ReturnType<typeof setTimeout> | undefined;
      const finish = (result: PageFetchResult): void => {
        if (over) return;
        over = true;
        clearTimeout(timer);
        clearTimeout(connecting);
        signal.removeEventListener('abort', onAbort);
        settle(result);
      };
      const timer = setTimeout(() => {
        current?.destroy();
        finish(fail('timeout'));
      }, timeLeft);
      const onAbort = (): void => {
        current?.destroy();
        finish(fail('stopped'));
      };
      signal.addEventListener('abort', onAbort, { once: true });

      // The addresses are tried one after another, each of them one that was checked: a name that has an address of a kind that this PC cannot reach (a route of IPv6 that leads nowhere) is read
      // by another one. An address is given up for the next when its connection fails or does not answer in the time that it has; once an answer has begun the page is read from it, or not at all.
      const attempt = (index: number): void => {
        const target = targets[index];
        if (over || target === undefined) return;
        const lastOne = index + 1 >= targets.length;
        let answered = false;
        let given = false;
        let made: ClientRequest | undefined;
        const giveUp = (reason: PageFailure): void => {
          if (over || given) return;
          given = true;
          clearTimeout(connecting);
          made?.destroy();
          if (lastOne || left() <= 0) finish(fail(reason));
          else attempt(index + 1);
        };
        try {
          made = request(
            {
              host: target.address,
              port,
              path: `${parsed.pathname}${parsed.search}`,
              method: 'GET',
              // The name is kept for the certificate and for the Host line; the connection is made to the address that was checked. Nothing else is sent: no cookie, no sign-in, no Referer.
              servername: host,
              headers: {
                Host: host,
                'User-Agent': USER_AGENT,
                Accept:
                  'text/html,application/xhtml+xml,text/plain;q=0.9,application/json;q=0.8,*/*;q=0.1',
                'Accept-Encoding': 'identity',
                Connection: 'close',
              },
              agent: false,
              rejectUnauthorized: true,
              minVersion: 'TLSv1.2',
            },
            (res) => {
              if (over || given) {
                res.destroy();
                return;
              }
              answered = true;
              clearTimeout(connecting);
              handle(res, parsed.href, finish);
            },
          );
        } catch {
          giveUp('connect');
          return;
        }
        current = made;
        made.on('error', (error: NodeJS.ErrnoException) => {
          const reason: PageFailure = TLS_FAILURE.test(error.code ?? '') ? 'tls' : 'connect';
          if (answered) finish(fail(reason));
          else giveUp(reason);
        });
        if (!lastOne) {
          connecting = setTimeout(() => giveUp('connect'), Math.min(left(), limits.connectMs));
        }
        made.end();
      };
      attempt(0);
    });
  }

  function handle(
    res: IncomingMessage,
    url: string,
    finish: (result: PageFetchResult) => void,
  ): void {
    const status = res.statusCode ?? 0;
    const refuse = (result: PageFetchResult): void => {
      res.destroy();
      finish(result);
    };
    if (status >= 300 && status < 400) {
      const moved = movedTo(firstOf(res.headers.location), url);
      refuse(fail('moved', { status, ...(moved === undefined ? {} : { moved }) }));
      return;
    }
    if (status !== 200) {
      refuse(fail('status', { status }));
      return;
    }
    const contentType = typeOf(firstOf(res.headers['content-type']));
    if (!TEXT_TYPE.test(contentType)) {
      refuse(fail('type', { status }));
      return;
    }
    const encoding = (firstOf(res.headers['content-encoding']) ?? 'identity').trim().toLowerCase();
    let source: Readable = res;
    if (encoding === 'gzip' || encoding === 'x-gzip') source = res.pipe(zlib.createGunzip());
    else if (encoding === 'deflate') source = res.pipe(zlib.createInflate());
    else if (encoding !== 'identity' && encoding !== '') {
      refuse(fail('encoding', { status }));
      return;
    }

    const chunks: Buffer[] = [];
    let total = 0;
    let done = false;
    const complete = (truncated: boolean): void => {
      if (done) return;
      done = true;
      res.destroy();
      source.destroy();
      finish({
        ok: true,
        url,
        status,
        contentType,
        body: decode(
          Buffer.concat(chunks),
          firstOf(res.headers['content-type']),
          contentType === 'text/html',
        ),
        truncated,
      });
    };
    source.on('data', (chunk: Buffer) => {
      if (done) return;
      const room = limits.maxBytes - total;
      if (chunk.length > room) {
        chunks.push(chunk.subarray(0, room));
        total = limits.maxBytes;
        complete(true);
        return;
      }
      chunks.push(chunk);
      total += chunk.length;
    });
    source.on('end', () => complete(false));
    source.on('error', () => {
      if (done) return;
      done = true;
      res.destroy();
      finish(fail(source === res ? 'connect' : 'encoding'));
    });
    res.on('error', () => {
      if (done) return;
      done = true;
      source.destroy();
      finish(fail('connect'));
    });
  }

  return {
    async fetch(url: string, signal: AbortSignal): Promise<PageFetchResult> {
      try {
        return await read(url, signal);
      } catch {
        return fail('connect');
      }
    },
  };
}

function firstOf(value: IncomingHttpHeaders[string]): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}
