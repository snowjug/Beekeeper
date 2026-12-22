/**
 * Where a saved diagnostic report goes (DO-15): `Documents\Beekeeper\Reports`. A report is a new file and never replaces one; nothing is written through a folder of Beekeeper's that is
 * a link (a junction, which could lead anywhere); and nothing stays of a report that could not be written whole, or that was no longer to be written: the one who asked is asked again
 * right before the file is made and once it is written (c-sec 075047 F1), since the folder is looked at first and a stop or read-only mode can come meanwhile.
 */
import { lstat, mkdir, open, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { ReportStore } from '../hive/doctor/ports';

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
  files?: ReportFiles;
}

export function createReportStore(deps: ReportStoreDeps): ReportStore {
  const folder = (): string => join(deps.documents(), 'Beekeeper', 'Reports');
  const files = deps.files ?? DISK_REPORT_FILES;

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
      await files.remove(path).catch(() => undefined);
      throw error;
    }
  }

  return {
    folder,
    async save(name, text, guard) {
      const mayWrite = async (): Promise<boolean> =>
        !guard.signal.aborted && (await guard.mayWrite()) && !guard.signal.aborted;
      if (!(await mayWrite())) return null;
      const reports = folder();
      await files.mkdir(reports);
      for (const part of [join(deps.documents(), 'Beekeeper'), reports]) {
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
          if (guard.signal.aborted) return null;
          throw error;
        }
        if (!(await mayWrite())) {
          await files.remove(path);
          return null;
        }
        return path;
      }
      throw new Error('There are too many reports of the same name.');
    },
  };
}
