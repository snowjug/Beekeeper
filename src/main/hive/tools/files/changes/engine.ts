/**
 * The engine that changes the files of the user: it makes a plan of what would be moved (and changes nothing), applies a plan that was agreed to, and takes the last change back. It is the
 * one place that enforces the rules, for the user's own commands and for the tools of the Queen alike, so that no way in can leave one out:
 *
 * - only the folders that the user keeps their documents in, never a place that Guardian protects, never a drive that is not of this PC;
 * - a file is moved only if it is still the file that the plan was made for (the same file, the same size and date, one name, in sight, whole on this PC), and only into a folder of the
 *   same folder, under a name that nothing has: nothing is ever replaced, copied or deleted;
 * - the record that lets the change be undone is written before the first move, and nothing is moved when it cannot be;
 * - one change at a time, a plan once and by whoever made it; a stop ends the loop between two files, and a reason to hold (the switch, read-only mode) is looked at before each.
 */
import { win32 } from 'node:path';
import type { DownloadRule } from '@shared/hive/tools/downloadRules';
import { RenameRequestSchema, type RenameRequest } from '@shared/hive/tools/fileRename';
import { applyPlan, undoBatch, type Applied, type ApplyEnv, type Undone } from './apply';
import { createOneAtATime, type OneAtATime } from '../oneAtATime';
import { checkRoot, samePath, type Places } from './guard';
import type { JournalOrigin, UndoJournal } from './journal';
import type { Strategy } from './organize';
import { makeOrganizePlan, type PlanEnv } from './plan';
import type { FileOpsPort } from './ports';
import { makeRenamePlan } from './renamePlan';
import type { PlanStore } from './store';
import { surveyFolder, type FolderSurvey } from './survey';
import type { FilePlan, PlanKind, UndoBatch } from './types';

export const MAX_MOVES = 500;
export const MAX_LOOKED = 5000;
const SAVE_EVERY = 50;

/** Why nothing may be changed now: the switch of Settings > Tools is off, Guardian's permission to use the files is off, or read-only mode is on. */
export type HoldReason = 'off' | 'denied' | 'read-only';

export interface FileChangesDeps extends Places {
  ops: FileOpsPort;
  plans: PlanStore;
  journal: UndoJournal;
  now: () => number;
  newId: () => string;
  /** Why nothing may be changed now, or null. Asked before anything is done and before each move. */
  hold: () => HoldReason | null;
  /** The rules of the user for sorting Downloads, as they are right now: asked when a plan is made, for the strategy of the rules. Without it the user has none. */
  rules?: () => readonly DownloadRule[];
  /** Whether a folder is the folder of downloads, which the rules are for: it may have been moved to a directory of another name. Without it, the one whose directory is called Downloads. */
  isDownloads?: (root: string) => boolean;
  /**
   * What is done and what was done, for the audit log, in numbers and the name of the folder, never a name of a file. `begin` is asked before the first change, and `false` is that it could not
   * be written: then nothing is changed. `by` is who asked: `user` for the user's own words, or the owner of the task.
   */
  audit?: (note: AuditNote) => boolean;
  limits?: Partial<{ moves: number; looked: number; saveEvery: number }>;
  /** The one lock of everything that changes files (`oneAtATime.ts`): without it this engine has its own. */
  oneAtATime?: OneAtATime;
  /** Waits that long, between the tries that put a file back from the name that it waits under. Default: a timer. */
  sleep?: (milliseconds: number) => Promise<void>;
}

export interface AuditNote {
  /** `remove` is the removal of copies to the Recycle Bin. */
  what: 'organize' | 'rename' | 'undo' | 'remove';
  phase: 'begin' | 'end';
  files: number;
  /** The folder that was sorted, by its name: one of the folders of the user. */
  folder: string;
  by: string;
  /** The change was asked for in a private session: its words are left out of the log, even when the session is over by the time that the note is written. */
  private?: boolean;
}

/** The owner of what the user's own words ask for. */
export const USER = 'user';

/** What a note says of where its change was asked for: only a private session is said (and a note of any other change is as it was). */
const fromPrivate = (origin: JournalOrigin): { private?: true } =>
  origin.private ? { private: true } : {};

/** What a call that was not done says: why, and for `held` what holds changes back, and for `failed` a short account of what the disk said (never a path). */
interface Refused<Reason extends string> {
  ok: false;
  reason: Reason;
  held?: HoldReason;
  message?: string;
}

export type PlanRefusal =
  | 'held'
  | 'bad-request'
  | 'no-such-folder'
  | 'no-rules'
  | 'rules-elsewhere'
  | 'protected'
  | 'not-local'
  | 'unreadable'
  | 'session-ended'
  | 'stopped';
export type PlanOutcome = { ok: true; plan: FilePlan } | Refused<PlanRefusal>;
export type SurveyOutcome = { ok: true; survey: FolderSurvey } | Refused<PlanRefusal>;

export type ApplyRefusal =
  | 'missing'
  | 'expired'
  | 'not-yours'
  | 'held'
  | 'not-a-folder'
  | 'protected'
  | 'moved'
  | 'not-local'
  | 'no-record'
  | 'session-ended'
  | 'stopped'
  | 'failed';
export type ApplyOutcome = ({ ok: true } & Applied) | Refused<ApplyRefusal>;

export type UndoRefusal =
  | 'nothing'
  | 'not-the-last'
  | 'held'
  | 'not-a-folder'
  | 'protected'
  | 'moved'
  | 'not-local'
  | 'no-record'
  | 'stopped'
  | 'failed';
export type UndoOutcome = ({ ok: true } & Undone) | Refused<UndoRefusal>;

/** What the last change did, for the words that ask whether to take it back. */
export interface LastChange {
  /** The change itself: what a question about putting it back is for, and nothing else. */
  id: string;
  /** Whether files were sorted or given other names. */
  kind: PlanKind;
  at: number;
  root: string;
  /** The files that it moved and that have not been put back: none when only folders that it made are left to take away. */
  files: number;
}

/** What is known of whoever asks for a plan or for it to be done. */
export interface Asker {
  /**
   * It is private for good (a task that began in a private session, or was told something in one): what it changes is not kept on the disk, and once no private session is on it may begin
   * nothing, since whatever it changed then would be written down as the change of no session.
   */
  privateTask?: boolean;
}

export interface FileChanges {
  /** Looks at the folder and says what would be moved where. Changes nothing; a plan that moves something is kept for `owner`. */
  plan(
    request: { folder: string; strategy: Strategy },
    owner: string,
    signal: AbortSignal,
    asker?: Asker,
  ): Promise<PlanOutcome>;
  /**
   * Looks at the folder and says what the names of its files would come to. Changes nothing; a plan that renames something is kept for `owner`. The request is checked again here, whoever made
   * it: what is not a request that the schema takes is `bad-request`.
   */
  planRename(
    request: RenameRequest,
    owner: string,
    signal: AbortSignal,
    asker?: Asker,
  ): Promise<PlanOutcome>;
  /**
   * Looks at the folder once and says what each way of sorting would do with it. Changes nothing and keeps nothing, so that read-only mode is no reason to refuse it (the switch and the
   * permission to use files are).
   */
  survey(folder: string, signal: AbortSignal): Promise<SurveyOutcome>;
  /** Does what the plan says, once, if its owner claims it. */
  apply(planId: string, owner: string, signal: AbortSignal, asker?: Asker): Promise<ApplyOutcome>;
  /**
   * Puts back what the change `batchId` moved, and only while it is still the last one: a yes is for the change that the user was asked about, and when another change was made
   * since (or this one was put back by another question) it is for no other, whatever it would have put back.
   */
  undo(batchId: string, signal: AbortSignal): Promise<UndoOutcome>;
  /** The plan, to show it again. */
  peek(planId: string, owner: string): FilePlan | null;
  /** What `undo` would put back, or null when there is nothing. */
  lastChange(): LastChange | null;
}

const countMoved = (batch: UndoBatch): number =>
  batch.moves.filter((move) => move.state === 'moved' || move.state === 'planned').length;

export function createFileChanges(deps: FileChangesDeps): FileChanges {
  const { ops } = deps;

  /** Writes a note to the audit log. A log that was not given is a log that writes everything: there is nothing that could fail. */
  const note = (record: AuditNote): boolean => {
    try {
      return deps.audit === undefined || deps.audit(record);
    } catch {
      return false;
    }
  };

  /** One change at a time: the next begins when the one before has ended, however it ended. Shared with whatever else changes files. */
  const alone = deps.oneAtATime ?? createOneAtATime();

  const message = (error: unknown): string =>
    error instanceof Error ? error.message.slice(0, 160) : 'The disk said no.';

  const applyEnv: ApplyEnv = {
    ops,
    journal: deps.journal,
    places: deps,
    now: deps.now,
    newId: deps.newId,
    hold: deps.hold,
    saveEvery: deps.limits?.saveEvery ?? SAVE_EVERY,
    ...(deps.sleep === undefined ? {} : { sleep: deps.sleep }),
  };

  /**
   * Where a request is made, as the session is now. A private task whose private session is over is of no session that there is, and nothing may be begun for it (null); one that asks while a
   * private session is on (its own, or a later one) is kept in memory only, as that session keeps it.
   */
  const originOf = (asker: Asker | undefined): JournalOrigin | null => {
    const origin = deps.journal.origin();
    return asker?.privateTask === true && !origin.private ? null : origin;
  };

  /** The folder of the user that has the name, or undefined. */
  const rootNamed = (folder: string): string | undefined =>
    deps
      .roots()
      .find((candidate) => win32.basename(candidate).toLowerCase() === folder.toLowerCase());

  const isDownloads =
    deps.isDownloads ?? ((root: string) => win32.basename(root).toLowerCase() === 'downloads');

  /**
   * Looks at the folder, makes the plan in it and keeps it for its owner when it moves something. A disk that throws is a folder that cannot be read. `origin` is where the request was made,
   * taken before anything was awaited: a plan that was begun in a private session that has ended by the time that it is made is dropped, and is neither kept nor shown, since a plan that
   * outlived its session would be applied (and its names written to the disk) as the plan of the next one.
   */
  const planIn = async (
    root: string,
    owner: string,
    rules: readonly DownloadRule[],
    origin: JournalOrigin,
    make: (env: PlanEnv, real: string) => Promise<FilePlan | 'stopped' | 'unreadable'>,
  ): Promise<PlanOutcome> => {
    try {
      const checked = await checkRoot(ops, deps, root, null);
      if (!checked.ok) {
        return {
          ok: false,
          reason: checked.refusal === 'moved' ? 'unreadable' : checked.refusal,
        };
      }
      const plan = await make(
        {
          ops,
          now: deps.now,
          newId: deps.newId,
          maxMoves: deps.limits?.moves ?? MAX_MOVES,
          maxLooked: deps.limits?.looked ?? MAX_LOOKED,
          rules,
          places: deps,
        },
        checked.real,
      );
      if (plan === 'stopped' || plan === 'unreadable') return { ok: false, reason: plan };
      if (origin.private && deps.journal.origin().ended !== origin.ended) {
        return { ok: false, reason: 'session-ended' };
      }
      if (plan.moves.length > 0) deps.plans.put(plan, owner);
      return { ok: true, plan };
    } catch (error) {
      return { ok: false, reason: 'unreadable', message: message(error) };
    }
  };

  return {
    peek: (planId, owner) => deps.plans.peek(planId, owner),

    lastChange() {
      const batch = deps.journal.latest();
      return batch === null
        ? null
        : {
            id: batch.id,
            kind: batch.kind,
            at: batch.at,
            root: batch.root,
            files: countMoved(batch),
          };
    },

    async plan(request, owner, signal, asker) {
      // Where the request is made, taken before anything is awaited (see `planIn`).
      const origin = originOf(asker);
      if (origin === null) return { ok: false, reason: 'session-ended' };
      const held = deps.hold();
      if (held !== null) return { ok: false, reason: 'held', held };
      const root = rootNamed(request.folder);
      if (root === undefined) return { ok: false, reason: 'no-such-folder' };
      // The rules of the user are for the folder of downloads, and there must be some: none is the first thing to say, since it holds for any folder that is asked for.
      const rules = request.strategy === 'rules' ? (deps.rules?.() ?? []) : [];
      if (request.strategy === 'rules') {
        if (rules.length === 0) return { ok: false, reason: 'no-rules' };
        if (!isDownloads(root)) {
          return { ok: false, reason: 'rules-elsewhere' };
        }
      }
      return planIn(root, owner, rules, origin, (env, real) =>
        makeOrganizePlan(env, root, real, request.strategy, signal),
      );
    },

    async survey(folder, signal) {
      // A look changes nothing: read-only mode is no reason to refuse it.
      const held = deps.hold();
      if (held !== null && held !== 'read-only') return { ok: false, reason: 'held', held };
      const root = rootNamed(folder);
      if (root === undefined) return { ok: false, reason: 'no-such-folder' };
      try {
        const checked = await checkRoot(ops, deps, root, null);
        if (!checked.ok) {
          return {
            ok: false,
            reason: checked.refusal === 'moved' ? 'unreadable' : checked.refusal,
          };
        }
        const survey = await surveyFolder(
          {
            ops,
            now: deps.now,
            maxMoves: deps.limits?.moves ?? MAX_MOVES,
            maxLooked: deps.limits?.looked ?? MAX_LOOKED,
          },
          root,
          deps.rules?.() ?? [],
          signal,
          isDownloads(root),
        );
        if (survey === 'stopped' || survey === 'unreadable') return { ok: false, reason: survey };
        return { ok: true, survey };
      } catch (error) {
        return { ok: false, reason: 'unreadable', message: message(error) };
      }
    },

    async planRename(request, owner, signal, asker) {
      const origin = originOf(asker);
      if (origin === null) return { ok: false, reason: 'session-ended' };
      const held = deps.hold();
      if (held !== null) return { ok: false, reason: 'held', held };
      // Whoever made the request (the words of the bar, the arguments of a task), it is held to the schema here.
      const parsed = RenameRequestSchema.safeParse(request);
      if (!parsed.success) return { ok: false, reason: 'bad-request' };
      const root = rootNamed(parsed.data.folder);
      if (root === undefined) return { ok: false, reason: 'no-such-folder' };
      return planIn(root, owner, [], origin, (env, real) =>
        makeRenamePlan(env, root, real, parsed.data, signal, (digest) =>
          deps.journal.doneBefore(real, digest),
        ),
      );
    },

    apply(planId, owner, signal, asker) {
      // Where the change comes from, taken as it is asked for and before anything is awaited: a private session that ends during the looks that come first does not leave its files in a record
      // that is written.
      const origin = originOf(asker);
      return alone(async (): Promise<ApplyOutcome> => {
        if (origin === null) return { ok: false, reason: 'session-ended' };
        // Asked before the plan is claimed, so that a plan is not lost to a reason that goes away (read-only mode that is turned off, a stop that was a moment ago).
        const held = deps.hold();
        if (held !== null) return { ok: false, reason: 'held', held };
        if (signal.aborted) return { ok: false, reason: 'stopped' };
        const claim = deps.plans.claim(planId, owner);
        if (!claim.ok) return { ok: false, reason: claim.reason };
        const { plan } = claim;
        try {
          if (!deps.roots().some((root) => samePath(root, plan.root))) {
            return { ok: false, reason: 'not-a-folder' };
          }
          const checked = await checkRoot(ops, deps, plan.root, plan.rootReal);
          if (!checked.ok) {
            return {
              ok: false,
              reason: checked.refusal === 'unreadable' ? 'moved' : checked.refusal,
            };
          }
          // No audit, no change: what is about to be done is written to the log of Guardian first, and when it cannot be written nothing is moved. The notes carry where the change was
          // asked for (a private session leaves no word in the log, even when it is over by the time that a note is written).
          const folder = win32.basename(plan.root);
          if (
            !note({
              what: plan.kind,
              phase: 'begin',
              files: plan.moves.length,
              folder,
              by: owner,
              ...fromPrivate(origin),
            })
          ) {
            return { ok: false, reason: 'no-record' };
          }
          let moved = 0;
          try {
            const applied = await applyPlan(applyEnv, plan, checked.real, signal, origin);
            if (typeof applied === 'string') return { ok: false, reason: applied };
            moved = applied.moved;
            return { ok: true, ...applied };
          } finally {
            // Whatever came of it, the log says that it is over, and how many files it moved.
            note({
              what: plan.kind,
              phase: 'end',
              files: moved,
              folder,
              by: owner,
              ...fromPrivate(origin),
            });
          }
        } catch (error) {
          return { ok: false, reason: 'failed', message: message(error) };
        }
      });
    },

    undo(batchId, signal) {
      // Where the putting back was asked for, taken as it is asked for: the notes of the audit log carry it (a private session leaves no word in the log, even when it is over by then).
      const origin = deps.journal.origin();
      return alone(async (): Promise<UndoOutcome> => {
        const held = deps.hold();
        if (held !== null) return { ok: false, reason: 'held', held };
        const batch = deps.journal.latest();
        if (batch === null) return { ok: false, reason: 'nothing' };
        // A yes is for the change that was asked about, which is looked at here, inside the one change at a time, and not when the question was asked: another change (or another
        // question about this one) may have come between, and what would be put back then is a change that nobody was asked about.
        if (batch.id !== batchId) return { ok: false, reason: 'not-the-last' };
        if (signal.aborted) return { ok: false, reason: 'stopped' };
        try {
          if (!deps.roots().some((root) => samePath(root, batch.root))) {
            return { ok: false, reason: 'not-a-folder' };
          }
          const checked = await checkRoot(ops, deps, batch.root, batch.rootReal);
          if (!checked.ok) {
            return {
              ok: false,
              reason: checked.refusal === 'unreadable' ? 'moved' : checked.refusal,
            };
          }
          const folder = win32.basename(batch.root);
          if (
            !note({
              what: 'undo',
              phase: 'begin',
              files: countMoved(batch),
              folder,
              by: USER,
              ...fromPrivate(origin),
            })
          ) {
            return { ok: false, reason: 'no-record' };
          }
          let restored = 0;
          try {
            const undone = await undoBatch(applyEnv, batch, signal);
            restored = undone.restored;
            return { ok: true, ...undone };
          } finally {
            note({
              what: 'undo',
              phase: 'end',
              files: restored,
              folder,
              by: USER,
              ...fromPrivate(origin),
            });
          }
        } catch (error) {
          return { ok: false, reason: 'failed', message: message(error) };
        }
      });
    },
  };
}
