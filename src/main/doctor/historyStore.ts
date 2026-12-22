/**
 * Where what the doctor remembers is kept (DO-16, ME-06): a file of its own that is sealed for this user of Windows, as the memory is. Nothing is made or read for a user who did
 * not switch it on: the files are read when the doctor first needs them or the page of the settings asks, and a folder is made only when there is something to keep.
 */
import { randomBytes } from 'node:crypto';
import {
  DoctorHistorySchema,
  HISTORY_LIMITS,
  HISTORY_VERSION,
  emptyHistory,
  type DoctorHistory,
} from '@shared/hive/doctor/history';
import type { Logger } from '@shared/logger';
import { SealedFile, type SealedCodec } from '../hive/extras/sealed/file';
import { SealedStore } from '../hive/extras/sealed/store';
import { createMemoryCipher } from '../memory/cipher';
import { createDiskMemoryFiles } from '../memory/diskFiles';
import type { MemoryFiles } from '../memory/ports';
import type { SecretCipher } from '../services/secureKeys';

export const historyCodec: SealedCodec<DoctorHistory> = {
  magic: 'BKDOC',
  version: HISTORY_VERSION,
  maxBytes: HISTORY_LIMITS.fileBytes,
  parse(raw) {
    const read = DoctorHistorySchema.safeParse(raw);
    return read.success ? read.data : null;
  },
};

export interface HistoryStoreDeps {
  /** The folder of the file, inside the folder of the user data. */
  dir: string;
  secret: SecretCipher;
  /** The doctor and the switch "Remember what the doctor finds" are both on. */
  enabled: () => boolean;
  isPrivate: () => boolean;
  /** What is kept changed: the page of the settings asks again. */
  changed?: () => void;
  logger: Logger;
  files?: MemoryFiles;
  random?: (bytes: number) => Uint8Array;
}

export function createHistoryStore(deps: HistoryStoreDeps): SealedStore<DoctorHistory> {
  return new SealedStore<DoctorHistory>({
    file: new SealedFile<DoctorHistory>({
      codec: historyCodec,
      files: deps.files ?? createDiskMemoryFiles(deps.dir),
      cipher: createMemoryCipher(deps.secret),
      random: deps.random ?? ((bytes) => randomBytes(bytes)),
    }),
    empty: emptyHistory,
    enabled: deps.enabled,
    isPrivate: deps.isPrivate,
    ...(deps.changed === undefined ? {} : { changed: deps.changed }),
    failed: () => deps.logger.warn('What the doctor remembers could not be written to the disk'),
  });
}
