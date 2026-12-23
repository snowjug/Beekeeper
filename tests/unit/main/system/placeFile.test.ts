import { describe, expect, it, vi } from 'vitest';
import type { NativeMoveResult } from '@main/system/noReplaceMove';
import {
  createLazyPlaceFile,
  removeHeld,
  replaceOver,
  type Win32Remove,
  type Win32Replace,
} from '@main/system/placeFile';

const FROM = 'C:\\app\\src\\.bk-write-1.tmp';
const TO = 'C:\\app\\src\\main.ts';
const KEPT = 'C:\\app\\src\\.bk-old-n1.tmp';
const BACKUP = `\\\\?\\${KEPT}`;

function native(
  replaced: number,
  exists: (path: string) => Promise<boolean> = () => Promise.resolve(false),
) {
  const made = {
    replaceFileW: vi.fn<Win32Replace['replaceFileW']>(() => replaced),
    moveFileExW: vi.fn<Win32Replace['moveFileExW']>(() => 1),
  };
  const over = replaceOver(made, exists);
  const replace = (from: string, to: string, proceed: () => boolean) =>
    over(from, to, KEPT, proceed);
  return { ...made, replace };
}

describe('a file that is put in the place of another', () => {
  it('is put there with one call of Windows that leaves the file that was there under the name it is given', async () => {
    const w = native(1);

    await expect(w.replace(FROM, TO, () => true)).resolves.toBe('moved');

    expect(w.replaceFileW.mock.calls).toEqual([
      [`\\\\?\\${TO}`, `\\\\?\\${FROM}`, BACKUP, 0, null, null],
    ]);
    expect(w.moveFileExW).not.toHaveBeenCalled();
  });

  it('leaves the file that was there when Windows cannot finish, and moves it back where Windows left it under the other name', async () => {
    const w = native(0);

    await expect(w.replace(FROM, TO, () => true)).resolves.toBe('failed');

    expect(w.moveFileExW.mock.calls).toEqual([[BACKUP, `\\\\?\\${TO}`, 0]]);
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

    await expect(place.replace(FROM, TO, KEPT, proceed)).resolves.toBe('failed');
    await expect(place.removeSame(KEPT, Buffer.from('a'))).resolves.toBe('busy');
    const said = [];
    for (let index = 0; index < results.length; index += 1) {
      said.push(await place.createOnly(FROM, TO, proceed));
    }

    expect(said).toEqual(['moved', 'exists', 'held', 'failed', 'failed']);
    expect(move).toHaveBeenCalledWith(FROM, TO, proceed);
  });
});

// c-win 195749 F1: the file of before was removed by name after it was read, and what a program that had it open saved into it in between was lost.
describe('a file that is taken away only while it holds what is expected', () => {
  const HELD = 5;
  const remover = (content: string, gone = 1, handle = HELD) => {
    const made = {
      createFileW: vi.fn<Win32Remove['createFileW']>(() => handle),
      getFileSizeEx: vi.fn<Win32Remove['getFileSizeEx']>((_handle, size) => {
        size.writeBigInt64LE(BigInt(content.length));
        return 1;
      }),
      readFile: vi.fn<Win32Remove['readFile']>((_handle, buffer, most, read) => {
        const piece = Buffer.from(content).subarray(0, most);
        buffer.set(piece);
        read.writeUInt32LE(piece.length);
        return 1;
      }),
      setFileInformationByHandle: vi.fn<Win32Remove['setFileInformationByHandle']>(() => gone),
      closeHandle: vi.fn<Win32Remove['closeHandle']>(() => 1),
    };
    return { ...made, remove: removeHeld(made) };
  };

  it('is read and removed through one handle that shares reading only', async () => {
    const w = remover('before');

    await expect(w.remove(KEPT, Buffer.from('before'))).resolves.toBe('removed');

    expect(w.createFileW).toHaveBeenCalledWith(
      `\\\\?\\${KEPT}`,
      0x80010000,
      1,
      null,
      3,
      0x00200000,
      0,
    );
    expect(w.setFileInformationByHandle).toHaveBeenCalledWith(HELD, 4, Buffer.from([1]), 1);
    expect(w.closeHandle).toHaveBeenCalledWith(HELD);
  });

  it.each([
    ['another program has it open to write', remover('before', 1, -1), 'busy'],
    ['it holds something else', remover('saved!'), 'changed'],
    ['it is longer', remover('before and more'), 'changed'],
    ['Windows does not remove it', remover('before', 0), 'busy'],
  ])('is kept where %s', async (_what, w, result) => {
    await expect(w.remove(KEPT, Buffer.from('before'))).resolves.toBe(result);
    if (result === 'changed') expect(w.setFileInformationByHandle).not.toHaveBeenCalled();
  });
});
