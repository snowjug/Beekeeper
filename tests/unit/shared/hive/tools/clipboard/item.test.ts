import { describe, expect, it } from 'vitest';
import {
  CLIPBOARD_KINDS,
  CLIPBOARD_LIMITS,
  ClipboardFileSchema,
  ClipboardItemSchema,
  detectKind,
  previewOf,
  type ClipboardItem,
} from '@shared/hive/tools/clipboard/item';

const item = (overrides: Partial<ClipboardItem> = {}): ClipboardItem => ({
  id: 'a1',
  text: 'hello',
  at: 1_000,
  app: 'notepad',
  pinned: false,
  kind: 'text',
  ...overrides,
});

describe('detectKind: what a copied text is, as a label and never as a decision', () => {
  const CASES: ReadonlyArray<readonly [string, string, (typeof CLIPBOARD_KINDS)[number]]> = [
    ['a web address', 'https://example.com/a?b=1', 'url'],
    ['a plain http address', 'http://example.com', 'url'],
    ['an address that is typed without the scheme', 'www.example.com/page', 'url'],
    ['an address with spaces around it', '  https://example.com  ', 'url'],
    ['an address inside a sentence is text', 'see https://example.com for more', 'text'],
    ['two addresses are text', 'https://a.example https://b.example', 'text'],
    ['another scheme is text', 'ftp://example.com/file', 'text'],
    ['an e-mail address', 'me@example.com', 'email'],
    ['an e-mail address with a tag', 'first.last+tag@mail.example.co.uk', 'email'],
    ['an address without a domain is text', 'me@example', 'text'],
    ['an address with a space is text', 'me @example.com', 'text'],
    ['a path on a drive', 'C:\\Users\\me\\notes.txt', 'path'],
    ['a path on a drive with forward slashes', 'D:/work/report.docx', 'path'],
    ['a path on a share', '\\\\server\\share\\folder', 'path'],
    ['a drive letter alone is text', 'C:', 'text'],
    ['a whole number', '42', 'number'],
    ['a negative decimal', '-3.14', 'number'],
    ['a number with thousands', '1,234,567.89', 'number'],
    ['a percentage', '12.5%', 'number'],
    ['an amount', '$1,299.00', 'number'],
    ['a date is text', '2026-12-21', 'text'],
    ['two numbers are text', '12 34', 'text'],
    ['a line of code', 'const total = items.length;', 'code'],
    ['a function', 'function add(a, b) {\n  return a + b;\n}', 'code'],
    ['python', 'def add(a, b):\n    return a + b', 'code'],
    ['a block with braces', 'if (ready) {\n  go();\n}', 'code'],
    ['an import', "import fs from 'node:fs';", 'code'],
    ['prose', 'Please send me the report by Friday.', 'text'],
    ['prose in lines', 'Dear Priya,\nThank you for the notes.\nBest regards', 'text'],
    ['a sentence with a semicolon is text', 'I came; I saw.', 'text'],
    ['a line that ends in a semicolon is only one mark of code', 'Buy milk;', 'text'],
    ['a call in a sentence is only one mark of code', 'the function f(x) is nice', 'text'],
    ['a comma that is not a group of thousands', '1,23', 'text'],
    ['a word', 'hello', 'text'],
    ['nothing but blanks is text', '   ', 'text'],
  ];

  it.each(CASES)('%s', (_name, text, kind) => {
    expect(detectKind(text)).toBe(kind);
  });

  it('only ever answers with one of the known kinds, whatever the text', () => {
    for (const text of ['', '\u0000', '\u202e', '😀', 'a'.repeat(50_000), '\n\n\n', '{', ';']) {
      expect(CLIPBOARD_KINDS).toContain(detectKind(text));
    }
  });
});

describe('previewOf', () => {
  it('shows a text on one line, with the characters that cannot be seen taken out', () => {
    expect(previewOf('one\n  two\tthree\u200b four\u202e')).toBe('one two three four');
  });

  it('cuts a long text with an ellipsis, at the length that the limits say by default', () => {
    const cut = previewOf('x'.repeat(500));
    expect(Array.from(cut)).toHaveLength(CLIPBOARD_LIMITS.previewChars);
    expect(cut.endsWith('\u2026')).toBe(true);
    expect(previewOf('x'.repeat(10), 5)).toBe('xxxx\u2026');
  });

  it('keeps a text that fits whole', () => {
    expect(previewOf('short text')).toBe('short text');
  });
});

describe('the schema of a kept item and of the file that holds them', () => {
  it('accepts an item as it is written', () => {
    expect(ClipboardItemSchema.parse(item())).toEqual(item());
    expect(ClipboardItemSchema.parse(item({ app: null }))).toEqual(item({ app: null }));
  });

  it.each([
    ['an empty text', { text: '' }],
    ['a text over the limit', { text: 'x'.repeat(CLIPBOARD_LIMITS.itemChars + 1) }],
    ['an empty id', { id: '' }],
    ['a kind that is not known', { kind: 'secret' }],
    ['a time that is not a whole number', { at: 1.5 }],
    ['a time before 1970', { at: -1 }],
    ['an app name that is too long', { app: 'a'.repeat(81) }],
    ['an extra field', { extra: true }],
  ])('refuses %s', (_name, change) => {
    expect(ClipboardItemSchema.safeParse({ ...item(), ...change }).success).toBe(false);
  });

  it('accepts a text exactly at the limit', () => {
    const text = 'x'.repeat(CLIPBOARD_LIMITS.itemChars);
    expect(ClipboardItemSchema.safeParse(item({ text })).success).toBe(true);
  });

  it('holds at most the items that the limits allow, in one version', () => {
    const items = Array.from({ length: CLIPBOARD_LIMITS.items }, (_unused, index) =>
      item({ id: `i${String(index)}`, text: `text ${String(index)}` }),
    );
    expect(ClipboardFileSchema.safeParse({ version: 1, items }).success).toBe(true);
    expect(
      ClipboardFileSchema.safeParse({ version: 1, items: [...items, item({ id: 'more' })] })
        .success,
    ).toBe(false);
    expect(ClipboardFileSchema.safeParse({ version: 2, items }).success).toBe(false);
    expect(ClipboardFileSchema.safeParse({ items }).success).toBe(false);
  });
});
