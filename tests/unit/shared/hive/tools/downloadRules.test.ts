import { describe, expect, it } from 'vitest';
import {
  describeRule,
  DownloadRuleSchema,
  MAX_DOWNLOAD_RULES,
  splitExtensions,
  splitWords,
  validateDownloadRule,
  type DownloadRule,
} from '@shared/hive/tools/downloadRules';

const rule = (over: Partial<DownloadRule> = {}): DownloadRule => ({
  folder: 'Invoices',
  extensions: ['pdf'],
  nameContains: ['invoice'],
  ...over,
});

describe('the rules for sorting the Downloads folder, as they are stored', () => {
  it('take a folder with the kinds of file and the words that send files to it', () => {
    expect(DownloadRuleSchema.parse(rule())).toEqual(rule());
    expect(
      DownloadRuleSchema.parse({ folder: 'Receipts', extensions: [], nameContains: ['receipt'] }),
    ).toEqual({ folder: 'Receipts', extensions: [], nameContains: ['receipt'] });
    expect(DownloadRuleSchema.parse({ folder: 'Slides', extensions: ['pptx'] })).toEqual({
      folder: 'Slides',
      extensions: ['pptx'],
      nameContains: [],
    });
  });

  it('keep the extensions in lower case and the folder as it is written, without the spaces at its ends', () => {
    expect(
      DownloadRuleSchema.parse({ folder: '  Tax Papers ', extensions: [' PDF ', 'Docx'] }),
    ).toMatchObject({ folder: 'Tax Papers', extensions: ['pdf', 'docx'] });
  });

  it.each([
    ['no name', { folder: '' }],
    ['spaces only', { folder: '   ' }],
    ['a path', { folder: 'Work\\Invoices' }],
    ['a way up', { folder: '..' }],
    ['a way out', { folder: '../Elsewhere' }],
    ['a drive', { folder: 'C:' }],
    ['a name of a device', { folder: 'con' }],
    ['a name that Explorer cannot show', { folder: 'Invoices.' }],
    ['a dot at the start', { folder: '.hidden' }],
    ['a star', { folder: 'All*' }],
    ['a name of more than sixty characters', { folder: 'x'.repeat(61) }],
  ])('refuse a rule with %s for a folder', (_what, over) => {
    expect(DownloadRuleSchema.safeParse({ ...rule(), ...over }).success).toBe(false);
  });

  it('take a folder of sixty characters', () => {
    expect(DownloadRuleSchema.safeParse(rule({ folder: 'x'.repeat(60) })).success).toBe(true);
  });

  it.each([
    ['an extension with a dot', { extensions: ['.pdf'] }],
    ['an extension with a space', { extensions: ['p df'] }],
    ['an extension with a star', { extensions: ['*'] }],
    ['an extension that is empty', { extensions: [''] }],
    ['an extension of eleven characters', { extensions: ['a'.repeat(11)] }],
    ['eleven extensions', { extensions: Array.from({ length: 11 }, (_, n) => `e${String(n)}`) }],
    ['the same extension twice', { extensions: ['pdf', 'PDF'] }],
    ['a word that is empty', { nameContains: [''] }],
    ['a word of forty-one characters', { nameContains: ['w'.repeat(41)] }],
    ['six words', { nameContains: ['a', 'b', 'c', 'd', 'e', 'f'] }],
    ['a word with a line break', { nameContains: ['two\nlines'] }],
    [
      'neither extensions nor words, which would send every file',
      { extensions: [], nameContains: [] },
    ],
  ])('refuse a rule with %s', (_what, over) => {
    expect(DownloadRuleSchema.safeParse({ ...rule(), ...over }).success).toBe(false);
  });

  it('take ten extensions, five words, and a word of forty characters', () => {
    const extensions = Array.from({ length: 10 }, (_, n) => `e${String(n)}`);
    expect(DownloadRuleSchema.safeParse(rule({ extensions })).success).toBe(true);
    expect(
      DownloadRuleSchema.safeParse(rule({ nameContains: ['a', 'b', 'c', 'd', 'e'] })).success,
    ).toBe(true);
    expect(DownloadRuleSchema.safeParse(rule({ nameContains: ['w'.repeat(40)] })).success).toBe(
      true,
    );
  });

  it('are at most twenty in the settings', () => {
    expect(MAX_DOWNLOAD_RULES).toBe(20);
  });
});

describe('the words of a rule, as they are typed', () => {
  it('split the extensions at commas, semicolons and spaces, and take off the dot and the star', () => {
    expect(splitExtensions('pdf, .DOCX; *.xlsx  txt')).toEqual(['pdf', 'docx', 'xlsx', 'txt']);
    expect(splitExtensions('')).toEqual([]);
    expect(splitExtensions(' , ; ')).toEqual([]);
    expect(splitExtensions('pdf,PDF,Pdf')).toEqual(['pdf']);
  });

  it('split the words at commas and semicolons only, since a word may hold spaces', () => {
    expect(splitWords('bank statement, Invoice;  receipt ')).toEqual([
      'bank statement',
      'Invoice',
      'receipt',
    ]);
    expect(splitWords('')).toEqual([]);
    expect(splitWords('Invoice, invoice, INVOICE')).toEqual(['Invoice']);
  });
});

describe('adding a rule from what the user typed', () => {
  const check = (
    input: Partial<{ folder: string; extensions: string; words: string }> = {},
    existing: readonly DownloadRule[] = [],
  ) =>
    validateDownloadRule({ folder: 'Invoices', extensions: 'pdf', words: '', ...input }, existing);

  it('makes the rule that the words say', () => {
    expect(check({ words: 'invoice, receipt' })).toEqual({
      ok: true,
      rule: { folder: 'Invoices', extensions: ['pdf'], nameContains: ['invoice', 'receipt'] },
    });
    expect(check({ folder: ' Tax ', extensions: '.PDF .docx', words: '' })).toEqual({
      ok: true,
      rule: { folder: 'Tax', extensions: ['pdf', 'docx'], nameContains: [] },
    });
    expect(check({ extensions: '', words: 'bank statement' })).toMatchObject({
      ok: true,
      rule: { extensions: [], nameContains: ['bank statement'] },
    });
  });

  it.each([
    [{ folder: '' }, 'Give the folder a name.'],
    [{ folder: '   ' }, 'Give the folder a name.'],
    [{ folder: 'a/b' }, 'A folder name cannot have any of these: \\ / : * ? " < > |'],
    [{ folder: 'Tax:2026' }, 'A folder name cannot have any of these: \\ / : * ? " < > |'],
    [{ folder: 'Tax.' }, 'A folder name cannot end with a dot or a space.'],
    [{ folder: '.Tax' }, 'A folder name cannot start with a dot.'],
    [{ folder: 'NUL' }, 'Windows keeps that name for itself. Choose another.'],
    [{ folder: 'x'.repeat(61) }, 'A folder name can have 60 characters at most.'],
    [
      { extensions: '', words: '' },
      'Say which files: an extension such as pdf, or words that the name holds.',
    ],
    [
      { extensions: 'p df!' },
      '“df!” is not an extension. Use letters and digits, like pdf or docx.',
    ],
    [{ extensions: 'a b c d e f g h i j k' }, 'A rule can have 10 extensions at most.'],
    [{ words: 'a, b, c, d, e, f' }, 'A rule can have 5 words at most.'],
    [{ words: 'w'.repeat(41) }, 'A word can have 40 characters at most.'],
    [
      { words: 'bad\tword' },
      'A word cannot hold a tab, a line break or another control character.',
    ],
  ])('says why it cannot: %j', (input, message) => {
    expect(check(input)).toEqual({ ok: false, message });
  });

  it('refuses a rule that is there already, however its letters are cased or its words are ordered', () => {
    const existing = [
      rule({
        folder: 'Invoices',
        extensions: ['pdf', 'docx'],
        nameContains: ['invoice', 'receipt'],
      }),
    ];
    expect(
      check({ folder: 'invoices', extensions: 'DOCX pdf', words: 'Receipt, invoice' }, existing),
    ).toEqual({ ok: false, message: 'That rule is there already.' });
    expect(
      check({ folder: 'Invoices', extensions: 'pdf docx', words: 'receipt' }, existing).ok,
    ).toBe(true);
    expect(
      check({ folder: 'Bills', extensions: 'pdf docx', words: 'invoice, receipt' }, existing).ok,
    ).toBe(true);
  });

  it('refuses the twenty-first rule', () => {
    const twenty = Array.from({ length: 20 }, (_, n) => rule({ folder: `Folder ${String(n)}` }));
    expect(check({ folder: 'One more' }, twenty)).toEqual({
      ok: false,
      message: 'You can have 20 rules at most. Remove one first.',
    });
    expect(check({ folder: 'One more' }, twenty.slice(0, 19)).ok).toBe(true);
  });
});

describe('a rule in words', () => {
  it('says which files go to the folder', () => {
    expect(
      describeRule(rule({ extensions: ['pdf', 'docx'], nameContains: ['invoice', 'receipt'] })),
    ).toBe('.pdf and .docx files with invoice or receipt in the name');
    expect(describeRule(rule({ extensions: ['pdf'], nameContains: [] }))).toBe('.pdf files');
    expect(describeRule(rule({ extensions: [], nameContains: ['bank statement'] }))).toBe(
      'Files with bank statement in the name',
    );
    expect(describeRule(rule({ extensions: ['a', 'b', 'c'], nameContains: ['x'] }))).toBe(
      '.a, .b and .c files with x in the name',
    );
  });
});
