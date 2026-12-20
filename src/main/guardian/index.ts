import { failureForLog } from '@shared/failure';
import type { Logger } from '@shared/logger';
import { AuditLog } from './audit';
import { createFolderAuditStorage } from './auditFiles';
import { EmergencyStop } from './stop';
import { describeStop, stopMattered } from './stopReport';

export interface GuardianCoreDeps {
  /** Folder of the audit files (under the user data folder). */
  auditDir: string;
  logger: Logger;
  now?: () => number;
}

/** The parts of Guardian that must exist before anything else is wired: the stop and the audit log. */
export interface GuardianCore {
  stop: EmergencyStop;
  /** Opened on first use: opening checks every file, which start-up should not wait for. */
  audit: () => AuditLog;
}

export function createGuardianCore(deps: GuardianCoreDeps): GuardianCore {
  const { logger } = deps;
  const stop = new EmergencyStop({ logger });
  let log: AuditLog | null = null;
  const audit = (): AuditLog => {
    log ??= new AuditLog({
      storage: createFolderAuditStorage(deps.auditDir),
      now: deps.now ?? Date.now,
      logger,
    });
    return log;
  };

  // Every stop that reached something is on record: who pressed what, and what it cancelled.
  stop.onStop((result) => {
    if (!stopMattered(result)) return;
    try {
      audit().append({
        type: 'stop',
        actor: result.source,
        durationMs: result.durationMs,
        note: describeStop(result),
      });
    } catch (error) {
      logger.error('The stop could not be written to the audit log', failureForLog(error));
    }
  });

  return { stop, audit };
}
