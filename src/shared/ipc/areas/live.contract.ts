/** IPC schemas of a live conversation (LV-02). */
import { z } from 'zod';
import {
  MAX_LIVE_CHUNK_SAMPLES,
  type LiveEvent,
  type LiveStartResult,
  type LiveStatus,
} from '../../ai/live';

const out = <T>() => z.custom<T>();
const session = z.number().int().positive();

export const liveInvokeSchemas = {
  'live:status': { input: z.void(), output: out<LiveStatus>() },
  'live:start': { input: z.void(), output: out<LiveStartResult>() },
  'live:audio': {
    input: z.object({
      session,
      /** 24 kHz mono 16-bit samples. */
      samples: z
        .instanceof(Int16Array)
        .refine(
          (samples) => samples.length >= 1 && samples.length <= MAX_LIVE_CHUNK_SAMPLES,
          'Audio chunk length is out of range',
        ),
    }),
    output: z.void(),
  },
  'live:played': {
    input: z.object({
      session,
      responseId: z.string().min(1).max(128),
      playedMs: z.number().min(0).max(3_600_000),
    }),
    output: z.void(),
  },
  'live:speech': { input: z.object({ session }), output: z.void() },
  'live:stop': { input: z.object({ session: session.nullable() }), output: z.void() },
};

export const liveEventSchemas = {
  'live:event': out<LiveEvent>(),
};
