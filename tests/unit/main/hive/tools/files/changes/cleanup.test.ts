import { describe, expect, it, vi } from 'vitest';
import { parseJournalFile } from '@main/hive/tools/files/changes/journal';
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
  // c-wire 195342 F2 (P1) and c-adv 193933 F8: a folder that could not be taken away just then is still to be taken away.
  it('says nothing is cleared while a folder could not be taken away, and takes it away when asked again', async () => {
    const world = changesWorld();
    world.ops.file(`${DOWNLOADS}\\a.pdf`, KB, OCTOBER);
    const plan = await planFor(world);
    await world.changes.apply(plan.id, 'user', world.signal);
    const last = world.changes.lastChange();
    if (last === null) throw new Error('no change to take back');
    const refuse = vi
      .spyOn(world.ops, 'removeFolderIfEmpty')
      .mockImplementationOnce(() => Promise.resolve('failed'));
    expect(await world.changes.undo(last.id, world.signal)).toMatchObject({ restored: 1 });
    expect(world.changes.lastChange()).toMatchObject({ id: last.id, files: 0 });
    // The folder above it is asked about too, and is not empty.
    expect(refuse).toHaveBeenCalledTimes(2);
    refuse.mockRestore();
    await world.changes.undo(last.id, world.signal);
    expect(world.ops.has(`${DOWNLOADS}\\Documents`)).toBe(false);
    expect(world.changes.lastChange()).toBeNull();
  });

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

  describe('the sorted folder itself, looked at again right before a folder is made in it', () => {
    /** Makes the sorted folder a link to `target` in the first moment after the record was written (the first thing that the disk is asked after it), so that its folders are really in `target`. */
    function swapAfterRecord(world: ChangesWorld, ops: Relinked, target: string): () => boolean {
      let swapped = false;
      ops.onCall = () => {
        if (!swapped && world.storage.state.flushes > 0) {
          swapped = true;
          ops.junction(DOWNLOADS, target).rebase(DOWNLOADS, target);
        }
      };
      return () => swapped;
    }

    it('makes no folder in the sorted folder when it was made a link to a place that Guardian protects while the record was written', async () => {
      const ops = new Relinked();
      const world = changesWorld({ ops });
      const source = `${DOWNLOADS}\\b.pdf`;
      const id = ops.file(source, KB, OCTOBER);
      const plan = await planFor(world);
      const swapped = swapAfterRecord(world, ops, OWN_DATA);
      const result = await world.changes.apply(plan.id, 'user', world.signal);
      expect(swapped()).toBe(true);
      expect(result).toMatchObject({ ok: true, moved: 0, skipped: 1, stoppedBy: null });
      expect(ops.log).toEqual([]);
      expect(ops.pathOf(id)).toBe(source);
      expect(world.storage.state.file.batches[0]?.madeFolders).toEqual([]);
      expect(world.changes.lastChange()).toBeNull();
    });

    it('makes none either when it was made a link to a place that is protected by no one: it is not where it was', async () => {
      const ops = new Relinked();
      const world = changesWorld({ ops });
      ops.file(`${DOWNLOADS}\\b.pdf`, KB, OCTOBER);
      const plan = await planFor(world);
      const swapped = swapAfterRecord(world, ops, 'D:\\Elsewhere');
      const result = await world.changes.apply(plan.id, 'user', world.signal);
      expect(swapped()).toBe(true);
      expect(result).toMatchObject({ ok: true, moved: 0, skipped: 1 });
      expect(ops.log).toEqual([]);
    });

    it('still makes the folders of a sorted folder that is what it was, the first level included', async () => {
      const ops = new Relinked();
      const world = changesWorld({ ops });
      ops.file(`${DOWNLOADS}\\b.pdf`, KB, OCTOBER);
      const plan = await planFor(world);
      const result = await world.changes.apply(plan.id, 'user', world.signal);
      expect(result).toMatchObject({ ok: true, moved: 1, skipped: 0 });
      expect(ops.log).toEqual([
        `mkdir ${DOWNLOADS}\\Documents`,
        `mkdir ${DOWNLOADS}\\Documents\\2026-10`,
        `move ${DOWNLOADS}\\b.pdf > ${DOWNLOADS}\\Documents\\2026-10\\b.pdf`,
      ]);
    });
  });

  // c-adv 164736 F9 (P2): a folder is taken away only when it is the very one that was made.
  it('leaves empty folders that took the place of the ones that it made, when the sorting is undone', async () => {
    const ops = new Relinked();
    const world = changesWorld({ ops });
    ops.file(`${DOWNLOADS}\\a.pdf`, KB, OCTOBER);
    const plan = await planFor(world);
    await world.changes.apply(plan.id, 'user', world.signal);
    const documents = `${DOWNLOADS}\\Documents`;
    const month = `${documents}\\2026-10`;
    // The user takes the file and the folders away, and makes folders of the same names for something else.
    ops.remove(`${month}\\a.pdf`).remove(month).remove(documents).folder(month);
    const replacements = [ops.idOf(documents), ops.idOf(month)];
    const last = world.changes.lastChange();
    if (last === null) throw new Error('no change to take back');
    await world.changes.undo(last.id, world.signal);
    expect([ops.idOf(documents), ops.idOf(month)]).toEqual(replacements);
    expect(rmdirs(ops)).toEqual([]);
  });

  it('leaves a folder that took the place of one that it made while the files were moved', async () => {
    const ops = new Relinked();
    const world = changesWorld({ ops });
    const busy = `${DOWNLOADS}\\a.pdf`;
    ops.file(busy, KB, OCTOBER);
    ops.held.add(ops.key(busy));
    const plan = await planFor(world);
    const month = `${DOWNLOADS}\\Documents\\2026-10`;
    let replacement: string | null = null;
    ops.onCall = (call) => {
      if (call !== 'move') return;
      ops.onCall = null;
      replacement = ops.remove(month).folder(month).idOf(month);
    };
    await world.changes.apply(plan.id, 'user', world.signal);
    expect(ops.idOf(month)).toBe(replacement);
    expect(rmdirs(ops)).toEqual([]);
  });

  it('knows the folders that it made after the record is read again, and leaves one that the record has no identity for', async () => {
    const ops = new Relinked();
    const world = changesWorld({ ops });
    ops.file(`${DOWNLOADS}\\a.pdf`, KB, OCTOBER);
    const plan = await planFor(world);
    await world.changes.apply(plan.id, 'user', world.signal);
    const [record] = parseJournalFile(JSON.parse(JSON.stringify(world.storage.state.file))).batches;
    if (record === undefined) throw new Error('no record');
    expect(record.folderIds?.[`${DOWNLOADS}\\Documents`]).toBe(ops.idOf(`${DOWNLOADS}\\Documents`));
    // As a record without the identities of its folders: what it made cannot be told from what took its place.
    delete record.folderIds;
    await world.journal.save(record);
    const last = world.changes.lastChange();
    if (last === null) throw new Error('no change to take back');
    expect(await world.changes.undo(last.id, world.signal)).toMatchObject({ restored: 1 });
    expect(ops.has(`${DOWNLOADS}\\Documents\\2026-10`)).toBe(true);
    expect(rmdirs(ops)).toEqual([]);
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

  it('leaves the folder that it made when a hold stopped it, though the hold is gone by the time that the record is written', async () => {
    const ops = new Relinked();
    const world = changesWorld({ ops });
    ops.file(`${DOWNLOADS}\\a.pdf`, KB, OCTOBER);
    ops.file(`${DOWNLOADS}\\b.jpg`, KB, OCTOBER);
    const plan = await planFor(world);
    // Read-only mode comes as the first folder is made, and goes again while the record of the folders is written: the second folder is not made, and nothing is moved.
    ops.onCall = (call) => {
      if (call !== 'makeFolder') return;
      ops.onCall = null;
      world.hold.reason = 'read-only';
    };
    const flush = world.storage.storage.flush.bind(world.storage.storage);
    let writes = 0;
    world.storage.storage.flush = () => {
      writes += 1;
      if (writes === 2) world.hold.reason = null;
      return flush();
    };
    const result = await world.changes.apply(plan.id, 'user', world.signal);
    expect(result).toMatchObject({ ok: true, moved: 0, stoppedBy: 'hold' });
    expect(rmdirs(ops)).toEqual([]);
    const made = world.storage.state.file.batches[0]?.madeFolders ?? [];
    expect(made).toHaveLength(1);
    expect(ops.has(made[0] ?? 'no folder')).toBe(true);
  });
});
