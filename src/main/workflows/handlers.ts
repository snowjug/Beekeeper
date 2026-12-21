/**
 * What a page may do with the workflows: list them (`workflows:view`), run one (`workflows:run`, from the settings window) and keep the task of a card as one (`workflows:saveTask`, from the
 * assistant). The router has checked by now that the window is the one that the channel is for and that the payload is what the channel takes (an id of the form that ids have, values that are
 * no more than a workflow has parameters, each a text, a number or a boolean, a task id of the length that those have). Nothing that comes here is an authority: a run and the keeping of a task are asked
 * of the user in a native window by the service, and the answers are of closed lists (`workflowPage.ts`) that say no word that was sent. What a handler throws never reaches a page as it is: the router
 * answers every channel of this area with one fixed message (`closedErrors.ts`).
 */
import type { IpcRouter } from '../ipc/router';
import type { WorkflowService } from './service';

export interface WorkflowHandlerDeps {
  router: Pick<IpcRouter, 'handle'>;
  service: Pick<WorkflowService, 'view' | 'run' | 'saveTask'>;
}

export function registerWorkflowHandlers({ router, service }: WorkflowHandlerDeps): void {
  router.handle('workflows:view', () => service.view());
  router.handle('workflows:run', ({ id, values }) => service.run(id, values, 'settings'));
  router.handle('workflows:saveTask', ({ taskId }) => service.saveTask(taskId));
}
