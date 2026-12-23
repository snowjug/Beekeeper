/**
 * Where a file that Windows put in the Recycle Bin was, from its `$I` record: an int64 version, the size and the time of the removal, then, in version 1 (Windows 10 up to 1903), the path in a
 * field of 520 bytes, and in version 2 the count of its characters (the ending zero with them) and the path. Null for a record of another kind.
 */
export function removedFrom(record: Buffer): string | null {
  if (record.length < 28) return null;
  const version = record.readBigInt64LE(0);
  let path: Buffer;
  if (version === 1n) path = record.subarray(24, 24 + 520);
  else if (version === 2n) path = record.subarray(28, 28 + record.readUInt32LE(24) * 2);
  else return null;
  return path.toString('utf16le').replace(/\0[\s\S]*$/, '');
}
