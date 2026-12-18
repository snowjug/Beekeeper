import type { IpcRouter } from '../ipc/router';
import type { EmergencyStop } from './stop';
import { cancelledTotal } from './stopReport';

export interface GuardianHandlerDeps {
  router: Pick<IpcRouter, 'handle'>;
  stop: Pick<EmergencyStop, 'trigger'>;
}

/** What the windows may ask Guardian to do. Payloads are validated by the router (zod). */
export function registerGuardianHandlers(deps: GuardianHandlerDeps): void {
  const { router, stop } = deps;

  router.handle('guardian:stop', () => {
    const result = stop.trigger('ui');
    return { cancelled: cancelledTotal(result), durationMs: result.durationMs };
  });
}
