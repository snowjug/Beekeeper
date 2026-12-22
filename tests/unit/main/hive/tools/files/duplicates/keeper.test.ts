import { describe, expect, it } from 'vitest';
import type { KeepPolicy } from '@shared/hive/tools/duplicates';
import type { DuplicateCandidate } from '@main/hive/tools/files/duplicates/group';
import { keeperOf, looksLikeCopy } from '@main/hive/tools/files/duplicates/keeper';

const at = (path: string, modifiedAt: number): DuplicateCandidate => ({
  path: `C:\\Users\\me\\Downloads\\${path}`,
  was: { id: path, sizeBytes: 1, modifiedAt },
});

const kept = (files: DuplicateCandidate[], policy: KeepPolicy = 'original'): string =>
  keeperOf(files, policy).path.split('Downloads\\')[1] ?? '';

describe('the name of a copy', () => {
  it('is told by what Windows and browsers add to it', () => {
    for (const name of [
      'report (2).pdf',
      'report - Copy.pdf',
      'report - Copy (3).pdf',
      'Copy of report.pdf',
      'copy (2) of report.pdf',
      'IMG_1 (1)',
    ]) {
      expect(looksLikeCopy(`C:\\x\\${name}`), name).toBe(true);
    }
    for (const name of [
      'report.pdf',
      'Copyright.txt',
      'photocopy.jpg',
      'setup(1).exe',
      'report (final).pdf',
      '(1).txt',
    ]) {
      expect(looksLikeCopy(`C:\\x\\${name}`), name).toBe(false);
    }
  });
});

describe('the file that stays', () => {
  it('is one that does not say that it is a copy, however new, and of those the oldest', () => {
    expect(kept([at('a (1).jpg', 1), at('a.jpg', 9), at('a - Copy.jpg', 2)])).toBe('a.jpg');
    expect(kept([at('b.jpg', 9), at('a.jpg', 3), at('c (1).jpg', 1)])).toBe('a.jpg');
    expect(kept([at('x (2).jpg', 5), at('x (1).jpg', 4)])).toBe('x (1).jpg');
  });

  it('is the one filed deepest when the dates are the same, then the one with the shorter name, then the first', () => {
    expect(kept([at('b.jpg', 5), at('Trips\\Goa\\a.jpg', 5), at('Trips\\c.jpg', 5)])).toBe(
      'Trips\\Goa\\a.jpg',
    );
    expect(kept([at('photo of us.jpg', 5), at('us.jpg', 5)])).toBe('us.jpg');
    expect(kept([at('b.jpg', 5), at('a.jpg', 5)])).toBe('a.jpg');
  });

  it('is the oldest or the newest when that is asked, and only then are the names a matter of choice between the same dates', () => {
    const files = [at('a (1).jpg', 1), at('a.jpg', 5), at('later.jpg', 9)];
    expect(kept(files, 'oldest')).toBe('a (1).jpg');
    expect(kept(files, 'newest')).toBe('later.jpg');
    expect(kept([at('a (1).jpg', 5), at('a.jpg', 5)], 'oldest')).toBe('a.jpg');
    expect(kept([at('a (1).jpg', 5), at('a.jpg', 5)], 'newest')).toBe('a.jpg');
  });
});
