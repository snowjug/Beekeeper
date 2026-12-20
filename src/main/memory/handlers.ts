/**
 * What the page of the settings may do to the memory: list it, forget one thing (named by its id and the version that was seen), forget all of it, and
 * start again with a memory that cannot be opened. The router has checked by now that the window is the settings window and that the payload is what the
 * channel takes (`forgetAll` and `startFresh` only with `confirm: true`); what the store refuses (a private session, a memory that is locked) is its answer
 * to the page, which says so. The assistant has no way to these: what it does to the memory it does through `MemoryAssistant`, from the words of the user.
 */
import type { IpcRouter } from '../ipc/router';
import type { MemoryStorePort } from './ports';

export interface MemoryHandlerDeps {
  router: Pick<IpcRouter, 'handle'>;
  store: Pick<MemoryStorePort, 'view' | 'forget' | 'forgetAll' | 'startFresh'>;
}

export function registerMemoryHandlers({ router, store }: MemoryHandlerDeps): void {
  router.handle('memory:view', () => store.view());
  router.handle('memory:forget', ({ id, version }) => store.forget(id, version));
  router.handle('memory:forgetAll', () => store.forgetAll());
  router.handle('memory:startFresh', () => store.startFresh());
}
