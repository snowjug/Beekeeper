/**
 * The kept conversation (LV-14) as the application puts it together: the sealed document over its own folder of the user data,
 * and the keeper over it. Nothing is read or written, and no folder made, for a user who did not switch it on.
 */
import { randomBytes } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ConversationTurn } from '@shared/cards';
import { emptyContext, type ContextFile } from '@shared/hive/extras/context';
import type { Logger } from '@shared/logger';
import { createMemoryCipher } from '../../../memory/cipher';
import { createDiskMemoryFiles } from '../../../memory/diskFiles';
import type { MemoryFiles } from '../../../memory/ports';
import type { SecretCipher } from '../../../services/secureKeys';
import { SealedFile } from '../sealed/file';
import { SealedStore } from '../sealed/store';
import { contextCodec } from './codec';
import { ContextKeeper, type OwedMark } from './keeper';

export interface ContextDeps {
  /** The folder of the kept conversation, inside the folder of the user data. */
  dir: string;
  /** The cipher of the machine (`safeStorage` of Electron). */
  secret: SecretCipher;
  /** "Save conversation history" and "Keep the last conversation" are both on. */
  enabled: () => boolean;
  isPrivate: () => boolean;
  turns: () => readonly ConversationTurn[];
  logger: Logger;
  /** Where a test puts its own files, their removal and the mark of an owed erase, in place of the folder `dir` of the disk. */
  files?: MemoryFiles;
  remove?: () => void;
  mark?: OwedMark;
}

/** The key first: what cannot be removed after it cannot be opened without it. */
export function removeContextFiles(dir: string): void {
  const options = { force: true, recursive: true, maxRetries: 3, retryDelay: 100 };
  rmSync(join(dir, 'memory.key'), options);
  rmSync(dir, options);
}

/** A file beside the folder, not in it: whatever holds the files of the folder open does not hold this one. */
export function owedMarkFile(dir: string): OwedMark {
  const path = `${dir}.erase`;
  return {
    set: (ids) => writeFileSync(path, JSON.stringify(ids)),
    clear: () => rmSync(path, { force: true }),
    read: () => {
      try {
        const ids: unknown = JSON.parse(readFileSync(path, 'utf8'));
        return Array.isArray(ids) && ids.every((id) => typeof id === 'string') ? ids : [];
      } catch (error) {
        // A mark that cannot be read, or does not hold ids, names no turns: its erase is owed all the same.
        return (error as NodeJS.ErrnoException).code === 'ENOENT' ? null : [];
      }
    },
  };
}

export function createContextKeeper(deps: ContextDeps): ContextKeeper {
  const file = new SealedFile<ContextFile>({
    codec: contextCodec,
    files: deps.files ?? createDiskMemoryFiles(deps.dir),
    cipher: createMemoryCipher(deps.secret),
    random: (bytes) => randomBytes(bytes),
  });
  const store: SealedStore<ContextFile> = new SealedStore({
    file,
    empty: emptyContext,
    enabled: deps.enabled,
    isPrivate: deps.isPrivate,
    failed: () => deps.logger.warn('The kept conversation could not be written to the disk'),
  });
  return new ContextKeeper({
    store,
    remove: deps.remove ?? (() => removeContextFiles(deps.dir)),
    mark: deps.mark ?? owedMarkFile(deps.dir),
    enabled: deps.enabled,
    isPrivate: deps.isPrivate,
    turns: deps.turns,
    logger: deps.logger,
  });
}
