import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createDiskHashes } from '@main/hive/tools/files/duplicates/hashDisk';

const dir = mkdtempSync(join(tmpdir(), 'beekeeper-hashes-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const sha = (content: Buffer): string => createHash('sha256').update(content).digest('hex');
const signal = new AbortController().signal;
const hashes = createDiskHashes();

describe('the hashes of the files of the disk', () => {
  // Longer than one block of a read, so that the blocks are put together.
  const content = Buffer.from(Array.from({ length: 200_000 }, (_, n) => n % 251));
  const file = join(dir, 'a.bin');
  writeFileSync(file, content);

  it('are of all of a file, or of its first bytes', async () => {
    expect(await hashes.hash(file, null, signal)).toBe(sha(content));
    expect(await hashes.hash(file, 65_536, signal)).toBe(sha(content.subarray(0, 65_536)));
    expect(await hashes.hash(file, 1_000_000, signal)).toBe(sha(content));
  });

  it('are null for a file that cannot be read, and after a stop', async () => {
    expect(await hashes.hash(join(dir, 'gone'), null, signal)).toBeNull();
    expect(await hashes.hash(dir, null, signal)).toBeNull();
    const stopped = new AbortController();
    stopped.abort();
    expect(await hashes.hash(file, null, stopped.signal)).toBeNull();
  });
});
