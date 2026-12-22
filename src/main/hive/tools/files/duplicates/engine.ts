/**
 * Finding and removing copies, as the bar and the tools of a task ask for it: the one place that enforces the rules, for both. A search changes nothing and needs the switch and Guardian's
 * permission to use files; a removal is also refused in read-only mode, is written to the audit log in numbers before it begins and after it ends, and is one at a time with every other change
 * of files, so that two removals can never take both files of a pair.
 */
import { win32 } from 'node:path';
import { DuplicateRequestSchema, type DuplicateRequest } from '@shared/hive/tools/duplicates';
import { checkRoot, type Places, type RootRefusal } from '../changes/guard';
import type { AuditNote, HoldReason } from '../changes/engine';
import type { FileOpsPort } from '../changes/ports';
import { createPlanStore } from '../changes/store';
import type { OneAtATime } from '../oneAtATime';
import { removeCopies, type Removed, type TrashPort } from './apply';
import type { HashPort } from './group';
import { makeDuplicatePlan, type DuplicatePlan } from './plan';

export interface DuplicatesDeps extends Places {
  ops: FileOpsPort;
  hashes: HashPort;
  trash: TrashPort;
  /** Whether the drive of a path is a fixed disk of this PC: no other drive is sure to have a Recycle Bin. */
  isFixed: (path: string) => Promise<boolean>;
  now: () => number;
  newId: () => string;
  /** Why nothing may be changed now, or null. */
  hold: () => HoldReason | null;
  isPrivate: () => boolean;
  /** The audit log of the engine that changes files: `false` is that it could not be written, and then nothing is removed. */
  audit: (note: AuditNote) => boolean;
  oneAtATime: OneAtATime;
  limits?: Partial<{ removals: number; hashedBytes: number; partialBytes: number }>;
}

export type DuplicateRefusal =
  | 'held'
  | 'bad-request'
  | 'no-such-folder'
  | 'protected'
  | 'moved'
  | 'not-local'
  | 'not-fixed'
  | 'unreadable'
  | 'session-ended'
  | 'stopped'
  | 'missing'
  | 'expired'
  | 'not-yours'
  | 'no-record';

export interface Refused {
  ok: false;
  reason: DuplicateRefusal;
  held?: HoldReason;
}

export interface Asked {
  /** Whoever asks is private for good (a task that began in a private session): once no private session is on it may look at and remove nothing. */
  privateTask?: boolean;
  /** Whether the plan is kept to be done: not when it is only looked at. Default yes. */
  keepPlan?: boolean;
}

export interface Duplicates {
  find(
    request: DuplicateRequest,
    owner: string,
    signal: AbortSignal,
    asked?: Asked,
  ): Promise<{ ok: true; plan: DuplicatePlan } | Refused>;
  apply(
    planId: string,
    owner: string,
    signal: AbortSignal,
  ): Promise<({ ok: true } & Removed) | Refused>;
  peek(planId: string, owner: string): DuplicatePlan | null;
  /** When files were last removed, or null: an "undo" that comes after it is about the Recycle Bin, and not about an older sorting. */
  lastRemoval(): number | null;
  endPrivateSession(): void;
}

const refused = (reason: DuplicateRefusal): Refused => ({ ok: false, reason });
const rootRefusal: Readonly<Record<RootRefusal, DuplicateRefusal>> = {
  protected: 'protected',
  moved: 'moved',
  'not-local': 'not-local',
  unreadable: 'unreadable',
};

/** `ops`, with nothing looked at once `allowed` says no. A search changes nothing, so the calls that change a disk pass as they are. */
function whileAllowed(ops: FileOpsPort, allowed: () => boolean): FileOpsPort {
  return {
    facts: (path) => (allowed() ? ops.facts(path) : Promise.resolve(null)),
    names: (path) => (allowed() ? ops.names(path) : Promise.resolve(null)),
    realpath: (path) => (allowed() ? ops.realpath(path) : Promise.resolve(null)),
    isLocal: (path) => ops.isLocal(path),
    makeFolder: (path) => ops.makeFolder(path),
    removeFolderIfEmpty: (path, proceed) => ops.removeFolderIfEmpty(path, proceed),
    move: (from, to, proceed) => ops.move(from, to, proceed),
  };
}

export function createDuplicates(deps: DuplicatesDeps): Duplicates {
  const plans = createPlanStore<DuplicatePlan>({ now: deps.now });
  let removedAt: { at: number; private: boolean } | null = null;
  /** Which private session is on, counted by their ends: what began in one that has ended is not part of the next. */
  let session = 0;

  const held = (reason: HoldReason): Refused => ({ ok: false, reason: 'held', held: reason });
  const rootOf = (folder: string): string | undefined =>
    deps.roots().find((root) => win32.basename(root).toLowerCase() === folder.toLowerCase());

  return {
    async find(request, owner, signal, asked = {}) {
      // A look changes nothing, so read-only mode is no reason to refuse it.
      const reason = deps.hold();
      if (reason !== null && reason !== 'read-only') return held(reason);
      const parsed = DuplicateRequestSchema.safeParse(request);
      if (!parsed.success) return refused('bad-request');
      if (asked.privateTask === true && !deps.isPrivate()) return refused('session-ended');
      const privately = asked.privateTask === true || deps.isPrivate();
      const began = session;
      const ended = (): boolean => privately && (session !== began || !deps.isPrivate());
      const root = rootOf(parsed.data.folder);
      if (root === undefined) return refused('no-such-folder');
      const checked = await checkRoot(deps.ops, deps, root, null);
      if (!checked.ok) return refused(rootRefusal[checked.refusal]);
      if (!(await deps.isFixed(checked.real))) return refused('not-fixed');
      // The switch and the permission to use files are asked again before everything that is looked at and read: a search that loses one looks no further, and what it found is not kept.
      // Read-only mode is no reason, since a search changes nothing.
      const revoked = new AbortController();
      let lost: HoldReason | null = null;
      const revocation = (): HoldReason | null => {
        if (lost === null) {
          const now = deps.hold();
          if (now !== null && now !== 'read-only') {
            lost = now;
            revoked.abort();
          }
        }
        return lost;
      };
      const allowed = (): boolean => revocation() === null;
      const plan = await makeDuplicatePlan(
        {
          ops: whileAllowed(deps.ops, allowed),
          places: deps,
          hashes: {
            hash: (path, limit, read) =>
              allowed() ? deps.hashes.hash(path, limit, read) : Promise.resolve(null),
          },
          now: deps.now,
          newId: deps.newId,
          ...(deps.limits?.removals === undefined ? {} : { maxRemovals: deps.limits.removals }),
          ...(deps.limits?.hashedBytes === undefined
            ? {}
            : { maxHashedBytes: deps.limits.hashedBytes }),
          ...(deps.limits?.partialBytes === undefined
            ? {}
            : { partialBytes: deps.limits.partialBytes }),
        },
        parsed.data,
        root,
        checked.real,
        privately,
        AbortSignal.any([signal, revoked.signal]),
      );
      const gone = revocation();
      if (gone !== null) return held(gone);
      if (plan === 'stopped') return refused('stopped');
      if (plan === 'unreadable') return refused('unreadable');
      // A session that ended while the folder was read takes what was found with it, and another that began meanwhile gets none of it.
      if (ended()) return refused('session-ended');
      if (plan.removals > 0 && asked.keepPlan !== false) plans.put(plan, owner);
      return { ok: true, plan };
    },

    apply(planId, owner, signal) {
      // Whose removal it is, taken as it is asked for and before anything is waited for: one that is confirmed in a private session stays that session's, whenever it ends.
      const privately = deps.isPrivate();
      const began = session;
      return deps.oneAtATime(async () => {
        const reason = deps.hold();
        if (reason !== null) return held(reason);
        const claim = plans.claim(planId, owner);
        if (!claim.ok) return refused(claim.reason);
        const { plan } = claim;
        const confidential = privately || plan.private;
        const ended = (): boolean => confidential && (session !== began || !deps.isPrivate());
        if (ended()) return refused('session-ended');
        const checked = await checkRoot(deps.ops, deps, plan.root, plan.rootReal);
        if (!checked.ok) return refused(rootRefusal[checked.refusal]);
        if (!(await deps.isFixed(checked.real))) return refused('not-fixed');
        if (signal.aborted) return refused('stopped');
        // A session that ended during those looks takes the removal with it.
        if (ended()) return refused('session-ended');
        const note = (phase: AuditNote['phase'], files: number): boolean => {
          try {
            return deps.audit({
              what: 'remove',
              phase,
              files,
              folder: win32.basename(plan.root),
              by: owner,
              ...(confidential ? { private: true } : {}),
            });
          } catch {
            return false;
          }
        };
        if (!note('begin', plan.removals)) return refused('no-record');
        const done = await removeCopies(
          {
            ops: deps.ops,
            hashes: deps.hashes,
            trash: deps.trash,
            places: deps,
            hold: deps.hold,
          },
          plan,
          signal,
        );
        note('end', done.removed);
        // That copies of a private session were removed is forgotten with it, also when it ended while they were moved.
        if (done.removed > 0 && !(confidential && session !== began)) {
          removedAt = { at: deps.now(), private: confidential };
        }
        return { ok: true as const, ...done };
      });
    },

    peek: (planId, owner) => plans.peek(planId, owner),

    lastRemoval: () => removedAt?.at ?? null,

    endPrivateSession() {
      session += 1;
      plans.clear();
      if (removedAt?.private === true) removedAt = null;
    },
  };
}
