import { randomBytes } from 'node:crypto';
import { canonicalJson } from '@shared/hive/workflow';
import { createDiskWorkflowFiles } from '@main/workflows/diskFiles';
import { WorkflowFile } from '@main/workflows/file';
import type { WorkflowFiles } from '@main/workflows/ports';
import type { Random } from '../../support/property';
import { DIR, type FakeFs } from './fakeFs';
import { idOf, NOW, PageStore, rawWorkflow, sha256 } from './support';

/** The real file and the real store over some files: what `app.ts` puts together, with the ids that it makes. */
export function openStore(files: WorkflowFiles) {
  const mode = { enabled: true, isPrivate: false };
  const clock = { at: NOW };
  const pauses: number[] = [];
  const changes: string[][] = [];
  const file = new WorkflowFile({
    files,
    sha256,
    pause: (ms) => {
      pauses.push(ms);
    },
  });
  const store: PageStore = new PageStore({
    file,
    sha256,
    newId: () => randomBytes(12).toString('base64url'),
    now: () => clock.at,
    enabled: () => mode.enabled,
    isPrivate: () => mode.isPrivate,
    changed: () => {
      changes.push(store.list().map((one) => one.name));
    },
  });
  return { store, file, mode, clock, pauses, changes };
}

/** What the clock of a test that uses `adapterOver` says in the names of a copy and of a file that is put aside: the tests make two of them in the same second, and in the same millisecond. */
export const COPY_SECOND = '2023-11-14T22-13-20Z';
export const copyOf = (n: number, name = 'workflows.json'): string =>
  `${name}.${COPY_SECOND}-${n}.bak`;
export const asideOf = (n: number): string => `workflows.json.2023-11-14T22-13-20-000Z-${n}.old`;

/** The record of workflow n as the file holds it. */
export const rawRecord = (n: number): Record<string, unknown> => ({
  id: idOf(n),
  createdAt: NOW,
  updatedAt: NOW,
  workflow: rawWorkflow(n),
});

/** The real adapter over a fake file system, with a clock that is stopped (so that what is made twice is made in the same second) and a source of bytes that never gives the same name twice. */
export function adapterOver(
  fs: FakeFs,
  options: { sleep?: (ms: number) => Promise<void> } = {},
): WorkflowFiles {
  let draws = 0;
  return createDiskWorkflowFiles(DIR, {
    fs,
    sleep: options.sleep ?? (() => Promise.resolve()),
    random: (bytes) => {
      draws += 1;
      return new Uint8Array(bytes).map((_unused, at) => (draws >> (8 * at)) & 255);
    },
    now: () => NOW,
    platform: 'linux',
  });
}

/** What a file that has records that cannot be read holds: its text, the numbers of the workflows that can be read (in the order of the file) with their records, and how many records cannot be. */
export interface LeftOutFile {
  text: string;
  kept: number[];
  keptRaw: Array<Record<string, unknown>>;
  dropped: number;
}

/**
 * A file with records of every kind that cannot be read (an id that is not one, an id that an earlier record has, a workflow that is not valid, a record that is not an object, one with a field too
 * many or too few, a time that is not one) among some that can, and sometimes more than the 100 that are kept: the ones past them are left out and counted too. `leave` says that there is at least
 * one record that cannot be read, which is what the file of a test that needs one is.
 */
export function leftOutFile(
  random: Random,
  options: { pastTheLimit?: boolean; leave?: boolean } = {},
): LeftOutFile {
  const items: unknown[] = [];
  const kept: number[] = [];
  const keptRaw: Array<Record<string, unknown>> = [];
  let next = 1;
  const keep = (): void => {
    const record = rawRecord(next);
    items.push(record);
    kept.push(next);
    keptRaw.push(record);
    next += 1;
  };
  const leave = (): void => {
    const kind = random.int(0, kept.length > 0 ? 6 : 5);
    const record = rawRecord(next);
    if (kind === 0) {
      items.push({ ...record, id: random.pick(['short', 'has a blank', 'x'.repeat(41), '']) });
    } else if (kind === 1) {
      items.push({
        ...record,
        workflow: random.pick([
          { not: 'a workflow' },
          null,
          7,
          rawWorkflow(next, (draft) => {
            draft['steps'] = [];
          }),
        ]),
      });
    } else if (kind === 2) {
      items.push(random.pick([7, null, 'text', [], true]));
    } else if (kind === 3) {
      items.push({ ...record, extra: 1 });
    } else if (kind === 4) {
      const short = { ...record };
      delete short['updatedAt'];
      items.push(short);
    } else if (kind === 5) {
      items.push({ ...record, createdAt: random.pick([-1, 1.5]) });
    } else {
      items.push(rawRecord(random.pick(kept)));
    }
  };
  const total = random.int(2, 9);
  for (let at = 0; at < total; at += 1) {
    if (random.chance(options.leave === false ? 0 : 0.5)) leave();
    else keep();
  }
  if (options.pastTheLimit === true) {
    while (kept.length < 100) keep();
    for (let extra = random.int(1, 3); extra > 0; extra -= 1) {
      items.push(rawRecord(next));
      next += 1;
    }
  }
  if (options.leave !== false && items.length === kept.length) leave();
  return {
    text: canonicalJson({ version: 1, records: items }),
    kept,
    keptRaw,
    dropped: items.length - kept.length,
  };
}
