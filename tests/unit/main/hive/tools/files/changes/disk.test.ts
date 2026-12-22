import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { readdir, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDiskFileOps, type DiskOpsDeps } from '@main/hive/tools/files/changes/disk';

const roots: string[] = [];

/** A folder of its own in the temporary folder, removed after the check. */
function scratch(): string {
  const root = mkdtempSync(join(tmpdir(), 'beekeeper-ops-'));
  roots.push(root);
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function ops(over: Partial<DiskOpsDeps> = {}) {
  const flags = vi.fn((_path: string) =>
    Promise.resolve({ hidden: false, placeholder: false } as {
      hidden: boolean;
      placeholder: boolean;
    } | null),
  );
  const move = vi.fn((_from: string, _to: string, _proceed?: () => boolean) =>
    Promise.resolve('moved' as 'moved' | 'exists' | 'not-found' | 'busy' | 'held' | 'failed'),
  );
  const kindOf = vi.fn((_root: string) =>
    Promise.resolve('local' as 'local' | 'remote' | 'unknown'),
  );
  const port = createDiskFileOps({
    fs: {
      readdir: async (path) =>
        (await readdir(path, { withFileTypes: true })).map((entry) => ({
          name: entry.name,
          kind: entry.isDirectory() ? ('directory' as const) : ('file' as const),
        })),
      realpath: (path) => realpath(path).catch(() => null),
    },
    flags: { flags },
    move: { move },
    drives: { kindOf },
    ...over,
  });
  return { port, flags, move, kindOf };
}

describe('what the disk says of a path', () => {
  it('says what a file is: its size, its date, its identity, how many names it has, and what Windows says of it', async () => {
    const dir = scratch();
    const file = join(dir, 'a.txt');
    writeFileSync(file, 'twelve bytes');
    const when = new Date(2026, 9, 12, 9, 0, 0);
    utimesSync(file, when, when);
    const { port, flags } = ops();
    const facts = await port.facts(file);
    expect(facts).toMatchObject({
      kind: 'file',
      sizeBytes: 12,
      modifiedAt: when.getTime(),
      links: 1,
      hidden: false,
      placeholder: false,
    });
    expect(facts?.id).toMatch(/^\d+:\d+$/);
    expect(flags).toHaveBeenCalledWith(file);
    // The same file has the same identity when it is asked about again, and another file has another.
    const other = join(dir, 'b.txt');
    writeFileSync(other, 'x');
    expect((await port.facts(file))?.id).toBe(facts?.id);
    expect((await port.facts(other))?.id).not.toBe(facts?.id);
  });

  it('counts the names of a file that has two, and gives both names the one identity', async () => {
    const dir = scratch();
    const file = join(dir, 'a.txt');
    writeFileSync(file, 'x');
    const { port } = ops();
    const before = await port.facts(file);
    linkSync(file, join(dir, 'twin.txt'));
    expect((await port.facts(file))?.links).toBe(2);
    expect((await port.facts(join(dir, 'twin.txt')))?.id).toBe(before?.id);
  });

  it('says that a folder is a folder, and that a link is neither a file nor a folder, to a file or to a folder', async () => {
    const dir = scratch();
    mkdirSync(join(dir, 'sub'));
    writeFileSync(join(dir, 'a.txt'), 'x');
    symlinkSync(join(dir, 'sub'), join(dir, 'to-folder'));
    symlinkSync(join(dir, 'a.txt'), join(dir, 'to-file'));
    symlinkSync(join(dir, 'nowhere'), join(dir, 'to-nothing'));
    const { port, flags } = ops();
    expect((await port.facts(join(dir, 'sub')))?.kind).toBe('folder');
    expect((await port.facts(join(dir, 'to-folder')))?.kind).toBe('other');
    expect((await port.facts(join(dir, 'to-file')))?.kind).toBe('other');
    expect((await port.facts(join(dir, 'to-nothing')))?.kind).toBe('other');
    // Windows is asked of files and of folders, not of links.
    expect(flags.mock.calls.map(([path]) => path)).toEqual([join(dir, 'sub')]);
  });

  it('says that a folder is out of sight or only in the cloud when Windows says so or cannot say', async () => {
    const dir = scratch();
    mkdirSync(join(dir, 'sub'));
    const hidden = ops({
      flags: { flags: () => Promise.resolve({ hidden: true, placeholder: false }) },
    });
    expect(await hidden.port.facts(join(dir, 'sub'))).toMatchObject({
      kind: 'folder',
      hidden: true,
    });
    const cloud = ops({
      flags: { flags: () => Promise.resolve({ hidden: false, placeholder: true }) },
    });
    expect(await cloud.port.facts(join(dir, 'sub'))).toMatchObject({
      kind: 'folder',
      hidden: false,
      placeholder: true,
    });
    const unknown = ops({ flags: { flags: () => Promise.resolve(null) } });
    expect(await unknown.port.facts(join(dir, 'sub'))).toMatchObject({
      kind: 'folder',
      hidden: true,
      placeholder: true,
    });
    expect(await ops().port.facts(join(dir, 'sub'))).toMatchObject({
      hidden: false,
      placeholder: false,
    });
  });

  it('says nothing for a path that is not there, nor for one that goes through a file', async () => {
    const dir = scratch();
    writeFileSync(join(dir, 'a.txt'), 'x');
    const { port } = ops();
    expect(await port.facts(join(dir, 'gone.txt'))).toBeNull();
    expect(await port.facts(join(dir, 'a.txt', 'inside'))).toBeNull();
  });

  it('takes a file of which Windows cannot say whether it is in sight for one that is out of sight and not here', async () => {
    const dir = scratch();
    writeFileSync(join(dir, 'a.txt'), 'x');
    const { port } = ops({ flags: { flags: () => Promise.resolve(null) } });
    expect(await port.facts(join(dir, 'a.txt'))).toMatchObject({
      kind: 'file',
      hidden: true,
      placeholder: true,
    });
  });

  it('says what Windows says of a hidden file and of a placeholder', async () => {
    const dir = scratch();
    writeFileSync(join(dir, 'a.txt'), 'x');
    const hidden = ops({
      flags: { flags: () => Promise.resolve({ hidden: true, placeholder: false }) },
    });
    expect(await hidden.port.facts(join(dir, 'a.txt'))).toMatchObject({
      hidden: true,
      placeholder: false,
    });
    const cloud = ops({
      flags: { flags: () => Promise.resolve({ hidden: false, placeholder: true }) },
    });
    expect(await cloud.port.facts(join(dir, 'a.txt'))).toMatchObject({
      hidden: false,
      placeholder: true,
    });
  });

  it('leaves alone what is there and cannot be read, and a file system that gives no identity', async () => {
    const refused = ops({
      node: {
        lstat: () => Promise.reject(Object.assign(new Error('refused'), { code: 'EACCES' })),
      },
    });
    expect(await refused.port.facts('C:\\locked')).toMatchObject({
      kind: 'other',
      hidden: true,
      placeholder: true,
    });

    const dir = scratch();
    writeFileSync(join(dir, 'a.txt'), 'x');
    const real = await import('node:fs/promises');
    const noIndex = ops({
      node: {
        lstat: async (path, options) => {
          const info = await real.lstat(path, options);
          return Object.assign(
            Object.create(Object.getPrototypeOf(info) as object) as typeof info,
            info,
            { ino: 0n },
          );
        },
      },
    });
    expect(await noIndex.port.facts(join(dir, 'a.txt'))).toMatchObject({ kind: 'other', id: '' });
  });

  it('takes a folder that readlink does not call a plain one for a link, as a junction is', async () => {
    const dir = scratch();
    mkdirSync(join(dir, 'sub'));
    const junction = ops({ node: { readlink: () => Promise.resolve('D:\\elsewhere') } });
    expect((await junction.port.facts(join(dir, 'sub')))?.kind).toBe('other');
    const unknown = ops({
      node: {
        readlink: () => Promise.reject(Object.assign(new Error('refused'), { code: 'EACCES' })),
      },
    });
    expect((await unknown.port.facts(join(dir, 'sub')))?.kind).toBe('other');
  });
});

describe('listing and finding where a path is', () => {
  it('lists the names in a folder, and says null when it cannot', async () => {
    const dir = scratch();
    writeFileSync(join(dir, 'a.txt'), 'x');
    mkdirSync(join(dir, 'sub'));
    const { port } = ops();
    expect([...((await port.names(dir)) ?? [])].sort()).toEqual(['a.txt', 'sub']);
    expect(await port.names(join(dir, 'gone'))).toBeNull();
  });

  it('asks the disk where a path really is, and null when it is not there', async () => {
    const dir = scratch();
    mkdirSync(join(dir, 'sub'));
    symlinkSync(join(dir, 'sub'), join(dir, 'way'));
    const { port } = ops();
    expect(await port.realpath(join(dir, 'way'))).toBe(await realpath(join(dir, 'sub')));
    expect(await port.realpath(join(dir, 'gone'))).toBeNull();
  });
});

describe('making and taking away folders', () => {
  it('makes a folder in a folder that is there, and knows one that is there already', async () => {
    const dir = scratch();
    const { port } = ops();
    expect(await port.makeFolder(join(dir, 'new'))).toBe('made');
    expect((await port.facts(join(dir, 'new')))?.kind).toBe('folder');
    expect(await port.makeFolder(join(dir, 'new'))).toBe('there');
  });

  it('does not make a folder where a file or a link is, or in a folder that is not there', async () => {
    const dir = scratch();
    writeFileSync(join(dir, 'a'), 'x');
    mkdirSync(join(dir, 'real'));
    symlinkSync(join(dir, 'real'), join(dir, 'link'));
    const { port } = ops();
    expect(await port.makeFolder(join(dir, 'a'))).toBe('failed');
    expect(await port.makeFolder(join(dir, 'link'))).toBe('failed');
    expect(await port.makeFolder(join(dir, 'missing', 'inside'))).toBe('failed');
  });

  it('takes away a folder with nothing in it, and only that', async () => {
    const dir = scratch();
    mkdirSync(join(dir, 'empty'));
    mkdirSync(join(dir, 'full'));
    writeFileSync(join(dir, 'full', 'a.txt'), 'x');
    const { port } = ops();
    expect(await port.removeFolderIfEmpty(join(dir, 'empty'))).toBe('removed');
    expect(await port.facts(join(dir, 'empty'))).toBeNull();
    expect(await port.removeFolderIfEmpty(join(dir, 'full'))).toBe('not-empty');
    expect(await port.removeFolderIfEmpty(join(dir, 'gone'))).toBe('missing');
    expect((await port.facts(join(dir, 'full', 'a.txt')))?.kind).toBe('file');
  });

  it('never takes away a link, which would take the link and not what it leads to, nor a file', async () => {
    const dir = scratch();
    mkdirSync(join(dir, 'real'));
    symlinkSync(join(dir, 'real'), join(dir, 'link'));
    writeFileSync(join(dir, 'a.txt'), 'x');
    const { port } = ops();
    expect(await port.removeFolderIfEmpty(join(dir, 'link'))).toBe('failed');
    expect(await port.removeFolderIfEmpty(join(dir, 'a.txt'))).toBe('failed');
    expect((await port.facts(join(dir, 'link')))?.kind).toBe('other');
    expect((await port.facts(join(dir, 'a.txt')))?.kind).toBe('file');
  });

  it('asks the last word right before the folder is taken away, after what it looked at was awaited, and takes nothing away when it says no', async () => {
    const dir = scratch();
    mkdirSync(join(dir, 'empty'));
    const real = await import('node:fs/promises');
    let allowed = true;
    const rmdir = vi.fn((_path: string) => Promise.resolve());
    const { port } = ops({
      node: {
        // The look at the folder is slow: what happens while it is awaited is heard before the call.
        lstat: async (path, options) => {
          await new Promise((resolve) => setTimeout(resolve, 5));
          allowed = false;
          return real.lstat(path, options);
        },
        rmdir,
      },
    });
    expect(await port.removeFolderIfEmpty(join(dir, 'empty'), () => allowed)).toBe('held');
    expect(rmdir).not.toHaveBeenCalled();
    allowed = true;
    const yes = ops({ node: { rmdir } });
    expect(await yes.port.removeFolderIfEmpty(join(dir, 'empty'), () => true)).toBe('removed');
    expect(rmdir).toHaveBeenCalledTimes(1);
    // A last word that cannot be told is no word: nothing is taken away.
    mkdirSync(join(dir, 'other'));
    const unsure = ops({ node: { rmdir } });
    expect(
      await unsure.port.removeFolderIfEmpty(join(dir, 'other'), () => {
        throw new Error('the settings cannot be read');
      }),
    ).toBe('failed');
    expect(rmdir).toHaveBeenCalledTimes(1);
  });

  it('says that a folder could not be taken away when the disk says another no', async () => {
    const dir = scratch();
    mkdirSync(join(dir, 'empty'));
    const refused = ops({
      node: { rmdir: () => Promise.reject(Object.assign(new Error('refused'), { code: 'EPERM' })) },
    });
    expect(await refused.port.removeFolderIfEmpty(join(dir, 'empty'))).toBe('failed');
    const racing = ops({
      node: { rmdir: () => Promise.reject(Object.assign(new Error('gone'), { code: 'ENOENT' })) },
    });
    expect(await racing.port.removeFolderIfEmpty(join(dir, 'empty'))).toBe('missing');
  });

  it('takes no other no for a folder that is there already, whatever is found at the path', async () => {
    const dir = scratch();
    mkdirSync(join(dir, 'real'));
    const refused = ops({
      node: { mkdir: () => Promise.reject(Object.assign(new Error('refused'), { code: 'EPERM' })) },
    });
    expect(await refused.port.makeFolder(join(dir, 'real'))).toBe('failed');
  });

  it('does not so much as try to take away a link or a file, and takes both ways that a disk says that a folder is not empty for that', async () => {
    const dir = scratch();
    mkdirSync(join(dir, 'real'));
    symlinkSync(join(dir, 'real'), join(dir, 'link'));
    writeFileSync(join(dir, 'a.txt'), 'x');
    const rmdir = vi.fn((_path: string) => Promise.resolve());
    const { port } = ops({ node: { rmdir } });
    expect(await port.removeFolderIfEmpty(join(dir, 'link'))).toBe('failed');
    expect(await port.removeFolderIfEmpty(join(dir, 'a.txt'))).toBe('failed');
    expect(rmdir).not.toHaveBeenCalled();
    for (const code of ['ENOTEMPTY', 'EEXIST']) {
      const full = ops({
        node: { rmdir: () => Promise.reject(Object.assign(new Error('full'), { code })) },
      });
      expect(await full.port.removeFolderIfEmpty(join(dir, 'real')), code).toBe('not-empty');
    }
  });
});

describe('moving a file', () => {
  it('is what the native move says, and nothing is looked at when it was made or the place is taken', async () => {
    const world = ops();
    for (const result of ['moved', 'exists', 'busy', 'held', 'failed'] as const) {
      world.move.mockResolvedValueOnce(result);
      expect(await world.port.move('C:\\a.pdf', 'C:\\b\\a.pdf')).toBe(result);
    }
    expect(world.move).toHaveBeenCalledWith('C:\\a.pdf', 'C:\\b\\a.pdf', undefined);
  });

  it('hands the last word on to the native move, which is the one that asks it, and looks at nothing when the answer is that it did not proceed', async () => {
    const world = ops();
    const proceed = () => false;
    world.move.mockResolvedValueOnce('held');
    expect(await world.port.move('C:\\a.pdf', 'C:\\b\\a.pdf', proceed)).toBe('held');
    expect(world.move).toHaveBeenCalledWith('C:\\a.pdf', 'C:\\b\\a.pdf', proceed);
    expect(world.move).toHaveBeenCalledTimes(1);
  });

  it('tells a file that is gone from a folder that is gone, when the move says that something was not found', async () => {
    const dir = scratch();
    writeFileSync(join(dir, 'there.txt'), 'x');
    const world = ops();
    world.move.mockResolvedValue('not-found');
    expect(await world.port.move(join(dir, 'there.txt'), join(dir, 'missing', 'there.txt'))).toBe(
      'failed',
    );
    expect(await world.port.move(join(dir, 'gone.txt'), join(dir, 'gone-too.txt'))).toBe('missing');
  });
});

describe('whether a path is on a drive of this PC', () => {
  it('asks what the drive of the path is, and says yes only for a drive of this PC', async () => {
    const world = ops();
    expect(await world.port.isLocal('C:\\Users\\me\\Downloads')).toBe(true);
    expect(world.kindOf).toHaveBeenCalledWith('C:\\');
    world.kindOf.mockResolvedValueOnce('remote');
    expect(await world.port.isLocal('Z:\\Docs')).toBe(false);
    world.kindOf.mockResolvedValueOnce('unknown');
    expect(await world.port.isLocal('Y:\\Docs')).toBe(false);
    world.kindOf.mockResolvedValueOnce('remote');
    expect(await world.port.isLocal('\\\\server\\share\\Docs')).toBe(false);
    expect(world.kindOf).toHaveBeenLastCalledWith('\\\\server\\share\\');
  });

  it('says no for a path that is not absolute, without asking', async () => {
    const world = ops();
    expect(await world.port.isLocal('Documents\\a.txt')).toBe(false);
    expect(world.kindOf).not.toHaveBeenCalled();
  });
});
