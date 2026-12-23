import {
  LEARNED_FILE_VERSION,
  LEARNED_LIMITS,
  LearnedFileSchema,
  type LearnedFile,
} from '@shared/hive/extras/learned';
import type { SealedCodec } from '../sealed/file';

/** The kind of document that what Beekeeper learned is: the mark `BKLRN`, the version of the format, and what the schema reads of it. */
export const learnedCodec: SealedCodec<LearnedFile> = {
  magic: 'BKLRN',
  version: LEARNED_FILE_VERSION,
  maxBytes: LEARNED_LIMITS.fileBytes,
  parse(raw) {
    const read = LearnedFileSchema.safeParse(raw);
    return read.success ? read.data : null;
  },
};
