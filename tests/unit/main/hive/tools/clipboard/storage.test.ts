import { describe, expect, it, vi } from 'vitest';
import { CLIPBOARD_LIMITS, type ClipboardItem } from '@shared/hive/tools/clipboard/item';
import { LOAD_RETRY_MS } from '@main/hive/tools/clipboard/history';
import type { StorageLoad } from '@main/hive/tools/clipboard/ports';
import { historyWorld, HOUR, NOW, notepad, type FakeStorage, type HistoryWorld } from './support';

const kept = (text: string, at: number, extra: Partial<ClipboardItem> = {}): ClipboardItem => ({
  id: `disk-${text}`,
  text,
  at,
  app: 'notepad',
  pinned: false,
  kind: 'text',
  ...extra,
});

describe('keeping the history over a restart', () => {
  it('writes nothing, ever, while the user did not ask for it', async () => {
    const world = historyWorld({ storage: true });
    await world.baseline();
    await world.copyAndPoll('only in memory');
    await world.history.clear();
    expect(world.storage?.saved).toEqual([]);
    expect(world.storage?.loads).toBe(0);
  });

  it('writes what is kept after each change, in order, and the last write holds all of it', async () => {
    const world = historyWorld({ storage: true, policy: { keepOnDisk: true } });
    await world.baseline();
    await world.copyAndPoll('one');
    await world.copyAndPoll('two');
    const saved = world.storage?.saved ?? [];
    expect(saved.map((items) => items.map((item) => item.text))).toEqual([['one'], ['two', 'one']]);
  });

  it('writes a change of a pin and a removal too', async () => {
    const world = historyWorld({ storage: true, policy: { keepOnDisk: true } });
    await world.baseline();
    await world.copyAndPoll('one');
    world.history.list();
    world.history.pin({ number: 1 }, true);
    expect(world.storage?.saved.at(-1)?.[0]?.pinned).toBe(true);
    await world.history.remove({ number: 1 });
    expect(world.storage?.saved.at(-1)).toEqual([]);
  });

  it('says that a removed item is not off the disk when the file could not be written, and that it is when it could', async () => {
    const world = historyWorld({ storage: true, policy: { keepOnDisk: true } });
    if (world.storage === undefined) throw new Error('A world with a storage was asked for.');
    await world.baseline();
    await world.copyAndPoll('one');
    await world.copyAndPoll('two');
    world.history.list();
    world.storage.writeFailed = true;
    const failed = await world.history.remove({ number: 1 });
    expect(failed).toMatchObject({ ok: true, onDisk: false });
    // It is gone from the list all the same: what is shown is what is in memory.
    expect(world.texts()).toEqual(['one']);
    world.storage.writeFailed = false;
    world.history.list();
    expect(await world.history.remove({ number: 1 })).toMatchObject({ ok: true, onDisk: true });
  });

  it('asks the storage to finish its writes before it says that a removed item is off the disk', async () => {
    const world = historyWorld({ storage: true, policy: { keepOnDisk: true } });
    if (world.storage === undefined) throw new Error('A world with a storage was asked for.');
    await world.baseline();
    await world.copyAndPoll('one');
    world.history.list();
    const flushes = world.storage.flushes;
    await world.history.remove({ number: 1 });
    expect(world.storage.flushes).toBe(flushes + 1);
    // What is written is the list without the item, before the flush.
    expect(world.storage.saved.at(-1)).toEqual([]);
  });

  it('has nothing to say of the disk for a removed item when nothing is kept there', async () => {
    const world = historyWorld({ storage: true });
    if (world.storage === undefined) throw new Error('A world with a storage was asked for.');
    await world.baseline();
    await world.copyAndPoll('one');
    world.history.list();
    world.storage.writeFailed = true;
    expect(await world.history.remove({ number: 1 })).toMatchObject({ ok: true, onDisk: true });
    expect(world.storage.flushes).toBe(0);
  });

  it('reads what was kept when it is switched on, under what was copied since, and drops what is too old', async () => {
    const world = historyWorld({ storage: true, policy: { keepOnDisk: true }, start: false });
    if (world.storage === undefined) throw new Error('A world with a storage was asked for.');
    world.storage.loadResult = {
      state: 'ready',
      items: [kept('from yesterday', NOW - HOUR), kept('from last week', NOW - 40 * HOUR)],
    };
    world.history.refresh();
    await world.baseline();
    expect(world.texts()).toEqual(['from yesterday']);
    expect(world.storage.loads).toBe(1);
    // What expired while the program was not running is gone from the file with the first look.
    expect(world.storage.saved.at(-1)?.map((item) => item.text)).toEqual(['from yesterday']);
  });

  it('does not record a copy before what was kept is read, and puts the new one above it', async () => {
    const world = historyWorld({ storage: true, policy: { keepOnDisk: true }, start: false });
    if (world.storage === undefined) throw new Error('A world with a storage was asked for.');
    world.storage.loadResult = { state: 'ready', items: [kept('kept before', NOW - HOUR)] };
    world.history.refresh();
    await world.baseline();
    await world.copyAndPoll('copied now');
    expect(world.texts()).toEqual(['copied now', 'kept before']);
  });

  it('removes a file that cannot be opened, which holds what was copied once and is of use to nobody', async () => {
    const world = historyWorld({ storage: true, policy: { keepOnDisk: true }, start: false });
    if (world.storage === undefined) throw new Error('A world with a storage was asked for.');
    world.storage.loadResult = { state: 'damaged' };
    world.history.refresh();
    await world.baseline();
    expect(world.storage.erased).toBe(1);
    expect(world.texts()).toEqual([]);
  });

  it('says so when nothing can be sealed on this PC, and says nothing once it can or when the history is not kept', async () => {
    const world = historyWorld({ storage: true, policy: { keepOnDisk: true }, start: false });
    if (world.storage === undefined) throw new Error('A world with a storage was asked for.');
    world.storage.loadResult = { state: 'unavailable' };
    world.history.refresh();
    await world.baseline();
    expect(world.history.status()).toMatchObject({ saveProblem: true, diskProblem: false });
    // Nothing that could not be looked at is removed: the file may well be good when it can.
    expect(world.storage.erased).toBe(0);
    world.policy.keepOnDisk = false;
    expect(world.history.status().saveProblem).toBe(false);
    world.history.refresh();
    world.policy.keepOnDisk = true;
    world.storage.loadResult = { state: 'absent' };
    world.history.refresh();
    await world.baseline();
    expect(world.history.status().saveProblem).toBe(false);
  });

  it('says so when the last write could not be made, and when it could', async () => {
    const world = historyWorld({ storage: true, policy: { keepOnDisk: true } });
    if (world.storage === undefined) throw new Error('A world with a storage was asked for.');
    await world.baseline();
    expect(world.history.status().saveProblem).toBe(false);
    world.storage.writeFailed = true;
    expect(world.history.status().saveProblem).toBe(true);
    // A history that is not kept has nothing to say of the disk.
    world.policy.keepOnDisk = false;
    expect(world.history.status().saveProblem).toBe(false);
  });
});

describe('what is kept on the disk is read before anything is written over it', () => {
  /** A history that keeps its list on the disk, which holds one pinned item from an earlier run that the test has not let be read yet. */
  function holdingOldFile(
    old: ClipboardItem[] = [kept('pinned long ago', NOW - HOUR, { pinned: true })],
  ) {
    const world = historyWorld({ storage: true, policy: { keepOnDisk: true }, start: false });
    if (world.storage === undefined) throw new Error('A world with a storage was asked for.');
    world.storage.loadResult = { state: 'ready', items: old };
    return { world, storage: world.storage };
  }

  const everyWriteHolds = (written: ClipboardItem[][], text: string): void => {
    expect(written.length).toBeGreaterThan(0);
    for (const items of written) expect(items.map((item) => item.text)).toContain(text);
  };

  it('does not write over what was kept when a private session drops the read of it: it is read again when the session ends, and every write holds it', async () => {
    const { world, storage } = holdingOldFile();
    let release: () => void = () => undefined;
    storage.gate = new Promise((resolve) => {
      release = resolve;
    });
    world.history.refresh();
    expect(storage.loads).toBe(1);
    world.flags.private = true;
    world.history.refresh();
    release();
    // Nothing is read while the session lasts, and it is read again when the session ends.
    expect(storage.loads).toBe(1);
    world.flags.private = false;
    world.history.refresh();
    expect(storage.loads).toBe(2);
    await world.baseline();
    await world.copyAndPoll('new public copy');
    everyWriteHolds(storage.saved, 'pinned long ago');
    expect(world.texts()).toEqual(['pinned long ago', 'new public copy']);
  });

  it('does not read the file after a private session when the list is not kept on the disk', async () => {
    const world = historyWorld({ storage: true, start: false });
    if (world.storage === undefined) throw new Error('A world with a storage was asked for.');
    world.history.refresh();
    world.flags.private = true;
    world.history.refresh();
    world.flags.private = false;
    world.history.refresh();
    await world.baseline();
    expect(world.storage.loads).toBe(0);
  });

  it('does not read the file again once it was read, however long the history goes on', async () => {
    const { world, storage } = holdingOldFile();
    world.history.refresh();
    await world.baseline();
    expect(storage.loads).toBe(1);
    world.clock.now += 5 * LOAD_RETRY_MS;
    await world.copyAndPoll('one');
    await world.copyAndPoll('two');
    expect(storage.loads).toBe(1);
  });

  it('writes after a file that could not be opened was removed: there is nothing left that a write could replace', async () => {
    const { world, storage } = holdingOldFile();
    storage.loadResult = { state: 'damaged' };
    world.history.refresh();
    await world.baseline();
    await world.copyAndPoll('after the damaged file');
    expect(storage.saved.at(-1)?.map((item) => item.text)).toEqual(['after the damaged file']);
  });

  it('writes after the file was found not to be there', async () => {
    const { world, storage } = holdingOldFile();
    storage.loadResult = { state: 'absent' };
    world.history.refresh();
    await world.baseline();
    await world.copyAndPoll('the first copy');
    expect(storage.saved.at(-1)?.map((item) => item.text)).toEqual(['the first copy']);
  });

  it('takes a read that fails as one that could not be made: nothing is written, and the history goes on', async () => {
    const { world, storage } = holdingOldFile();
    storage.load = () => Promise.reject(new Error('The file is locked.'));
    world.history.refresh();
    await world.baseline();
    await world.copyAndPoll('copied while the file was locked');
    expect(storage.saved).toEqual([]);
    expect(world.history.status().saveProblem).toBe(true);
    expect(world.texts()).toEqual(['copied while the file was locked']);
  });

  it('does not take what was read for the list of a history that was switched off in the meantime, even when nothing told it so', async () => {
    const { world, storage } = holdingOldFile();
    let release: () => void = () => undefined;
    storage.gate = new Promise((resolve) => {
      release = resolve;
    });
    world.history.refresh();
    world.policy.enabled = false;
    release();
    await new Promise((resolve) => setTimeout(resolve, 0));
    world.policy.enabled = true;
    expect(world.texts()).toEqual([]);
  });

  it('writes after the list was kept on the disk again: what is in memory is written, and what comes after it', async () => {
    const { world, storage } = holdingOldFile();
    world.policy.keepOnDisk = false;
    world.history.refresh();
    await world.baseline();
    await world.copyAndPoll('in memory');
    world.policy.keepOnDisk = true;
    world.history.refresh();
    await world.copyAndPoll('after the switch');
    expect(storage.saved.at(-1)?.map((item) => item.text)).toEqual([
      'after the switch',
      'in memory',
    ]);
  });

  it('writes nothing while what was kept could not be read, and says so', async () => {
    const { world, storage } = holdingOldFile();
    storage.loadResult = { state: 'unavailable' };
    world.history.refresh();
    await world.baseline();
    await world.copyAndPoll('copied while the file could not be read');
    expect(storage.saved).toEqual([]);
    expect(world.history.status().saveProblem).toBe(true);
    // The history goes on in memory: what is copied is kept until the program ends.
    expect(world.texts()).toEqual(['copied while the file could not be read']);
  });

  it('reads it again after a while, puts it under what was copied meanwhile, and writes both: nothing that was kept is lost', async () => {
    const { world, storage } = holdingOldFile();
    storage.loadResult = { state: 'unavailable' };
    world.history.refresh();
    await world.baseline();
    await world.copyAndPoll('copied while the file could not be read');
    storage.loadResult = { state: 'ready', items: [kept('kept before', NOW - HOUR)] };
    world.clock.now += LOAD_RETRY_MS;
    await world.copyAndPoll('copied after');
    expect(world.texts()).toEqual([
      'copied after',
      'copied while the file could not be read',
      'kept before',
    ]);
    everyWriteHolds(storage.saved, 'kept before');
    expect(storage.saved.at(-1)?.map((item) => item.text)).toEqual([
      'copied after',
      'copied while the file could not be read',
      'kept before',
    ]);
    expect(world.history.status().saveProblem).toBe(false);
  });

  /** A history whose file could not be read when it was switched on. */
  async function unreadFile() {
    const { world, storage } = holdingOldFile();
    storage.loadResult = { state: 'unavailable' };
    world.history.refresh();
    await world.baseline();
    return { world, storage };
  }

  /** The time to read the file again has gone by, and the history looks at the clipboard. */
  async function readAgain(world: HistoryWorld, storage: FakeStorage, found: StorageLoad) {
    storage.loadResult = found;
    world.clock.now += LOAD_RETRY_MS;
    await world.history.poll();
  }

  const written = (storage: FakeStorage): string[][] =>
    storage.saved.map((items) => items.map((item) => item.text));

  it('writes what was copied while the file could not be read as soon as it is read, with no further copy', async () => {
    const { world, storage } = await unreadFile();
    await world.copyAndPoll('new public note');
    await readAgain(world, storage, {
      state: 'ready',
      items: [kept('older saved note', NOW - HOUR)],
    });
    expect(written(storage)).toEqual([['new public note', 'older saved note']]);
    expect(world.history.status().saveProblem).toBe(false);
  });

  it.each<StorageLoad>([{ state: 'absent' }, { state: 'damaged' }])(
    'writes what was copied meanwhile when there is nothing to read after all ($state), after removing what is of no use',
    async (found) => {
      const { world, storage } = await unreadFile();
      await world.copyAndPoll('copied meanwhile');
      await readAgain(world, storage, found);
      expect(written(storage)).toEqual([['copied meanwhile']]);
      expect(storage.asked).toEqual(found.state === 'damaged' ? ['erase', 'save'] : ['save']);
    },
  );

  it('writes nothing when the file holds all that there is to keep', async () => {
    const { world, storage } = holdingOldFile();
    world.history.refresh();
    await world.baseline();
    expect(world.texts()).toEqual(['pinned long ago']);
    expect(storage.saved).toEqual([]);
  });

  it('keeps the pin limit when the file is read: the pins of the file that are alive stay, then the newest of memory, and no text is lost', async () => {
    const { world, storage } = await unreadFile();
    const names = Array.from(
      { length: CLIPBOARD_LIMITS.pinned },
      (_unused, index) => `${String(index)}`,
    );
    for (const [index, name] of names.entries()) {
      await world.copyAndPoll(`new ${name}`);
      world.history.list();
      expect(world.history.pin({ number: index + 1 }, true).ok).toBe(true);
    }
    await readAgain(world, storage, {
      state: 'ready',
      // The first of them was pinned longer ago than a pin is kept.
      items: names.map((name, index) =>
        kept(`old ${name}`, NOW - (index === 0 ? 8 * 24 : 2) * HOUR, { pinned: true }),
      ),
    });
    const listing = world.history.list();
    const entries = listing.ok ? listing.value.entries : [];
    expect(entries.filter((entry) => entry.pinned).map((entry) => entry.preview)).toEqual([
      'new 4',
      'old 1',
      'old 2',
      'old 3',
      'old 4',
    ]);
    expect(entries).toHaveLength(2 * CLIPBOARD_LIMITS.pinned - 1);
    expect(storage.saved.at(-1)?.filter((item) => item.pinned)).toHaveLength(
      CLIPBOARD_LIMITS.pinned,
    );
  });

  it('does not read the file at every look while it cannot be read: one try for each time that has gone by', async () => {
    const { world, storage } = holdingOldFile();
    storage.loadResult = { state: 'unavailable' };
    world.history.refresh();
    await world.baseline();
    expect(storage.loads).toBe(1);
    world.clock.now += LOAD_RETRY_MS - 1;
    await world.copyAndPoll('one');
    await world.copyAndPoll('two');
    expect(storage.loads).toBe(1);
    world.clock.now += 1;
    await world.copyAndPoll('three');
    expect(storage.loads).toBe(2);
    await world.copyAndPoll('four');
    expect(storage.loads).toBe(2);
  });

  it('keeps a text that is in memory and in the file once, with the pin of either, and no more than the history may hold', async () => {
    const { world, storage } = holdingOldFile();
    storage.loadResult = { state: 'unavailable' };
    world.history.refresh();
    await world.baseline();
    await world.copyAndPoll('same text');
    storage.loadResult = {
      state: 'ready',
      items: [
        kept('same text', NOW - HOUR, { pinned: true }),
        kept('only on the disk', NOW - HOUR),
      ],
    };
    world.clock.now += LOAD_RETRY_MS;
    await world.history.poll();
    expect(world.texts()).toEqual(['same text', 'only on the disk']);
    const listing = world.history.list();
    expect(listing.ok && listing.value.entries[0]?.pinned).toBe(true);
    // As long as the file was, and not as the file was: it is written.
    expect(storage.saved.at(-1)?.[0]).toMatchObject({ id: 'id1', pinned: true });
  });

  it('writes again once the history was cleared, though what was kept could not be read: it was removed, and there is nothing left to read first', async () => {
    const { world, storage } = holdingOldFile();
    storage.loadResult = { state: 'unavailable' };
    world.history.refresh();
    await world.baseline();
    expect(world.history.status().saveProblem).toBe(true);
    await world.history.clear();
    // What could not be read is no more: there is nothing on the disk that is not written.
    expect(world.history.status().saveProblem).toBe(false);
    // Where the clipboard stands after a clear is where the history begins again.
    await world.history.poll();
    await world.copyAndPoll('copied after the clear');
    expect(storage.saved.at(-1)?.map((item) => item.text)).toEqual(['copied after the clear']);
  });

  it('does not ask for the file again while the first read of it is under way, however long it takes', async () => {
    const { world, storage } = holdingOldFile();
    let release: () => void = () => undefined;
    storage.gate = new Promise((resolve) => {
      release = resolve;
    });
    world.history.refresh();
    expect(storage.loads).toBe(1);
    world.clock.now += 3 * LOAD_RETRY_MS;
    const looking = world.history.poll();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(storage.loads).toBe(1);
    release();
    await looking;
    expect(storage.loads).toBe(1);
    expect(world.texts()).toEqual(['pinned long ago']);
  });

  it('does not bring back what was deleted while the file could not be read, and does not say that it is off the disk until it can be', async () => {
    const { world, storage } = await unreadFile();
    await world.copyAndPoll('note to forget');
    world.history.list();
    expect(await world.history.remove({ number: 1 })).toMatchObject({ ok: true, onDisk: false });
    // Nothing is written over a file that was not read, and a read that fails again forgets nothing.
    expect(storage.saved).toEqual([]);
    await readAgain(world, storage, { state: 'unavailable' });
    await readAgain(world, storage, {
      state: 'ready',
      items: [kept('note to forget', NOW - HOUR), kept('another note', NOW - HOUR)],
    });
    expect(world.texts()).toEqual(['another note']);
    expect(written(storage)).toEqual([['another note']]);
    world.history.list();
    expect(await world.history.remove({ number: 1 })).toMatchObject({ ok: true, onDisk: true });
  });

  it('keeps a copy made after such a deletion as a new one, without the pin of the deleted one in the file', async () => {
    const { world, storage } = await unreadFile();
    await world.copyAndPoll('copied again');
    world.history.list();
    await world.history.remove({ number: 1 });
    await world.copyAndPoll('copied again');
    await readAgain(world, storage, {
      state: 'ready',
      items: [kept('copied again', NOW - HOUR, { pinned: true })],
    });
    expect(storage.saved.at(-1)).toMatchObject([{ text: 'copied again', pinned: false }]);
  });

  it('keeps unpinned what was unpinned while the file could not be read, though the file has it pinned', async () => {
    const { world, storage } = await unreadFile();
    await world.copyAndPoll('unpinned meanwhile');
    world.history.list();
    world.history.pin({ number: 1 }, false);
    await readAgain(world, storage, {
      state: 'ready',
      items: [kept('unpinned meanwhile', NOW - HOUR, { pinned: true })],
    });
    expect(storage.saved.at(-1)).toMatchObject([{ text: 'unpinned meanwhile', pinned: false }]);
  });

  it('lets a pin that was made after the unpinning stand with the pins of the file', async () => {
    const { world, storage } = await unreadFile();
    await world.copyAndPoll('pinned in the file');
    world.history.list();
    world.history.pin({ number: 1 }, false);
    world.history.pin({ number: 1 }, true);
    await world.copyAndPoll('pinned only now');
    world.history.list();
    world.history.pin({ number: 2 }, true);
    const others = ['a', 'b', 'c', 'd'];
    await readAgain(world, storage, {
      state: 'ready',
      items: ['pinned in the file', ...others].map((text) =>
        kept(text, NOW - HOUR, { pinned: true }),
      ),
    });
    expect(
      storage.saved
        .at(-1)
        ?.filter((item) => item.pinned)
        .map((item) => item.text),
    ).toEqual(['pinned in the file', ...others]);
  });

  it('drops what was being read when the user stopped keeping the list on the disk, and does not bring it back when they ask for it again', async () => {
    const { world, storage } = holdingOldFile();
    let release: () => void = () => undefined;
    storage.gate = new Promise((resolve) => {
      release = resolve;
    });
    world.history.refresh();
    world.policy.keepOnDisk = false;
    world.history.refresh();
    world.policy.keepOnDisk = true;
    world.history.refresh();
    // The history does not wait for a read that was dropped: it looks at the clipboard at once.
    await world.baseline();
    release();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(world.texts()).toEqual([]);
    expect(storage.saved.at(-1)).toEqual([]);
  });

  it('puts what is in the file under what is in memory when it is read after the history was switched on again', async () => {
    const { world, storage } = holdingOldFile();
    world.history.refresh();
    await world.baseline();
    world.policy.enabled = false;
    world.history.refresh();
    world.policy.enabled = true;
    storage.loadResult = { state: 'ready', items: [kept('written since', NOW - HOUR)] };
    world.history.refresh();
    await world.baseline();
    expect(world.texts()).toEqual(['written since']);
    expect(storage.loads).toBe(2);
  });
});

describe('deleting what was kept', () => {
  it('removes the files when the user stops asking for the history to be kept, and keeps it in memory', async () => {
    const world = historyWorld({ storage: true, policy: { keepOnDisk: true } });
    await world.baseline();
    await world.copyAndPoll('still here');
    world.policy.keepOnDisk = false;
    world.history.refresh();
    expect(world.storage?.erased).toBe(1);
    expect(world.texts()).toEqual(['still here']);
    const writes = world.storage?.saved.length;
    await world.copyAndPoll('not written');
    expect(world.storage?.saved).toHaveLength(writes ?? -1);
  });

  it('writes what is in memory when the user starts asking for it to be kept', async () => {
    const world = historyWorld({ storage: true });
    await world.baseline();
    await world.copyAndPoll('in memory');
    world.policy.keepOnDisk = true;
    world.history.refresh();
    expect(world.storage?.saved.at(-1)?.map((item) => item.text)).toEqual(['in memory']);
  });

  it('removes the files and forgets everything when the history is switched off', async () => {
    const world = historyWorld({ storage: true, policy: { keepOnDisk: true } });
    await world.baseline();
    await world.copyAndPoll('gone with the switch');
    world.policy.enabled = false;
    world.history.refresh();
    expect(world.storage?.erased).toBe(1);
    expect(world.history.status().count).toBe(0);
  });

  it('removes what a switch that was off at the start left behind', () => {
    const world = historyWorld({ storage: true, policy: { enabled: false }, start: false });
    world.history.refresh();
    expect(world.storage?.erased).toBe(1);
  });

  it('removes what an earlier run left on the disk when it starts with the history on and nothing to be kept there: that run may have stopped before it could remove it', () => {
    const world = historyWorld({ storage: true, policy: { keepOnDisk: false } });
    expect(world.storage?.erased).toBe(1);
    // A later change of the settings does not do it again.
    world.history.refresh();
    world.policy.enabled = true;
    world.history.refresh();
    expect(world.storage?.erased).toBe(1);
  });

  it('does not remove what is kept when it starts with the history on and the files asked for', () => {
    const world = historyWorld({ storage: true, policy: { keepOnDisk: true } });
    expect(world.storage?.erased).toBe(0);
  });

  it('says so, and lets the history be cleared, when the files that an earlier run left could not be removed at the start', async () => {
    const world = historyWorld({ storage: true, policy: { keepOnDisk: false }, start: false });
    if (world.storage === undefined) throw new Error('A world with a storage was asked for.');
    world.storage.eraseResult = false;
    world.history.refresh();
    await vi.waitFor(() => expect(world.history.status().diskProblem).toBe(true));
    expect(world.history.status().count).toBe(0);
    world.storage.eraseResult = true;
    expect(await world.history.clear()).toEqual({ cleared: 0, diskCleared: true });
    expect(world.history.status().diskProblem).toBe(false);
  });

  it('says so when the files could not be removed, and says nothing when they could', async () => {
    const world = historyWorld({ storage: true, policy: { keepOnDisk: true } });
    await world.baseline();
    await world.copyAndPoll('locked on the disk');
    if (world.storage === undefined) throw new Error('A world with a storage was asked for.');
    world.storage.eraseResult = false;
    expect(await world.history.clear()).toEqual({ cleared: 1, diskCleared: false });
    expect(world.history.status().diskProblem).toBe(true);
    world.storage.eraseResult = true;
    expect(await world.history.clear()).toEqual({ cleared: 0, diskCleared: true });
    expect(world.history.status().diskProblem).toBe(false);
  });

  it('clears the files with the history', async () => {
    const world = historyWorld({ storage: true, policy: { keepOnDisk: true } });
    await world.baseline();
    await world.copyAndPoll('to be cleared');
    await world.history.clear();
    expect(world.storage?.erased).toBe(1);
  });

  it('writes nothing in a private session', async () => {
    const world = historyWorld({ storage: true, policy: { keepOnDisk: true } });
    await world.baseline();
    await world.copyAndPoll('before');
    const writes = world.storage?.saved.length;
    world.flags.private = true;
    world.history.refresh();
    await world.copyAndPoll('during', notepad);
    expect(world.storage?.saved).toHaveLength(writes ?? -1);
  });

  it('drops what expired from the files as well', async () => {
    const world = historyWorld({ storage: true, policy: { keepOnDisk: true } });
    await world.baseline();
    await world.copyAndPoll('short lived');
    world.clock.now += 25 * HOUR;
    await world.history.poll();
    expect(world.storage?.saved.at(-1)).toEqual([]);
  });
});
