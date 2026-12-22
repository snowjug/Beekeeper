/**
 * The SHA-256 of a file of the disk, read a block at a time so that a large one is never held in memory, and stopped by the signal. A file that cannot be read has no hash.
 */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import type { HashPort } from './group';

export function createDiskHashes(): HashPort {
  return {
    async hash(path, limit, signal) {
      try {
        const digest = createHash('sha256');
        const stream = createReadStream(path, {
          signal,
          ...(limit === null ? {} : { end: limit - 1 }),
        });
        for await (const block of stream) digest.update(block as Buffer);
        return signal.aborted ? null : digest.digest('hex');
      } catch {
        return null;
      }
    },
  };
}
