import { describe, expect, it, vi } from 'vitest';
import type { DuplicateRequest } from '@shared/hive/tools/duplicates';
import { SettingsSchema } from '@shared/settings';
import { createHiveTools } from '@main/hive/tools/compose';
import { createDuplicates } from '@main/hive/tools/files/duplicates/engine';
import { makeDuplicatePlan, type DuplicatePlan } from '@main/hive/tools/files/duplicates/plan';
import { changesDeps, DAY, DOWNLOADS, NOW, OWN_DATA } from '../../support/changesHarness';
import { copiesWorld, type CopiesWorld } from '../../support/copiesHarness';
import { fakeSearchPort } from '../../support/fakeSearchPort';
import { Relinked } from '../../support/relinkedOps';

const signal = new AbortController().signal;
const at = (name: string): string => `${DOWNLOADS}\\${name}`;
const REQUEST: DuplicateRequest = {
  folder: 'downloads',
  kinds: [],
  keep: 'original',
  scope: 'copies',
};

async function found(
  world: CopiesWorld,
  request: Partial<DuplicateRequest> = {},
  owner = 'user',
): Promise<DuplicatePlan> {
  const outcome = await world.copies.find({ ...REQUEST, ...request }, owner, signal);
  if (!outcome.ok) throw new Error(outcome.reason);
  return outcome.plan;
}

const removals = (plan: DuplicatePlan): string[] =>
  plan.sets
    .flatMap((set) => set.remove.map((file) => file.path.slice(DOWNLOADS.length + 1)))
    .sort();
const keepers = (plan: DuplicatePlan): string[] =>
  plan.sets.map((set) => set.keeper.path.slice(DOWNLOADS.length + 1)).sort();

/** A folder with a report and two copies of it, a photo and its copy in a folder, and two files that are each the only one of their kind. */
function downloads(world: CopiesWorld): void {
  world.file(at('report.pdf'), 'the report', NOW - 3 * DAY);
  world.file(at('report (1).pdf'), 'the report', NOW - 2 * DAY);
  world.file(at('report - Copy.pdf'), 'the report', NOW - DAY);
  world.file(at('photo.jpg'), 'a picture!', NOW - 3 * DAY);
  world.file(at('Trip\\photo.jpg'), 'a picture!', NOW - 3 * DAY);
  world.file(at('other.pdf'), 'no other one', NOW - DAY);
  world.file(at('same size.pdf'), 'xhe report', NOW - DAY);
}

describe('a search for copies', () => {
  it('keeps the file that is not named as a copy, and offers the copies that say so or lie by it', async () => {
    const world = copiesWorld();
    downloads(world);
    const plan = await found(world);
    expect(keepers(plan)).toEqual(['report.pdf']);
    expect(removals(plan)).toEqual(['report (1).pdf', 'report - Copy.pdf']);
    // The photo at the top is the same as one that was put away: it is another folder's, and no name says copy.
    expect(plan).toMatchObject({ removals: 2, bytes: 20, elsewhere: 1, capped: false });
    expect(plan.sets).toHaveLength(1);
  });

  it('offers every copy when all of them are asked for', async () => {
    const world = copiesWorld();
    downloads(world);
    const plan = await found(world, { scope: 'all' });
    expect(removals(plan)).toEqual(['photo.jpg', 'report (1).pdf', 'report - Copy.pdf']);
    expect(plan).toMatchObject({ removals: 3, elsewhere: 0 });
  });

  it('keeps the newest or the oldest when asked', async () => {
    const world = copiesWorld();
    downloads(world);
    expect(keepers(await found(world, { keep: 'newest' }))).toContain('report - Copy.pdf');
    expect(keepers(await found(world, { keep: 'oldest' }))).toContain('report.pdf');
  });

  it('lists no more removals than a person can read, and says that there are more', async () => {
    const world = copiesWorld({ limits: { removals: 3 } });
    for (const n of [1, 2, 3, 4, 5]) world.file(at(`a (${String(n)}).txt`), 'same bytes');
    const plan = await found(world);
    expect(plan).toMatchObject({ removals: 3, capped: true });
  });

  it('is refused while the feature is off or using files is not allowed, and is made in read-only mode', async () => {
    const world = copiesWorld();
    downloads(world);
    for (const reason of ['off', 'denied'] as const) {
      world.hold.reason = reason;
      expect(await world.copies.find(REQUEST, 'user', signal)).toEqual({
        ok: false,
        reason: 'held',
        held: reason,
      });
    }
    world.hold.reason = 'read-only';
    expect((await world.copies.find(REQUEST, 'user', signal)).ok).toBe(true);
  });

  it('looks only at the folders of the user that are on a fixed drive and not protected', async () => {
    const world = copiesWorld();
    downloads(world);
    expect(await world.copies.find({ ...REQUEST, folder: 'music' }, 'user', signal)).toEqual({
      ok: false,
      reason: 'no-such-folder',
    });
    world.fixed.on = false;
    expect(await world.copies.find(REQUEST, 'user', signal)).toEqual({
      ok: false,
      reason: 'not-fixed',
    });
    const protect = copiesWorld();
    const copies = createDuplicates({
      ...protect.deps,
      protectedPaths: () => [OWN_DATA, DOWNLOADS],
    });
    expect(await copies.find(REQUEST, 'user', signal)).toEqual({ ok: false, reason: 'protected' });
  });

  it('does not so much as resolve a folder that is on a network drive', async () => {
    const world = copiesWorld();
    downloads(world);
    world.ops.remote.add('c:');
    const looks: string[] = [];
    world.ops.onCall = (call, path) => {
      if (path.startsWith(DOWNLOADS)) looks.push(call);
    };
    expect(await world.copies.find(REQUEST, 'user', signal)).toEqual({
      ok: false,
      reason: 'not-local',
    });
    expect(looks).toEqual([]);
  });

  it('writes what nobody has asked for nowhere: the search itself has no line in the log', async () => {
    const world = copiesWorld();
    downloads(world);
    await found(world);
    expect(world.audits).toEqual([]);
  });

  it('has one time for the whole search, which starts before the walk and ends the reading too', async () => {
    const world = copiesWorld();
    downloads(world);
    const time = new AbortController();
    const order: string[] = [];
    world.ops.onCall = (call) => {
      if (call === 'names') order.push('walk');
    };
    const plan = await makeDuplicatePlan(
      {
        ops: world.ops,
        places: { roots: world.deps.roots, protectedPaths: world.deps.protectedPaths },
        hashes: {
          hash: (_path, _limit, read) => {
            // The time of the search runs out in the middle of this read.
            time.abort();
            order.push(`read ended: ${String(read.aborted)}`);
            return Promise.resolve(null);
          },
        },
        now: () => NOW,
        newId: () => 'plan-1',
        deadline: (milliseconds) => {
          order.push(`time of ${String(milliseconds)}`);
          return time.signal;
        },
      },
      REQUEST,
      DOWNLOADS,
      DOWNLOADS,
      false,
      signal,
    );
    expect(order).toEqual(['time of 90000', 'walk', 'walk', 'read ended: true']);
    expect(plan).toMatchObject({ partial: true, unreadable: 0 });
  });
});

describe('a search whose permission is taken back while it goes on', () => {
  it('looks at nothing more, and keeps nothing of what it found, whether it was walking or reading', async () => {
    const world = copiesWorld();
    downloads(world);
    const looks: string[] = [];
    world.ops.onCall = (call, path) => {
      looks.push(`${call} ${path}`);
      if (call === 'names') world.hold.reason = 'off';
    };
    expect(await world.copies.find(REQUEST, 'user', signal)).toEqual({
      ok: false,
      reason: 'held',
      held: 'off',
    });
    expect(looks.filter((look) => look.startsWith('names '))).toEqual([`names ${DOWNLOADS}`]);
    expect(looks.at(-1)).toBe(`names ${DOWNLOADS}`);
  });

  it('reads no other file once Guardian takes file access away, in the composition that the app makes', async () => {
    const world = copiesWorld();
    const settings = SettingsSchema.parse({ tools: { duplicates: true } });
    const reads: string[] = [];
    for (const name of ['a.txt', 'b.txt', 'c.txt']) world.file(at(name), 'same bytes');
    const hive = createHiveTools({
      files: fakeSearchPort({ roots: [DOWNLOADS] }).port,
      settings: () => settings,
      changes: changesDeps({
        ops: world.ops,
        now: () => NOW,
        copies: {
          hashes: {
            hash: (path, limit, stop) => {
              reads.push(path);
              settings.guardian.fileAccess = 'deny';
              return world.hashes.hash(path, limit, stop);
            },
          },
          trash: world.deps.trash,
          isFixed: world.deps.isFixed,
        },
      }),
    });
    expect(await hive.services.duplicates?.find(REQUEST, 'user', signal)).toEqual({
      ok: false,
      reason: 'held',
      held: 'denied',
    });
    expect(reads).toEqual([at('a.txt')]);
    hive.dispose();
  });

  it('is ended by the refresh that the composition is told of a setting that turned', async () => {
    const world = copiesWorld();
    const settings = SettingsSchema.parse({ tools: { duplicates: true } });
    let read: AbortSignal | undefined;
    for (const name of ['a.txt', 'b.txt']) world.file(at(name), 'same bytes');
    const hive = createHiveTools({
      files: fakeSearchPort({ roots: [DOWNLOADS] }).port,
      settings: () => settings,
      changes: changesDeps({
        ops: world.ops,
        now: () => NOW,
        copies: {
          hashes: {
            hash: (_path, _limit, stop) => {
              read = stop;
              return new Promise((resolve) => {
                stop.addEventListener('abort', () => resolve(null), { once: true });
              });
            },
          },
          trash: world.deps.trash,
          isFixed: world.deps.isFixed,
        },
      }),
    });
    const finding = hive.services.duplicates?.find(REQUEST, 'user', signal);
    await vi.waitFor(() => {
      expect(read).toBeDefined();
    });
    settings.tools.duplicates = false;
    hive.refresh();
    expect(await finding).toEqual({ ok: false, reason: 'held', held: 'off' });
    hive.dispose();
  });

  it('ends a read that is going on once it is told that a switch turned, and stays ended when it is turned back', async () => {
    const world = copiesWorld();
    downloads(world);
    let read: AbortSignal | undefined;
    let release = (): void => undefined;
    const suspended = new Promise<void>((resolve) => {
      release = resolve;
    });
    const copies = createDuplicates({
      ...world.deps,
      hashes: {
        hash: async (path, limit, at) => {
          read = at;
          await suspended;
          return world.hashes.hash(path, limit, at);
        },
      },
    });
    const finding = copies.find(REQUEST, 'user', signal);
    await vi.waitFor(() => {
      expect(read).toBeDefined();
    });
    world.hold.reason = 'denied';
    copies.recheck();
    world.hold.reason = null;
    expect(read?.aborted).toBe(true);
    release();
    expect(await finding).toEqual({ ok: false, reason: 'held', held: 'denied' });
    expect(copies.peek('plan-1', 'user')).toBeNull();
  });

  it('ends the read of a removal that is going on as well, and removes nothing', async () => {
    const world = copiesWorld();
    downloads(world);
    const reads: AbortSignal[] = [];
    let release = (): void => undefined;
    const suspended = new Promise<void>((resolve) => {
      release = resolve;
    });
    let waiting = false;
    const copies = createDuplicates({
      ...world.deps,
      hashes: {
        hash: async (path, limit, at) => {
          if (waiting) {
            reads.push(at);
            await suspended;
          }
          return world.hashes.hash(path, limit, at);
        },
      },
    });
    const search = await copies.find(REQUEST, 'user', signal);
    if (!search.ok) throw new Error(search.reason);
    waiting = true;
    const removing = copies.apply(search.plan.id, 'user', signal);
    await vi.waitFor(() => {
      expect(reads).toHaveLength(1);
    });
    world.hold.reason = 'read-only';
    copies.recheck();
    world.hold.reason = null;
    expect(reads[0]?.aborted).toBe(true);
    release();
    expect(await removing).toMatchObject({ removed: 0, stoppedBy: 'hold' });
    expect(world.bin).toEqual([]);
  });

  it('goes on in read-only mode, which changes nothing that a search does', async () => {
    const world = copiesWorld();
    downloads(world);
    world.ops.onCall = () => {
      world.hold.reason = 'read-only';
    };
    expect((await found(world)).removals).toBe(2);
  });
});

describe('the removal of the copies', () => {
  it('counts a removal that is asked for in a private session as private, though its search was not', async () => {
    const world = copiesWorld();
    downloads(world);
    const plan = await found(world);
    world.privateSession.on = true;
    world.trashing.answer = (path) => {
      world.ops.remove(path);
      world.privateSession.on = false;
      world.copies.endPrivateSession();
      return Promise.resolve(true);
    };
    expect(await world.copies.apply(plan.id, 'user', signal)).toMatchObject({ ok: true });
    expect(world.audits.map((note) => note.private)).toEqual([true, true]);
    expect(world.copies.lastRemoval()).toBeNull();
  });

  it('removes nothing, and keeps nothing, when the private session that asked ends before the removal begins', async () => {
    const world = copiesWorld();
    downloads(world);
    world.privateSession.on = true;
    const plan = await found(world);
    world.deps.isFixed = () => {
      world.privateSession.on = false;
      world.copies.endPrivateSession();
      return Promise.resolve(true);
    };
    expect(await world.copies.apply(plan.id, 'user', signal)).toEqual({
      ok: false,
      reason: 'session-ended',
    });
    expect(world.bin).toEqual([]);
    expect(world.audits).toEqual([]);
    expect(world.copies.lastRemoval()).toBeNull();
  });

  it('does not read the file that stays once file access is taken away', async () => {
    const world = copiesWorld();
    downloads(world);
    const plan = await found(world);
    const reads: string[] = [];
    const hash = world.hashes.hash.bind(world.hashes);
    world.hashes.hash = (path, limit, stop) => {
      reads.push(path);
      world.hold.reason = 'denied';
      return hash(path, limit, stop);
    };
    expect(await world.copies.apply(plan.id, 'user', signal)).toMatchObject({
      removed: 0,
      stoppedBy: 'hold',
    });
    expect(reads).toHaveLength(1);
  });

  it('moves exactly the listed copies to the Recycle Bin, keeps a file of every set, and writes numbers before and after', async () => {
    const world = copiesWorld();
    downloads(world);
    const plan = await found(world);
    expect(await world.copies.apply(plan.id, 'user', signal)).toEqual({
      ok: true,
      removed: 2,
      changed: 0,
      failed: 0,
      bytes: 20,
      stoppedBy: null,
    });
    expect([...world.bin].sort()).toEqual([at('report (1).pdf'), at('report - Copy.pdf')]);
    expect(world.ops.has(at('report.pdf'))).toBe(true);
    expect(world.audits).toEqual([
      { what: 'remove', phase: 'begin', files: 2, folder: 'Downloads', by: 'user' },
      { what: 'remove', phase: 'end', files: 2, folder: 'Downloads', by: 'user' },
    ]);
    expect(world.copies.lastRemoval()).toBe(NOW);
    // Once only.
    expect(await world.copies.apply(plan.id, 'user', signal)).toEqual({
      ok: false,
      reason: 'missing',
    });
  });

  it('leaves a copy whose bytes changed though its size and date did not, and one that is not the file that was found', async () => {
    const world = copiesWorld();
    downloads(world);
    const plan = await found(world);
    world.rewrite(at('report (1).pdf'), 'new report');
    world.ops.remove(at('report - Copy.pdf'));
    world.file(at('report - Copy.pdf'), 'the report', NOW - DAY);
    expect(await world.copies.apply(plan.id, 'user', signal)).toMatchObject({
      removed: 0,
      changed: 2,
    });
    expect(world.bin).toEqual([]);
  });

  it('removes nothing of a set whose kept file changed or is gone', async () => {
    const world = copiesWorld();
    downloads(world);
    const plan = await found(world);
    world.rewrite(at('report.pdf'), 'edited now');
    expect(await world.copies.apply(plan.id, 'user', signal)).toMatchObject({ changed: 2 });
    expect(world.bin).toEqual([]);
    const other = copiesWorld();
    downloads(other);
    const second = await found(other);
    other.ops.remove(at('report.pdf'));
    expect(await other.copies.apply(second.id, 'user', signal)).toMatchObject({
      removed: 0,
      changed: 2,
    });
    expect(other.bin).toEqual([]);
  });

  it('looks at the files again after reading them: what changed once it was read is left', async () => {
    const world = copiesWorld();
    world.file(at('a.txt'), 'twin bytes', NOW - 2 * DAY);
    world.file(at('a (1).txt'), 'twin bytes', NOW - DAY);
    const plan = await found(world);
    const reading = world.hashes.hash.bind(world.hashes);
    world.hashes.hash = async (path, limit, stop) => {
      const read = await reading(path, limit, stop);
      // The kept one is read second: the copy that was read is replaced by another file meanwhile.
      if (path === at('a.txt')) world.file(at('a (1).txt'), 'other file', NOW - DAY);
      return read;
    };
    expect(await world.copies.apply(plan.id, 'user', signal)).toMatchObject({
      removed: 0,
      changed: 1,
    });
    expect(world.bin).toEqual([]);
  });

  it('does not read a file that was given up to the cloud since', async () => {
    const world = copiesWorld();
    world.file(at('a.txt'), 'twin bytes');
    world.file(at('a (1).txt'), 'twin bytes');
    const plan = await found(world);
    world.ops.mark(at('a (1).txt'), { placeholder: true });
    let reads = 0;
    world.hashes.hash = () => {
      reads += 1;
      return Promise.resolve('twin bytes');
    };
    expect(await world.copies.apply(plan.id, 'user', signal)).toMatchObject({ changed: 1 });
    expect(reads).toBe(0);
  });

  /** A search and removal over a disk on which a folder can be made a link, with every file read by the hash written down. */
  function relinkedCopies(files: readonly string[]) {
    const ops = new Relinked();
    const world = copiesWorld();
    for (const path of files) ops.file(at(path), 'twin bytes'.length, NOW - DAY);
    const reads: string[] = [];
    const copies = createDuplicates({
      ...world.deps,
      ops,
      hashes: {
        hash: (path) => {
          reads.push(path.slice(DOWNLOADS.length + 1));
          return Promise.resolve('twin bytes');
        },
      },
      trash: {
        trash: (path) => {
          world.bin.push(path);
          return Promise.resolve(true);
        },
      },
    });
    return { ops, world, copies, reads };
  }

  it.each([
    ['the folder of the copy', ['a.txt', 'Sub\\a (1).txt'], []],
    ['the folder of the file that stays', ['Sub\\a.txt', 'a (1).txt'], ['a (1).txt']],
  ])(
    'reads nothing through %s once it is a link to a protected place, and removes nothing',
    async (_what, files, readAfter) => {
      const { ops, world, copies, reads } = relinkedCopies(files);
      const outcome = await copies.find({ ...REQUEST, scope: 'all' }, 'user', signal);
      if (!outcome.ok) throw new Error(outcome.reason);
      expect(outcome.plan.removals).toBe(1);
      reads.length = 0;
      ops.junction(`${DOWNLOADS}\\Sub`, `${OWN_DATA}\\Sub`);
      expect(await copies.apply(outcome.plan.id, 'user', signal)).toMatchObject({
        removed: 0,
        changed: 1,
      });
      expect(reads).toEqual(readAfter);
      expect(world.bin).toEqual([]);
    },
  );

  it('reads nothing through a folder that was made a link while the folder was being looked through', async () => {
    const { ops, copies, reads } = relinkedCopies(['a (1).txt', 'Sub\\a.txt']);
    ops.onCall = (call, path) => {
      if (call === 'facts' && path === at('Sub\\a.txt')) {
        ops.junction(`${DOWNLOADS}\\Sub`, `${OWN_DATA}\\Sub`);
      }
    };
    const outcome = await copies.find({ ...REQUEST, scope: 'all' }, 'user', signal);
    expect(outcome).toMatchObject({ ok: true, plan: { removals: 0, unreadable: 1 } });
    expect(reads).toEqual(['a (1).txt']);
  });

  it('counts what Windows would not put in the Recycle Bin, and never takes it another way', async () => {
    const world = copiesWorld();
    downloads(world);
    const plan = await found(world);
    world.trashing.answer = () => Promise.resolve(false);
    expect(await world.copies.apply(plan.id, 'user', signal)).toMatchObject({
      removed: 0,
      failed: 2,
    });
    expect(world.ops.has(at('report (1).pdf'))).toBe(true);
    expect(world.ops.log).toEqual([]);
    // An answer of yes for a file that is still there is not believed either.
    const again = await found(world);
    world.trashing.answer = () => Promise.resolve(true);
    expect(await world.copies.apply(again.id, 'user', signal)).toMatchObject({
      removed: 0,
      failed: 2,
    });
    expect(world.copies.lastRemoval()).toBeNull();
  });

  it('stops between two files when stopped, or when changing files was turned off', async () => {
    const world = copiesWorld();
    downloads(world);
    const stop = new AbortController();
    let plan = await found(world);
    world.trashing.answer = (path) => {
      world.ops.remove(path);
      stop.abort();
      return Promise.resolve(true);
    };
    expect(await world.copies.apply(plan.id, 'user', stop.signal)).toMatchObject({
      removed: 1,
      stoppedBy: 'stop',
    });
    world.file(at('report (2).pdf'), 'the report');
    plan = await found(world);
    world.trashing.answer = (path) => {
      world.ops.remove(path);
      world.hold.reason = 'read-only';
      return Promise.resolve(true);
    };
    expect(await world.copies.apply(plan.id, 'user', signal)).toMatchObject({
      removed: 1,
      stoppedBy: 'hold',
    });
  });

  it('never takes every file of a set, however two removals of opposite choices run over each other', async () => {
    const world = copiesWorld();
    world.file(at('a.txt'), 'twin bytes', NOW - 2 * DAY);
    world.file(at('b.txt'), 'twin bytes', NOW - DAY);
    const oldest = await found(world, { keep: 'oldest', scope: 'all' });
    const newest = await found(world, { keep: 'newest', scope: 'all' });
    expect([keepers(oldest), keepers(newest)]).toEqual([['a.txt'], ['b.txt']]);
    world.trashing.answer = async (path) => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      world.ops.remove(path);
      return true;
    };
    const done = await Promise.all([
      world.copies.apply(oldest.id, 'user', signal),
      world.copies.apply(newest.id, 'user', signal),
    ]);
    expect(done.map((outcome) => outcome.ok && outcome.removed)).toEqual([1, 0]);
    expect(world.ops.has(at('a.txt'))).toBe(true);
    expect(world.ops.has(at('b.txt'))).toBe(false);
  });

  it('is refused while anything holds changes back, when the log cannot be written, and for another owner', async () => {
    const world = copiesWorld();
    downloads(world);
    const plan = await found(world);
    expect(await world.copies.apply(plan.id, 'task-1', signal)).toEqual({
      ok: false,
      reason: 'not-yours',
    });
    for (const reason of ['off', 'denied', 'read-only'] as const) {
      world.hold.reason = reason;
      expect(await world.copies.apply(plan.id, 'user', signal)).toMatchObject({ held: reason });
    }
    world.hold.reason = null;
    world.auditFails.on = true;
    expect(await world.copies.apply(plan.id, 'user', signal)).toEqual({
      ok: false,
      reason: 'no-record',
    });
    expect(world.bin).toEqual([]);
  });

  it('gives nothing of a private session that ended while the folder was read, though another has begun', async () => {
    const world = copiesWorld();
    downloads(world);
    world.privateSession.on = true;
    const reading = world.hashes.hash.bind(world.hashes);
    world.hashes.hash = (path, limit, stop) => {
      // The session ends and the next begins while a file is read.
      world.copies.endPrivateSession();
      return reading(path, limit, stop);
    };
    expect(await world.copies.find(REQUEST, 'user', signal)).toEqual({
      ok: false,
      reason: 'session-ended',
    });
  });

  it('forgets that copies of a private session were removed when it ends while they are removed', async () => {
    const world = copiesWorld();
    downloads(world);
    world.privateSession.on = true;
    const plan = await found(world);
    world.trashing.answer = (path) => {
      world.ops.remove(path);
      world.copies.endPrivateSession();
      return Promise.resolve(true);
    };
    expect(await world.copies.apply(plan.id, 'user', signal)).toMatchObject({ removed: 2 });
    expect(world.copies.lastRemoval()).toBeNull();
  });

  it('cannot be done once the private session that the search was made in is over', async () => {
    const world = copiesWorld();
    downloads(world);
    world.privateSession.on = true;
    const plan = await found(world);
    world.privateSession.on = false;
    expect(await world.copies.apply(plan.id, 'user', signal)).toEqual({
      ok: false,
      reason: 'session-ended',
    });
    world.privateSession.on = true;
    const second = await found(world);
    expect(await world.copies.apply(second.id, 'user', signal)).toMatchObject({ removed: 2 });
    expect(world.audits.every((note) => note.private === true)).toBe(true);
    world.copies.endPrivateSession();
    expect(world.copies.lastRemoval()).toBeNull();
  });
});
