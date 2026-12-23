/**
 * The words of a document, taken out of its bytes: plain text of any of the usual encodings, a web page without its markup, and the text of a Word, PowerPoint or OpenDocument file. Nothing
 * is run or followed: it reads text, and what it cannot read it does not guess.
 */
import { extname } from 'node:path';
import { htmlToText } from '../../../web/htmlText';
import { zipEntries, zipRead, type ZipEntry } from './zip';

export type DocumentKind = 'text' | 'html' | 'word' | 'slides' | 'open-document';

const TEXT_EXTENSIONS = [
  '.txt',
  '.md',
  '.markdown',
  '.log',
  '.csv',
  '.tsv',
  '.json',
  '.xml',
  '.yaml',
  '.yml',
  '.ini',
  '.rst',
];

const KINDS: ReadonlyMap<string, DocumentKind> = new Map<string, DocumentKind>([
  ...TEXT_EXTENSIONS.map((extension) => [extension, 'text'] as const),
  ['.html', 'html'],
  ['.htm', 'html'],
  ['.docx', 'word'],
  ['.pptx', 'slides'],
  ['.odt', 'open-document'],
  ['.odp', 'open-document'],
]);

/** The kind of document that a name says, or null when it is not one that is read. */
export function documentKind(name: string): DocumentKind | null {
  return KINDS.get(extname(name).toLowerCase()) ?? null;
}

export type Extracted =
  | { ok: true; text: string; /** Words of the document were left out. */ cut?: true }
  | { ok: false; why: 'binary' | 'unreadable' | 'empty' };

/** The most that one part of a ZIP may be once it is inflated: a part larger than this is a bomb, or a document larger than is summarized. */
export const MAX_PART_BYTES = 8 * 1024 * 1024;
/** The most of the slides of one presentation that are read. */
export const MAX_SLIDES = 500;
/** The most of the words of a web page that are taken: more than is ever given to a model. */
const MAX_TEXT_CHARS = 200_000;

/** UTF-8 bytes without the start of a character that the end of what was read cut off. */
function withoutPartialCharacter(bytes: Buffer): Buffer {
  for (let back = 1; back <= 3 && back <= bytes.length; back += 1) {
    const byte = bytes[bytes.length - back] ?? 0;
    if (byte < 0x80) return bytes;
    if (byte >= 0xc0) {
      const length = byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : 2;
      return length > back ? bytes.subarray(0, bytes.length - back) : bytes;
    }
  }
  return bytes;
}

/**
 * Text of the bytes: the encoding by its mark, else UTF-8, else the code page of Western Windows. Null for what is not text (it has a zero in it). `cut` says that the bytes are only the first
 * of the file, which may end inside a character.
 */
function decode(bytes: Buffer, cut: boolean): string | null {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.toString('utf16le', 2);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    const swapped = Buffer.from(bytes.subarray(2, bytes.length - ((bytes.length - 2) % 2)));
    return swapped.swap16().toString('utf16le');
  }
  const body =
    bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? bytes.subarray(3) : bytes;
  if (body.includes(0)) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(
      cut ? withoutPartialCharacter(body) : body,
    );
  } catch {
    return new TextDecoder('windows-1252').decode(body);
  }
}

const NAMED: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

/** The characters that the entities of XML and of the common ones of HTML stand for; what is not one stays as it was written. */
function unescape(text: string): string {
  return text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,4});/gi, (whole, name: string) => {
    if (name.startsWith('#')) {
      const code =
        name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
      return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff)
        ? String.fromCodePoint(code)
        : whole;
    }
    return NAMED[name.toLowerCase()] ?? whole;
  });
}

/** What is taken out of an OpenDocument's text before its markup: what was deleted while changes were tracked, and the comments. */
const NOT_TEXT = ['text:tracked-changes', 'office:annotation'] as const;

/** The pieces of XML that may hold "<" or ">" (comments, CDATA, instructions, and tags, whose values of attributes may), and a "<" that begins none of them. */
const MARKUP =
  /<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[[\s\S]*?(?:\]\]>|$)|<\?[\s\S]*?(?:\?>|$)|<(?:[^<>"']|"[^"]*"|'[^']*')*>|</g;

/**
 * The XML without the whole of each element of exactly this name (they do not hold one another), an empty one as its tag alone, in one pass. Only a tag ends an element, not the words of one in a
 * comment, in CDATA or in a value. What follows a "<" that is not written as XML writes it is not taken.
 */
function without(xml: string, name: string): string {
  // Another element whose name begins with this one (an annotation's end mark) is not one of it.
  const opening = new RegExp(`^<${name}[\\s/>]`);
  const closing = new RegExp(`^</${name}\\s*>$`);
  let out = '';
  let from = 0;
  let inside = false;
  for (const { 0: piece, index } of xml.matchAll(MARKUP)) {
    if (piece === '<') return inside ? out : out + xml.slice(from, index);
    if (!inside && opening.test(piece)) {
      out += xml.slice(from, index);
      if (piece.endsWith('/>')) from = index + piece.length;
      else inside = true;
    } else if (inside && closing.test(piece)) {
      inside = false;
      from = index + piece.length;
    }
  }
  return inside ? out : out + xml.slice(from);
}

/** The text of the runs of a part of a Word or PowerPoint file, in their order, with the breaks and tabs between them. No tag spans another `<`, so that the time it takes grows with the part. */
function runsText(xml: string, prefix: 'w' | 'a'): string {
  const token = new RegExp(
    `<${prefix}:t(?:\\s[^<>]*)?>([^<]*)</${prefix}:t>|<${prefix}:tab\\b[^<>]*/>|<${prefix}:br\\b[^<>]*/>|</${prefix}:p>`,
    'g',
  );
  let text = '';
  for (const match of xml.matchAll(token)) {
    if (match[1] !== undefined) text += unescape(match[1]);
    else text += match[0].startsWith(`<${prefix}:tab`) ? '\t' : '\n';
  }
  return text;
}

/**
 * The XML without its comments and processing instructions, which are not part of what the document says (and may hold what looks like its elements); a "<!--" or a "<?" in CDATA or in a value of
 * an attribute begins none.
 */
const withoutAsides = (xml: string): string =>
  xml.replace(MARKUP, (piece) => (piece.startsWith('<!--') || piece.startsWith('<?') ? '' : piece));

/** The part of a ZIP with this name, as text without its comments and instructions, or null. */
function part(bytes: Buffer, entries: readonly ZipEntry[], name: string): string | null {
  const entry = entries.find((candidate) => candidate.name === name);
  if (entry === undefined) return null;
  const content = zipRead(bytes, entry, MAX_PART_BYTES);
  return content === null ? null : withoutAsides(content.toString('utf8'));
}

const SLIDE = /^ppt\/slides\/slide(\d{1,6})\.xml$/;

/** The value of an attribute of a tag, written with either kind of quote. `name` is a pattern. */
function attributeOf(tag: string, name: string): string | undefined {
  const match = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(tag);
  const value = match?.[1] ?? match?.[2];
  return value === undefined ? undefined : unescape(value);
}

/** The part that a relationship of the presentation means by its target: a URI, relative to ppt/presentation.xml or from the root of the package. Empty, which is no part, when it names none there. */
function partNamed(target: string): string {
  try {
    const url = new URL(target, 'pack://package/ppt/presentation.xml');
    if (url.protocol !== 'pack:' || url.host !== 'package') return '';
    return decodeURIComponent(url.pathname.slice(1));
  } catch {
    return '';
  }
}

/** The start and end tags of an XML text, and its empty elements. */
const TAGS = /<(\/?)([\w.:-]+)((?:\s+[\w.:-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g;

/**
 * The tags of the slides of the presentation's list of slides: the list that is a child of its root, and its children, in the namespace of the root (its sections, further in, name the slides
 * again, by number alone). A prefix means what the element, or one around it, declares for it.
 */
function listedSlides(presentation: string): string[] {
  const listed: string[] = [];
  const open: { spaces: ReadonlyMap<string, string>; list: boolean }[] = [];
  let own: string | undefined;
  for (const [tag, close, name = '', attributes = '', empty] of presentation.matchAll(TAGS)) {
    if (close === '/') {
      open.pop();
      continue;
    }
    const spaces = new Map(open.at(-1)?.spaces);
    for (const [, prefix = '', quoted, single] of attributes.matchAll(
      /\sxmlns(?::([\w.-]+))?\s*=\s*(?:"([^"]*)"|'([^']*)')/g,
    )) {
      spaces.set(prefix, unescape(quoted ?? single ?? ''));
    }
    const colon = name.indexOf(':');
    const prefix = colon === -1 ? '' : name.slice(0, colon);
    const local = name.slice(colon + 1);
    // A prefix that is bound to nothing stands for itself.
    const space = spaces.get(prefix) ?? `unbound ${prefix}`;
    own ??= space;
    if (open.at(-1)?.list === true && local === 'sldId' && space === own) listed.push(tag);
    if (empty !== '/') {
      open.push({ spaces, list: open.length === 1 && local === 'sldIdLst' && space === own });
    }
  }
  return listed;
}

/**
 * The parts of the slides in the order of the presentation, as its list of slides and their relationships say, or null when it lists none. A listed slide that they do not lead to is given a
 * name that no part has, so that the presentation is not read at all, rather than in part.
 */
function slideOrder(bytes: Buffer, entries: readonly ZipEntry[]): string[] | null {
  const presentation = part(bytes, entries, 'ppt/presentation.xml');
  if (presentation === null) return null;
  const relations = part(bytes, entries, 'ppt/_rels/presentation.xml.rels') ?? '';
  const targets = new Map<string, string>();
  for (const [tag] of relations.matchAll(/<(?:[\w.-]+:)?Relationship\b[^<>]*>/g)) {
    const id = attributeOf(tag, 'Id');
    const target = attributeOf(tag, 'Target');
    if (id !== undefined && target !== undefined) targets.set(id, partNamed(target));
  }
  const parts = listedSlides(presentation).map(
    (tag) => targets.get(attributeOf(tag, '[\\w.-]+:id') ?? '') ?? '',
  );
  return parts.length === 0 ? null : parts;
}

/** The slides, numbered by their place in the presentation, or by the number of their part when it does not say their order. */
function slidesText(bytes: Buffer, entries: readonly ZipEntry[]): ZipText | null {
  const order = slideOrder(bytes, entries);
  const slides =
    order === null
      ? entries
          .map((entry) => SLIDE.exec(entry.name))
          .filter((match): match is RegExpExecArray => match !== null)
          .map((match): [string, number] => [match[0], Number(match[1])])
          .sort((a, b) => a[1] - b[1])
      : order.map((name, index): [string, number] => [name, index + 1]);
  const texts: string[] = [];
  let taken = 0;
  let cut = slides.length > MAX_SLIDES;
  for (const [name, number] of slides.slice(0, MAX_SLIDES)) {
    const xml = part(bytes, entries, name);
    if (xml === null) return null;
    // What all the slides take is bounded as one part is.
    taken += xml.length;
    if (taken > MAX_PART_BYTES) {
      cut = true;
      break;
    }
    texts.push(`Slide ${String(number)}:\n${runsText(xml, 'a')}`);
  }
  return { raw: texts.join('\n'), cut };
}

/** The words of a package and whether some of them were left out. */
interface ZipText {
  raw: string;
  cut: boolean;
}

function zipText(kind: 'word' | 'slides' | 'open-document', bytes: Buffer): ZipText | null {
  const entries = zipEntries(bytes);
  if (entries === null) return null;
  if (kind === 'word') {
    const xml = part(bytes, entries, 'word/document.xml');
    return xml === null ? null : { raw: runsText(xml, 'w'), cut: false };
  }
  if (kind === 'slides') return slidesText(bytes, entries);
  const xml = part(bytes, entries, 'content.xml');
  if (xml === null) return null;
  const body = NOT_TEXT.reduce(without, xml);
  return {
    raw: unescape(
      body.replace(/<\/text:(?:p|h)>|<text:line-break\s*\/>/g, '\n').replace(/<[^<>]*>/g, ''),
    ),
    cut: false,
  };
}

/** Blank lines and spaces that say nothing, taken out. */
const tidy = (text: string): string =>
  text
    .replace(/\r\n?/g, '\n')
    .replace(/[^\S\n]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

/** `cut` says that the bytes are only the first of the file. */
export function extractText(kind: DocumentKind, bytes: Buffer, cut = false): Extracted {
  let raw: string | null;
  let left = false;
  if (kind === 'text' || kind === 'html') {
    raw = decode(bytes, cut);
    if (raw === null) return { ok: false, why: 'binary' };
    if (kind === 'html') raw = htmlToText(raw, { maxChars: MAX_TEXT_CHARS }).text;
  } else {
    const taken = zipText(kind, bytes);
    if (taken === null) return { ok: false, why: 'unreadable' };
    raw = taken.raw;
    left = taken.cut;
  }
  const text = tidy(raw);
  if (text === '') return { ok: false, why: 'empty' };
  return left ? { ok: true, text, cut: true } : { ok: true, text };
}
