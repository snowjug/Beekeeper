import { describe, expect, it, vi } from 'vitest';
import { kindThrough, withFolderCounting, type KindOf } from '@main/hive/extras/usage/files';
import type { FileSearchPort } from '@main/hive/tools/ports';

const FILE = 'C:\\Users\\Me\\Documents\\Clients\\Acme\\plan.docx';
const FOLDER = 'C:\\Users\\Me\\Documents\\Clients\\Acme';
const PARENT = 'C:\\Users\\Me\\Documents\\Clients';

function setup(options: { open?: boolean; reveal?: boolean; kind?: KindOf } = {}) {
  const order: string[] = [];
  const open = vi.fn((_path: string, _signal: AbortSignal, _last?: () => Promise<boolean>) => {
    order.push('open');
    return Promise.resolve(options.open ?? true);
  });
  const reveal = vi.fn((_path: string, _signal: AbortSignal, _last?: () => Promise<boolean>) => {
    order.push('reveal');
    return Promise.resolve(options.reveal ?? true);
  });
  const find = vi.fn(() => Promise.resolve([]));
  const search = vi.fn(() => Promise.resolve({ found: [], truncated: false, searched: [] }));
  const port: FileSearchPort = {
    roots: () => ['C:\\Users\\Me\\Documents'],
    find,
    search,
    open,
    reveal,
  };
  const counted: Array<{ ticket: number; folder: string }> = [];
  let tickets = 0;
  const usage = {
    begin: () => {
      order.push('begin');
      return (tickets += 1);
    },
    folderUsed: (ticket: number, folder: string) => {
      order.push('count');
      counted.push({ ticket, folder });
    },
  };
  const kind: KindOf = options.kind ?? (() => Promise.resolve('file'));
  return {
    port,
    open,
    reveal,
    find,
    search,
    counted,
    order,
    counting: withFolderCounting(port, usage, kind),
  };
}

const signal = new AbortController().signal;

describe('the files port with the folders that it opens and shows counted', () => {
  it('counts the folder of a file that was opened, with the ticket taken before it was opened', async () => {
    const { counting, counted, order } = setup();
    expect(await counting.open(FILE, signal)).toBe(true);
    expect(counted).toEqual([{ ticket: 1, folder: FOLDER }]);
    expect(order).toEqual(['begin', 'open', 'count']);
  });

  it('counts nothing for a file that was not opened', async () => {
    const { counting, counted } = setup({ open: false });
    expect(await counting.open(FILE, signal)).toBe(false);
    expect(counted).toEqual([]);
  });

  it('counts the folder itself when a folder is shown, and the folder of a file when a file is shown, as the disk says what each is now', async () => {
    const kinds = new Map<string, 'file' | 'folder'>([
      [FOLDER, 'folder'],
      [FILE, 'file'],
    ]);
    const { counting, counted } = setup({
      kind: (path) => Promise.resolve(kinds.get(path) ?? null),
    });
    await counting.reveal(FOLDER, signal);
    await counting.reveal(FILE, signal);
    expect(counted.map((one) => one.folder)).toEqual([FOLDER, FOLDER]);
  });

  it('counts the folder that holds what is shown, and never the name of a file, when what was a folder is a file now (c-adv F3)', async () => {
    let kind: 'file' | 'folder' = 'folder';
    const { counting, counted } = setup({ kind: () => Promise.resolve(kind) });
    await counting.reveal(FOLDER, signal);
    expect(counted.map((one) => one.folder)).toEqual([FOLDER]);
    // The folder was replaced by a file of the same name, and is shown again.
    kind = 'file';
    await counting.reveal(FOLDER, signal);
    expect(counted.map((one) => one.folder)).toEqual([FOLDER, PARENT]);
  });

  it('counts nothing when the disk cannot say what was shown, and does not fail what was shown for it', async () => {
    const { counting, counted } = setup({ kind: () => Promise.resolve(null) });
    expect(await counting.reveal(FILE, signal)).toBe(true);
    const failing = setup({ kind: () => Promise.reject(new Error('the disk is gone')) });
    expect(await failing.counting.reveal(FILE, signal)).toBe(true);
    expect(counted).toEqual([]);
    expect(failing.counted).toEqual([]);
  });

  it('counts nothing for what was not shown, and asks the disk nothing', async () => {
    const kind = vi.fn<KindOf>(() => Promise.resolve('folder'));
    const { counting, counted } = setup({ reveal: false, kind });
    expect(await counting.reveal(FOLDER, signal)).toBe(false);
    expect(counted).toEqual([]);
    expect(kind).not.toHaveBeenCalled();
  });

  it('hands on what the port finds, as it finds it, and everything that it is asked, the last word of the caller included', async () => {
    const { counting, port, search, find, open, reveal } = setup();
    expect(counting.roots()).toEqual(['C:\\Users\\Me\\Documents']);
    await counting.search({} as never, 10, signal);
    await counting.find('plan', 5, signal);
    expect(search).toHaveBeenCalledWith({}, 10, signal);
    expect(find).toHaveBeenCalledWith('plan', 5, signal);
    const gate = (): Promise<boolean> => Promise.resolve(true);
    await counting.open(FILE, signal, gate);
    await counting.reveal(FILE, signal, gate);
    expect(open).toHaveBeenCalledWith(FILE, signal, gate);
    expect(reveal).toHaveBeenCalledWith(FILE, signal, gate);
    // What the port finds is the port's own, as it is.
    expect(await counting.find('plan', 5, signal)).toEqual([]);
    expect(await counting.search({} as never, 10, signal)).toEqual({
      found: [],
      truncated: false,
      searched: [],
    });
    expect(port.roots()).toEqual(counting.roots());
  });
});

describe('kindThrough: what a path is, as the disk port says', () => {
  it('says a file, a folder, or none for what cannot be told', async () => {
    const stat = vi.fn((path: string) =>
      path === 'file'
        ? Promise.resolve({ isFile: true })
        : path === 'folder'
          ? Promise.resolve({ isFile: false })
          : path === 'broken'
            ? Promise.reject(new Error('denied'))
            : Promise.resolve(null),
    );
    const kind = kindThrough({ stat });
    expect(await kind('file')).toBe('file');
    expect(await kind('folder')).toBe('folder');
    expect(await kind('link')).toBeNull();
    expect(await kind('broken')).toBeNull();
  });
});
