/**
 * Where the times of the last notices of the doctor are kept (DO-17): a sealed file of its own, so that a notice is not made again soon after the program was closed and started. It holds
 * the kinds and the times only, it is not read or written in a private session, and it is emptied when the switch of the notices is turned off.
 */
import { randomBytes } from 'node:crypto';
import type { Logger } from '@shared/logger';
import { SealedFile, type SealedCodec } from '../hive/extras/sealed/file';
import { SealedStore } from '../hive/extras/sealed/store';
import {
  NOTICE_VERSION,
  NoticeStateSchema,
  emptyNotices,
  type NoticeState,
} from '../hive/doctor/notices';
import { createMemoryCipher } from '../memory/cipher';
import { createDiskMemoryFiles } from '../memory/diskFiles';
import type { MemoryFiles } from '../memory/ports';
import type { SecretCipher } from '../services/secureKeys';

export const noticeCodec: SealedCodec<NoticeState> = {
  magic: 'BKDNT',
  version: NOTICE_VERSION,
  maxBytes: 4 * 1024,
  parse(raw) {
    const read = NoticeStateSchema.safeParse(raw);
    return read.success ? read.data : null;
  },
};

export interface NoticeStoreDeps {
  dir: string;
  secret: SecretCipher;
  /** The doctor and its notices are on. */
  enabled: () => boolean;
  isPrivate: () => boolean;
  logger: Logger;
  files?: MemoryFiles;
  random?: (bytes: number) => Uint8Array;
}

export function createNoticeStore(deps: NoticeStoreDeps): SealedStore<NoticeState> {
  return new SealedStore<NoticeState>({
    file: new SealedFile<NoticeState>({
      codec: noticeCodec,
      files: deps.files ?? createDiskMemoryFiles(deps.dir),
      cipher: createMemoryCipher(deps.secret),
      random: deps.random ?? ((bytes) => randomBytes(bytes)),
    }),
    empty: emptyNotices,
    enabled: deps.enabled,
    isPrivate: deps.isPrivate,
    failed: () => deps.logger.warn('The times of the doctor’s notices could not be written'),
  });
}
