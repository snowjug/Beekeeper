import type { AuditEntry, AuditStatus, AuditVerification } from '@shared/guardian/audit';
import type { ActionTarget, Decision } from '@shared/guardian/policy';
import type { IpcRouter } from '../ipc/router';
import type { PrivateSession } from './privateSession';
import type { EmergencyStop } from './stop';
import { cancelledTotal } from './stopReport';

/** How many entries the viewer gets when it does not say. */
export const DEFAULT_AUDIT_ENTRIES = 50;

/** The parts of the audit log the windows may use. */
export interface AuditView {
  recent(limit?: number): AuditEntry[];
  status(): AuditStatus;
  verify(): AuditVerification;
  clear(): number;
}

export interface GuardianHandlerDeps {
  router: Pick<IpcRouter, 'handle'>;
  stop: Pick<EmergencyStop, 'trigger'>;
  /** What the policy says about a step right now, with the settings as they are. */
  preview: (input: { kind: string; target?: ActionTarget }) => Decision;
  /** Opened on first use. */
  audit: () => AuditView;
  /** Whoever hears about a change (the windows, the audit log) is wired to the session itself. */
  privateSession: Pick<PrivateSession, 'isOn' | 'set'>;
}

/** What the windows may ask Guardian to do. Payloads are validated by the router (zod). */
export function registerGuardianHandlers(deps: GuardianHandlerDeps): void {
  const { router, stop, preview, audit, privateSession } = deps;

  router.handle('guardian:stop', () => {
    const result = stop.trigger('ui');
    // What could not be wound down all the way is not over: the window says so and does not report a success.
    return {
      cancelled: cancelledTotal(result),
      incomplete: result.failed.length > 0,
      durationMs: result.durationMs,
    };
  });

  router.handle('guardian:preview', ({ kind, target }) =>
    preview(target === undefined ? { kind } : { kind, target }),
  );

  router.handle('guardian:audit', ({ limit }) => {
    const log = audit();
    return { entries: log.recent(limit ?? DEFAULT_AUDIT_ENTRIES), status: log.status() };
  });
  router.handle('guardian:verifyAudit', () => audit().verify());
  router.handle('guardian:clearAudit', () => ({ removed: audit().clear() }));

  router.handle('guardian:status', () => ({ privateSession: privateSession.isOn() }));
  router.handle('guardian:setPrivate', ({ on }) => {
    privateSession.set(on);
    return { privateSession: privateSession.isOn() };
  });
}
