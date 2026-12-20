import { createHash } from 'node:crypto';
import type { MemoryItem } from '@shared/memory/types';

/**
 * What a list of memories is, as a digest and no word of it: the ids and the versions, in the order that the list has them, so that a list is another
 * list when something was kept, forgotten or edited, and the same one otherwise (an edit goes up by one version). The page of the settings is given it
 * with the list, and names it to forget all of the list that the user confirmed; 32 lower case hexadecimal digits, the first half of SHA-256.
 */
export function snapshotOf(items: readonly Pick<MemoryItem, 'id' | 'version'>[]): string {
  return createHash('sha256')
    .update(JSON.stringify(items.map((item) => [item.id, item.version])))
    .digest('hex')
    .slice(0, 32);
}
