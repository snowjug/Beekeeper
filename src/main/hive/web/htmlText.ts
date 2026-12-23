/**
 * The words of a web page (AG-03): what a person who looked at the page would read, as plain text, and apart from it what is on the page and is not shown (the words of a comment, of an
 * element that is hidden, the tooltips). The model is given the first and never the second; the second is only read for orders (`scanForInjection`), so that a page that hides text for a
 * model is found, and what it hides is not handed on.
 *
 * It is not a parser of HTML (the page is not run, no style sheet is read, nothing is fetched) and it does not try to be right about a broken page: it is meant to be read in a moment
 * whatever is put to it. The markup is read once, forwards, as far as a number of characters, and nothing in it is read twice: a tag is read to its end and the next one begins there, and the
 * markup that ends inside a tag is not words (a browser makes nothing of it either). What is dropped is dropped whole (scripts, styles, templates, drawings, frames) by looking for its closing
 * tag, and the elements that are open are kept in a short list that has a bound. Where it follows what a browser does (a slash before the `>` means nothing in HTML but in a drawing, and a
 * template holds templates) it is so that a page cannot show the model what it does not show a person.
 */

export interface PageText {
  /** The title of the page, on one line, cut short. */
  title: string;
  /** What a reader sees, in lines. */
  text: string;
  /** What is on the page and a reader does not see: for the scan for orders only. */
  unseen: string;
  /** The page, or its words, were longer than what is read of one. */
  truncated: boolean;
}

export interface HtmlOptions {
  /** The address of the page: a link that has no site is read as an address of it. */
  base?: string;
  /** The most characters of text. Default 20 000. */
  maxChars?: number;
  /**
   * What is done to the words of a title and to the words that stand for a picture, on one line and whole, before they are cut short (the secrets in them are hidden): a number that stands across the cut is
   * whole when it is hidden, and not left as a piece that no longer looks like one. Default: nothing.
   */
  hide?: (text: string) => string;
}

export const DEFAULT_PAGE_CHARS = 20_000;
/** At most this many characters of the markup are read. */
const MAX_MARKUP_CHARS = 1_500_000;
/** At most this many characters of what is not shown are kept. */
const MAX_UNSEEN_CHARS = 20_000;
/** The most elements that are kept as open. */
const MAX_OPEN = 512;
/** Only the first links of a page are given with their addresses. */
const MAX_LINKS = 40;
/** The longest address that is given. */
const MAX_LINK_CHARS = 300;
const MAX_TITLE_CHARS = 200;
const MAX_ALT_CHARS = 200;

/** Elements that have no content, and no end. */
const VOID = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

/** Elements whose content is not words: dropped to the closing tag, and not read at all. */
const DROPPED = new Set([
  'script',
  'style',
  'template',
  'noscript',
  'svg',
  'iframe',
  'object',
  'canvas',
]);

/** Elements that may hold one of their own name: where the first one ends is not where the outer one does. */
const NESTS = new Set(['template', 'svg', 'object', 'canvas']);

/** The elements of drawings and formulas: the only ones in which a slash before the `>` ends the element, as it does not anywhere else in HTML. */
const FOREIGN = new Set(['svg', 'math']);

const PARAGRAPH_BREAKS = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote']);
const LINE_BREAKS = new Set([
  'div',
  'section',
  'article',
  'header',
  'footer',
  'nav',
  'main',
  'aside',
  'ul',
  'ol',
  'li',
  'table',
  'tr',
  'pre',
  'hr',
  'form',
  'fieldset',
  'figure',
  'figcaption',
  'dl',
  'dt',
  'dd',
  'details',
  'summary',
  'address',
  'caption',
  'thead',
  'tbody',
  'tfoot',
  'center',
]);

/** The open elements that a start tag ends, as the end tag of them is left out in a page that is written that way. */
const ENDS: Readonly<Record<string, readonly string[]>> = {
  li: ['li'],
  dt: ['dt', 'dd'],
  dd: ['dt', 'dd'],
  tr: ['td', 'th', 'tr'],
  td: ['td', 'th'],
  th: ['td', 'th'],
  option: ['option'],
};

const NAMED: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
  copy: '\u00a9',
  reg: '\u00ae',
  trade: '\u2122',
  hellip: '\u2026',
  mdash: '\u2014',
  ndash: '\u2013',
  laquo: '\u00ab',
  raquo: '\u00bb',
  lsquo: '\u2018',
  rsquo: '\u2019',
  ldquo: '\u201c',
  rdquo: '\u201d',
  bull: '\u2022',
  middot: '\u00b7',
  euro: '\u20ac',
  pound: '\u00a3',
  yen: '\u00a5',
  cent: '\u00a2',
  deg: '\u00b0',
  plusmn: '\u00b1',
  times: '\u00d7',
  divide: '\u00f7',
  frac12: '\u00bd',
  sect: '\u00a7',
  para: '\u00b6',
  larr: '\u2190',
  rarr: '\u2192',
  uarr: '\u2191',
  darr: '\u2193',
  check: '\u2713',
  hearts: '\u2665',
};

const ENTITY = /&(?:#(\d{1,8})|#[xX]([0-9a-fA-F]{1,6})|([A-Za-z][A-Za-z0-9]{1,31}));/g;

/** A number of an entity that stands for a sign that is text: not a control, not a half of a pair, not beyond the last one. */
function isTextSign(code: number): boolean {
  if (code === 0x09 || code === 0x0a) return true;
  if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return false;
  return code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff);
}

function decodeEntities(text: string): string {
  if (!text.includes('&')) return text;
  return text.replace(ENTITY, (whole: string, decimal?: string, hex?: string, named?: string) => {
    if (named !== undefined) return NAMED[named] ?? NAMED[named.toLowerCase()] ?? whole;
    const code = decimal !== undefined ? Number(decimal) : parseInt(hex ?? '', 16);
    return isTextSign(code) ? String.fromCodePoint(code) : whole;
  });
}

const oneLine = (text: string, limit: number, hide?: (text: string) => string): string => {
  const line = text.replace(/\s+/g, ' ').trim();
  const words = hide === undefined ? line : hide(line);
  return words.length > limit ? words.slice(0, limit).trimEnd() : words;
};

/** How far before the end of a piece the `&` of an entity that the end would cut can stand: an entity is at most this long. */
const ENTITY_REACH = 12;

/** Where a piece of `text` that begins at `from` and is meant to end at `to` ends: not inside an entity that is cut off (`&#x4E`), and not in the middle of a character of two units. */
function pieceEnd(text: string, from: number, to: number): number {
  if (to >= text.length) return text.length;
  // Only the last signs before the cut can be the start of an entity that the cut leaves half written: looking further back is looking at text that was read already, and takes as long as it is.
  for (let at = to - 1; at > from && to - at <= ENTITY_REACH; at -= 1) {
    if (text[at] === '&') return at;
  }
  return /[\ud800-\udbff]/.test(text[to - 1] ?? '') ? to - 1 : to;
}

/** Text that is cut at a number of characters, not in the middle of a character of two units. */
export function cut(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const end = /[\ud800-\udbff]/.test(text[limit - 1] ?? '') ? limit - 1 : limit;
  return text.slice(0, end);
}

/** What is written for a reader: words with one space between, lines with the breaks that the elements ask for. */
class Writer {
  out = '';
  truncated = false;
  /** The newlines that the next words are put after (0, 1 or 2). */
  private pending = 0;
  private space = false;
  /** What stands in front of the next words: the mark of a list item or the sign between two cells. */
  private marker = '';
  private cells = 0;

  constructor(private readonly limit: number) {}

  get full(): boolean {
    return this.truncated;
  }

  /** How many characters can still be written. */
  get room(): number {
    return Math.max(0, this.limit - this.out.length);
  }

  /** Words of a text: whatever space there is between them, and at their ends, becomes one space. */
  words(raw: string): void {
    if (this.full || raw === '') return;
    const body = raw.replace(/\s+/g, ' ');
    const trimmed = body.trim();
    if (trimmed === '') {
      this.space = true;
      return;
    }
    if (body.startsWith(' ')) this.space = true;
    this.put(trimmed);
    if (body.endsWith(' ')) this.space = true;
  }

  /** Text that is kept as it is, with its spaces and lines (inside a `pre`). */
  verbatim(raw: string): void {
    if (this.full || raw === '') return;
    this.put(raw.replace(/\r\n?/g, '\n'), true);
  }

  /** Something that is part of the line, put straight after what is there (the address of a link). */
  append(piece: string): void {
    if (this.full) return;
    this.push(piece);
  }

  /** The elements that are blocks put their words on lines of their own: `lines` newlines before what follows (1 or 2). */
  block(lines: 1 | 2): void {
    this.pending = Math.max(this.pending, lines);
  }

  /** A line break that is asked for: each one is one more line, at most one blank line. */
  lineBreak(): void {
    this.pending = Math.min(2, this.pending + 1);
  }

  item(): void {
    this.marker = '- ';
  }

  endItem(): void {
    this.marker = '';
  }

  /** A row of a table begins: its first cell has no sign in front of it. */
  row(): void {
    this.cells = 0;
  }

  /** A cell of a table begins: the cells of a row are told apart by a sign. */
  cell(): void {
    if (this.cells > 0) {
      this.space = true;
      this.marker = '| ';
    }
    this.cells += 1;
  }

  private put(body: string, keepLeading = false): void {
    let before = '';
    if (this.out !== '') {
      if (this.pending > 0) before = '\n'.repeat(this.pending);
      else if (this.space && !keepLeading) before = ' ';
    }
    this.pending = 0;
    this.space = false;
    const marker = this.marker;
    this.marker = '';
    this.push(`${before}${marker}${body}`);
  }

  private push(piece: string): void {
    if (this.truncated) return;
    const room = this.limit - this.out.length;
    if (piece.length > room) {
      this.out += cut(piece, room);
      this.truncated = true;
      return;
    }
    this.out += piece;
  }

  result(): string {
    return this.out.trimEnd();
  }
}

/** What is on the page and not shown: words, one after another, up to a number of characters. */
class Unseen {
  private parts: string[] = [];
  private length = 0;

  add(raw: string): void {
    if (this.length >= MAX_UNSEEN_CHARS || raw === '') return;
    const room = (MAX_UNSEEN_CHARS - this.length) * 2;
    const body = decodeEntities(raw.length > room ? raw.slice(0, room) : raw)
      .replace(/\s+/g, ' ')
      .trim();
    if (body === '') return;
    const piece = cut(body, MAX_UNSEEN_CHARS - this.length);
    this.parts.push(piece);
    this.length += piece.length + 1;
  }

  toString(): string {
    return this.parts.join(' ');
  }
}

interface Tag {
  name: string;
  closing: boolean;
  selfClosing: boolean;
  attributes: ReadonlyMap<string, string>;
  /** The index after the `>`. */
  end: number;
}

const WANTED = new Set([
  'href',
  'alt',
  'style',
  'hidden',
  'aria-hidden',
  'title',
  'aria-label',
  'open',
]);
const SPACE = /\s/;
/** The characters of the name of a tag, of the name of an attribute and of a value without quotes, each read in one run: a page can be made of nothing but tags. */
const NAME_RUN = /[A-Za-z0-9:_-]*/y;
const ATTRIBUTE_RUN = /[^\s=>/]*/y;
const VALUE_RUN = /[^\s>]*/y;
const NO_ATTRIBUTES: ReadonlyMap<string, string> = new Map();

/** The index after the run of characters of the pattern (a sticky one that can match nothing) that begins at `from`. */
function runEnd(pattern: RegExp, text: string, from: number): number {
  pattern.lastIndex = from;
  pattern.test(text);
  return pattern.lastIndex;
}

/** The tag that begins at `from` (a `<`), or null where the markup ends before it does. Read once, forwards, as far as its end (a tag has no length that is too long: a picture may be in it): the signs that are not part of a name or a value are passed over. */
function readTag(html: string, from: number): Tag | null {
  const limit = html.length;
  let at = from + 1;
  const closing = html[at] === '/';
  if (closing) at += 1;
  const nameFrom = at;
  at = runEnd(NAME_RUN, html, at);
  const name = html.slice(nameFrom, at).toLowerCase();
  let attributes: Map<string, string> | null = null;
  let selfClosing = false;
  while (at < limit) {
    const char = html[at] ?? '';
    if (char === '>') {
      return { name, closing, selfClosing, attributes: attributes ?? NO_ATTRIBUTES, end: at + 1 };
    }
    if (SPACE.test(char)) {
      at += 1;
      continue;
    }
    if (char === '/') {
      selfClosing = html[at + 1] === '>';
      at += 1;
      continue;
    }
    // An attribute: its name, and, after an equals sign, its value, which may be in quotes.
    const attributeFrom = at;
    at = runEnd(ATTRIBUTE_RUN, html, at);
    if (at === attributeFrom) at += 1;
    const key = html.slice(attributeFrom, at).toLowerCase();
    while (at < limit && SPACE.test(html[at] ?? '')) at += 1;
    let value = '';
    if (html[at] === '=') {
      at += 1;
      while (at < limit && SPACE.test(html[at] ?? '')) at += 1;
      const quote = html[at];
      if (quote === '"' || quote === "'") {
        const close = html.indexOf(quote, at + 1);
        if (close === -1 || close >= limit) return null;
        value = html.slice(at + 1, close);
        at = close + 1;
      } else {
        const valueFrom = at;
        at = runEnd(VALUE_RUN, html, at);
        value = html.slice(valueFrom, at);
      }
    }
    if (WANTED.has(key)) {
      attributes ??= new Map<string, string>();
      if (!attributes.has(key)) attributes.set(key, value);
    }
  }
  return null;
}

/** Nothing, as a size is written: 0, 0.0, .0, 00. */
const ZERO = '(?:0+(?:\\.0*)?|\\.0+)';
// Nothing is nothing in any unit: what follows the number may be a unit or the end, but not a digit or a point that goes on with it.
const NO_FONT_SIZE = new RegExp(`(?:^|;)font-size:${ZERO}(?![\\d.])`);
const NO_OPACITY = new RegExp(`(?:^|;)opacity:${ZERO}(?![\\d.])`);
const NO_WIDTH = new RegExp(`(?:^|;)(?:max-)?width:${ZERO}(?![\\d.])`);
const NO_HEIGHT = new RegExp(`(?:^|;)(?:max-)?height:${ZERO}(?![\\d.])`);

/** Whether a style hides what is in it from a reader: gone, invisible, of no size, clear, or put far off the page. The comments of a style are not part of it (a browser leaves them out). */
function hidesBy(style: string): boolean {
  if (style === '') return false;
  const css = style
    .replace(/\/\*[\s\S]*?(?:\*\/|$)/g, '')
    .toLowerCase()
    .replace(/!important/g, '')
    .replace(/\s+/g, '');
  if (css === '') return false;
  if (/(?:^|;)display:none/.test(css) || /(?:^|;)visibility:(?:hidden|collapse)/.test(css)) {
    return true;
  }
  if (NO_FONT_SIZE.test(css)) return true;
  if (NO_OPACITY.test(css)) return true;
  if (/(?:^|;)color:transparent/.test(css)) return true;
  if (/(?:^|;)(?:left|right|top|bottom):-\d{4,}/.test(css)) return true;
  if (/(?:^|;)text-indent:-\d{4,}/.test(css)) return true;
  if (/(?:^|;)clip:rect\(0(?:px)?,?0(?:px)?,?0(?:px)?,?0(?:px)?\)/.test(css)) return true;
  const noWidth = NO_WIDTH.test(css);
  const noHeight = NO_HEIGHT.test(css);
  const clipped = /(?:^|;)overflow:hidden/.test(css);
  return (noWidth && noHeight) || ((noWidth || noHeight) && clipped);
}

interface Open {
  name: string;
  /** For a link that is read: where its words begin in what was written, and the address. */
  link?: { from: number; address: string };
  /** A `details` that is closed: it shows its summary and nothing else of what is in it. */
  collapsed?: true;
  /** A closed `details` whose summary has begun: another summary is not the one that is shown. */
  summed?: true;
  /** For the summary of a closed `details`: where the hiding of the `details` stands, which comes back when the summary ends. */
  resume?: number;
}

/** The elements that a browser does not show though nothing on the page hides them (its own style sheet puts `display: none` on them), with the text that is in them: the suggestions of a field, the brackets of a ruby, the words for a browser that has no frames or no plug-in, and the fallback of a video or a sound (that a browser shows only when it cannot play it). */
const NOT_SHOWN = new Set(['datalist', 'noembed', 'noframes', 'rp', 'audio', 'video']);

/** The address of a link, as an address that may be read, or null. */
function addressOf(href: string, base: string | undefined): string | null {
  const text = decodeEntities(href).trim();
  if (text === '' || text.startsWith('#')) return null;
  try {
    const url = base === undefined ? new URL(text) : new URL(text, base);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return url.href.length > MAX_LINK_CHARS ? null : url.href;
  } catch {
    return null;
  }
}

/** The elements whose content is text and not elements: it is read to their own closing tag, so that a closing tag that is written in it is not one of an element that holds them. */
const TEXT_ELEMENTS = new Set([
  'script',
  'style',
  'textarea',
  'title',
  'xmp',
  'iframe',
  'noembed',
  'noframes',
  'noscript',
]);

/**
 * Where the closing tag of an element that is read as it stands (a script, a title) is: the first one, whatever the case and whatever stands before its `>`. Where there is none, the end of the
 * page. For an element that may hold one of its own name (`nests`) the markup in it is read tag by tag and the closing tag is the one that no inner element has opened for, as a browser has it:
 * what is behind the first closing tag of a template that holds a template is still inside the outer one, and a closing tag that is written in a value, a comment or a script of what is inside is not
 * one. Everything is read once, forwards.
 */
function closingOf(
  html: string,
  name: string,
  from: number,
  nests = false,
): { from: number; after: number } {
  const over = { from: html.length, after: html.length };
  if (!nests) {
    const closing = new RegExp(`</${name}(?=[\\s/>])`, 'gi');
    closing.lastIndex = from;
    const found = closing.exec(html);
    if (found === null) return over;
    const end = html.indexOf('>', closing.lastIndex);
    return { from: found.index, after: end === -1 ? html.length : end + 1 };
  }
  let depth = 1;
  let at = from;
  for (;;) {
    const open = html.indexOf('<', at);
    if (open === -1) return over;
    if (html.startsWith('<!--', open)) {
      const close = html.indexOf('-->', open + 4);
      if (close === -1) return over;
      at = close + 3;
      continue;
    }
    const next = html[open + 1] ?? '';
    if (next === '!' || next === '?') {
      const close = html.indexOf('>', open + 2);
      if (close === -1) return over;
      at = close + 1;
      continue;
    }
    if (!/[A-Za-z/]/.test(next)) {
      at = open + 1;
      continue;
    }
    // A tag is read to its end, so that a value that has a tag in it is not taken for one; the markup that ends inside a tag has no closing tag after it.
    const tag = readTag(html, open);
    if (tag === null) return over;
    at = tag.end;
    if (tag.name === name) {
      if (tag.closing) {
        depth -= 1;
        if (depth === 0) return { from: open, after: tag.end };
      } else if (!(tag.selfClosing && FOREIGN.has(name))) {
        depth += 1;
      }
    } else if (!tag.closing && TEXT_ELEMENTS.has(tag.name)) {
      at = closingOf(html, tag.name, at).after;
    }
  }
}

/** The markup that was cut off, without the start of a tag that the cut left half written (what was never finished is not words). */
function withoutOpenTag(markup: string): string {
  const open = markup.lastIndexOf('<');
  return open !== -1 && markup.indexOf('>', open) === -1 ? markup.slice(0, open) : markup;
}

export function htmlToText(html: string, options: HtmlOptions = {}): PageText {
  const limit = options.maxChars ?? DEFAULT_PAGE_CHARS;
  const markupCut = html.length > MAX_MARKUP_CHARS;
  const source = markupCut ? withoutOpenTag(html.slice(0, MAX_MARKUP_CHARS)) : html;
  const writer = new Writer(limit);
  const unseen = new Unseen();
  const open: Open[] = [];
  const counts = new Map<string, number>();
  // The elements that were opened when the list of those that are open was full are not kept: only their names are counted, so that the end tag of one of them is not taken for the end of an
  // element that is kept, a hidden one among them (a browser has no such bound, and what is hidden stays hidden until its own end).
  const lost = new Map<string, number>();
  let lostCount = 0;
  // Where an element that hides and was not kept stands among the elements that were not: what follows is hidden until fewer than that many are left (0: there is none).
  let lostHider = 0;
  // The address that a link is read against: the one of the page, or the first base that the page gives.
  let base = options.base;
  let baseGiven = false;
  let hiddenFrom = -1;
  let preDepth = 0;
  let links = 0;
  let title: string | null = null;
  // What is hidden from a title or the words of a picture is checked for orders as it was, all of it: masking must not keep an order from the check.
  const hiddenRaw: string[] = [];
  const mask = options.hide;
  const hide =
    mask === undefined
      ? undefined
      : (text: string): string => {
          const told = mask(text);
          if (told !== text) hiddenRaw.push(text);
          return told;
        };

  const show = (raw: string): void => {
    if (hiddenFrom >= 0) {
      unseen.add(raw);
      return;
    }
    // Taken in pieces, each as long as what can still be written might need (an entity takes up to ten signs for one) and none ending inside an entity, until the words fit or the text is read:
    // what is left of a text that holds blanks and entities is not thrown away unread.
    let from = 0;
    while (from < raw.length && !writer.full) {
      const to = pieceEnd(raw, from, from + writer.room * 12 + 64);
      const piece = decodeEntities(raw.slice(from, to));
      if (preDepth > 0) writer.verbatim(piece);
      else writer.words(piece);
      from = to;
    }
  };

  const popTo = (index: number): void => {
    if (open.length > index && lostCount > 0) {
      // Whatever was opened in an element that is kept ends with it, and the elements that were not kept were opened in it.
      lost.clear();
      lostCount = 0;
      lostHider = 0;
    }
    while (open.length > index) {
      const gone = open.pop();
      if (gone === undefined) break;
      counts.set(gone.name, (counts.get(gone.name) ?? 1) - 1);
      if (gone.name === 'pre') preDepth = Math.max(0, preDepth - 1);
      // The summary that was shown ends: the rest of its `details` is hidden again.
      if (gone.resume !== undefined && hiddenFrom < 0) hiddenFrom = gone.resume;
      if (gone.link !== undefined && hiddenFrom < 0) {
        const words = writer.out.slice(gone.link.from).trim();
        if (words !== '' && words !== gone.link.address && links < MAX_LINKS) {
          links += 1;
          writer.append(` (${gone.link.address})`);
        }
      }
    }
    if (hiddenFrom >= 0 && open.length <= hiddenFrom) hiddenFrom = -1;
  };

  let at = 0;
  while (at < source.length && !writer.full) {
    const next = source.indexOf('<', at);
    if (next === -1) {
      show(source.slice(at));
      break;
    }
    if (next > at) show(source.slice(at, next));
    if (writer.full) break;
    at = next;

    const after = source[at + 1] ?? '';
    if (source.startsWith('<!--', at)) {
      const close = source.indexOf('-->', at + 4);
      unseen.add(source.slice(at + 4, close === -1 ? source.length : close));
      at = close === -1 ? source.length : close + 3;
      continue;
    }
    if (after === '!' || after === '?') {
      const close = source.indexOf('>', at + 2);
      at = close === -1 ? source.length : close + 1;
      continue;
    }
    if (!/[A-Za-z/]/.test(after)) {
      show('<');
      at += 1;
      continue;
    }
    const tag = readTag(source, at);
    if (tag === null) {
      // The markup ends inside a tag (a quote that is never closed, a `>` that never comes): what is left is that tag, and a browser shows nothing of it. It is only read for orders.
      unseen.add(source.slice(at));
      break;
    }
    // `</>` and `</ x>` are closing tags that name nothing: they close nothing, and are gone up to their `>`.
    at = tag.end;

    if (tag.closing) {
      const visible = hiddenFrom < 0;
      const unkept = lost.get(tag.name) ?? 0;
      if (unkept > 0) {
        // The nearest open element of that name is one that was not kept: it ends, and what is kept stays as it is.
        lost.set(tag.name, unkept - 1);
        lostCount -= 1;
        if (lostHider > lostCount) {
          hiddenFrom = -1;
          lostHider = 0;
        }
      } else if ((counts.get(tag.name) ?? 0) > 0) {
        let index = open.length - 1;
        while (index >= 0 && open[index]?.name !== tag.name) index -= 1;
        popTo(Math.max(index, 0));
      }
      // What was hidden does not break the lines of what is shown.
      if (visible) endBlock(tag.name, writer);
      continue;
    }

    // A slash before the `>` means something only in a drawing or a formula: anywhere else in HTML it is ignored, so `<script src="a.js" />` opens a script that has the rest of the page in it,
    // and `<div hidden/>` opens an element that is hidden.
    const selfClosing = tag.selfClosing && (FOREIGN.has(tag.name) || (counts.get('math') ?? 0) > 0);

    if (tag.name === 'base' && !baseGiven && tag.attributes.has('href')) {
      const given = addressOf(tag.attributes.get('href') ?? '', base);
      if (given !== null) {
        base = given;
        baseGiven = true;
      }
      continue;
    }

    if (tag.name === 'title') {
      const closing = closingOf(source, 'title', at);
      if (title === null) {
        // The whole title: a cut in the markup, before the blanks are collapsed and the secrets hidden, can leave the first digits of a card number.
        const inner = source.slice(at, closing.from);
        title = oneLine(decodeEntities(inner), MAX_TITLE_CHARS, hide);
      }
      at = closing.after;
      continue;
    }
    if (DROPPED.has(tag.name)) {
      if (!selfClosing) at = closingOf(source, tag.name, at, NESTS.has(tag.name)).after;
      continue;
    }

    // An element that ends what is open before it: a paragraph that is not closed, a list item, a cell.
    const ended = ENDS[tag.name];
    while (ended?.includes(open[open.length - 1]?.name ?? '')) popTo(open.length - 1);
    if (
      open[open.length - 1]?.name === 'p' &&
      (PARAGRAPH_BREAKS.has(tag.name) || LINE_BREAKS.has(tag.name))
    ) {
      popTo(open.length - 1);
    }

    const hides =
      tag.attributes.has('hidden') ||
      decodeEntities(tag.attributes.get('aria-hidden') ?? '')
        .trim()
        .toLowerCase() === 'true' ||
      hidesBy(decodeEntities(tag.attributes.get('style') ?? '')) ||
      NOT_SHOWN.has(tag.name) ||
      (tag.name === 'dialog' && !tag.attributes.has('open'));
    // A `details` that is not open shows its summary, the first one that stands directly in it, and nothing else of what it holds.
    const collapses = tag.name === 'details' && !tag.attributes.has('open') && !hides;
    const detailsOf = open[open.length - 1];
    const summaryOf =
      tag.name === 'summary' &&
      detailsOf?.collapsed === true &&
      detailsOf.summed !== true &&
      hiddenFrom === open.length - 1
        ? detailsOf
        : undefined;
    const tooltip = tag.attributes.get('title') ?? tag.attributes.get('aria-label');
    if (tooltip !== undefined) unseen.add(tooltip);

    // The words in a box are text, and not elements: a character reference is read and a tag is not, to the closing tag of the box (a line break right after the opening one is not one of its words).
    if (tag.name === 'textarea') {
      const closing = closingOf(source, 'textarea', at);
      const inner = source.slice(at, closing.from).replace(/^(?:\r\n|\r|\n)/, '');
      at = closing.after;
      if (hides) {
        unseen.add(inner);
      } else {
        preDepth += 1;
        show(inner);
        preDepth -= 1;
      }
      continue;
    }

    if (!VOID.has(tag.name) && !selfClosing) {
      if (open.length < MAX_OPEN) {
        const entry: Open = { name: tag.name };
        const address =
          tag.name === 'a' && !hides && hiddenFrom < 0
            ? addressOf(tag.attributes.get('href') ?? '', base)
            : null;
        if (address !== null) entry.link = { from: writer.out.length, address };
        if ((hides || collapses) && hiddenFrom < 0) {
          hiddenFrom = open.length;
          if (collapses) entry.collapsed = true;
        } else if (summaryOf !== undefined) {
          summaryOf.summed = true;
          // The first summary is the one that shows: where it is hidden itself, nothing of the details does.
          if (!hides) {
            entry.resume = hiddenFrom;
            hiddenFrom = -1;
          }
        }
        open.push(entry);
        counts.set(tag.name, (counts.get(tag.name) ?? 0) + 1);
        if (tag.name === 'pre') preDepth += 1;
      } else {
        lost.set(tag.name, (lost.get(tag.name) ?? 0) + 1);
        lostCount += 1;
        if ((hides || collapses) && hiddenFrom < 0) {
          // Too many are open to keep this one: what follows is hidden until as many of those that were not kept have ended as there were when it began.
          hiddenFrom = MAX_OPEN;
          lostHider = lostCount;
        }
      }
    }
    // A hidden element that has no end (an image, a break) is hidden for itself only.
    if (hiddenFrom >= 0 || (hides && VOID.has(tag.name))) {
      if (tag.name === 'img') unseen.add(tag.attributes.get('alt') ?? '');
      continue;
    }
    startBlock(tag, writer, hide);
  }

  popTo(0);
  return {
    title: title ?? '',
    text: writer.result(),
    unseen: [unseen.toString(), ...hiddenRaw].filter((part) => part !== '').join(' '),
    truncated: markupCut || writer.truncated,
  };
}

/** What a start tag does to the lines: the breaks of its element, the mark of a list item, the sign between two cells, the words of an image. */
function startBlock(tag: Tag, writer: Writer, hide?: (text: string) => string): void {
  const { name } = tag;
  if (name === 'br') {
    writer.lineBreak();
  } else if (name === 'img') {
    const alt = oneLine(decodeEntities(tag.attributes.get('alt') ?? ''), MAX_ALT_CHARS, hide);
    if (alt !== '') writer.words(` [image: ${alt}] `);
  } else if (name === 'li') {
    writer.block(1);
    writer.item();
  } else if (name === 'td' || name === 'th') {
    writer.cell();
  } else if (name === 'tr') {
    writer.block(1);
    writer.row();
  } else if (PARAGRAPH_BREAKS.has(name)) {
    writer.block(2);
  } else if (LINE_BREAKS.has(name)) {
    writer.block(1);
  }
}

function endBlock(name: string, writer: Writer): void {
  if (name === 'li') {
    writer.endItem();
    writer.block(1);
  } else if (PARAGRAPH_BREAKS.has(name)) {
    writer.block(2);
  } else if (LINE_BREAKS.has(name)) {
    writer.block(1);
  }
}

/** A page that is text and not markup (plain text, JSON, CSV): without the signs that do not belong in text, with its lines, and no more than one blank line at a time. */
export function plainToText(text: string, maxChars: number): PageText {
  const clean = text
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/[ \t]+(?=\n)/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  const truncated = clean.length > maxChars;
  return {
    title: '',
    text: truncated ? cut(clean, maxChars).trimEnd() : clean,
    unseen: '',
    truncated,
  };
}
