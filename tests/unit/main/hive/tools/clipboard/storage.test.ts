import { describe, expect, it, vi } from 'vitest';
import type { ClipboardItem } from '@shared/hive/tools/clipboard/item';
import { historyWorld, HOUR, NOW, notepad } from './support';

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
