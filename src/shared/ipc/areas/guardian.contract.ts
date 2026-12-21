/** IPC schemas and payload types of Guardian. */
import { z } from 'zod';
import type { ConfirmCard } from '../../cards';
import { ACTION_KINDS } from '../../guardian/actions';
import type { AuditEntry, AuditStatus, AuditVerification } from '../../guardian/audit';
import { ActionTargetSchema, type Decision } from '../../guardian/policy';
import type { RollbackView, UndoResult } from '../../guardian/rollback';

const out = <T>() => z.custom<T>();

/** What an emergency stop did, as the windows see it. */
export interface GuardianStopResult {
  /** Things that were cancelled (confirmations, streamed answers, agent tasks). */
  cancelled: number;
  /**
   * True when something that the stop reached could not be wound down all the way, or could not be asked to stop (the programs of the screen engine,
   * when what they started could not be ended): it was asked to stop, and may run still. A stop that comes again tries it again.
   */
  incomplete: boolean;
  /** Milliseconds from the trigger until every cancel had been issued. */
  durationMs: number;
}

/** The newest entries of the audit log (newest first) and the health of the log. */
export interface GuardianAudit {
  entries: AuditEntry[];
  status: AuditStatus;
}

export const MAX_AUDIT_ENTRIES = 200;

/** What the windows show about Guardian itself. */
export interface GuardianState {
  /** A private session is on: what you ask is not saved and steps are recorded without detail. */
  privateSession: boolean;
}

/** A question for the user: an agent wants to do something Guardian will not allow on its own. */
export interface GuardianApproval {
  card: ConfirmCard;
}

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
  'guardian:status': { input: z.void(), output: out<GuardianState>() },
  'guardian:setPrivate': {
    input: z.object({ on: z.boolean() }).strict(),
    output: out<GuardianState>(),
  },
  'guardian:rollbacks': { input: z.void(), output: out<RollbackView[]>() },
  'guardian:undo': {
    input: z.object({ id: z.string().min(1).max(120) }).strict(),
    output: out<UndoResult>(),
  },
};

export const guardianEventSchemas = {
  'guardian:state': out<GuardianState>(),
  'guardian:approval': out<GuardianApproval>(),
  'guardian:rollbacksChanged': out<RollbackView[]>(),
};
