import { describe, expect, it } from 'vitest';
import { plainKind } from '@main/system/localPlace';
import { createMemoryFs } from './support';

const SCRIPT = 'C:\\tools\\scripts\\run.js';

describe('plainKind', () => {
  it('is file for a file that is there, whichever way its path is written, and looks at each part from the drive down', async () => {
    for (const path of [SCRIPT, 'C:/tools/scripts/run.js', 'c:\\TOOLS\\Scripts\\run.JS']) {
      const fs = createMemoryFs([SCRIPT]);
      expect(await plainKind(fs, path), path).toBe('file');
      expect(fs.looked.map((looked) => looked.toLowerCase())).toEqual([
        'c:\\tools',
        'c:\\tools\\scripts',
        'c:\\tools\\scripts\\run.js',
      ]);
    }
  });

  it('is folder for a folder that is there, whatever its name ends in', async () => {
    const fs = createMemoryFs([SCRIPT, 'C:\\Work\\notepad.exe\\report.txt']);
    expect(await plainKind(fs, 'C:\\tools\\scripts')).toBe('folder');
    expect(await plainKind(fs, 'C:\\Work\\notepad.exe')).toBe('folder');
  });

  it.each([
    ['a file that is not there', 'C:\\tools\\scripts\\gone.js'],
    ['a folder that is not there', 'C:\\gone\\run.js'],
    ['a path below a file', `${SCRIPT}\\inside`],
  ])('is not known for %s', async (_what, path) => {
    expect(await plainKind(createMemoryFs([SCRIPT]), path)).toBeNull();
  });

  it.each([
    ['a share', '\\\\server\\share\\run.js'],
    ['a share with slashes', '//server/share/run.js'],
    ['a share the long way', '\\\\?\\UNC\\server\\share\\run.js'],
    ['a device', '\\\\.\\pipe\\run.js'],
    ['a path with no drive', '\\tools\\scripts\\run.js'],
    ['a path relative to the drive', 'C:tools\\scripts\\run.js'],
    ['an address', 'https://example.com/run.js'],
    ['the drive itself', 'C:\\'],
  ])('looks at nothing at all for %s', async (_what, path) => {
    const fs = createMemoryFs([SCRIPT]);
    expect(await plainKind(fs, path)).toBeNull();
    expect(fs.looked).toEqual([]);
  });

  it.each([
    ['a link that is the file itself', 'C:\\tools\\scripts\\run.js', 'C:\\tools\\scripts\\run.js'],
    ['a link that is a folder', 'C:\\tools\\scripts', 'C:\\tools\\scripts'],
    ['a link on the way', 'C:\\tools\\scripts\\run.js', 'C:\\tools'],
    ['a link on the way, reached with ..', 'C:\\ok\\..\\tools\\scripts\\run.js', 'C:\\tools'],
  ])('is not known for %s, and nothing is looked at through it', async (_what, path, link) => {
    const fs = createMemoryFs(['C:\\ok\\a.txt'], { links: [link] });
    expect(await plainKind(fs, path)).toBeNull();
    expect(fs.through).toEqual([]);
  });

  it('does not look at a path that is deeper than any that anyone has', async () => {
    const deep = `C:\\${Array.from({ length: 70 }, (_, at) => `d${at}`).join('\\')}\\run.js`;
    const fs = createMemoryFs([deep]);
    expect(await plainKind(fs, deep)).toBeNull();
    expect(fs.looked).toEqual([]);
  });
});
