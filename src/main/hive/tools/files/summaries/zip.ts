/**
 * Reading parts of a ZIP (a .docx, .pptx or .odt is one) without a library: the central directory, then only the parts that are asked for, stored or deflated, with a bound on every size. What
 * is not understood (ZIP64, encryption, another method, sizes that do not agree) is not read, never guessed.
 */
import { inflateRawSync } from 'node:zlib';

export interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  size: number;
  /** Where the local header of the entry begins. */
  offset: number;
}

const END_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const END_BYTES = 22;
const CENTRAL_BYTES = 46;
const LOCAL_BYTES = 30;
/** A comment may follow the end record, of at most this many bytes. */
const MAX_COMMENT = 0xffff;
export const MAX_ZIP_ENTRIES = 10_000;

/** Where the end record begins, or -1. */
function endRecord(bytes: Buffer): number {
  const from = bytes.length - END_BYTES;
  for (let at = from; at >= Math.max(0, from - MAX_COMMENT); at -= 1) {
    if (bytes.readUInt32LE(at) === END_SIGNATURE) return at;
  }
  return -1;
}

/** The entries of the central directory, or null when the bytes are no ZIP that can be read here. An entry that is encrypted is left out. */
export function zipEntries(bytes: Buffer): ZipEntry[] | null {
  if (bytes.length < END_BYTES) return null;
  const end = endRecord(bytes);
  if (end === -1) return null;
  const count = bytes.readUInt16LE(end + 10);
  let at = bytes.readUInt32LE(end + 16);
  // The numbers that say "look elsewhere" (ZIP64), and more entries than are read.
  if (count === 0xffff || at === 0xffffffff || count > MAX_ZIP_ENTRIES) return null;
  const entries: ZipEntry[] = [];
  for (let n = 0; n < count; n += 1) {
    if (at + CENTRAL_BYTES > bytes.length || bytes.readUInt32LE(at) !== CENTRAL_SIGNATURE) {
      return null;
    }
    const flags = bytes.readUInt16LE(at + 8);
    const method = bytes.readUInt16LE(at + 10);
    const compressedSize = bytes.readUInt32LE(at + 20);
    const size = bytes.readUInt32LE(at + 24);
    const nameLength = bytes.readUInt16LE(at + 28);
    const extraLength = bytes.readUInt16LE(at + 30);
    const commentLength = bytes.readUInt16LE(at + 32);
    const offset = bytes.readUInt32LE(at + 42);
    const nameEnd = at + CENTRAL_BYTES + nameLength;
    if (nameEnd > bytes.length) return null;
    if ((flags & 1) === 0) {
      const name = bytes.toString('utf8', at + CENTRAL_BYTES, nameEnd);
      entries.push({ name, method, compressedSize, size, offset });
    }
    at = nameEnd + extraLength + commentLength;
  }
  return entries;
}

/** The bytes of an entry, or null when they are not as the directory says or are more than `maxBytes`. */
export function zipRead(bytes: Buffer, entry: ZipEntry, maxBytes: number): Buffer | null {
  if (entry.size > maxBytes) return null;
  const at = entry.offset;
  if (at + LOCAL_BYTES > bytes.length || bytes.readUInt32LE(at) !== LOCAL_SIGNATURE) return null;
  const start = at + LOCAL_BYTES + bytes.readUInt16LE(at + 26) + bytes.readUInt16LE(at + 28);
  const end = start + entry.compressedSize;
  if (end > bytes.length) return null;
  const data = bytes.subarray(start, end);
  try {
    const out =
      entry.method === 0
        ? data
        : entry.method === 8
          ? inflateRawSync(data, { maxOutputLength: Math.max(1, maxBytes) })
          : null;
    return out !== null && out.length === entry.size ? out : null;
  } catch {
    return null;
  }
}
