import type { IpcRouter } from '../ipc/router';
import type { TaskManager } from './queen/manager';

export interface HiveHandlerDeps {
  router: Pick<IpcRouter, 'handle'>;
  manager: Pick<TaskManager, 'control' | 'amend' | 'answer' | 'list'>;
}

/**
 * What the bar may do to the task of the Queen that runs. Payloads are validated by the router (zod); each call
 * only says whether the task took it. Starting a task is not here: it begins with what the user types, which
 * goes through the assistant like every other request.
 */
export function registerHiveHandlers(deps: HiveHandlerDeps): void {
  const { router, manager } = deps;
  router.handle('hive:control', ({ taskId, action }) => ({ ok: manager.control(taskId, action) }));
  router.handle('hive:amend', ({ taskId, text }) => ({ ok: manager.amend(taskId, text) }));
  router.handle('hive:answer', ({ taskId, questionId, text }) => ({
    ok: manager.answer(taskId, questionId, text),
  }));
  router.handle('hive:tasks', () => manager.list());
}
