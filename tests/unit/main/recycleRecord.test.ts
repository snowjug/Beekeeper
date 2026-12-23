/** The end-to-end check of the Recycle Bin (TO-08) reads Windows' records of what was removed: both layouts that the supported versions of Windows write. */
import { describe, expect, it } from 'vitest';
import { removedFrom } from '../../e2e/recycleRecord';

const PATH = 'C:\\Users\\me\\Downloads\\notes - Copy.txt';

function header(version: bigint, size: number): Buffer {
  const bytes = Buffer.alloc(size);
  bytes.writeBigInt64LE(version, 0);
  bytes.writeBigInt64LE(1500n, 8);
  return bytes;
}

describe('removedFrom', () => {
  it('reads the path of a record of Windows 10 1809, which has no count of characters', () => {
    const record = header(1n, 544);
    record.write(PATH, 24, 'utf16le');
    expect(removedFrom(record)).toBe(PATH);
  });

  it('reads the path of a later record, as long as it says it is', () => {
    const record = header(2n, 28 + (PATH.length + 1) * 2);
    record.writeUInt32LE(PATH.length + 1, 24);
    record.write(PATH, 28, 'utf16le');
    expect(removedFrom(record)).toBe(PATH);
  });

  it('reads no path of a record of another version', () => {
    expect(removedFrom(header(3n, 544))).toBeNull();
  });
});
