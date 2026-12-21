/** IPC schemas of the clipboard history. */
import { z } from 'zod';
import type { ClipboardClearResult, ClipboardStatus } from '../../hive/tools/clipboard/status';

const out = <T>() => z.custom<T>();

export const clipboardInvokeSchemas = {
  'clipboard:status': { input: z.void(), output: out<ClipboardStatus>() },
  'clipboard:clear': {
    input: z.object({ confirm: z.literal(true) }).strict(),
    output: out<ClipboardClearResult>(),
  },
};
