import { dirname } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as NodeFs from 'node:fs';
import type * as NodeFsPromises from 'node:fs/promises';
import { createFileChanges } from '@main/hive/tools/files/changes/engine';
import {
  createUndoJournal,
  emptyJournal,
  parseJournalFile,
} from '@main/hive/tools/files/changes/journal';
import { createPlanStore } from '@main/hive/tools/files/changes/store';
import type { JournalFile } from '@main/hive/tools/files/changes/types';
import { MovedButNotFlushed, type DurableMoveSource } from '@main/system/win32Move';
import { DAY, DOWNLOADS, KB, NOW, OWN_DATA } from '../hive/tools/support/changesHarness';
import { FakeOps } from '../hive/tools/support/fakeOps';

// c-win 160947 F3 (P1): the record of what is about to be moved is written ahead of the first move, so it has to be on the disk, not only in the cache of Windows, when it says so. The file
// system is faked here (nothing is written): what is looked at is what is asked of it, and in what order.

const disk = vi.hoisted(() => ({
  /** What was asked of the disk, in order. */
  calls: [] as string[],
  /** The flush of the bytes of a file, or of a folder, fails. */
  syncFails: false,
}));

vi.mock('node:fs', async (original) => ({
  ...(await original<typeof NodeFs>()),
  mkdirSync: () => undefined,
  rmSync: () => undefined,
  readFileSync: () => {
    throw Object.assign(new Error('no such file'), { code: 'ENOENT' });
  },
}));

vi.mock('node:fs/promises', async (original) => ({
  ...(await original<typeof NodeFsPromises>()),
  open: (path: string, flags: string) => {
    disk.calls.push(`open ${flags} ${path}`);
    return Promise.resolve({
      writeFile: () => {
        disk.calls.push(`write ${path}`);
        return Promise.resolve();
      },
      sync: () => {
        disk.calls.push(`sync ${path}`);
        return disk.syncFails
          ? Promise.reject(Object.assign(new Error('the disk would not flush'), { code: 'EIO' }))
          : Promise.resolve();
      },
      close: () => {
        disk.calls.push(`close ${path}`);
        return Promise.resolve();
      },
    });
  },
  writeFile: (path: string) => {
    disk.calls.push(`writeFile ${path}`);
    return Promise.resolve();
  },
  rename: (from: string, to: string) => {
    disk.calls.push(`rename ${from} > ${to}`);
    return Promise.resolve();
  },
}));

const { JsonStore } = await import('@main/services/jsonStore');

const FILE = '/nowhere/file-changes.json';
const TEMP = `${FILE}.tmp`;

/** A move that is on the disk when it returns, which may fail to be. */
function durableMove(fails: () => Error | null = () => null): DurableMoveSource {
  return () =>
    Promise.resolve((from: string, to: string) => {
      disk.calls.push(`durable move ${from} > ${to}`);
      const failure = fails();
      if (failure !== null) throw failure;
      return 'flushed' as const;
    });
}

const journalStore = (move: DurableMoveSource | undefined) =>
  new JsonStore<JournalFile>({
    filePath: FILE,
    defaults: emptyJournal,
    parse: parseJournalFile,
    debounceMs: 60_000,
    retryMs: 60_000,
    durable: { move },
  });

/** The engine over that store, with one file of Downloads to sort. */
async function engineOver(store: ReturnType<typeof journalStore>) {
  const ops = new FakeOps();
  ops.file(`${DOWNLOADS}\\report.pdf`, KB, NOW - DAY);
  ops.onCall = (call) => {
    if (call === 'move') disk.calls.push('move of a file of the user');
  };
  let ids = 0;
  const changes = createFileChanges({
    ops,
    roots: () => [DOWNLOADS],
    protectedPaths: () => [OWN_DATA],
    plans: createPlanStore({ now: () => NOW }),
    journal: createUndoJournal({ storage: store, isPrivate: () => false, now: () => NOW }),
    now: () => NOW,
    newId: () => `id-${String((ids += 1))}`,
    hold: () => null,
  });
  const signal = new AbortController().signal;
  const planned = await changes.plan({ folder: 'downloads', strategy: 'kind' }, 'user', signal);
  if (!planned.ok) throw new Error(planned.reason);
  return { ops, apply: () => changes.apply(planned.plan.id, 'user', signal) };
}

beforeEach(() => {
  disk.calls.length = 0;
  disk.syncFails = false;
});

describe('a JsonStore that must be on the disk when it says so', () => {
  it('flushes the bytes, then puts the file in place by the move that is on the disk when it returns, before it says that it is written', async () => {
    const store = journalStore(durableMove());
    store.update((file) => file);
    expect(await store.flush()).toBe(true);
    expect(disk.calls).toEqual([
      `open w ${TEMP}`,
      `write ${TEMP}`,
      `sync ${TEMP}`,
      `close ${TEMP}`,
      `durable move ${TEMP} > ${FILE}`,
    ]);
  });

  it('renames and then flushes the folder, or the file on Windows, where there is no such move', async () => {
    const store = journalStore(undefined);
    store.update((file) => file);
    expect(await store.flush()).toBe(true);
    const flushed = process.platform === 'win32' ? FILE : dirname(FILE);
    expect(disk.calls.slice(3, 5)).toEqual([`close ${TEMP}`, `rename ${TEMP} > ${FILE}`]);
    expect(disk.calls.slice(5)).toEqual([
      `open ${process.platform === 'win32' ? 'r+' : 'r'} ${flushed}`,
      `sync ${flushed}`,
      `close ${flushed}`,
    ]);
  });

  it('says that it was not written when the move was made and is not known to be on the disk, and does not make the move again', async () => {
    const store = journalStore(
      durableMove(() => new MovedButNotFlushed('EPERM', 'the folder could not be flushed')),
    );
    store.update((file) => file);
    expect(await store.flush()).toBe(false);
    expect(disk.calls.filter((call) => call.startsWith('durable move'))).toHaveLength(1);
  });
});

describe('the record of a change of files, written ahead of the first move', () => {
  it('is on the disk before the first file is moved', async () => {
    const { apply } = await engineOver(journalStore(durableMove()));
    expect(await apply()).toMatchObject({ ok: true, moved: 1 });
    const first = disk.calls.indexOf('move of a file of the user');
    expect(disk.calls.slice(0, first)).toContain(`sync ${TEMP}`);
    expect(disk.calls.slice(0, first)).toContain(`durable move ${TEMP} > ${FILE}`);
  });

  it.each(['the bytes cannot be flushed', 'the move cannot be made to be on the disk'])(
    'lets no file be moved when %s',
    async (what) => {
      disk.syncFails = what === 'the bytes cannot be flushed';
      const failure = new MovedButNotFlushed('EIO', 'the folder could not be flushed');
      const { ops, apply } = await engineOver(
        journalStore(durableMove(() => (disk.syncFails ? null : failure))),
      );
      expect(await apply()).toEqual({ ok: false, reason: 'no-record' });
      expect(ops.log).toEqual([]);
      expect(disk.calls).not.toContain('move of a file of the user');
    },
  );
});
