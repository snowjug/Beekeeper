import { describe, expect, it } from 'vitest';
import {
  bucketOf,
  kindFolder,
  MAX_SKIPS,
  monthFolder,
  RECENT_MS,
  ruleFolder,
  STRATEGIES,
  STRATEGY_WORDS,
  tallySkips,
  whyLeft,
} from '@main/hive/tools/files/changes/organize';
import type { FileFacts } from '@main/hive/tools/files/changes/types';
import type { DownloadRule } from '@shared/hive/tools/downloadRules';

const NOW = new Date(2026, 10, 10, 15, 42, 0).getTime();
const OLD = new Date(2026, 9, 1, 12, 0, 0).getTime();

const facts = (over: Partial<FileFacts> = {}): FileFacts => ({
  kind: 'file',
  id: 'v:1',
  sizeBytes: 100,
  modifiedAt: OLD,
  links: 1,
  hidden: false,
  placeholder: false,
  ...over,
});

describe('the folder that a file goes to', () => {
  it.each([
    ['report.docx', 'Documents'],
    ['notes.TXT', 'Documents'],
    ['budget.xlsx', 'Spreadsheets'],
    ['deck.pptx', 'Presentations'],
    ['photo.JPG', 'Images'],
    ['clip.mp4', 'Videos'],
    ['song.mp3', 'Audio'],
    ['backup.zip', 'Archives'],
    ['setup.exe', 'Installers'],
    ['mystery.xyz', 'Other'],
    ['noextension', 'Other'],
  ])('puts %s in %s', (name, folder) => {
    expect(kindFolder(name, 'Downloads')).toBe(folder);
  });

  it('does not make a folder of the same name as the folder that is sorted', () => {
    expect(kindFolder('report.docx', 'Documents')).toBe('Documents (sorted)');
    expect(kindFolder('report.docx', 'documents')).toBe('Documents (sorted)');
    expect(kindFolder('photo.png', 'Documents')).toBe('Images');
  });

  it('says the month of a file in the time zone of the PC, in a form that sorts', () => {
    expect(monthFolder(new Date(2026, 0, 31, 23, 59).getTime())).toBe('2026-01');
    expect(monthFolder(new Date(2026, 11, 1, 0, 0).getTime())).toBe('2026-12');
    expect(monthFolder(new Date(2025, 8, 15).getTime())).toBe('2025-09');
  });

  it('is one folder by kind or by month, and two by both, the kind first', () => {
    const when = new Date(2026, 2, 5).getTime();
    expect(bucketOf('kind', 'a.pdf', when, 'Downloads')).toEqual(['Documents']);
    expect(bucketOf('month', 'a.pdf', when, 'Downloads')).toEqual(['2026-03']);
    expect(bucketOf('kind-and-month', 'a.pdf', when, 'Downloads')).toEqual([
      'Documents',
      '2026-03',
    ]);
    expect(STRATEGIES).toEqual(['kind', 'month', 'kind-and-month', 'rules']);
  });
});

const invoices: DownloadRule = {
  folder: 'Invoices',
  extensions: ['pdf'],
  nameContains: ['invoice', 'receipt'],
};
const slides: DownloadRule = { folder: 'Slides', extensions: ['pptx', 'key'], nameContains: [] };
const bank: DownloadRule = { folder: 'Bank', extensions: [], nameContains: ['bank statement'] };

describe('the folder that the rules of the user send a file to', () => {
  it('is the folder of the first rule that the file fits, and none when it fits none', () => {
    const rules = [invoices, slides, bank];
    expect(ruleFolder('Invoice 2026-11.pdf', rules)).toBe('Invoices');
    expect(ruleFolder('amazon RECEIPT.pdf', rules)).toBe('Invoices');
    expect(ruleFolder('deck.pptx', rules)).toBe('Slides');
    expect(ruleFolder('talk.KEY', rules)).toBe('Slides');
    expect(ruleFolder('Bank Statement March.docx', rules)).toBe('Bank');
    expect(ruleFolder('holiday.jpg', rules)).toBeNull();
    expect(ruleFolder('notes.txt', [])).toBeNull();
  });

  it('wants both the extension and a word when a rule has both, and either alone when it has one', () => {
    expect(ruleFolder('invoice.docx', [invoices])).toBeNull();
    expect(ruleFolder('summary.pdf', [invoices])).toBeNull();
    expect(ruleFolder('invoice', [invoices])).toBeNull();
    expect(ruleFolder('anything.pptx', [slides])).toBe('Slides');
    expect(ruleFolder('my bank statement', [bank])).toBe('Bank');
  });

  it('tries the rules in order, so that the first of two that fit wins', () => {
    const everything: DownloadRule = { folder: 'Pdfs', extensions: ['pdf'], nameContains: [] };
    expect(ruleFolder('invoice.pdf', [invoices, everything])).toBe('Invoices');
    expect(ruleFolder('invoice.pdf', [everything, invoices])).toBe('Pdfs');
  });

  it('does not tell the case of letters, nor an accent on a letter, apart', () => {
    const cafe: DownloadRule = { folder: 'Cafe', extensions: [], nameContains: ['café'] };
    expect(ruleFolder('CAFE menu.txt', [cafe])).toBe('Cafe');
    expect(ruleFolder('Café menu.txt', [{ ...cafe, nameContains: ['cafe'] }])).toBe('Cafe');
  });

  it('never sends a file by a rule that says nothing of the files', () => {
    expect(ruleFolder('a.pdf', [{ folder: 'All', extensions: [], nameContains: [] }])).toBeNull();
  });

  it('is by the extension that the name ends with, and a dot at the start is no extension', () => {
    expect(ruleFolder('archive.tar.gz', [{ ...slides, extensions: ['gz'] }])).toBe('Slides');
    expect(ruleFolder('archive.tar.gz', [{ ...slides, extensions: ['tar'] }])).toBeNull();
    expect(ruleFolder('.pptx', [slides])).toBeNull();
    expect(ruleFolder('pptx', [slides])).toBeNull();
  });

  it('is the folder of the strategy of the rules, and the kind of file for what fits no rule', () => {
    const when = new Date(2026, 2, 5).getTime();
    const rules = [invoices];
    expect(bucketOf('rules', 'invoice.pdf', when, 'Downloads', rules)).toEqual(['Invoices']);
    expect(bucketOf('rules', 'report.pdf', when, 'Downloads', rules)).toEqual(['Documents']);
    expect(bucketOf('rules', 'photo.png', when, 'Downloads', rules)).toEqual(['Images']);
    expect(bucketOf('rules', 'invoice.pdf', when, 'Downloads')).toEqual(['Documents']);
  });

  it('does not make a folder of the same name as the folder that is sorted, for a rule as for a kind', () => {
    const named: DownloadRule = { folder: 'downloads', extensions: ['pdf'], nameContains: [] };
    expect(bucketOf('rules', 'a.pdf', 0, 'Downloads', [named])).toEqual(['downloads (sorted)']);
  });

  it('says in words how the files were sorted', () => {
    expect(STRATEGY_WORDS.rules).toBe('by your rules, then by kind of file');
  });
});

describe('what is left where it is', () => {
  it('sorts an ordinary file', () => {
    expect(whyLeft('report.docx', facts(), NOW)).toBeNull();
  });

  it.each<[string, string, Partial<FileFacts> | null, string]>([
    ['nothing was read of it', 'a.txt', null, 'unreadable'],
    ['it is a folder', 'Photos', { kind: 'folder' }, 'folder'],
    ['it is a link', 'link.txt', { kind: 'other' }, 'link'],
    ['its name starts with a dot', '.profile', {}, 'hidden'],
    ['it is a lock file of Office', '~$Report.docx', {}, 'hidden'],
    ['Windows keeps it out of sight', 'a.txt', { hidden: true }, 'hidden'],
    ['it is still being downloaded', 'movie.mp4.crdownload', {}, 'downloading'],
    ['it is on the cloud only', 'a.docx', { placeholder: true }, 'placeholder'],
    ['it has another name', 'a.docx', { links: 2 }, 'linked'],
    ['it was changed a moment ago', 'a.docx', { modifiedAt: NOW - RECENT_MS + 1 }, 'recent'],
    ['its name is one that Windows refuses', 'nul.txt', {}, 'name'],
  ])('leaves it when %s', (_why, name, over, reason) => {
    expect(whyLeft(name, over === null ? null : facts(over), NOW)).toBe(reason);
  });

  it('takes a file that was changed exactly a minute ago as finished', () => {
    expect(whyLeft('a.docx', facts({ modifiedAt: NOW - RECENT_MS }), NOW)).toBeNull();
  });

  it('takes a file that was changed 59.5 seconds ago for one that may still be written, and one of 60 seconds for finished, whatever the constant says', () => {
    expect(whyLeft('a.docx', facts({ modifiedAt: NOW - 59_500 }), NOW)).toBe('recent');
    expect(whyLeft('a.docx', facts({ modifiedAt: NOW - 60_000 }), NOW)).toBeNull();
  });

  it('says the first reason that applies, folders and links before anything about a name', () => {
    expect(whyLeft('.git', facts({ kind: 'folder' }), NOW)).toBe('folder');
    expect(whyLeft('nul', facts({ kind: 'other' }), NOW)).toBe('link');
  });
});

describe('the account of what was left', () => {
  it('lists the first few, and counts every one by its reason', () => {
    const skips = Array.from({ length: MAX_SKIPS + 10 }, (_, n) => ({
      name: `f${String(n)}`,
      why: n % 2 === 0 ? ('hidden' as const) : ('recent' as const),
    }));
    const { skipped, skippedCount } = tallySkips(skips);
    expect(skipped).toHaveLength(MAX_SKIPS);
    expect(skipped[0]).toEqual({ name: 'f0', why: 'hidden' });
    expect(skippedCount).toEqual({ hidden: (MAX_SKIPS + 10) / 2, recent: (MAX_SKIPS + 10) / 2 });
  });
});
