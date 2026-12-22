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
  router.handle('workspaces:list', (): WorkspacesListing => ({
    ready: workspaces.ready(),
    workspaces: [...workspaces.list()],
  }));
  router.handle('workspaces:save', (input): WorkspaceSaveResult => workspaces.save(input));
  router.handle('workspaces:delete', async ({ id }): Promise<WorkspaceDeleteResult> => {
    const removed = workspaces.remove(id);
    if (!removed.ok) return removed;
    return { ok: true, onDisk: await workspaces.flush() };
  });
}
