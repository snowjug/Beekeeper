import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDiskFileSystem } from '@main/hive/files/disk';

let root = '';

/** The disk without the attributes of Windows (nothing is hidden): they have a test of their own below. */
const diskFileSystem = createDiskFileSystem({ isHidden: () => Promise.resolve(false) });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'beekeeper-disk-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('the disk as the file port sees it', () => {
  it('lists files and folders, and shows a link as something else so that it is never followed', async () => {
    mkdirSync(join(root, 'Work'));
    writeFileSync(join(root, 'report.docx'), 'hello');
    mkdirSync(join(root, 'real'));
    symlinkSync(join(root, 'real'), join(root, 'linked'), 'dir');
    symlinkSync(join(root, 'report.docx'), join(root, 'report-link.docx'));

    const entries = await diskFileSystem.readdir(root);
    const kinds = Object.fromEntries(entries.map((entry) => [entry.name, entry.kind]));
    expect(kinds).toEqual({
      Work: 'directory',
      real: 'directory',
      'report.docx': 'file',
      linked: 'other',
      'report-link.docx': 'other',
    });
  });

  it('throws for a folder that is not there, so that the search can skip it', async () => {
    await expect(diskFileSystem.readdir(join(root, 'missing'))).rejects.toThrow();
  });

  it('says how big a file is and when it changed, and whether it is a file at all', async () => {
    const file = join(root, 'report.docx');
    writeFileSync(file, 'hello world');
    utimesSync(file, new Date(2026, 10, 3), new Date(2026, 10, 3));
    expect(await diskFileSystem.stat(file)).toEqual({
      isFile: true,
      sizeBytes: 11,
      modifiedAt: new Date(2026, 10, 3).getTime(),
    });
    expect(await diskFileSystem.stat(root)).toMatchObject({ isFile: false });
    expect(await diskFileSystem.stat(join(root, 'missing'))).toBeNull();
  });

  it('resolves a link to where it really leads, and says nothing for what is not there', async () => {
    const file = join(root, 'report.docx');
    writeFileSync(file, 'x');
    symlinkSync(file, join(root, 'shortcut.docx'));
    expect(await diskFileSystem.realpath(join(root, 'shortcut.docx'))).toBe(
      await diskFileSystem.realpath(file),
    );
    expect(await diskFileSystem.realpath(join(root, 'missing.docx'))).toBeNull();
  });

  it('asks the port of the attributes of Windows, with the path as it was given, whether something is kept out of sight', async () => {
    const asked: string[] = [];
    const fs = createDiskFileSystem({
      isHidden: (path) => {
        asked.push(path);
        return Promise.resolve(path.endsWith('secret.docx'));
      },
    });
    expect(await fs.isHidden(join(root, 'secret.docx'))).toBe(true);
    expect(await fs.isHidden(join(root, 'report.docx'))).toBe(false);
    expect(asked).toEqual([join(root, 'secret.docx'), join(root, 'report.docx')]);
  });
});
