import { describe, expect, it, vi } from 'vitest';
import type { NativeMoveResult } from '@main/system/noReplaceMove';
import { createLazyPlaceFile, replaceOver, type Win32Replace } from '@main/system/placeFile';

const FROM = 'C:\\app\\src\\.bk-write-1.tmp';
const TO = 'C:\\app\\src\\main.ts';
const BACKUP = '\\\\?\\C:\\app\\src\\.bk-old-n1.tmp';

function native(
  replaced: number,
  exists: (path: string) => Promise<boolean> = () => Promise.resolve(false),
) {
  const made = {
    replaceFileW: vi.fn<Win32Replace['replaceFileW']>(() => replaced),
    moveFileExW: vi.fn<Win32Replace['moveFileExW']>(() => 1),
  };
  const removed: string[] = [];
  const replace = replaceOver(
    made,
    (path) => {
      removed.push(path);
      return Promise.resolve();
    },
    () => 'n1',
    exists,
  );
  return { ...made, removed, replace };
}

describe('a file that is put in the place of another', () => {
  it('is put there with one call of Windows that names a place for the file that was there, which is then removed', async () => {
    const w = native(1);

    await expect(w.replace(FROM, TO, () => true)).resolves.toBe('moved');

    expect(w.replaceFileW.mock.calls).toEqual([
      [`\\\\?\\${TO}`, `\\\\?\\${FROM}`, BACKUP, 0, null, null],
    ]);
    expect(w.removed).toEqual([BACKUP]);
    expect(w.moveFileExW).not.toHaveBeenCalled();
  });

  it('leaves the file that was there when Windows cannot finish, and moves it back where Windows left it under the other name', async () => {
    const w = native(0);

    await expect(w.replace(FROM, TO, () => true)).resolves.toBe('failed');

    expect(w.moveFileExW.mock.calls).toEqual([[BACKUP, `\\\\?\\${TO}`, 0]]);
    expect(w.removed).toEqual([]);
  });

  // c-cor 172946 F2: the move back was not looked at: the only copy could be left under the other name while the change was said to have failed cleanly.
  it.each([
    ['moved back', 1, true, 'failed'],
    ['not there to move back', 0, false, 'failed'],
    ['left under the other name', 0, true, 'stranded'],
  ])(
    'says whether the file that was there is %s when it cannot be replaced',
    async (_what, moved, there, result) => {
      const w = native(0, () => Promise.resolve(there));
      w.moveFileExW.mockReturnValue(moved);
      await expect(w.replace(FROM, TO, () => true)).resolves.toBe(result);
    },
  );

  it('moves it back when the call of Windows throws', async () => {
    const w = native(1, () => Promise.resolve(true));
    w.replaceFileW.mockImplementation(() => {
      throw new Error('gone');
    });
    w.moveFileExW.mockReturnValue(0);
    await expect(w.replace(FROM, TO, () => true)).resolves.toBe('stranded');
    expect(w.moveFileExW.mock.calls).toEqual([[BACKUP, `\\\\?\\${TO}`, 0]]);
  });

  it('is not put there when the last word says no, asked right before the call', async () => {
    const w = native(1);
    const proceed = vi.fn(() => false);

    await expect(w.replace(FROM, TO, proceed)).resolves.toBe('held');

    expect(proceed).toHaveBeenCalledTimes(1);
    expect(w.replaceFileW).not.toHaveBeenCalled();
  });

  it('never rejects, and takes no path with a zero in it', async () => {
    const w = native(1);
    w.replaceFileW.mockImplementation(() => {
      throw new Error('gone');
    });

    await expect(w.replace(FROM, TO, () => true)).resolves.toBe('failed');
    await expect(w.replace(`${FROM}\0x`, TO, () => true)).resolves.toBe('failed');
    expect(w.replaceFileW).toHaveBeenCalledTimes(1);
  });

  it('is put nowhere off Windows, and a new file goes only where nothing is, by the move that never replaces', async () => {
    const results: NativeMoveResult[] = ['moved', 'exists', 'held', 'busy', 'not-found'];
    let at = 0;
    const move = vi.fn(() => Promise.resolve(results[at++] ?? 'failed'));
    const place = createLazyPlaceFile({ platform: 'linux', noReplace: { move } });
    const proceed = () => true;

    await expect(place.replace(FROM, TO, proceed)).resolves.toBe('failed');
    const said = [];
    for (let index = 0; index < results.length; index += 1) {
      said.push(await place.createOnly(FROM, TO, proceed));
    }

    expect(said).toEqual(['moved', 'exists', 'held', 'failed', 'failed']);
    expect(move).toHaveBeenCalledWith(FROM, TO, proceed);
  });
});
