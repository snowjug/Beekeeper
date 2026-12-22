import type { IpcRouter } from '../ipc/router';
import type { HiveMonitor } from './monitor/monitor';
import type { TaskManager } from './queen/manager';

export interface HiveHandlerDeps {
  router: Pick<IpcRouter, 'handle'>;
  manager: Pick<TaskManager, 'control' | 'amend' | 'answer' | 'list'>;
  /** What the page of the Hive in Settings is shown, and its clear (AG-15, AG-16). */
  monitor: Pick<HiveMonitor, 'snapshot' | 'clear' | 'kept' | 'held'>;
}

/**
 * What the bar may do to the task of the Queen that runs. Payloads are validated by the router (zod); each call
 * only says whether the task took it. Starting a task is not here: it begins with what the user types, which
 * goes through the assistant like every other request.
 */
export function registerHiveHandlers(deps: HiveHandlerDeps): void {
  const { router, manager, monitor } = deps;
  router.handle('hive:control', ({ taskId, action }) => ({ ok: manager.control(taskId, action) }));
  router.handle('hive:amend', ({ taskId, text }) => ({ ok: manager.amend(taskId, text) }));
  router.handle('hive:answer', ({ taskId, questionId, text }) => ({
    ok: manager.answer(taskId, questionId, text),
  }));
  router.handle('hive:tasks', () => manager.list());
  // The page of Settings, which is the only window that is shown the activity: asked for when it opens, and told of every change after.
  router.handle('hive:activity', () => monitor.snapshot());
  router.handle('hive:clearActivity', () => monitor.clear());
  router.handle('hive:kept', () => ({ kept: monitor.kept(), held: monitor.held() }));
}
