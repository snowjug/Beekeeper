/** Registers the IPC channel of the kept conversation (LV-14): Settings > Privacy is its only caller. */
import type { IpcRouter } from '../../../ipc/router';
import type { ContextKeeper } from './keeper';

export function registerContextHandlers(router: IpcRouter, keeper: ContextKeeper): void {
  router.handle('context:status', async () => ({ unkept: await keeper.unkept() }));
}
