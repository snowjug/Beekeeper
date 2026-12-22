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
import { ToolsSchema } from '@shared/hive/tools/settings';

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

  it('keep a word without the spaces at its ends, and refuse one that is only spaces', () => {
    expect(
      DownloadRuleSchema.parse({ folder: 'Tax', nameContains: [' invoice ', 'bank statement'] }),
    ).toMatchObject({ nameContains: ['invoice', 'bank statement'] });
    expect(DownloadRuleSchema.safeParse({ folder: 'Tax', nameContains: ['   '] }).success).toBe(
      false,
    );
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

  it.each([
    ['two spaces in a row', 'Invoices  Tax'],
    ['a space that does not break', 'Invoices\u00a0Tax'],
    ['a wide space', 'Invoices\u3000Tax'],
    ['a space of no width', 'Invoices\u200b'],
    ['a mark that turns the text around', 'Invoices\u202e'],
    ['a delete character', 'Invoices\u007fTax'],
    ['an emoji with a hidden joiner', 'Family \u{1F468}\u200d\u{1F469}'],
  ])(
    'refuse a folder with %s, which the preview of a sorting would show as another name',
    (_what, folder) => {
      expect(DownloadRuleSchema.safeParse(rule({ folder })).success).toBe(false);
      const checked = validateDownloadRule({ folder, extensions: 'pdf', words: '' }, []);
      expect(checked.ok ? '' : checked.message).toContain('what shows on the screen');
    },
  );

  it('take a folder with one space between words, letters of any script and an emoji', () => {
    for (const folder of [
      'Tax papers 2026',
      'Caf\u00e9 (re\u00e7us)',
      '\u092C\u093F\u0932',
      '\u{1F41D}',
    ]) {
      expect(DownloadRuleSchema.safeParse(rule({ folder })).success, folder).toBe(true);
    }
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
    ['a word with a unit separator', { nameContains: ['a\u001fb'] }],
    ['a word with a delete character', { nameContains: ['a\u007fb'] }],
    ['the same word twice', { nameContains: ['invoice', 'invoice'] }],
    ['the same word twice in other letters', { nameContains: ['Invoice', 'invoice'] }],
    ['a word that is only spaces', { nameContains: ['   '] }],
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
    const rules = (count: number) =>
      Array.from({ length: count }, (_, n) => rule({ folder: `Folder ${String(n)}` }));
    expect(ToolsSchema.safeParse({ downloadRules: rules(MAX_DOWNLOAD_RULES) }).success).toBe(true);
    expect(ToolsSchema.safeParse({ downloadRules: rules(MAX_DOWNLOAD_RULES + 1) }).success).toBe(
      false,
    );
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
    [{ folder: 'x'.repeat(300) }, 'A folder name can have 60 characters at most.'],
    [{ folder: '*'.repeat(61) }, 'A folder name cannot have any of these: \\ / : * ? " < > |'],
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
    [
      { words: 'bad\u001fword' },
      'A word cannot hold a tab, a line break or another control character.',
    ],
    [
      { words: 'bad\u007fword' },
      'A word cannot hold a tab, a line break or another control character.',
    ],
  ])('says why it cannot: %j', (input, message) => {
    expect(check(input)).toEqual({ ok: false, message });
  });

  it('takes the most that a rule may have: ten extensions, five words, a word of forty characters', () => {
    expect(check({ extensions: 'a b c d e f g h i j' }).ok).toBe(true);
    expect(check({ words: 'a, b, c, d, e' }).ok).toBe(true);
    expect(check({ words: 'w'.repeat(40) }).ok).toBe(true);
    expect(check({ folder: 'x'.repeat(60) }).ok).toBe(true);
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

  it('takes a rule that shares some of what another has but not all of it, and one that has the same words in other letters than a rule that was written by hand', () => {
    const existing = [
      rule({ folder: 'Invoices', extensions: ['pdf'], nameContains: ['Invoice', 'Receipt'] }),
    ];
    // Some of the words are shared and one is not: another rule.
    expect(check({ extensions: 'pdf', words: 'invoice, bill' }, existing).ok).toBe(true);
    // The same words and the same folder, but other kinds of file: another rule.
    expect(check({ extensions: 'docx', words: 'invoice, receipt' }, existing).ok).toBe(true);
    // A rule that was stored with capitals is the same rule as one that is typed in lower case.
    expect(check({ extensions: 'pdf', words: 'invoice, receipt' }, existing)).toEqual({
      ok: false,
      message: 'That rule is there already.',
    });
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
