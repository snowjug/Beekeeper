/**
 * What the page of the settings may do to the memory: list it, change the words of one thing (named by its id and the version that was seen), forget one
 * thing (named the same way), forget all of it (of the list that the user confirmed, named by its snapshot), and start again with a memory that cannot be
 * opened. The router has checked by now that the window is the settings window and that the payload is what the channel takes (the words of an edit are
 * one to 300 characters once the blanks at their ends are cut, `forgetAll` comes with `confirm: true` and a snapshot, `startFresh` with `confirm: true`);
 * what the store refuses (a private session, a memory that is locked, words that are no line or that look like a secret, a list that is not the one that
 * was confirmed) is its answer to the page, which says so. The assistant has no way to these: what it does to the memory it does through
 * `MemoryAssistant`, from the words of the user, and it has no edit at all.
 */
import type { IpcRouter } from '../ipc/router';
import type { MemoryStorePort } from './ports';

export interface MemoryHandlerDeps {
  router: Pick<IpcRouter, 'handle'>;
  store: Pick<MemoryStorePort, 'view' | 'edit' | 'forget' | 'forgetAll' | 'startFresh'>;
}

export function registerMemoryHandlers({ router, store }: MemoryHandlerDeps): void {
  router.handle('memory:view', () => store.view());
  router.handle('memory:edit', ({ id, version, text }) => store.edit(id, version, text));
  router.handle('memory:forget', ({ id, version }) => store.forget(id, version));
  router.handle('memory:forgetAll', ({ snapshot }) => store.forgetAll(snapshot));
  router.handle('memory:startFresh', () => store.startFresh());
}
