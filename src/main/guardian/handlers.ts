import type { ActionTarget, Decision } from '@shared/guardian/policy';
import type { IpcRouter } from '../ipc/router';
import type { EmergencyStop } from './stop';
import { cancelledTotal } from './stopReport';

export interface GuardianHandlerDeps {
  router: Pick<IpcRouter, 'handle'>;
  stop: Pick<EmergencyStop, 'trigger'>;
  /** What the policy says about a step right now, with the settings as they are. */
  preview: (input: { kind: string; target?: ActionTarget }) => Decision;
}

/** What the windows may ask Guardian to do. Payloads are validated by the router (zod). */
export function registerGuardianHandlers(deps: GuardianHandlerDeps): void {
  const { router, stop, preview } = deps;

  router.handle('guardian:stop', () => {
    const result = stop.trigger('ui');
    return { cancelled: cancelledTotal(result), durationMs: result.durationMs };
  });

  router.handle('guardian:preview', ({ kind, target }) =>
    preview(target === undefined ? { kind } : { kind, target }),
  );
}
