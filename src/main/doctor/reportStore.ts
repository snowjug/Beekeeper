/**
 * Where a saved diagnostic report goes (DO-15): `Documents\Beekeeper\Reports`. A report is a new file and never replaces one; nothing is written through a folder of Beekeeper's that is
 * a link (a junction, which could lead anywhere); and a file that could not be written whole is removed again.
 */
import { lstat, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ReportStore } from '../hive/doctor/ports';

/** How many reports of one name may be there: more is a mistake of something else. */
const MAX_SAME_NAME = 20;

export interface ReportStoreDeps {
  /** The folder of the user's documents, asked at every use. */
  documents: () => string;
  write?: (path: string, text: string) => Promise<void>;
}

export function createReportStore(deps: ReportStoreDeps): ReportStore {
  const folder = (): string => join(deps.documents(), 'Beekeeper', 'Reports');
  const write =
    deps.write ??
    ((path: string, text: string) => writeFile(path, text, { encoding: 'utf8', flag: 'wx' }));
  return {
    folder,
    async save(name, text) {
      const reports = folder();
      await mkdir(reports, { recursive: true });
      for (const part of [join(deps.documents(), 'Beekeeper'), reports]) {
        const found = await lstat(part);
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
        try {
          await write(path, text);
          return path;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue;
          // It is ours: a file that was there would have been refused as one that is there.
          await rm(path, { force: true }).catch(() => undefined);
          throw error;
        }
      }
      throw new Error('There are too many reports of the same name.');
    },
  };
}
