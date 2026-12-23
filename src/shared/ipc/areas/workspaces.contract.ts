/** IPC schemas of the workspaces. */
import { z } from 'zod';
import type {
  WorkspaceDeleteResult,
  WorkspaceSaveResult,
  WorkspacesListing,
} from '../../hive/tools/workspaces/ipc';
import { MAX_ITEMS } from '../../hive/tools/workspaces/model';

const out = <T>() => z.custom<T>();

export const workspacesInvokeSchemas = {
  'workspaces:list': { input: z.void(), output: out<WorkspacesListing>() },
  'workspaces:save': {
    // How big a call may be is held here; what is a workspace is decided by the service, which gives the reason when it is not one.
    input: z
      .object({
        id: z.string().max(64).optional(),
        name: z.string().max(200),
        items: z.array(z.unknown()).max(MAX_ITEMS),
      })
      .strict(),
    output: out<WorkspaceSaveResult>(),
  },
  'workspaces:delete': {
    input: z.object({ id: z.string().max(64) }).strict(),
    output: out<WorkspaceDeleteResult>(),
  },
};

export const workspacesEventSchemas = {
  'workspaces:changed': z.null(),
};
