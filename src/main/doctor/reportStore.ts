/**
 * Where a saved diagnostic report goes (DO-15): `Documents\Beekeeper\Reports`. A report is a new file and never replaces one; nothing is written through a folder of Beekeeper's that is
 * a link (a junction, which could lead anywhere); and nothing stays of a report that could not be written whole, or that was no longer to be written: the one who asked is asked again
 * right before the file is made and once it is written (c-sec 075047 F1), since the folder is looked at first and a stop or read-only mode can come meanwhile.
 */
import { lstat, mkdir, open, readlink, rm } from 'node:fs/promises';
import { basename, dirname, join, win32 } from 'node:path';
import { ReportStays, type ReportStore } from '../hive/doctor/ports';
import { leadsAway } from '../hive/files/disk';
import type { DrivePort } from '../system/drives';

/** How many reports of one name may be there: more is a mistake of something else. */
const MAX_SAME_NAME = 20;

/** A new report file that is open. */
export interface ReportFile {
  write(text: string, signal: AbortSignal): Promise<void>;
  close(): Promise<void>;
}

/** The file system as the store uses it, given in so that a test can make happen what may happen while it is at work. */
export interface ReportFiles {
  mkdir(path: string): Promise<void>;
  lstat(path: string): Promise<{ isDirectory(): boolean; isSymbolicLink(): boolean }>;
  /** Makes a new, empty file and never takes one that is there: rejects with EEXIST then. */
  create(path: string): Promise<ReportFile>;
  remove(path: string): Promise<void>;
}

export const DISK_REPORT_FILES: ReportFiles = {
  async mkdir(path) {
    await mkdir(path, { recursive: true });
  },
  lstat: (path) => lstat(path),
  async create(path) {
    const handle = await open(path, 'wx');
    return {
      write: (text, signal) => handle.writeFile(text, { encoding: 'utf8', signal }),
      close: () => handle.close(),
    };
  },
  remove: (path) => rm(path, { force: true }),
};

export interface ReportStoreDeps {
  /** The folder of the user's documents, asked at every use. */
  documents: () => string;
  /**
   * The same folder as Windows has it now, or null when it cannot be told: Electron asks Windows once and keeps the answer while it runs, so a folder moved since (to OneDrive, to
   * another drive) is learnt from here, at each check of the doctor. A report goes to the folder that the question about it named.
   */
  current?: (signal?: AbortSignal) => Promise<string | null>;
  files?: ReportFiles;
  /** What kind of drive a root is, so that a mapped network drive is said to be one (c-win 085514 F2). */
  drives?: DrivePort;
  /** Where a link leads, to see whether Documents is reached through one that goes to a share. */
  readLink?: (path: string) => Promise<unknown>;
  sleep?: (milliseconds: number) => Promise<void>;
}

/** Windows holds a new file for a moment while an antivirus or OneDrive reads it: the waits grow, to about a second in all, as the sealed documents wait. */
const RETRY_DELAYS_MS = [20, 40, 80, 160, 320, 320] as const;
const RETRYABLE = new Set(['EPERM', 'EBUSY', 'EACCES']);

/** Settles when the signal aborts, which it may have done already; `dispose` takes the listener off again, since a task's signal outlives many looks (c-adv 013933 F1). */
function stopped(signal: AbortSignal): { promise: Promise<void>; dispose: () => void } {
  let listener = (): void => undefined;
  const promise = new Promise<void>((resolve) => {
    if (signal.aborted) resolve();
    else {
      listener = () => resolve();
      signal.addEventListener('abort', listener, { once: true });
    }
  });
  return { promise, dispose: () => signal.removeEventListener('abort', listener) };
}

export function createReportStore(deps: ReportStoreDeps): ReportStore {
  // Where Documents is: as Windows said it at the last check, or else as Electron has it.
  let moved: string | null = null;
  const folder = (): string => join(moved ?? deps.documents(), 'Beekeeper', 'Reports');
  const files = deps.files ?? DISK_REPORT_FILES;
  const sleep =
    deps.sleep ?? ((milliseconds) => new Promise<void>((done) => setTimeout(done, milliseconds)));
  // Whether each folder that reports have had is on a network drive, or is reached by a link that leads to one (or to somewhere that cannot be told): looked at the start and
  // at each check, since the question about a report is asked at once. 'unknown' when Windows cannot say what drive it is on. Never rejects: what Windows cannot say now is
  // left as it was known.
  const network = new Map<string, boolean | 'unknown'>();
  // Those that a link leads into OneDrive, which the path itself does not show (c-sec 224812 F1).
  const synced = new Set<string>();
  // The number of the look that last said something of each folder, so that what an older one reads late says nothing about it (c-adv 235622 F1). One that a stop ended says
  // nothing, and so holds nothing back (c-cor 003640 F2).
  const said = new Map<string, number>();
  const learnDrive = async (
    number: number,
    documents?: string,
    signal?: AbortSignal,
  ): Promise<void> => {
    const { drives } = deps;
    if (drives === undefined) return;
    try {
      const reports = join(documents ?? moved ?? deps.documents(), 'Beekeeper', 'Reports');
      const kind = await drives.kindOf(win32.parse(reports).root);
      let oneDrive = false;
      const follow = async (path: string): Promise<unknown> => {
        signal?.throwIfAborted();
        const target = await (deps.readLink ?? readlink)(path);
        oneDrive ||= typeof target === 'string' && /onedrive/i.test(target);
        return target;
      };
      // Links are followed only from a disk of this PC, and only by what is read of each: nothing on a share is asked (the security review of the phase gate).
      const remote =
        kind === 'local'
          ? await leadsAway(reports, follow, drives)
          : kind === 'remote'
            ? true
            : 'unknown';
      // What a newer look, or a stop, has overtaken is not taken.
      if (signal?.aborted === true || (said.get(reports) ?? 0) > number) return;
      said.set(reports, number);
      network.set(reports, remote);
      if (oneDrive) synced.add(reports);
      else synced.delete(reports);
    } catch {
      // Windows cannot say where Documents is, or what its drive is: nothing is learnt, and a check goes on.
    }
  };
  void learnDrive(0);
  // Numbered, so that a look that answers late does not put back a folder that a later one saw moved.
  let looks = 0;
  let taken = 0;
  const look = async (signal?: AbortSignal): Promise<void> => {
    const number = (looks += 1);
    const work = (async () => {
      const now = deps.current === undefined ? null : await deps.current(signal).catch(() => null);
      // The drive of a folder that moved is known before the folder is taken, so that no question names a folder whose drive is not known.
      await learnDrive(number, now ?? undefined, signal);
      if (now !== null && number > taken && signal?.aborted !== true) {
        moved = now;
        taken = number;
      }
    })();
    // A stop ends the wait wherever the look is; what it reads after that is not taken (c-adv 235622 F3).
    if (signal === undefined) return work;
    const stop = stopped(signal);
    try {
      await Promise.race([work, stop.promise]);
    } finally {
      stop.dispose();
    }
  };

  /** Removes a file of the store, again while Windows holds it; a file that stays is told, never taken for one that is gone (c-sec 094625 F1, c-win 085514 F1). */
  async function remove(path: string): Promise<void> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        await files.remove(path);
        return;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code ?? '';
        const delay = RETRY_DELAYS_MS[attempt];
        if (!RETRYABLE.has(code) || delay === undefined) throw new ReportStays(basename(path));
        await sleep(delay);
      }
    }
  }

  /** Writes the file that was just made, and leaves nothing of it when it could not be written whole. */
  async function fill(
    file: ReportFile,
    path: string,
    text: string,
    signal: AbortSignal,
  ): Promise<void> {
    try {
      await file.write(text, signal);
      await file.close();
    } catch (error) {
      await file.close().catch(() => undefined);
      await remove(path);
      throw error;
    }
  }

  return {
    folder,
    look,
    remote: () => network.get(folder()) ?? false,
    synced: () => synced.has(folder()),
    async save(name, text, guard, planned) {
      const mayWrite = async (): Promise<boolean> =>
        !guard.signal.aborted && (await guard.mayWrite()) && !guard.signal.aborted;
      if (!(await mayWrite())) return null;
      const reports = planned ?? folder();
      // Each folder is looked at before anything is made in it, so that nothing is made through a link (c-win 085514 F3).
      for (const part of [dirname(reports), reports]) {
        await files.mkdir(part);
        const found = await files.lstat(part);
        if (found.isSymbolicLink() || !found.isDirectory()) {
          throw new Error(
            'The folder of the reports is a link, so nothing was written through it.',
          );
        }
      }
      for (let number = 1; number <= MAX_SAME_NAME; number += 1) {
        const path = join(
          reports,
          number === 1 ? name : name.replace(/\.md$/, ` (${number.toString()}).md`),
        );
        if (!(await mayWrite())) return null;
        let file: ReportFile;
        try {
          file = await files.create(path);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue;
          throw error;
        }
        // The file is ours from here on: it was made just now, so that no file that was there before is ever removed.
        try {
          await fill(file, path, text, guard.signal);
        } catch (error) {
          if (guard.signal.aborted && !(error instanceof ReportStays)) return null;
          throw error;
        }
        if (!(await mayWrite())) {
          await remove(path);
          return null;
        }
        return path;
      }
      throw new Error('There are too many reports of the same name.');
    },
  };
}
