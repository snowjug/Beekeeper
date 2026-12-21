import { describe, expect, it } from 'vitest';
import { folderStaysInside, inside, samePath } from '@main/hive/tools/files/changes/guard';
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
