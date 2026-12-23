import { describe, expect, it } from 'vitest';
import {
  folderStaysInside,
  inside,
  protectedFolder,
  samePath,
} from '@main/hive/tools/files/changes/guard';
import { FakeOps } from '../../support/fakeOps';
import { DOCUMENTS, DOWNLOADS, OWN_DATA } from '../../support/changesHarness';

/** A disk that says that every path is a plain folder and is where it is named: whatever a check refuses, it refuses by itself. */
class Plain extends FakeOps {
  override facts(path: string) {
    this.seen.push(path);
    return Promise.resolve({
      kind: 'folder' as const,
      id: 'v:1',
      sizeBytes: 0,
      modifiedAt: 0,
      links: 1,
      hidden: false,
      placeholder: false,
    });
  }
  override realpath(path: string): Promise<string | null> {
    return Promise.resolve(this.real.get(this.key(path)) ?? path);
  }
  readonly seen: string[] = [];
  readonly real = new Map<string, string>();
}

const places = { roots: () => [DOWNLOADS], protectedPaths: () => [OWN_DATA] };

describe('what path a folder is, by its name', () => {
  it('does not tell a case, a slash or the end of a path apart', () => {
    expect(samePath('C:\\Users\\me\\Downloads', 'c:/users/ME/downloads/')).toBe(true);
    expect(samePath('C:\\Users\\me\\Downloads', 'C:\\Users\\me\\Downloads2')).toBe(false);
    expect(inside(DOWNLOADS, `${DOWNLOADS}\\Images\\a.png`)).toBe(true);
    expect(inside(DOWNLOADS, DOWNLOADS)).toBe(true);
    expect(inside(DOWNLOADS, `${DOWNLOADS}2\\a.png`)).toBe(false);
  });
});

describe('whether a folder is still a plain folder of the folder that is changed', () => {
  const stays = (ops: FakeOps, folder: string, rootReal = DOWNLOADS, protectedList = places) =>
    folderStaysInside(ops, protectedList, DOWNLOADS, rootReal, folder);

  it('is so for a folder in it, at any depth, when each folder on the way is a folder and it leads nowhere else', async () => {
    const ops = new Plain();
    expect(await stays(ops, `${DOWNLOADS}\\Images`)).toBe(true);
    expect(await stays(ops, `${DOWNLOADS}\\Images\\2026-03`)).toBe(true);
    // Every folder on the way was looked at, the root's own children first.
    expect(ops.seen).toEqual([
      `${DOWNLOADS}\\Images`,
      `${DOWNLOADS}\\Images`,
      `${DOWNLOADS}\\Images\\2026-03`,
    ]);
  });

  it('is not so for the folder itself, which is the folder that is changed, nor for one that is not in it, however plain the disk says that it is', async () => {
    const ops = new Plain();
    expect(await stays(ops, DOWNLOADS)).toBe(false);
    expect(await stays(ops, `${DOWNLOADS}\\`)).toBe(false);
    expect(await stays(ops, DOCUMENTS)).toBe(false);
    expect(await stays(ops, 'C:\\Windows')).toBe(false);
    expect(await stays(ops, `${DOWNLOADS}2\\Images`)).toBe(false);
    expect(await stays(ops, `${DOWNLOADS}\\..\\Documents`)).toBe(false);
    expect(ops.seen).toEqual([]);
  });

  it('is not so when it really is somewhere else: out of the folder, in the folder itself, or in a place that Guardian protects, even one inside the folder', async () => {
    const ops = new Plain();
    ops.real.set(ops.key(`${DOWNLOADS}\\Images`), 'D:\\Elsewhere\\Images');
    expect(await stays(ops, `${DOWNLOADS}\\Images`)).toBe(false);
    ops.real.set(ops.key(`${DOWNLOADS}\\Images`), DOWNLOADS);
    expect(await stays(ops, `${DOWNLOADS}\\Images`)).toBe(false);
    ops.real.set(ops.key(`${DOWNLOADS}\\Images`), `${DOWNLOADS}\\Images`);
    expect(await stays(ops, `${DOWNLOADS}\\Images`)).toBe(true);
    const insideIt = { ...places, protectedPaths: () => [`${DOWNLOADS}\\Images`] };
    expect(await stays(ops, `${DOWNLOADS}\\Images`, DOWNLOADS, insideIt)).toBe(false);
    // Where the folder really is is where the folder that is changed really is, which may be spelled otherwise.
    ops.real.set(ops.key(`${DOWNLOADS}\\Images`), 'D:\\Data\\Downloads\\Images');
    expect(await stays(ops, `${DOWNLOADS}\\Images`, 'D:\\Data\\Downloads')).toBe(true);
  });

  it('is not so when a folder on the way is not there, is a file or a link, or cannot be told', async () => {
    const ops = new FakeOps();
    ops.file(`${DOWNLOADS}\\Images\\a.png`, 1, 1);
    ops.file(`${DOWNLOADS}\\Plain`, 1, 1);
    ops.link(`${DOWNLOADS}\\Linked`, 'D:\\Elsewhere');
    expect(await stays(ops, `${DOWNLOADS}\\Images`)).toBe(true);
    expect(await stays(ops, `${DOWNLOADS}\\Gone`)).toBe(false);
    expect(await stays(ops, `${DOWNLOADS}\\Plain`)).toBe(false);
    expect(await stays(ops, `${DOWNLOADS}\\Plain\\Inside`)).toBe(false);
    expect(await stays(ops, `${DOWNLOADS}\\Linked`)).toBe(false);
  });
});

describe('whether a folder of the folder that is changed, one that need not be there, is in a place that Guardian protects', () => {
  const protectedHere = (
    ops: FakeOps,
    folder: string,
    rootReal = DOWNLOADS,
    list: readonly string[] = [OWN_DATA],
  ) =>
    protectedFolder(
      ops,
      { roots: () => [DOWNLOADS], protectedPaths: () => list },
      DOWNLOADS,
      rootReal,
      folder,
    );

  it('is so by the name that the folder has, whether it is there or not', async () => {
    const ops = new FakeOps();
    ops.folder(`${DOWNLOADS}\\Documents`);
    const list = [`${DOWNLOADS}\\Documents`, `${DOWNLOADS}\\Images\\2026-10`];
    expect(await protectedHere(ops, `${DOWNLOADS}\\Documents`, DOWNLOADS, list)).toBe(true);
    expect(await protectedHere(ops, `${DOWNLOADS}\\documents\\2026-10`, DOWNLOADS, list)).toBe(
      true,
    );
    expect(await protectedHere(ops, `${DOWNLOADS}\\Images\\2026-10`, DOWNLOADS, list)).toBe(true);
    expect(await protectedHere(ops, `${DOWNLOADS}\\Images`, DOWNLOADS, list)).toBe(false);
    expect(await protectedHere(ops, `${DOWNLOADS}\\Documents2`, DOWNLOADS, list)).toBe(false);
    // The name that the user knows it by counts when the folder that is changed is reached through a link, too.
    expect(await protectedHere(ops, `${DOWNLOADS}\\Documents`, 'D:\\Data\\Downloads', list)).toBe(
      true,
    );
  });

  it('is so by where the folder would really be, when the folder that is changed is reached through a link', async () => {
    const ops = new FakeOps();
    const list = ['D:\\Data\\Downloads\\Images'];
    expect(await protectedHere(ops, `${DOWNLOADS}\\Images`, 'D:\\Data\\Downloads', list)).toBe(
      true,
    );
    expect(await protectedHere(ops, `${DOWNLOADS}\\Documents`, 'D:\\Data\\Downloads', list)).toBe(
      false,
    );
    // Not by a name that it does not have: the same list, with the folder that is changed where it is named.
    expect(await protectedHere(ops, `${DOWNLOADS}\\Images`, DOWNLOADS, list)).toBe(false);
  });

  it('is so by where a protected place really is, when it is named by a link', async () => {
    const ops = new FakeOps();
    ops.folder(`${DOWNLOADS}\\Images`);
    ops.link('C:\\Shortcut', `${DOWNLOADS}\\Images`);
    expect(
      await protectedHere(ops, `${DOWNLOADS}\\Images\\2026-10`, DOWNLOADS, ['C:\\Shortcut']),
    ).toBe(true);
    expect(await protectedHere(ops, `${DOWNLOADS}\\Documents`, DOWNLOADS, ['C:\\Shortcut'])).toBe(
      false,
    );
  });
});
