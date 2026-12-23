import { describe, expect, it } from 'vitest';
import {
  documentKind,
  extractText,
  MAX_PART_BYTES,
  MAX_SLIDES,
} from '@main/hive/tools/files/summaries/extract';
import { zipEntries, zipRead } from '@main/hive/tools/files/summaries/zip';
import { paragraph, wordXml, zipOf } from '../../support/zipFixtures';

const text = (bytes: Buffer, kind: Parameters<typeof extractText>[0] = 'text') =>
  extractText(kind, bytes);

describe('the kinds of document that are read', () => {
  it('are told by the name, whatever its letters', () => {
    expect(documentKind('Notes.TXT')).toBe('text');
    expect(documentKind('page.htm')).toBe('html');
    expect(documentKind('Plan.docx')).toBe('word');
    expect(documentKind('deck.PPTX')).toBe('slides');
    expect(documentKind('sheet.odt')).toBe('open-document');
    for (const name of ['report.pdf', 'sheet.xlsx', 'old.doc', 'photo.png', 'README']) {
      expect(documentKind(name), name).toBeNull();
    }
  });
});

describe('the text of a text file', () => {
  it('is read by its mark, else as UTF-8, else as the code page of Western Windows', () => {
    const utf16 = Buffer.concat([
      Buffer.from([0xff, 0xfe]),
      Buffer.from('héllo\r\nwörld', 'utf16le'),
    ]);
    const swapped = Buffer.from('héllo', 'utf16le').swap16();
    expect(text(utf16)).toEqual({ ok: true, text: 'héllo\nwörld' });
    expect(text(Buffer.concat([Buffer.from([0xfe, 0xff]), swapped]))).toEqual({
      ok: true,
      text: 'héllo',
    });
    expect(text(Buffer.from('\ufeffcafé', 'utf8'))).toEqual({ ok: true, text: 'café' });
    expect(text(Buffer.from([0x63, 0x61, 0x66, 0xe9]))).toEqual({ ok: true, text: 'café' });
  });

  it('keeps the words of a text that was read only in part and ends inside a character', () => {
    const bytes = Buffer.from('\u0915'.repeat(10), 'utf8');
    expect(extractText('text', bytes.subarray(0, 29), true)).toEqual({
      ok: true,
      text: '\u0915'.repeat(9),
    });
    // What is not UTF-8 is read as the code page of Windows, cut or not.
    expect(extractText('text', Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x20]), true)).toEqual({
      ok: true,
      text: 'caf\u00e9',
    });
  });

  it('is refused when it has a zero in it, and empty when it says nothing', () => {
    expect(text(Buffer.from([0x4d, 0x5a, 0x00, 0x01]))).toEqual({ ok: false, why: 'binary' });
    expect(text(Buffer.from(' \r\n\r\n '))).toEqual({ ok: false, why: 'empty' });
  });
});

describe('the words of a web page', () => {
  it('leave out the markup, scripts, styles and comments, and keep what stands for a character', () => {
    const page = `<html><head><style>p { color: red }</style><script>alert("<p>no</p>")</script></head>
      <body><!-- not said --><h1>Title &amp; more</h1><p>a &lt; b, 2 < 3 &#x2014; &#233;</p></body></html>`;
    expect(text(Buffer.from(page), 'html')).toEqual({
      ok: true,
      text: 'Title & more\n\na < b, 2 < 3 — é',
    });
  });

  it('end a script that is never closed with the page, and take a time that grows with it', () => {
    const open = `<p>before</p><script>${'<script'.repeat(200_000)}`;
    expect(text(Buffer.from(open), 'html')).toEqual({ ok: true, text: 'before' });
  }, 10_000);
});

describe('the words of an Office file', () => {
  it('are the runs of a Word document, with its paragraphs, tabs and breaks', () => {
    const body = `${paragraph('Dear &amp; all,')}<w:p><w:r><w:t>a</w:t><w:tab/><w:t>b</w:t><w:br/><w:t>c</w:t></w:r></w:p>`;
    const file = zipOf([
      { name: '[Content_Types].xml', content: '<Types/>' },
      { name: 'word/document.xml', content: wordXml(body) },
      { name: 'word/header1.xml', content: wordXml(paragraph('not the body')) },
    ]);
    expect(text(file, 'word')).toEqual({ ok: true, text: 'Dear & all,\na\tb\nc' });
  });

  it('are the text of the slides of a presentation, in their order by number', () => {
    const slide = (words: string) => `<p:sld><a:p><a:r><a:t>${words}</a:t></a:r></a:p></p:sld>`;
    const file = zipOf([
      { name: 'ppt/slides/slide10.xml', content: slide('ten'), stored: true },
      { name: 'ppt/slides/slide2.xml', content: slide('two') },
      { name: 'ppt/slides/slide1.xml', content: slide('one') },
      { name: 'ppt/slides/_rels/slide1.xml.rels', content: '<x/>' },
    ]);
    expect(text(file, 'slides')).toEqual({
      ok: true,
      text: 'Slide 1:\none\n\nSlide 2:\ntwo\n\nSlide 10:\nten',
    });
  });

  it('are the content of an OpenDocument file, without what was deleted while changes were tracked, and without comments', () => {
    const content =
      '<office:text><text:tracked-changes><text:changed-region><text:deletion><text:p>old price</text:p></text:deletion></text:changed-region></text:tracked-changes>' +
      '<text:h>Head</text:h><text:p>Body <office:annotation><text:p>a note</text:p></office:annotation><text:span>words</text:span></text:p></office:text>';
    expect(text(zipOf([{ name: 'content.xml', content }]), 'open-document')).toEqual({
      ok: true,
      text: 'Head\nBody words',
    });
  });

  it('keep the words after an empty element and after the end mark of a comment', () => {
    const content =
      '<office:text><text:tracked-changes text:track-changes="false"/>' +
      '<text:p><office:annotation office:name="c1"><text:p>A comment.</text:p></office:annotation>First.<office:annotation-end office:name="c1"/></text:p>' +
      '<text:p>Last.</text:p></office:text>';
    expect(text(zipOf([{ name: 'content.xml', content }]), 'open-document')).toEqual({
      ok: true,
      text: 'First.\nLast.',
    });
  });

  it('keep the words after a comment whose end tag has a blank, and after an empty element with a ">" in a value', () => {
    const content =
      '<office:text><text:tracked-changes a="x>y"/>' +
      '<text:p><office:annotation><text:p>A comment.</text:p></office:annotation >Kept.</text:p></office:text>';
    expect(text(zipOf([{ name: 'content.xml', content }]), 'open-document')).toEqual({
      ok: true,
      text: 'Kept.',
    });
  });

  it('take out what was deleted and commented though a value of its start tag holds an end tag, and drop what follows a start tag that cannot be read', () => {
    const content =
      '<office:text><text:tracked-changes a="</text:tracked-changes>">SECRET</text:tracked-changes>' +
      '<text:p><office:annotation a="</office:annotation>">NOTE</office:annotation>Kept.</text:p>' +
      '<text:p><office:annotation a="unclosed>HIDDEN</text:p></office:text>';
    expect(text(zipOf([{ name: 'content.xml', content }]), 'open-document')).toEqual({
      ok: true,
      text: 'Kept.',
    });
  });

  // c-cor 200329 F2: the words of an end tag in a comment, in CDATA or in a value further in end nothing.
  it('take out all of what was deleted and commented though words of an end tag stand further in', () => {
    const content =
      '<office:text><text:tracked-changes><!-- </text:tracked-changes> --><text:p>SECRET</text:p></text:tracked-changes>' +
      '<text:p><office:annotation><text:span a="</office:annotation>">NOTE</text:span><![CDATA[</office:annotation>]]><text:p>MORE</text:p></office:annotation>Kept.</text:p></office:text>';
    expect(text(zipOf([{ name: 'content.xml', content }]), 'open-document')).toEqual({
      ok: true,
      text: 'Kept.',
    });
  });

  // c-cor 205911 F3: what a comment holds is not part of the document, though it looks like an element.
  it('take out what a comment of the XML holds', () => {
    const content =
      '<office:text><!-- <office:annotation>PRIVATE</office:annotation> --><text:p>Vis<!-- x -->ible.</text:p></office:text>';
    expect(text(zipOf([{ name: 'content.xml', content }]), 'open-document')).toEqual({
      ok: true,
      text: 'Visible.',
    });
  });

  it('leave what names no character as it was written', () => {
    const body = paragraph('a &#xD800; &#55296; &#65; b');
    const file = zipOf([{ name: 'word/document.xml', content: wordXml(body) }]);
    expect(text(file, 'word')).toEqual({ ok: true, text: 'a &#xD800; &#55296; A b' });
  });

  it('are the slides in the order of the presentation, numbered by their place in it', () => {
    const slide = (words: string) => `<p:sld><a:p><a:r><a:t>${words}</a:t></a:r></a:p></p:sld>`;
    const file = zipOf([
      {
        name: 'ppt/presentation.xml',
        content:
          '<p:presentation><p:sldIdLst><p:sldId id="257" r:id="rId2"/><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>',
      },
      {
        name: 'ppt/_rels/presentation.xml.rels',
        content:
          '<Relationships><Relationship Id="rId1" Type="x" Target="slides/slide1.xml"/><Relationship Target="/ppt/slides/slide2.xml" Id="rId2"/></Relationships>',
      },
      { name: 'ppt/slides/slide1.xml', content: slide('The old plan') },
      { name: 'ppt/slides/slide2.xml', content: slide('The current plan') },
    ]);
    expect(text(file, 'slides')).toEqual({
      ok: true,
      text: 'Slide 1:\nThe current plan\n\nSlide 2:\nThe old plan',
    });
  });

  it('are read in the order of the list, whatever prefixes stand for the namespace of the presentation', () => {
    const slide = (words: string) => `<p:sld><a:p><a:r><a:t>${words}</a:t></a:r></a:p></p:sld>`;
    const main = 'http://schemas.openxmlformats.org/presentationml/2006/main';
    const file = zipOf([
      {
        name: 'ppt/presentation.xml',
        content: `<p:presentation xmlns:p="${main}" xmlns:q="${main}"><p:sldIdLst><q:sldId id="257" r:id="rId2"/><q:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>`,
      },
      {
        name: 'ppt/_rels/presentation.xml.rels',
        content:
          '<Relationships><Relationship Id="rId1" Type="x" Target="slides/slide1.xml"/><Relationship Id="rId2" Type="x" Target="slides/slide2.xml"/></Relationships>',
      },
      { name: 'ppt/slides/slide1.xml', content: slide('The old plan') },
      { name: 'ppt/slides/slide2.xml', content: slide('The current plan') },
    ]);
    expect(text(file, 'slides')).toEqual({
      ok: true,
      text: 'Slide 1:\nThe current plan\n\nSlide 2:\nThe old plan',
    });
  });

  // c-adv 213518 F3: what looks like an element inside a processing instruction is none, before the root or in it.
  it.each<[string, string]>([
    ['<?editor <foreign/> ?>', ''],
    ['', '<?editor <foreign/> ?>'],
    ['', '<?editor <p:sldIdLst><p:sldId id="0" r:id="r1"/></p:sldIdLst> ?>'],
  ])('are read in the order of the list with a processing instruction %s %s', (before, inside) => {
    const slide = (words: string) => `<p:sld><a:p><a:r><a:t>${words}</a:t></a:r></a:p></p:sld>`;
    const main = 'http://schemas.openxmlformats.org/presentationml/2006/main';
    const file = zipOf([
      {
        name: 'ppt/presentation.xml',
        content: `${before}<p:presentation xmlns:p="${main}">${inside}<p:sldIdLst><p:sldId id="257" r:id="r2"/><p:sldId id="256" r:id="r1"/></p:sldIdLst></p:presentation>`,
      },
      {
        name: 'ppt/_rels/presentation.xml.rels',
        content:
          '<Relationships><Relationship Id="r1" Type="x" Target="slides/slide1.xml"/><Relationship Id="r2" Type="x" Target="slides/slide2.xml"/></Relationships>',
      },
      { name: 'ppt/slides/slide1.xml', content: slide('Old') },
      { name: 'ppt/slides/slide2.xml', content: slide('New') },
    ]);
    expect(text(file, 'slides')).toEqual({ ok: true, text: 'Slide 1:\nNew\n\nSlide 2:\nOld' });
  });

  // c-adv 193933 F7: a prefix means what the element around it declares, so that a section list that binds "p" anew names no slide of the list.
  it('are read in the order of the list, though a part further in gives the prefix of the list another meaning', () => {
    const slide = (words: string) => `<p:sld><a:p><a:r><a:t>${words}</a:t></a:r></a:p></p:sld>`;
    const main = 'http://schemas.openxmlformats.org/presentationml/2006/main';
    const file = zipOf([
      {
        name: 'ppt/presentation.xml',
        content:
          `<p:presentation xmlns:p="${main}"><!-- <p:sldIdLst> --><p:sldIdLst><p:sldId id="257" r:id="r2"/><p:sldId id="256" r:id="r1"/></p:sldIdLst>` +
          '<p:extLst><p:ext><p:sectionLst xmlns:p="http://schemas.microsoft.com/office/powerpoint/2010/main"><p:section name="Main"><p:sldIdLst><p:sldId id="257"/><p:sldId id="256"/></p:sldIdLst></p:section></p:sectionLst></p:ext></p:extLst></p:presentation>',
      },
      {
        name: 'ppt/_rels/presentation.xml.rels',
        content:
          '<Relationships><Relationship Id="r1" Type="x" Target="slides/slide1.xml"/><Relationship Id="r2" Type="x" Target="slides/slide2.xml"/></Relationships>',
      },
      { name: 'ppt/slides/slide1.xml', content: slide('Old') },
      { name: 'ppt/slides/slide2.xml', content: slide('New') },
    ]);
    expect(text(file, 'slides')).toEqual({ ok: true, text: 'Slide 1:\nNew\n\nSlide 2:\nOld' });
  });

  it('are not cut down to the slides whose relationship is written as they expect', () => {
    const slide = (words: string) => `<p:sld><a:p><a:r><a:t>${words}</a:t></a:r></a:p></p:sld>`;
    const deck = (listed: string, relations: string) =>
      zipOf([
        {
          name: 'ppt/presentation.xml',
          content: `<p:presentation><p:sldIdLst>${listed}</p:sldIdLst></p:presentation>`,
        },
        {
          name: 'ppt/_rels/presentation.xml.rels',
          content: `<Relationships>${relations}</Relationships>`,
        },
        { name: 'ppt/slides/slide1.xml', content: slide('The old plan') },
        { name: 'ppt/slides/slide2.xml', content: slide('The current plan') },
      ]);
    const inOrder = {
      ok: true,
      text: 'Slide 1:\nThe current plan\n\nSlide 2:\nThe old plan',
    };

    // Relative to the part that holds the list, or from the root of the package: a URI either way.
    for (const target of ['./slides/slide2.xml', '../ppt/slides/slide%32.xml']) {
      const file = deck(
        '<p:sldId id="257" r:id="rId2"/><p:sldId id="256" r:id="rId1"/>',
        `<Relationship Id="rId1" Target="slides/slide1.xml"/><Relationship Id="rId2" Target="${target}"/>`,
      );
      expect(text(file, 'slides'), target).toEqual(inOrder);
    }
    // Either kind of quote, and room around the sign.
    const quoted = deck(
      "<p:sldId id='257' r:id='rId2'/><p:sldId id='256' r:id = 'rId1'/>",
      "<Relationship Id='rId1' Target='slides/slide1.xml'/><Relationship Id = 'rId2' Target = 'slides/slide2.xml'/>",
    );
    expect(text(quoted, 'slides')).toEqual(inOrder);
  });

  it('are not given in part when a slide of the list cannot be found', () => {
    const slide = '<p:sld><a:p><a:r><a:t>Proposal</a:t></a:r></a:p></p:sld>';
    const listed = '<p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/>';
    const first = '<Relationship Id="rId1" Target="slides/slide1.xml"/>';
    const second = (target: string) => `<Relationship Id="rId2" Target="${target}"/>`;
    for (const [list, relations] of [
      [listed, first],
      [listed, first + second('slides/slide3.xml')],
      [listed, first + second('https://example.com/ppt/slides/slide1.xml')],
      [`${listed}<p:sldId id="258"/>`, first + second('slides/slide1.xml')],
      [listed, null],
    ] as const) {
      const file = zipOf([
        {
          name: 'ppt/presentation.xml',
          content: `<p:presentation><p:sldIdLst>${list}</p:sldIdLst></p:presentation>`,
        },
        ...(relations === null
          ? []
          : [
              {
                name: 'ppt/_rels/presentation.xml.rels',
                content: `<Relationships>${relations}</Relationships>`,
              },
            ]),
        { name: 'ppt/slides/slide1.xml', content: slide },
      ]);
      expect(text(file, 'slides'), `${list} ${String(relations)}`).toEqual({
        ok: false,
        why: 'unreadable',
      });
    }
  });

  it('are read though the sections of the presentation name the slides by number alone', () => {
    const slide = (words: string) => `<p:sld><a:p><a:r><a:t>${words}</a:t></a:r></a:p></p:sld>`;
    const file = zipOf([
      {
        name: 'ppt/presentation.xml',
        content:
          '<?xml version="1.0"?><p:presentation><p:sldIdLst><p:sldId id="257" r:id="rId2"><p:extLst/></p:sldId><p:sldId id="256" r:id="rId1"/></p:sldIdLst>' +
          '<p:extLst><p:ext><p14:sectionLst><p14:section name="All"><p14:sldIdLst><p14:sldId id="257"/><p14:sldId id="256"/></p14:sldIdLst></p14:section></p14:sectionLst></p:ext></p:extLst></p:presentation>',
      },
      {
        name: 'ppt/_rels/presentation.xml.rels',
        content:
          '<Relationships><Relationship Id="rId1" Target="slides/slide1.xml"/><Relationship Id="rId2" Target="slides/slide2.xml"/></Relationships>',
      },
      { name: 'ppt/slides/slide1.xml', content: slide('Second') },
      { name: 'ppt/slides/slide2.xml', content: slide('First') },
    ]);
    expect(text(file, 'slides')).toEqual({ ok: true, text: 'Slide 1:\nFirst\n\nSlide 2:\nSecond' });
  });

  it('say when slides were left out', () => {
    const file = zipOf(
      Array.from({ length: MAX_SLIDES + 1 }, (_, index) => ({
        name: `ppt/slides/slide${String(index + 1)}.xml`,
        content: '<p:sld><a:p><a:r><a:t>x</a:t></a:r></a:p></p:sld>',
      })),
    );
    expect(text(file, 'slides')).toMatchObject({ ok: true, cut: true });
  });

  it('take a time that grows with the part, however its tags are broken', () => {
    const file = zipOf([{ name: 'word/document.xml', content: `${'<w:t '.repeat(300_000)}` }]);
    expect(text(file, 'word')).toEqual({ ok: false, why: 'empty' });
  }, 10_000);

  it('are not guessed when the file is not what its name says', () => {
    expect(text(Buffer.from('plain words'), 'word')).toEqual({ ok: false, why: 'unreadable' });
    expect(text(zipOf([{ name: 'word/other.xml', content: 'x' }]), 'word')).toEqual({
      ok: false,
      why: 'unreadable',
    });
  });
});

describe('the ZIP that such a file is', () => {
  it('is read with the parts stored or deflated, and an encrypted part is not there', () => {
    const file = zipOf([
      { name: 'a', content: 'alpha', stored: true },
      { name: 'b', content: 'beta'.repeat(100) },
      { name: 'c', content: 'secret', encrypted: true },
    ]);
    const entries = zipEntries(file) ?? [];
    expect(entries.map((entry) => entry.name)).toEqual(['a', 'b']);
    expect(entries.map((entry) => zipRead(file, entry, 1000)?.toString())).toEqual([
      'alpha',
      'beta'.repeat(100),
    ]);
  });

  it('gives no more than the bound, and nothing when the size it claims is not the size it has', () => {
    const bomb = zipOf([{ name: 'word/document.xml', content: Buffer.alloc(MAX_PART_BYTES + 1) }]);
    const [entry] = zipEntries(bomb) ?? [];
    expect(entry && zipRead(bomb, entry, MAX_PART_BYTES)).toBeNull();
    const lie = zipOf([{ name: 'a', content: Buffer.alloc(5000), claimedSize: 10 }]);
    const [claimed] = zipEntries(lie) ?? [];
    expect(claimed && zipRead(lie, claimed, 1000)).toBeNull();
  });

  it('is not read when it is cut short, says to look elsewhere, or is no ZIP', () => {
    const file = zipOf([{ name: 'a', content: 'alpha' }]);
    expect(zipEntries(file.subarray(0, file.length - 1))).toBeNull();
    const elsewhere = Buffer.from(file);
    elsewhere.writeUInt16LE(0xffff, elsewhere.length - 12);
    expect(zipEntries(elsewhere)).toBeNull();
    expect(
      zipEntries(Buffer.from('not a zip at all, but long enough to hold a record')),
    ).toBeNull();
    expect(zipEntries(Buffer.alloc(3))).toBeNull();
  });
});
