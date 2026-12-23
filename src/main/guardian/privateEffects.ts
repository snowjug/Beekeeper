/** What starting and ending a private session sets in motion. */
import { failureForLog } from '@shared/failure';
import type { AuditRecord } from '@shared/guardian/audit';
import type { GuardianState } from '@shared/ipc/areas/guardian.contract';
import type { Logger } from '@shared/logger';
import type { PrivateSession } from './privateSession';

export interface PrivateEffectsDeps {
  session: Pick<PrivateSession, 'onChange'>;
  audit: () => { append(record: AuditRecord): unknown };
  /** Tells every window that shows the state. */
  publish: (state: GuardianState) => void;
  /** Drops the short context of what was said: nothing from the session reaches a later request. */
  forget: () => void;
  logger: Logger;
}

/**
 * Every start and end of a private session is on record (the words only, never what was asked), the
 * windows hear about it, and when it ends the conversation so far is forgotten. A step that fails is
 * reported and never keeps the others from running: forgetting comes first because it is the one that
 * protects the user.
 */
export function wirePrivateSession(deps: PrivateEffectsDeps): () => void {
  const { logger } = deps;
  return deps.session.onChange((on) => {
    if (!on) {
      try {
        deps.forget();
      } catch (error) {
        logger.error(
          'The conversation could not be forgotten when the private session ended',
          failureForLog(error),
        );
      }
    }
    try {
      deps.audit().append({
        type: 'private',
        actor: 'user',
        note: on ? 'Private session started' : 'Private session ended',
      });
    } catch (error) {
      logger.error(
        'A private session change could not be written to the audit log',
        failureForLog(error),
      );
    }
    try {
      deps.publish({ privateSession: on });
    } catch (error) {
      logger.error(
        'A private session change could not be sent to the windows',
        failureForLog(error),
      );
    }
  });
}
