/** IPC schemas of focus mode. */
import { z } from 'zod';
import type { FocusProgramsListing, FocusView } from '../../hive/tools/focus/ipc';

const out = <T>() => z.custom<T>();

export const focusInvokeSchemas = {
  'focus:status': { input: z.void(), output: out<FocusView>() },
  'focus:end': { input: z.void(), output: out<FocusView>() },
  'focus:programs': { input: z.void(), output: out<FocusProgramsListing>() },
};

export const focusEventSchemas = {
  'focus:changed': out<FocusView>(),
};
