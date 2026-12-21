import { describe, expect, it, vi } from 'vitest';
import { withFolderCounting } from '@main/hive/extras/usage/files';
import type { FileSearchPort, FoundFile } from '@main/hive/tools/ports';

function found(path: string, kind?: 'file' | 'folder'): FoundFile {
  const name = path.split('\\').at(-1) ?? path;
  return {
    path,
    name,
    folder: path.slice(0, path.length - name.length - 1),
    modifiedAt: 1,
    sizeBytes: 1,
    ...(kind === undefined ? {} : { kind }),
  };
}

const A = found('C:\\Users\\Me\\Documents\\Clients\\Acme\\plan.docx');
const FOLDER = found('C:\\Users\\Me\\Documents\\Clients\\Acme', 'folder');

function setup(open = true, reveal = true) {
  const order: string[] = [];
  const search = vi.fn((_query: unknown, _limit: number, _signal: AbortSignal) =>
    Promise.resolve({ found: [FOLDER, A], truncated: false, searched: ['Documents'] }),
  );
  const openSpy = vi.fn((_path: string, _signal: AbortSignal, _gate?: unknown) => {
    order.push('open');
    return Promise.resolve(open);
  });
  const port: FileSearchPort = {
    roots: () => ['C:\\Users\\Me\\Documents'],
    find: vi.fn(() => Promise.resolve([A])),
    search,
    open: openSpy,
    reveal: vi.fn(() => {
      order.push('reveal');
      return Promise.resolve(reveal);
    }),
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
  return { port, search, open: openSpy, counted, order, counting: withFolderCounting(port, usage) };
}

const signal = new AbortController().signal;

describe('the files port with the folders that it opens and shows counted', () => {
  it('counts the folder of a file that was opened, with the ticket taken before it was opened', async () => {
    const { counting, counted, order } = setup();
    expect(await counting.open(A.path, signal)).toBe(true);
    expect(counted).toEqual([{ ticket: 1, folder: 'C:\\Users\\Me\\Documents\\Clients\\Acme' }]);
    expect(order).toEqual(['begin', 'open', 'count']);
  });

  it('counts nothing for a file that was not opened', async () => {
    const { counting, counted } = setup(false);
    expect(await counting.open(A.path, signal)).toBe(false);
    expect(counted).toEqual([]);
  });

  it('counts the folder itself when a folder is shown, and the folder of a file when a file is shown, as the search told which each is', async () => {
    const { counting, counted } = setup();
    await counting.search({} as never, 10, signal);
    await counting.reveal(FOLDER.path, signal);
    await counting.reveal(A.path, signal);
    expect(counted.map((one) => one.folder)).toEqual([
      'C:\\Users\\Me\\Documents\\Clients\\Acme',
      'C:\\Users\\Me\\Documents\\Clients\\Acme',
    ]);
  });

  it('takes a path that no search told of as a file, and counts nothing for what was not shown', async () => {
    const { counting, counted } = setup(true, false);
    await counting.reveal('C:\\Users\\Me\\Documents\\Other\\x.txt', signal);
    expect(counted).toEqual([]);
    const shown = setup();
    await shown.counting.reveal('C:\\Users\\Me\\Documents\\Other\\x.txt', signal);
    expect(shown.counted.map((one) => one.folder)).toEqual(['C:\\Users\\Me\\Documents\\Other']);
  });

  it('hands on what the port found, as it found it and in its order, and changes none of what it is asked', async () => {
    const { counting, search, open } = setup();
    const result = await counting.search({} as never, 10, signal);
    expect(result.found).toEqual([FOLDER, A]);
    expect(await counting.find('plan', 5, signal)).toEqual([A]);
    expect(counting.roots()).toEqual(['C:\\Users\\Me\\Documents']);
    expect(search).toHaveBeenCalledWith({}, 10, signal);
    const gate = (): Promise<boolean> => Promise.resolve(true);
    await counting.open(A.path, signal, gate);
    expect(open).toHaveBeenCalledWith(A.path, signal, gate);
  });

  it('remembers only so many results for what is shown later: the newest are folders still, and the oldest is taken for a file', async () => {
    const { port } = setup();
    port.search = vi.fn(() =>
      Promise.resolve({
        found: Array.from({ length: 300 }, (_, n) =>
          found(`C:\\Users\\Me\\Documents\\f${n}`, 'folder'),
        ),
        truncated: false,
        searched: [],
      }),
    );
    const counted: string[] = [];
    const again = withFolderCounting(port, {
      begin: () => 1,
      folderUsed: (_ticket, folder) => void counted.push(folder),
    });
    await again.search({} as never, 300, signal);
    await expect(again.reveal('C:\\Users\\Me\\Documents\\f0', signal)).resolves.toBe(true);
    await expect(again.reveal('C:\\Users\\Me\\Documents\\f299', signal)).resolves.toBe(true);
    expect(counted).toEqual(['C:\\Users\\Me\\Documents', 'C:\\Users\\Me\\Documents\\f299']);
  });
});
