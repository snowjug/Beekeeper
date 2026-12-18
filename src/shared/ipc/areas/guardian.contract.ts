/** IPC schemas and payload types of Guardian. */
import { z } from 'zod';
import { ACTION_KINDS } from '../../guardian/actions';
import type { AuditEntry, AuditStatus, AuditVerification } from '../../guardian/audit';
import { ActionTargetSchema, type Decision } from '../../guardian/policy';

const out = <T>() => z.custom<T>();

/** What an emergency stop did, as the windows see it. */
export interface GuardianStopResult {
  /** Things that were cancelled (confirmations, streamed answers, agent tasks). */
  cancelled: number;
  /** Milliseconds from the trigger until every cancel had been issued. */
  durationMs: number;
}

/** The newest entries of the audit log (newest first) and the health of the log. */
export interface GuardianAudit {
  entries: AuditEntry[];
  status: AuditStatus;
}

export const MAX_AUDIT_ENTRIES = 200;

export const guardianInvokeSchemas = {
  'guardian:stop': { input: z.void(), output: out<GuardianStopResult>() },
  'guardian:preview': {
    input: z.object({ kind: z.enum(ACTION_KINDS), target: ActionTargetSchema.optional() }).strict(),
    output: out<Decision>(),
  },
  'guardian:audit': {
    input: z.object({ limit: z.number().int().min(1).max(MAX_AUDIT_ENTRIES).optional() }).strict(),
    output: out<GuardianAudit>(),
  },
  'guardian:verifyAudit': { input: z.void(), output: out<AuditVerification>() },
  'guardian:clearAudit': { input: z.void(), output: out<{ removed: number }>() },
};
