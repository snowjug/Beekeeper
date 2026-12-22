/** IPC schemas of the project folder of agents. */
import { z } from 'zod';
import type { ProjectFolderChoice } from '../../hive/developer/ipc';

const out = <T>() => z.custom<T>();

export const developerInvokeSchemas = {
  'developer:chooseFolder': { input: z.void(), output: out<ProjectFolderChoice>() },
};
