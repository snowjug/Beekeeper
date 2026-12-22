/**
 * What the page of the settings may do with what Beekeeper learned: list it, forget part of it or all of it (once the user confirmed), tidy it now, and start again with a document that cannot be
 * opened. The router has checked by now that the window is the settings window and that the payload is what the channel takes. No other window has a way to these: what the bar is
 * shown of what was learned is projected in main, and never the document.
 */
import type { IpcRouter } from '../../../ipc/router';
import type { LearnedService } from './service';

export interface LearnedHandlerDeps {
  router: Pick<IpcRouter, 'handle'>;
  service: Pick<
    LearnedService,
    'view' | 'forget' | 'forgetItem' | 'prefer' | 'tidy' | 'startFresh'
  >;
}

export function registerLearnedHandlers({ router, service }: LearnedHandlerDeps): void {
  router.handle('learned:view', () => service.view());
  router.handle('learned:forget', ({ what }) => service.forget(what));
  router.handle('learned:forgetItem', (item) => service.forgetItem(item));
  router.handle('learned:prefer', (request) => service.prefer(request));
  router.handle('learned:tidy', () => service.tidy());
  router.handle('learned:startFresh', () => service.startFresh());
}
