/**
 * What the bar may do about the pointing out that Beekeeper noticed something about how apps are opened (ME-14): ask for an offer, say that it drew the card, and say what the user answered.
 * The router has checked by now that the window is the bar and that the payload is what the channel takes. No other window has a way to these.
 */
import type { IpcRouter } from '../../../ipc/router';
import type { SuggestService } from './service';

export interface SuggestHandlerDeps {
  router: Pick<IpcRouter, 'handle'>;
  service: Pick<SuggestService, 'next' | 'shown' | 'answer'>;
}

export function registerSuggestHandlers({ router, service }: SuggestHandlerDeps): void {
  router.handle('suggestions:next', () => service.next());
  router.handle('suggestions:shown', ({ id }) => service.shown(id));
  router.handle('suggestions:answer', ({ id, answer }) => service.answer(id, answer));
}
