/**
 * A disk in memory whose files have contents, with hashes of them and a Recycle Bin that only moves a file out of the disk, for the tests of finding and removing copies.
 */
import { createDuplicates, type DuplicatesDeps } from '@main/hive/tools/files/duplicates/engine';
import type { HashPort } from '@main/hive/tools/files/duplicates/group';
import type { AuditNote, HoldReason } from '@main/hive/tools/files/changes/engine';
import { createOneAtATime } from '@main/hive/tools/files/oneAtATime';
import { DAY, DOCUMENTS, DOWNLOADS, NOW, OWN_DATA, PICTURES } from './changesHarness';
import { FakeOps } from './fakeOps';

export interface CopiesWorld {
  ops: FakeOps;
  /** Makes a file with this content (its size is the length of it), and returns its identity. */
  file: (path: string, content: string, modifiedAt?: number) => string;
  /** Changes what a file holds and nothing else of it: its size and date stay. */
  rewrite: (path: string, content: string) => void;
  hashes: HashPort;
  bin: string[];
  /** What `trash` answers, when a test says: by default the file goes to the bin. */
  trashing: { answer: ((path: string) => Promise<boolean>) | null };
  hold: { reason: HoldReason | null };
  privateSession: { on: boolean };
  fixed: { on: boolean };
  audits: AuditNote[];
  auditFails: { on: boolean };
  clock: { now: number };
  deps: DuplicatesDeps;
  copies: ReturnType<typeof createDuplicates>;
}

export function copiesWorld(options: { limits?: DuplicatesDeps['limits'] } = {}): CopiesWorld {
  const ops = new FakeOps();
  for (const root of [DOCUMENTS, DOWNLOADS, PICTURES]) ops.folder(root);
  const contents = new Map<string, string>();
  const bin: string[] = [];
  const trashing: CopiesWorld['trashing'] = { answer: null };
  const hold: CopiesWorld['hold'] = { reason: null };
  const privateSession = { on: false };
  const fixed = { on: true };
  const audits: AuditNote[] = [];
  const auditFails = { on: false };
  const clock = { now: NOW };
  const hashes: HashPort = {
    hash: (path, limit) => {
      const content = ops.has(path) ? contents.get(ops.idOf(path) ?? '') : undefined;
      if (content === undefined) return Promise.resolve(null);
      return Promise.resolve(limit === null ? content : content.slice(0, limit));
    },
  };
  let counter = 0;
  const deps: DuplicatesDeps = {
    ops,
    hashes,
    trash: {
      trash: async (path) => {
        if (trashing.answer !== null) return trashing.answer(path);
        if (!ops.has(path)) return false;
        bin.push(path);
        ops.remove(path);
        return true;
      },
    },
    isFixed: () => Promise.resolve(fixed.on),
    roots: () => [DOCUMENTS, DOWNLOADS, PICTURES],
    protectedPaths: () => [OWN_DATA],
    now: () => clock.now,
    newId: () => {
      counter += 1;
      return `plan-${String(counter)}`;
    },
    hold: () => hold.reason,
    isPrivate: () => privateSession.on,
    audit: (note) => {
      if (auditFails.on) return false;
      audits.push(note);
      return true;
    },
    oneAtATime: createOneAtATime(),
    ...(options.limits === undefined ? {} : { limits: options.limits }),
  };
  return {
    ops,
    file: (path, content, modifiedAt = NOW - DAY) => {
      const id = ops.file(path, content.length, modifiedAt);
      contents.set(id, content);
      return id;
    },
    rewrite: (path, content) => {
      contents.set(ops.idOf(path) ?? '', content);
    },
    hashes,
    bin,
    trashing,
    hold,
    privateSession,
    fixed,
    audits,
    auditFails,
    clock,
    deps,
    copies: createDuplicates(deps),
  };
}
