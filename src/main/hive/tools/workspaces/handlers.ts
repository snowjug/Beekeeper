/**
 * What the page of the settings may ask of the workspaces: the list, keeping one (new or changed) and deleting one. The router has checked by now that the window is the settings window and that the
 * payload is no bigger than a call may be; what is a workspace is decided by the service, which looks at it again whatever the page did, and which keeps the list and takes from it whatever the switch and
 * read-only mode say (it is the person's own list). Nothing is started from a window: a workspace is started by the words of the user in the bar, after a question.
 */
import type {
  WorkspaceDeleteResult,
  WorkspaceSaveResult,
  WorkspacesListing,
} from '@shared/hive/tools/workspaces/ipc';
import type { IpcRouter } from '../../../ipc/router';
import type { Workspaces } from './service';

export interface WorkspacesHandlerDeps {
  router: Pick<IpcRouter, 'handle'>;
  workspaces: Pick<Workspaces, 'list' | 'ready' | 'save' | 'remove' | 'flush'>;
}

export function registerWorkspacesHandlers({ router, workspaces }: WorkspacesHandlerDeps): void {
  router.handle('workspaces:list', async (): Promise<WorkspacesListing> => {
    const ready = workspaces.ready();
    const listed = [...workspaces.list()];
    // Asking for the list writes what is waiting (a change that could not be written is tried again here), and says whether the file has it: it has nothing while it cannot be read.
    return { ready, workspaces: listed, onDisk: await workspaces.flush() };
  });
  router.handle('workspaces:save', async (input): Promise<WorkspaceSaveResult> => {
    const saved = workspaces.save(input);
    return saved.ok ? { ...saved, onDisk: await workspaces.flush() } : saved;
  });
  router.handle('workspaces:delete', async ({ id }): Promise<WorkspaceDeleteResult> => {
    const removed = workspaces.remove(id);
    if (!removed.ok) return removed;
    return { ok: true, onDisk: await workspaces.flush() };
  });
}
