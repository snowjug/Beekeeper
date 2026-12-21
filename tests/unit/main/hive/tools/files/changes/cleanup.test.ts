import { describe, expect, it } from 'vitest';
import {
  changesWorld,
  DOWNLOADS,
  KB,
  OCTOBER,
  OWN_DATA,
  type ChangesWorld,
} from '../../support/changesHarness';
import { Relinked } from '../../support/relinkedOps';

async function planFor(world: ChangesWorld) {
  const result = await world.changes.plan(
    { folder: 'downloads', strategy: 'kind-and-month' },
    'user',
    world.signal,
  );
  if (!result.ok) throw new Error(`no plan: ${result.reason}`);
  return result.plan;
}

const rmdirs = (ops: Relinked) => ops.log.filter((line) => line.startsWith('rmdir '));

describe('the folders that a sorting made, looked at the whole way before each is taken away or made in', () => {
  it('takes away no folder that is behind a link that took the place of the folder above it after the first file was moved', async () => {
    const ops = new Relinked();
    const world = changesWorld({ ops });
    ops.file(`${DOWNLOADS}\\a.jpg`, KB, OCTOBER);
    ops.file(`${DOWNLOADS}\\b.pdf`, KB, OCTOBER);
    const plan = await planFor(world);
    ops.afterMove = () => {
      ops.afterMove = null;
      // Documents was made for the second file and holds nothing yet: it is made a link to a place that Guardian protects.
      ops.junction(`${DOWNLOADS}\\Documents`, `${OWN_DATA}\\Documents`);
    };
    const result = await world.changes.apply(plan.id, 'user', world.signal);
    expect(result).toMatchObject({ ok: true, moved: 1, skipped: 1, stoppedBy: null });
    expect(rmdirs(ops)).toEqual([]);
    expect(ops.has(`${DOWNLOADS}\\Documents\\2026-10`)).toBe(true);
    expect(world.storage.state.file.batches[0]?.madeFolders).toEqual([
      `${DOWNLOADS}\\Images`,
      `${DOWNLOADS}\\Images\\2026-10`,
      `${DOWNLOADS}\\Documents`,
      `${DOWNLOADS}\\Documents\\2026-10`,
    ]);
  });

  it('still takes away what it made and nothing was put in, when every folder on the way is what it was', async () => {
    const ops = new Relinked();
    const world = changesWorld({ ops });
    const busy = `${DOWNLOADS}\\a.pdf`;
    ops.file(busy, KB, OCTOBER);
    ops.held.add(ops.key(busy));
    const plan = await planFor(world);
    const result = await world.changes.apply(plan.id, 'user', world.signal);
    expect(result).toMatchObject({ ok: true, moved: 0, failed: 1 });
    expect(rmdirs(ops)).toEqual([
      `rmdir ${DOWNLOADS}\\Documents\\2026-10`,
      `rmdir ${DOWNLOADS}\\Documents`,
    ]);
    expect(world.storage.state.file.batches[0]?.madeFolders).toEqual([]);
  });

  it('makes no folder inside one that was made a link a moment after it was looked at, and looks no more at the file that was to go there', async () => {
    const ops = new Relinked();
    const world = changesWorld({ ops });
    const source = `${DOWNLOADS}\\b.pdf`;
    ops.file(source, KB, OCTOBER);
    const plan = await planFor(world);
    let swapped = false;
    let looks = 0;
    ops.onCall = (call, path) => {
      if (call === 'facts' && path === source) looks += 1;
      // The first look at where the protected place really is, once Documents is there, is in the look at Documents itself: after it, the folder is swapped.
      if (
        call === 'realpath' &&
        path === OWN_DATA &&
        !swapped &&
        ops.has(`${DOWNLOADS}\\Documents`)
      ) {
        swapped = true;
        ops.junction(`${DOWNLOADS}\\Documents`, `${OWN_DATA}\\Documents`);
      }
    };
    const result = await world.changes.apply(plan.id, 'user', world.signal);
    expect(swapped).toBe(true);
    expect(result).toMatchObject({ ok: true, moved: 0, skipped: 1 });
    // The folder above was made, and nothing was made through it.
    expect(ops.log).toEqual([`mkdir ${DOWNLOADS}\\Documents`]);
    expect(ops.has(`${DOWNLOADS}\\Documents\\2026-10`)).toBe(false);
    // Once, before the record was written: the folder was found to be no place for the file, and it was not looked at again.
    expect(looks).toBe(1);
  });

  it('takes away what it made and nothing was put in, in a folder that is reached through a link, where each folder is really somewhere else', async () => {
    const ops = new Relinked();
    ops.rebase(DOWNLOADS, 'D:\\Data\\Downloads');
    const world = changesWorld({ ops });
    const busy = `${DOWNLOADS}\\a.pdf`;
    ops.file(busy, KB, OCTOBER);
    ops.held.add(ops.key(busy));
    const plan = await planFor(world);
    expect(plan.rootReal).toBe('D:\\Data\\Downloads');
    const result = await world.changes.apply(plan.id, 'user', world.signal);
    expect(result).toMatchObject({ ok: true, moved: 0, failed: 1 });
    expect(rmdirs(ops)).toEqual([
      `rmdir ${DOWNLOADS}\\Documents\\2026-10`,
      `rmdir ${DOWNLOADS}\\Documents`,
    ]);
  });

  it('tells that the disk failed when it does while it tidies up, and still writes the record of what was done', async () => {
    const ops = new Relinked();
    const world = changesWorld({ ops });
    const busy = `${DOWNLOADS}\\a.pdf`;
    ops.file(busy, KB, OCTOBER);
    ops.held.add(ops.key(busy));
    const plan = await planFor(world);
    let tidying = false;
    ops.onCall = (call, path) => {
      if (call === 'move') tidying = true;
      if (tidying && call === 'facts' && path.startsWith(`${DOWNLOADS}\\Documents`)) {
        throw new Error('the disk fell off the table');
      }
    };
    const result = await world.changes.apply(plan.id, 'user', world.signal);
    expect(result).toMatchObject({
      ok: false,
      reason: 'failed',
      message: 'the disk fell off the table',
    });
    expect(world.storage.state.file.batches[0]?.state).toBe('done');
    expect(world.storage.state.file.batches[0]?.moves.map((move) => move.state)).toEqual([
      'failed',
    ]);
  });

  it('goes on to take away the folders that are what they were when one is not', async () => {
    const ops = new Relinked();
    const world = changesWorld({ ops });
    const picture = `${DOWNLOADS}\\a.jpg`;
    const document = `${DOWNLOADS}\\b.pdf`;
    ops.file(picture, KB, OCTOBER);
    ops.file(document, KB, OCTOBER);
    ops.held.add(ops.key(picture));
    ops.held.add(ops.key(document));
    const plan = await planFor(world);
    ops.onCall = (call, path) => {
      // The last of the two moves is tried: after it, the folder of the document is made a link.
      if (call === 'move' && path === document) {
        ops.onCall = null;
        ops.junction(`${DOWNLOADS}\\Documents`, `${OWN_DATA}\\Documents`);
      }
    };
    const result = await world.changes.apply(plan.id, 'user', world.signal);
    expect(result).toMatchObject({ ok: true, moved: 0, failed: 2 });
    // The folders of the pictures were made for nothing and are taken away; the ones that are behind the link are not, and are still in the record.
    expect(rmdirs(ops)).toEqual([
      `rmdir ${DOWNLOADS}\\Images\\2026-10`,
      `rmdir ${DOWNLOADS}\\Images`,
    ]);
    expect(world.storage.state.file.batches[0]?.madeFolders).toEqual([
      `${DOWNLOADS}\\Documents`,
      `${DOWNLOADS}\\Documents\\2026-10`,
    ]);
  });
});
