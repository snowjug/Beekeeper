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
  { ok: true; text: string } | { ok: false; why: 'binary' | 'unreadable' | 'empty' };

/** The most that one part of a ZIP may be once it is inflated: a part larger than this is a bomb, or a document larger than is summarized. */
export const MAX_PART_BYTES = 8 * 1024 * 1024;
/** The most of the slides of one presentation that are read. */
const MAX_SLIDES = 500;
/** The most of the words of a web page that are taken: more than is ever given to a model. */
const MAX_TEXT_CHARS = 200_000;

/** Text of the bytes: the encoding by its mark, else UTF-8, else the code page of Western Windows. Null for what is not text (it has a zero in it). */
function decode(bytes: Buffer): string | null {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.toString('utf16le', 2);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    const swapped = Buffer.from(bytes.subarray(2, bytes.length - ((bytes.length - 2) % 2)));
    return swapped.swap16().toString('utf16le');
  }
  const body =
    bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? bytes.subarray(3) : bytes;
  if (body.includes(0)) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(body);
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
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return NAMED[name.toLowerCase()] ?? whole;
  });
}

/** What is taken out of an OpenDocument's text before its markup: what was deleted while changes were tracked, and the comments. */
const NOT_TEXT = ['text:tracked-changes', 'office:annotation'] as const;

/** The XML without the whole of each element of a name (they do not hold one another), in one pass. */
function without(xml: string, name: string): string {
  let out = '';
  let at = 0;
  while (at < xml.length) {
    const open = xml.indexOf(`<${name}`, at);
    if (open === -1) break;
    out += xml.slice(at, open);
    const close = xml.indexOf(`</${name}>`, open);
    at = close === -1 ? xml.length : close + name.length + 3;
  }
  return out + xml.slice(at);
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

/** The part of a ZIP with this name, as text, or null. */
function part(bytes: Buffer, entries: readonly ZipEntry[], name: string): string | null {
  const entry = entries.find((candidate) => candidate.name === name);
  if (entry === undefined) return null;
  const content = zipRead(bytes, entry, MAX_PART_BYTES);
  return content === null ? null : content.toString('utf8');
}

function zipText(kind: 'word' | 'slides' | 'open-document', bytes: Buffer): string | null {
  const entries = zipEntries(bytes);
  if (entries === null) return null;
  if (kind === 'word') {
    const xml = part(bytes, entries, 'word/document.xml');
    return xml === null ? null : runsText(xml, 'w');
  }
  if (kind === 'slides') {
    const slides = entries
      .map((entry) => /^ppt\/slides\/slide(\d{1,6})\.xml$/.exec(entry.name))
      .filter((match): match is RegExpExecArray => match !== null)
      .sort((a, b) => Number(a[1]) - Number(b[1]))
      .slice(0, MAX_SLIDES);
    const texts: string[] = [];
    let taken = 0;
    for (const [name, number] of slides) {
      const xml = part(bytes, entries, name);
      if (xml === null) return null;
      // What all the slides take is bounded as one part is.
      taken += xml.length;
      if (taken > MAX_PART_BYTES) break;
      texts.push(`Slide ${number ?? ''}:\n${runsText(xml, 'a')}`);
    }
    return texts.join('\n');
  }
  const xml = part(bytes, entries, 'content.xml');
  if (xml === null) return null;
  const body = NOT_TEXT.reduce(without, xml);
  return unescape(
    body.replace(/<\/text:(?:p|h)>|<text:line-break\s*\/>/g, '\n').replace(/<[^<>]*>/g, ''),
  );
}

/** Blank lines and spaces that say nothing, taken out. */
const tidy = (text: string): string =>
  text
    .replace(/\r\n?/g, '\n')
    .replace(/[^\S\n]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

export function extractText(kind: DocumentKind, bytes: Buffer): Extracted {
  let raw: string | null;
  if (kind === 'text' || kind === 'html') {
    raw = decode(bytes);
    if (raw === null) return { ok: false, why: 'binary' };
    if (kind === 'html') raw = htmlToText(raw, { maxChars: MAX_TEXT_CHARS }).text;
  } else {
    raw = zipText(kind, bytes);
    if (raw === null) return { ok: false, why: 'unreadable' };
  }
  const text = tidy(raw);
  return text === '' ? { ok: false, why: 'empty' } : { ok: true, text };
}
