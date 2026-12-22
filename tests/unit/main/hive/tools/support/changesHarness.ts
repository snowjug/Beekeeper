import {
  createFileChanges,
  type AuditNote,
  type FileChanges,
  type HoldReason,
} from '@main/hive/tools/files/changes/engine';
import { createUndoJournal, type UndoJournal } from '@main/hive/tools/files/changes/journal';
import { createPlanStore, type PlanStore } from '@main/hive/tools/files/changes/store';
import type { ChangesDeps } from '@main/hive/tools/compose';
import type { DownloadRule } from '@shared/hive/tools/downloadRules';
import { FakeOps } from './fakeOps';
import { memoryStorage } from './memoryJournal';

export const HOME = 'C:\\Users\\me';
export const DOCUMENTS = `${HOME}\\Documents`;
export const DOWNLOADS = `${HOME}\\Downloads`;
export const PICTURES = `${HOME}\\Pictures`;
export const OWN_DATA = `${HOME}\\AppData\\Roaming\\Beekeeper`;

export const DAY = 24 * 60 * 60 * 1000;
/** Tuesday, November 10 2026, 3:42 PM in the machine's own time zone. */
export const NOW = new Date(2026, 10, 10, 15, 42, 0).getTime();
/** A date that is well in the past, in October. */
export const OCTOBER = new Date(2026, 9, 12, 9, 0, 0).getTime();
export const KB = 1024;

export interface ChangesWorld {
  ops: FakeOps;
  changes: FileChanges;
  plans: PlanStore;
  journal: UndoJournal;
  storage: ReturnType<typeof memoryStorage>;
  clock: { now: number };
  /** A reason to hold, while it is set: what the switch, read-only mode and the permission say. */
  hold: { reason: HoldReason | null };
  privateSession: { on: boolean };
  audits: AuditNote[];
  /** While it is set the audit log cannot be written. */
  auditFails: { on: boolean };
  signal: AbortSignal;
  /** The folders of the user and the protected places, which a test may change between a plan and its apply. */
  roots: string[];
  protectedList: string[];
  /** The rules of the user for Downloads, which a test may change between a plan and its apply. */
  rules: DownloadRule[];
}

export function changesWorld(
  options: {
    ops?: FakeOps;
    roots?: string[];
    rules?: readonly DownloadRule[];
    limits?: { moves?: number; looked?: number; saveEvery?: number };
    /** What writes the notes, in place of a list that keeps them: the adapter of the audit log, to see what it writes. */
    audit?: (note: AuditNote) => boolean;
    /** The wait between the tries that put a file back from the name that it waits under. Default: none. */
    sleep?: (milliseconds: number) => Promise<void>;
  } = {},
): ChangesWorld {
  const ops = options.ops ?? new FakeOps();
  const storage = memoryStorage();
  const clock = { now: NOW };
  const hold: { reason: HoldReason | null } = { reason: null };
  const privateSession = { on: false };
  const audits: AuditNote[] = [];
  const auditFails = { on: false };
  const roots = options.roots ?? [DOCUMENTS, DOWNLOADS, PICTURES];
  const protectedList = [OWN_DATA];
  const rules: DownloadRule[] = [...(options.rules ?? [])];
  let counter = 0;
  const plans = createPlanStore({ now: () => clock.now });
  const journal = createUndoJournal({
    storage: storage.storage,
    isPrivate: () => privateSession.on,
    now: () => clock.now,
  });
  const changes = createFileChanges({
    ops,
    roots: () => roots,
    protectedPaths: () => protectedList,
    plans,
    journal,
    now: () => clock.now,
    newId: () => {
      counter += 1;
      return `id-${String(counter)}`;
    },
    hold: () => hold.reason,
    rules: () => rules,
    sleep: options.sleep ?? (() => Promise.resolve()),
    audit:
      options.audit ??
      ((record) => {
        if (auditFails.on) return false;
        audits.push(record);
        return true;
      }),
    ...(options.limits === undefined ? {} : { limits: options.limits }),
  });
  return {
    ops,
    changes,
    plans,
    journal,
    storage,
    clock,
    hold,
    privateSession,
    audits,
    auditFails,
    signal: new AbortController().signal,
    roots,
    protectedList,
    rules,
  };
}

/** What `createHiveTools` needs for changing files, over a disk in memory and a record in memory. */
export function changesDeps(over: Partial<ChangesDeps> = {}): ChangesDeps {
  return {
    ops: new FakeOps(),
    protectedPaths: () => [OWN_DATA],
    storage: memoryStorage().storage,
    isPrivate: () => false,
    newId: () => 'id-1',
    ...over,
  };
}

/** A Downloads folder as people have one. Returns the identities by name. */
export function messyDownloads(ops: FakeOps): Record<string, string> {
  const at = NOW - 3 * DAY;
  return {
    report: ops.file(`${DOWNLOADS}\\Q3 report.docx`, 48 * KB, at),
    budget: ops.file(`${DOWNLOADS}\\budget.xlsx`, 120 * KB, at),
    photo: ops.file(`${DOWNLOADS}\\holiday.jpg`, 3000 * KB, OCTOBER),
    photo2: ops.file(`${DOWNLOADS}\\cat.png`, 400 * KB, at),
    setup: ops.file(`${DOWNLOADS}\\setup.exe`, 90_000 * KB, at),
    zip: ops.file(`${DOWNLOADS}\\backup.zip`, 5000 * KB, at),
    mystery: ops.file(`${DOWNLOADS}\\mystery.xyz`, 1 * KB, at),
  };
}
