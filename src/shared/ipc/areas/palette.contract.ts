/** IPC schemas of the command palette (TO-01). */
import { z } from 'zod';
import {
  PALETTE_MAX_CHARS,
  type PaletteAnswer,
  type PaletteOpenResult,
} from '../../hive/tools/palette';

const out = <T>() => z.custom<T>();

export const paletteEventSchemas = {
  'palette:forget': out<null>(),
};

export const paletteInvokeSchemas = {
  'palette:query': {
    input: z
      .object({
        text: z.string().min(1).max(PALETTE_MAX_CHARS),
        part: z.enum(['quick', 'slow', 'apps']),
      })
      .strict(),
    output: out<PaletteAnswer>(),
  },
  'palette:open': {
    input: z.object({ ref: z.string().min(1).max(64) }).strict(),
    output: out<PaletteOpenResult>(),
  },
};
