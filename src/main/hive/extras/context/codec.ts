import {
  CONTEXT_FILE_VERSION,
  CONTEXT_LIMITS,
  ContextFileSchema,
  type ContextFile,
} from '@shared/hive/extras/context';
import type { SealedCodec } from '../sealed/file';

/** The kind of document that the kept conversation is: the mark `BKCTX`, the version of the format, and what the schema reads of it. */
export const contextCodec: SealedCodec<ContextFile> = {
  magic: 'BKCTX',
  version: CONTEXT_FILE_VERSION,
  maxBytes: CONTEXT_LIMITS.fileBytes,
  parse(raw) {
    const read = ContextFileSchema.safeParse(raw);
    return read.success ? read.data : null;
  },
};
