import { describe, expect, it } from 'vitest';
import { waitingPathOf } from '@shared/hive/tools/waitingName';

describe('the name that a file waits under while its letters are changed', () => {
  it('is the same in every version: it is how a file that was left there is found again', () => {
    expect(waitingPathOf('C:\\Docs\\Photo.PNG')).toBe('C:\\Docs\\.beekeeper-case-3dfefeca.png');
    expect(waitingPathOf('C:\\Users\\me\\Downloads\\Report.PDF')).toBe(
      'C:\\Users\\me\\Downloads\\.beekeeper-case-1b02a953.pdf',
    );
  });

  it('is the same for a path in any letters and with either slash: a file that goes and one that comes back wait in one place', () => {
    const at = waitingPathOf('C:\\Docs\\Photo.PNG').toLowerCase();
    expect(waitingPathOf('C:\\Docs\\photo.png').toLowerCase()).toBe(at);
    expect(waitingPathOf('c:/DOCS/PHOTO.Png').toLowerCase()).toBe(at);
  });

  it('differs from file to file, from folder to folder and from one ending to another', () => {
    const paths = ['C:\\Docs\\a.pdf', 'C:\\Docs\\b.pdf', 'C:\\Other\\a.pdf', 'C:\\Docs\\a.txt'];
    expect(new Set(paths.map(waitingPathOf)).size).toBe(paths.length);
  });

  it.each([
    ['C:\\Docs\\notes', /^C:\\Docs\\\.beekeeper-case-[0-9a-f]{8}$/],
    ['C:\\Docs\\.profile', /^C:\\Docs\\\.beekeeper-case-[0-9a-f]{8}$/],
    ['C:\\Docs\\a.b.TAR.GZ', /^C:\\Docs\\\.beekeeper-case-[0-9a-f]{8}\.gz$/],
    ['name.Txt', /^\.beekeeper-case-[0-9a-f]{8}\.txt$/],
  ])('keeps the ending of %s, in small letters, and only the last one', (path, expected) => {
    expect(waitingPathOf(path)).toMatch(expected);
  });
});
