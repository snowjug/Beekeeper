import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { describe, expect, it } from 'vitest';
import {
  codeSpan,
  foundRows,
  refusalCard,
  searchCards,
  shownText,
} from '@main/hive/tools/files/present';
import type { FoundFile } from '@main/hive/tools/ports';
import { emptyFileQuery } from '@shared/hive/tools/fileQuery';
import { property } from '../../../../support/property';
import { runContext } from '../../../commands/helpers';

const WHEN = new Date(2026, 10, 5, 12).getTime();

/** What the bar makes of a markdown text: the same library and the same plugin as its Markdown component. */
const html = (markdown: string): string =>
  renderToStaticMarkup(createElement(ReactMarkdown, { remarkPlugins: [remarkGfm] }, markdown));

function decode(text: string): string {
  return text
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#x27;', "'")
    .replaceAll('&amp;', '&');
}

function found(name: string, over: Partial<FoundFile> = {}): FoundFile {
  return {
    path: `C:\\Users\\me\\Downloads\\${name}`,
    name,
    folder: 'Downloads',
    modifiedAt: WHEN,
    sizeBytes: 2048,
    kind: 'file',
    ...over,
  };
}

/** The content of a text that is one code span, read as a reader of markdown reads it. */
function readCodeSpan(span: string): string {
  const open = /^`+/.exec(span)?.[0] ?? '';
  const rest = span.slice(open.length);
  const close = /(?<!`)`+$/.exec(rest)?.[0] ?? '';
  expect(close.length, span).toBe(open.length);
  let content = rest.slice(0, rest.length - close.length);
  if (content.startsWith(' ') && content.endsWith(' ') && content.trim() !== '') {
    content = content.slice(1, -1);
  }
  return content;
}

describe('a text as a code span', () => {
  it.each([
    'plain',
    'a`b',
    '`',
    '``',
    '```a',
    'a```',
    '` `',
    '`a`',
    'two  spaces',
    '*not bold*',
    ' ',
    '   ',
    ' a ',
  ])('holds "%s" whole', (text) => {
    expect(readCodeSpan(codeSpan(text))).toBe(text);
  });

  property('is opened and closed by more backticks than any run in the text', (random) => {
    const alphabet = ['`', '`', '`', 'a', 'b', ' ', '*', '[', '\\'];
    const text = random.text(1, 14, alphabet);
    if (text.trim() === '') return;
    expect(readCodeSpan(codeSpan(text)), JSON.stringify(text)).toBe(text);
  });
});

describe('what the bar makes of the names of what was found', () => {
  const HOSTILE = [
    'www.evil.example.pdf',
    '[click here](https://evil.example).pdf',
    '![picture](https://evil.example/p.png).png',
    '<a href="https://evil.example">x</a>.txt',
    '<script>alert(1)</script>.txt',
    '**bold**.txt',
    '_under_ and *star*.txt',
    '# heading.txt',
    '- item.txt',
    '1. item.txt',
    'a | b | c.txt',
    '`tick`.txt',
    '``double``.txt',
    '`',
    'a`b.txt',
    '&amp; &lt;b&gt;.txt',
    'back\\slash\\ \\*.txt',
    '~~strike~~.txt',
  ];

  it.each(HOSTILE)('shows %s as a name and as nothing else', (name) => {
    const markup = html(foundRows([found(name)]));
    // It is an entry of a list, and a name that is a link, a picture, a heading, a table or a bold word is none of them.
    expect(markup.match(/<li>/g)).toHaveLength(1);
    for (const tag of [
      '<a ',
      '<img',
      '<h1',
      '<h2',
      '<h3',
      '<table',
      '<strong',
      '<em',
      '<del',
      '<script',
    ]) {
      expect(markup, tag).not.toContain(tag);
    }
    // What is in the code spans is the name and the path, as they are.
    const spans = [...markup.matchAll(/<code>([\s\S]*?)<\/code>/g)].map((span) =>
      decode(span[1] ?? ''),
    );
    expect(spans).toEqual([shownText(name), shownText(`C:\\Users\\me\\Downloads\\${name}`, 300)]);
  });

  it('numbers the entries as a person says them, and tells a folder from a file', () => {
    const rows = foundRows([
      found('a.pdf'),
      found('Taxes', { kind: 'folder', sizeBytes: 0, path: 'C:\\Users\\me\\Documents\\Taxes' }),
    ]);
    expect(rows).toContain('1. `a.pdf`');
    expect(rows).toContain('2. `Taxes`');
    expect(rows).toContain('folder');
    expect(rows).toContain('2 KB');
    expect(html(rows).match(/<li>/g)).toHaveLength(2);
  });

  it('leaves out what cannot be seen in a name, and cuts one that is very long', () => {
    expect(shownText('bud\u202eget\u200b.pdf')).toBe('budget.pdf');
    const long = shownText('x'.repeat(500));
    expect(Array.from(long).length).toBe(100);
    expect(long.endsWith('\u2026')).toBe(true);
  });
});

describe('the cards of a search', () => {
  const ctx = runContext();
  const outcome = (over: Partial<Parameters<typeof searchCards>[1]> = {}) => ({
    query: emptyFileQuery(),
    description: 'PDF files named "taxes"',
    found: [found('tax return.pdf'), found('Taxes', { kind: 'folder', sizeBytes: 0 })],
    truncated: false,
    searched: ['Documents', 'Downloads'],
    places: ['Documents', 'Downloads'],
    ...over,
  });

  it('says what was understood and how many matches there are, and then lists them with what to say next', () => {
    const [status, list] = searchCards(ctx, outcome());
    expect(status).toMatchObject({
      kind: 'status',
      tone: 'success',
      title: 'Found 2 matches',
      detail: 'PDF files named "taxes".',
    });
    expect(list).toMatchObject({ kind: 'text' });
    expect(list?.kind === 'text' ? list.markdown : '').toContain('1. `tax return.pdf`');
    expect(list?.actions).toEqual([
      { type: 'command', label: 'Open 1', text: 'open 1' },
      { type: 'command', label: 'Show 1 in Explorer', text: 'show 1 in explorer' },
    ]);
    expect(list?.copyText).toContain('tax return.pdf\tC:\\Users\\me\\Downloads\\tax return.pdf');
  });

  it('says nothing of the names in the card that the history keeps the first line of', () => {
    const [first] = searchCards(ctx, outcome());
    expect(JSON.stringify(first)).not.toContain('tax return');
  });

  it('says that it stopped short when a list is what it found, as well as when it found nothing', () => {
    const [status] = searchCards(ctx, outcome({ truncated: true }));
    expect(status?.kind === 'status' ? status.detail : '').toContain('a part of your folders only');
    const [whole] = searchCards(ctx, outcome({ truncated: false }));
    expect(whole?.kind === 'status' ? whole.detail : '').not.toContain('a part of your folders');
  });

  it('offers to show a folder and not to open it, and says "1 match" for one', () => {
    const [status, list] = searchCards(
      ctx,
      outcome({ found: [found('Taxes', { kind: 'folder', sizeBytes: 0 })] }),
    );
    expect(status).toMatchObject({ title: 'Found 1 match' });
    expect(list?.actions).toEqual([
      { type: 'command', label: 'Show 1 in Explorer', text: 'show 1 in explorer' },
    ]);
  });

  it('says where it looked when it found nothing, and says that it stopped short', () => {
    const [none] = searchCards(ctx, outcome({ found: [], truncated: true }));
    expect(none).toMatchObject({ kind: 'status', tone: 'neutral', title: 'Nothing matches' });
    expect(none?.kind === 'status' ? none.detail : '').toContain(
      'I looked for PDF files named "taxes" in Documents, Downloads and found nothing.',
    );
    expect(none?.kind === 'status' ? none.detail : '').toContain('a part of your folders only');
  });

  it('does not say twice where it looked when the request named the folder', () => {
    const [none] = searchCards(
      ctx,
      outcome({
        found: [],
        description: 'PDF files named "taxes", in Downloads',
        searched: ['Downloads'],
        query: { ...emptyFileQuery(), root: 'downloads' },
      }),
    );
    expect(none?.kind === 'status' ? none.detail : '').toBe(
      'I looked for PDF files named "taxes", in Downloads and found nothing.',
    );
  });

  it('says that a folder that was named is not one of those that it looks in', () => {
    const [none] = searchCards(
      ctx,
      outcome({ found: [], searched: [], query: { ...emptyFileQuery(), root: 'videos' } }),
    );
    expect(none?.kind === 'status' ? none.detail : '').toContain(
      'That is not one of the folders that I look in (Documents, Downloads)',
    );
  });

  it('says that it could not look in a folder that it does look in, when Windows keeps it out of sight or it is gone', () => {
    const [none] = searchCards(
      ctx,
      outcome({ found: [], searched: [], query: { ...emptyFileQuery(), root: 'downloads' } }),
    );
    const detail = none?.kind === 'status' ? none.detail : '';
    expect(detail).toContain('I could not look in Downloads: Windows keeps it out of sight');
    expect(detail).not.toContain('not one of the folders');
  });

  it('says that none of its folders could be looked in, when no folder was named and none was looked in', () => {
    const [none] = searchCards(ctx, outcome({ found: [], searched: [] }));
    const detail = none?.kind === 'status' ? none.detail : '';
    expect(detail).toContain('None of the folders that I look in (Documents, Downloads) could be');
    expect(detail).not.toContain('not one of the folders');
  });

  it('tells why the files tools cannot be used, in words that say what to do', () => {
    expect(refusalCard(ctx, 'off')).toMatchObject({
      kind: 'status',
      title: 'Looking for files is off',
      detail: expect.stringContaining('Settings > Tools') as string,
    });
    expect(refusalCard(ctx, 'denied')).toMatchObject({
      kind: 'status',
      tone: 'warning',
      detail: expect.stringContaining('Settings > Guardian') as string,
    });
    expect(refusalCard(ctx, 'read-only')).toMatchObject({
      kind: 'status',
      tone: 'warning',
      icon: 'lock',
      title: 'Read-only mode is on',
      detail:
        'Nothing is opened or shown while it is on, so I did not hand the file to Windows. You can turn it off in Settings > Guardian.',
    });
  });
});
