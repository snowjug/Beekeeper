import { describe, expect, it, vi } from 'vitest';
import { createFilePort } from '@main/hive/files/port';
import { parseFileQuery } from '@shared/hive/tools/fileQuery';
import { FakeDisk } from '../tools/support/fakeDisk';

const NOW = new Date(2026, 10, 10, 15, 42, 0);
const at = (month: number, day: number): number => new Date(2026, month - 1, day, 12).getTime();
const KB = 1024;
const MB = 1024 * KB;

const HOME = 'C:\\Users\\me';
const OWN_DATA = `${HOME}\\AppData\\Roaming\\Beekeeper`;
const ROOTS = [`${HOME}\\Documents`, `${HOME}\\Desktop`, `${HOME}\\Downloads`, `${HOME}\\Pictures`];

function disk(): FakeDisk {
  return new FakeDisk()
    .file(`${HOME}\\Documents\\Work\\Q3 Report.docx`, 48 * KB, at(11, 3))
    .file(`${HOME}\\Documents\\Work\\Budget 2026.xlsx`, 120 * KB, at(10, 20))
    .file(`${HOME}\\Documents\\Taxes\\tax return 2025.pdf`, 3 * MB, at(3, 15))
    .folder(`${HOME}\\Documents\\Taxes`, at(3, 15))
    .file(`${HOME}\\Documents\\budget notes.txt`, 2 * KB, at(11, 8))
    .file(`${HOME}\\Downloads\\invoice-1042.pdf`, 200 * KB, at(11, 9))
    .file(`${HOME}\\Downloads\\holiday.mp4`, 800 * MB, at(9, 1))
    .file(`${HOME}\\Downloads\\setup.exe`, 90 * MB, at(11, 1))
    .folder(`${HOME}\\Downloads\\Budget`, at(11, 2))
    .file(`${HOME}\\Desktop\\todo.txt`, 1 * KB, at(11, 10))
    .file(`${HOME}\\Pictures\\cat.png`, 4 * MB, at(11, 9))
    .file(`${OWN_DATA}\\audit.log`, 5 * KB, at(11, 10));
}

function setup(fake: FakeDisk = disk(), extra: Partial<Parameters<typeof createFilePort>[0]> = {}) {
  const revealPath = vi.fn<(path: string) => void>();
  const port = createFilePort({
    fs: fake,
    roots: () => ROOTS,
    protectedPaths: () => [OWN_DATA],
    openPath: () => Promise.resolve(true),
    revealPath,
    ...extra,
  });
  const run = (text: string, limit = 20, signal = new AbortController().signal) =>
    port.search(parseFileQuery(text, NOW), limit, signal);
  return { fake, port, run, revealPath };
}

const names = (found: readonly { name: string }[]): string[] => found.map((file) => file.name);

describe('looking for files and folders by what a request says', () => {
  it('finds files and folders whose names hold every word, the closest name first and the newer of two as close ones first', async () => {
    const { run } = setup();
    const { found } = await run('budget');
    // The folder is called exactly that. Then the two names that begin with it: the notes are newer than the spreadsheet.
    expect(names(found)).toEqual(['Budget', 'budget notes.txt', 'Budget 2026.xlsx']);
    expect(found.map((file) => file.kind)).toEqual(['folder', 'file', 'file']);
  });

  it('says where each was found, as the user knows the folders, and how big and how new it is', async () => {
    const { run } = setup();
    const { found } = await run('q3 report');
    expect(found).toEqual([
      {
        path: `${HOME}\\Documents\\Work\\Q3 Report.docx`,
        name: 'Q3 Report.docx',
        folder: 'Documents\\Work',
        modifiedAt: at(11, 3),
        sizeBytes: 48 * KB,
        kind: 'file',
      },
    ]);
  });

  it('returns folders only for a request that asks for names, never for one about a kind, a size or files', async () => {
    const { run } = setup();
    expect(names((await run('files named budget')).found)).toEqual([
      'budget notes.txt',
      'Budget 2026.xlsx',
    ]);
    expect(names((await run('folders')).found)).toEqual(['Budget', 'Taxes', 'Work']);
    expect(names((await run('folders named tax')).found)).toEqual(['Taxes']);
    expect(names((await run('from last week')).found)).not.toContain('Budget');
  });

  it('holds files to the kind, the time and the size that were asked for', async () => {
    const { run } = setup();
    expect(names((await run('pdfs')).found)).toEqual(['invoice-1042.pdf', 'tax return 2025.pdf']);
    // The week begins on Monday the 9th: the notes of Sunday the 8th are last week's. Newest first, and the name for two of one moment.
    expect(names((await run('files from this week')).found)).toEqual([
      'todo.txt',
      'cat.png',
      'invoice-1042.pdf',
    ]);
    expect(names((await run('large videos')).found)).toEqual(['holiday.mp4']);
    expect(names((await run('files between 1 mb and 100 mb')).found)).toEqual([
      'cat.png',
      'setup.exe',
      'tax return 2025.pdf',
    ]);
    expect(names((await run('images from last month')).found)).toEqual([]);
  });

  it('looks only in the folder that the request names, by the name of the folder, and says which', async () => {
    const { run } = setup();
    const result = await run('pdfs in downloads');
    expect(names(result.found)).toEqual(['invoice-1042.pdf']);
    expect(result.searched).toEqual(['Downloads']);
    // A place that is not one of the folders that are searched finds nothing, and says so.
    const none = await run('files in music');
    expect(none.found).toEqual([]);
    expect(none.searched).toEqual([]);
  });

  it('says which folders it looked in when no folder was named', async () => {
    const { run } = setup();
    expect((await run('budget')).searched).toEqual([
      'Documents',
      'Desktop',
      'Downloads',
      'Pictures',
    ]);
  });

  it('gives no more than the limit, and finds nothing for a request with nothing to look for', async () => {
    const { run } = setup();
    expect(names((await run('files from this week', 2)).found)).toEqual(['todo.txt', 'cat.png']);
    // No word, no kind, no time and no size: that is every file there is, and nobody asked for that.
    expect((await run('files')).found).toEqual([]);
    expect((await run('')).found).toEqual([]);
  });

  it('never looks inside a place that Guardian protects, nor lists one, nor follows a link out of the folders', async () => {
    const fake = disk()
      .folder(`${HOME}\\Documents\\Mine`)
      .link(`${HOME}\\Documents\\Mine\\shortcut`, OWN_DATA)
      .link(`${HOME}\\Documents\\audit-link`, OWN_DATA)
      .folder(`${HOME}\\Documents\\audit-folder`);
    const { run } = setup(fake, { roots: () => [...ROOTS, OWN_DATA] });
    const { found } = await run('audit');
    expect(names(found)).toEqual(['audit-folder']);
    expect(
      fake.touched.some((path) => path.toLowerCase().startsWith(OWN_DATA.toLowerCase() + '\\')),
    ).toBe(false);
  });

  it('leaves out what Windows keeps out of sight, a hidden folder and everything in it too', async () => {
    const fake = disk()
      .file(`${HOME}\\Documents\\Secret\\budget plan.txt`, 10, at(11, 1))
      .hide(`${HOME}\\Documents\\Secret`)
      .file(`${HOME}\\Documents\\budget hidden.txt`, 10, at(11, 1))
      .hide(`${HOME}\\Documents\\budget hidden.txt`);
    const { run } = setup(fake);
    expect(names((await run('budget')).found)).not.toContain('budget hidden.txt');
    expect(names((await run('budget')).found)).not.toContain('budget plan.txt');
    expect(names((await run('secret')).found)).toEqual([]);
  });

  it("does not enter the folders that are the system's or a program's, nor list them", async () => {
    const fake = disk()
      .file(`${HOME}\\Documents\\node_modules\\zebra\\zebra.js`, 1, at(11, 1))
      .file(`${HOME}\\Documents\\zebra notes.txt`, 1, at(11, 1));
    const { run } = setup(fake);
    // Only the file that is not in the folder of a program is found: neither the folder of that name in it, nor the file, nor the folder of the program.
    expect(names((await run('zebra')).found)).toEqual(['zebra notes.txt']);
    expect(names((await run('node_modules')).found)).toEqual([]);
  });

  it('says when it stopped before it had looked at everything', async () => {
    const fake = new FakeDisk();
    for (let index = 0; index < 30; index += 1) {
      fake.file(`${HOME}\\Documents\\report ${index}.txt`, 10, at(11, 1));
    }
    const small = setup(fake, { limits: { visited: 10 } });
    expect((await small.run('report')).truncated).toBe(true);
    const whole = setup(fake);
    expect((await whole.run('report', 50)).truncated).toBe(false);
    expect((await whole.run('report', 50)).found).toHaveLength(30);
  });

  it('stops when it is told to, and hands on nothing that was found after', async () => {
    const fake = disk();
    const controller = new AbortController();
    fake.onCall = (call) => {
      if (call === 'stat') controller.abort();
    };
    const { run } = setup(fake);
    const { found } = await run('budget', 20, controller.signal);
    expect(found).toEqual([]);
  });

  it('does nothing at all once it was told to stop before it began', async () => {
    const fake = disk();
    const controller = new AbortController();
    controller.abort();
    const { run } = setup(fake);
    expect((await run('budget', 20, controller.signal)).found).toEqual([]);
    expect(fake.touched).toEqual([]);
  });
});

describe('showing a file or a folder in Explorer', () => {
  it('shows what is inside the folders that are searched, a folder as well as a file', async () => {
    const { port, revealPath } = setup();
    const signal = new AbortController().signal;
    expect(await port.reveal(`${HOME}\\Documents\\Work\\Q3 Report.docx`, signal)).toBe(true);
    expect(await port.reveal(`${HOME}\\Downloads\\Budget`, signal)).toBe(true);
    expect(revealPath.mock.calls.map((call) => call[0])).toEqual([
      `${HOME}\\Documents\\Work\\Q3 Report.docx`,
      `${HOME}\\Downloads\\Budget`,
    ]);
  });

  it.each([
    ['a relative path', 'Documents\\Work'],
    ['a place outside the folders', `${HOME}\\AppData`],
    ['a place that Guardian protects', `${OWN_DATA}\\audit.log`],
    ['a path that climbs out', `${HOME}\\Documents\\..\\AppData`],
    ['a file that is not there', `${HOME}\\Documents\\gone.txt`],
  ])('shows nothing for %s', async (_name, path) => {
    const { port, revealPath, fake } = setup(disk().folder(`${HOME}\\AppData`));
    void fake;
    expect(await port.reveal(path, new AbortController().signal)).toBe(false);
    expect(revealPath).not.toHaveBeenCalled();
  });

  it('shows nothing for a place that Guardian protects inside a folder that is searched', async () => {
    const protectedPlace = `${HOME}\\Documents\\Keep`;
    const fake = disk().file(`${protectedPlace}\\key.txt`, 1, at(11, 1));
    const { port, revealPath } = setup(fake, { protectedPaths: () => [protectedPlace] });
    expect(await port.reveal(`${protectedPlace}\\key.txt`, new AbortController().signal)).toBe(
      false,
    );
    expect(await port.reveal(protectedPlace, new AbortController().signal)).toBe(false);
    expect(revealPath).not.toHaveBeenCalled();
  });

  it('shows nothing for what Windows keeps out of sight, though it is inside the folders', async () => {
    const fake = disk()
      .file(`${HOME}\\Documents\\private.txt`, 1, at(11, 1))
      .hide(`${HOME}\\Documents\\private.txt`)
      .hide(`${HOME}\\Downloads\\Budget`);
    const { port, revealPath } = setup(fake);
    const signal = new AbortController().signal;
    expect(await port.reveal(`${HOME}\\Documents\\private.txt`, signal)).toBe(false);
    expect(await port.reveal(`${HOME}\\Downloads\\Budget`, signal)).toBe(false);
    expect(revealPath).not.toHaveBeenCalled();
  });

  it('shows nothing when the stop comes while it asks whether the file is hidden, the last thing that it asks', async () => {
    const fake = disk();
    const stopped = new AbortController();
    fake.onCall = (call) => {
      if (call === 'isHidden') stopped.abort();
    };
    const { port, revealPath } = setup(fake);
    expect(await port.reveal(`${HOME}\\Documents\\Work\\Q3 Report.docx`, stopped.signal)).toBe(
      false,
    );
    expect(revealPath).not.toHaveBeenCalled();
  });

  it('shows nothing when it was told to stop, or when the file leads through a link out of the folders', async () => {
    const fake = disk()
      .link(`${HOME}\\Documents\\out`, `${HOME}\\AppData`)
      .folder(`${HOME}\\AppData`);
    const { port, revealPath } = setup(fake);
    const stopped = new AbortController();
    stopped.abort();
    expect(await port.reveal(`${HOME}\\Documents\\Work`, stopped.signal)).toBe(false);
    expect(await port.reveal(`${HOME}\\Documents\\out`, new AbortController().signal)).toBe(false);
    expect(revealPath).not.toHaveBeenCalled();
  });

  it('asks the last word of the caller as the last thing before it shows, and shows nothing when it says no', async () => {
    const { port, revealPath } = setup();
    const signal = new AbortController().signal;
    const path = `${HOME}\\Documents\\Work\\Q3 Report.docx`;
    const order: string[] = [];
    revealPath.mockImplementation(() => {
      order.push('shown');
    });
    const yes = vi.fn(() => {
      order.push('last word');
      return Promise.resolve(true);
    });
    expect(await port.reveal(path, signal, yes)).toBe(true);
    expect(order).toEqual(['last word', 'shown']);

    revealPath.mockClear();
    expect(await port.reveal(path, signal, () => Promise.resolve(false))).toBe(false);
    expect(revealPath).not.toHaveBeenCalled();
  });

  it('does not ask the last word of the caller for a path that it would not show, and shows nothing when the stop comes while it is asked', async () => {
    const { port, revealPath } = setup();
    const last = vi.fn(() => Promise.resolve(true));
    expect(await port.reveal(`${HOME}\\AppData`, new AbortController().signal, last)).toBe(false);
    expect(last).not.toHaveBeenCalled();

    const stopped = new AbortController();
    const slow = () => {
      stopped.abort();
      return Promise.resolve(true);
    };
    expect(
      await port.reveal(`${HOME}\\Documents\\Work\\Q3 Report.docx`, stopped.signal, slow),
    ).toBe(false);
    expect(revealPath).not.toHaveBeenCalled();
  });
});
