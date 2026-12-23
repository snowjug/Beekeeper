/** IPC schemas and payload types of the screen engine. */
import { z } from 'zod';
import type { EngineStatus } from '../../hive/engine';

const out = <T>() => z.custom<T>();

/** Every request answers with the state the engine is in right after it. */
export const driveInvokeSchemas = {
  'drive:status': { input: z.void(), output: out<EngineStatus>() },
  'drive:install': { input: z.void(), output: out<EngineStatus>() },
  'drive:cancel': { input: z.void(), output: out<EngineStatus>() },
  'drive:remove': { input: z.void(), output: out<EngineStatus>() },
};

export const driveEventSchemas = {
  'drive:status': out<EngineStatus>(),
};
