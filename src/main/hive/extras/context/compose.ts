/**
 * The kept conversation (LV-14) as the application puts it together: the sealed document over its own folder of the user data,
 * and the keeper over it. Nothing is read or written, and no folder made, for a user who did not switch it on.
 */
import { randomBytes } from 'node:crypto';
import { readdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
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

const TOKEN_CHARS = 64;

/**
 * The marks of the erases that are owed: files beside the folder, not in it, and a new one for each erase, so that a
 * program that holds the files of the folder, or an older mark, does not stop a new one.
 */
export function owedMarkFile(dir: string): OwedMark {
  const folder = dirname(dir);
  const base = `${basename(dir)}.erase`;
  const names = (): string[] =>
    readdirSync(folder).filter((name) => name === base || name.startsWith(`${base}.`));
  return {
    set: (token) => writeFileSync(join(folder, `${base}.${token}`), ''),
    clear: () => {
      let failure: Error | undefined;
      for (const name of names()) {
        try {
          rmSync(join(folder, name), { force: true });
        } catch (error) {
          failure = error as Error;
        }
      }
      if (failure !== undefined) throw failure;
    },
    read: () => {
      try {
        const tokens = names().map((name) => name.slice(base.length + 1));
        if (tokens.length === 0) return null;
        return tokens.map((token) => (token.length <= TOKEN_CHARS ? token : ''));
      } catch (error) {
        // A folder that cannot be listed does not say that no erase is owed.
        return (error as NodeJS.ErrnoException).code === 'ENOENT' ? null : [''];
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
