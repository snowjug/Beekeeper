import { describe, expect, it, vi } from 'vitest';
import { LIST_LIFETIME_MS, MAX_LISTED } from '@main/hive/tools/clipboard/history';
import { chrome, historyWorld, notepad, type HistoryWorld } from './support';

/** A history that holds three copies, the newest ("gamma") first. */
async function holding(options: Parameters<typeof historyWorld>[0] = {}): Promise<HistoryWorld> {
  const world = historyWorld(options);
  await world.baseline();
  for (const text of ['alpha', 'beta', 'gamma']) {
    world.clock.now += 1_000;
    await world.copyAndPoll(text, text === 'beta' ? chrome : notepad);
  }
  return world;
}

describe('list', () => {
  it('numbers the items from 1, the newest first, with what a person needs to tell them apart', async () => {
    const world = await holding();
    const listing = world.history.list();
    expect(listing.ok).toBe(true);
    if (!listing.ok) return;
    expect(listing.value.entries.map((entry) => [entry.number, entry.preview, entry.app])).toEqual([
      [1, 'gamma', 'notepad'],
      [2, 'beta', 'chrome'],
      [3, 'alpha', 'notepad'],
    ]);
    expect(listing.value).toMatchObject({ matches: 3, total: 3, query: '' });
    expect(listing.value.entries[0]).toMatchObject({ kind: 'text', pinned: false, chars: 5 });
  });

  it('shows a text on one line and cut, and never the whole of a long one', async () => {
    const world = historyWorld();
    await world.baseline();
    await world.copyAndPoll(`line one\nline two ${'x'.repeat(300)}`);
    const listing = world.history.list();
    const entry = listing.ok ? listing.value.entries[0] : undefined;
    expect(entry?.preview.startsWith('line one line two x')).toBe(true);
    expect(Array.from(entry?.preview ?? '').length).toBe(80);
    expect(entry?.chars).toBe('line one\nline two '.length + 300);
  });

  it('finds the items that hold the words and says how many there are of each', async () => {
    const world = await holding();
    const listing = world.history.list('ta');
    expect(listing.ok && listing.value.entries.map((entry) => entry.preview)).toEqual(['beta']);
    expect(listing.ok && [listing.value.matches, listing.value.total]).toEqual([1, 3]);
  });

  it('lists the pinned items first', async () => {
    const world = await holding();
    world.history.list();
    expect(world.history.pin({ number: 3 }, true).ok).toBe(true);
    const listing = world.history.list();
    expect(listing.ok && listing.value.entries.map((entry) => entry.preview)).toEqual([
      'alpha',
      'gamma',
      'beta',
    ]);
  });

  it('shows no more than the most that a list holds, and says how many there are', async () => {
    const world = historyWorld();
    await world.baseline();
    for (let index = 0; index < MAX_LISTED + 5; index += 1) {
      world.clock.now += 1_000;
      await world.copyAndPoll(`copy ${String(index)}`);
    }
    const listing = world.history.list();
    expect(listing.ok && listing.value.entries).toHaveLength(MAX_LISTED);
    expect(listing.ok && [listing.value.matches, listing.value.total]).toEqual([
      MAX_LISTED + 5,
      MAX_LISTED + 5,
    ]);
  });
});

describe('the items are named by their number in the list that was shown last, and in no other', () => {
  it('says that there is no list to take a number from before one was shown', async () => {
    const world = await holding();
    expect(world.history.pin({ number: 1 }, true)).toEqual({ ok: false, reason: 'stale' });
  });

  it('keeps the numbers that were shown when a new copy arrives after the list: "2" is still the second of the list', async () => {
    const world = await holding();
    world.history.list();
    await world.copyAndPoll('delta, copied after the list was shown');
    const result = world.history.pin({ number: 2 }, true);
    expect(result.ok && result.value.preview).toBe('beta');
  });

  it('keeps the numbers when an item of the list is removed: the others do not move up', async () => {
    const world = await holding();
    world.history.list();
    expect((await world.history.remove({ number: 1 })).ok).toBe(true);
    expect(world.history.pin({ number: 1 }, true)).toEqual({ ok: false, reason: 'not-found' });
    const second = world.history.pin({ number: 2 }, true);
    expect(second.ok && second.value.preview).toBe('beta');
  });

  it('says that a number that is not in the list is not there', async () => {
    const world = await holding();
    world.history.list();
    expect(world.history.pin({ number: 4 }, true)).toEqual({ ok: false, reason: 'not-found' });
    expect(world.history.pin({ number: 0 }, true)).toEqual({ ok: false, reason: 'not-found' });
  });

  it('forgets the list after ten minutes: a number is not taken from a list that nobody looks at any more', async () => {
    const world = await holding();
    world.history.list();
    world.clock.now += LIST_LIFETIME_MS;
    expect(world.history.pin({ number: 1 }, true).ok).toBe(true);
    world.clock.now += 1;
    expect(world.history.pin({ number: 1 }, true)).toEqual({ ok: false, reason: 'stale' });
  });

  it('names an item by its id as well, which does not depend on a list', async () => {
    const world = await holding();
    const listing = world.history.list();
    const id = listing.ok ? (listing.value.entries[1]?.id ?? '') : '';
    world.clock.now += 3 * LIST_LIFETIME_MS;
    const result = world.history.pin({ id }, true);
    expect(result.ok && result.value.preview).toBe('beta');
    expect(world.history.pin({ id: 'nope' }, true)).toEqual({ ok: false, reason: 'not-found' });
  });
});

describe('recopy: putting an item on the clipboard again', () => {
  it('writes the text of the item, brings it to the front, and does not record Beekeeper’s own copy as a new one', async () => {
    const world = await holding();
    world.history.list();
    const result = await world.history.recopy({ number: 3 }, world.signal);
    expect(result.ok && result.value.preview).toBe('alpha');
    expect(world.clipboard.writes).toEqual(['alpha']);
    await world.history.poll();
    expect(world.texts()).toEqual(['alpha', 'gamma', 'beta']);
    expect(world.clipboard.reads).toBe(3);
  });

  it('does nothing once the signal says stop', async () => {
    const world = await holding();
    world.history.list();
    const stopped = new AbortController();
    stopped.abort();
    expect(await world.history.recopy({ number: 1 }, stopped.signal)).toEqual({
      ok: false,
      reason: 'stopped',
    });
    expect(world.clipboard.writes).toEqual([]);
  });

  it('says so when the clipboard cannot be written, and changes nothing', async () => {
    const world = await holding();
    world.history.list();
    world.clipboard.write = () =>
      Promise.reject(new Error('The clipboard is open in another program.'));
    expect(await world.history.recopy({ number: 1 }, world.signal)).toEqual({
      ok: false,
      reason: 'failed',
    });
    expect(world.texts()).toEqual(['gamma', 'beta', 'alpha']);
  });

  it('is refused in read-only mode, which lets nothing change what is on the clipboard', async () => {
    const world = await holding({});
    world.history.list();
    world.policy.readOnly = true;
    expect(await world.history.recopy({ number: 1 }, world.signal)).toEqual({
      ok: false,
      reason: 'read-only',
    });
    expect(world.clipboard.writes).toEqual([]);
  });

  describe('while the clipboard is being written', () => {
    /** The history after a copy of "alpha" (number 3 of the list) that is under way: the clipboard waits until the test lets it go. */
    async function underWay(options: Parameters<typeof historyWorld>[0] = {}) {
      const world = await holding(options);
      world.history.list();
      let release: () => void = () => undefined;
      world.clipboard.writeGate = new Promise((resolve) => {
        release = resolve;
      });
      const copying = world.history.recopy({ number: 3 }, world.signal);
      await vi.waitFor(() => expect(world.clipboard.writes).toEqual(['alpha']));
      return { world, copying, release };
    }

    it.each([
      [
        'the history is cleared',
        (world: HistoryWorld) => world.history.clear().then(() => undefined),
      ],
      [
        'the history is switched off and on again',
        (world: HistoryWorld) => {
          world.policy.enabled = false;
          world.history.refresh();
          world.policy.enabled = true;
          world.history.refresh();
          return Promise.resolve();
        },
      ],
    ])(
      'does not put the item back in the history, or on the disk, when %s',
      async (_what, change) => {
        const { world, copying, release } = await underWay({
          storage: true,
          policy: { keepOnDisk: true },
        });
        await change(world);
        const written = world.storage?.saved.length;
        release();
        // The clipboard has the text that was asked for, and the history has nothing of it.
        expect((await copying).ok).toBe(true);
        expect(world.texts()).toEqual([]);
        expect(world.storage?.saved).toHaveLength(written ?? -1);
      },
    );

    it('does not put the item back in the history when a private session began and ended, and keeps the order that it had', async () => {
      const { world, copying, release } = await underWay({
        storage: true,
        policy: { keepOnDisk: true },
      });
      world.flags.private = true;
      world.history.refresh();
      world.flags.private = false;
      world.history.refresh();
      const written = world.storage?.saved.length;
      release();
      expect((await copying).ok).toBe(true);
      expect(world.texts()).toEqual(['gamma', 'beta', 'alpha']);
      expect(world.storage?.saved).toHaveLength(written ?? -1);
    });

    it('does not bring back an item that the user deleted while the clipboard was being written', async () => {
      const { world, copying, release } = await underWay({
        storage: true,
        policy: { keepOnDisk: true },
      });
      expect((await world.history.remove({ number: 3 })).ok).toBe(true);
      const written = world.storage?.saved.length;
      release();
      expect((await copying).ok).toBe(true);
      expect(world.texts()).toEqual(['gamma', 'beta']);
      expect(world.storage?.saved).toHaveLength(written ?? -1);
    });

    it('does not write the history to the disk for an item that came back after the history was switched off, though the disk is still asked for', async () => {
      const { world, copying, release } = await underWay({
        storage: true,
        policy: { keepOnDisk: true },
      });
      // The switch goes off and the settings still say "keep it on the disk": nothing is written for what is not kept.
      world.policy.enabled = false;
      const written = world.storage?.saved.length;
      release();
      await copying;
      expect(world.storage?.saved).toHaveLength(written ?? -1);
    });

    it('puts the item at the front as it always did when nothing changed', async () => {
      const { world, copying, release } = await underWay();
      release();
      expect((await copying).ok).toBe(true);
      await world.history.poll();
      expect(world.texts()).toEqual(['alpha', 'gamma', 'beta']);
    });

    it('says that it was stopped, and leaves the order of the history as it was, when the signal says stop while the clipboard is being written', async () => {
      const world = await holding();
      world.history.list();
      let release: () => void = () => undefined;
      world.clipboard.writeGate = new Promise((resolve) => {
        release = resolve;
      });
      const stopped = new AbortController();
      const copying = world.history.recopy({ number: 3 }, stopped.signal);
      await vi.waitFor(() => expect(world.clipboard.writes).toEqual(['alpha']));
      stopped.abort();
      release();
      expect(await copying).toEqual({ ok: false, reason: 'stopped' });
      expect(world.texts()).toEqual(['gamma', 'beta', 'alpha']);
    });
  });
});

describe('pin, remove and clear', () => {
  it('pins and unpins an item, and does not pin more than the limit', async () => {
    const world = historyWorld();
    await world.baseline();
    for (let index = 0; index < 7; index += 1) {
      world.clock.now += 1_000;
      await world.copyAndPoll(`copy ${String(index)}`);
    }
    world.history.list();
    for (let number = 1; number <= 5; number += 1) {
      expect(world.history.pin({ number }, true).ok).toBe(true);
    }
    expect(world.history.pin({ number: 6 }, true)).toEqual({
      ok: false,
      reason: 'too-many-pinned',
    });
    const unpinned = world.history.pin({ number: 1 }, false);
    expect(unpinned.ok && unpinned.value.pinned).toBe(false);
    expect(world.history.pin({ number: 6 }, true).ok).toBe(true);
  });

  it('is refused in read-only mode for a pin, and not for a removal or for clearing: what was kept can always be deleted', async () => {
    const world = await holding();
    world.history.list();
    world.policy.readOnly = true;
    expect(world.history.pin({ number: 1 }, true)).toEqual({ ok: false, reason: 'read-only' });
    const removed = await world.history.remove({ number: 1 });
    expect(removed.ok && removed.value.preview).toBe('gamma');
    expect(world.texts()).toEqual(['beta', 'alpha']);
    expect(await world.history.clear()).toEqual({ cleared: 2, diskCleared: true });
    expect(world.texts()).toEqual([]);
  });

  it('removes one item and keeps the rest', async () => {
    const world = await holding();
    world.history.list();
    expect((await world.history.remove({ number: 2 })).ok).toBe(true);
    expect(world.texts()).toEqual(['gamma', 'alpha']);
  });

  it('can be cleared when the history is off and in a private session, which is a deletion and not a look', async () => {
    const world = await holding();
    world.flags.private = true;
    world.history.refresh();
    expect(await world.history.clear()).toEqual({ cleared: 3, diskCleared: true });
    world.flags.private = false;
    world.history.refresh();
    expect(world.texts()).toEqual([]);
  });

  it('refuses to pin or to remove while the history is off or private, which shows nothing to name an item by', async () => {
    const world = await holding();
    world.history.list();
    world.flags.private = true;
    world.history.refresh();
    expect(await world.history.remove({ number: 1 })).toEqual({ ok: false, reason: 'private' });
    expect(world.history.pin({ number: 1 }, true)).toEqual({ ok: false, reason: 'private' });
    expect(await world.history.recopy({ number: 1 }, world.signal)).toEqual({
      ok: false,
      reason: 'private',
    });
    world.flags.private = false;
    world.policy.enabled = false;
    world.history.refresh();
    expect(await world.history.remove({ number: 1 })).toEqual({ ok: false, reason: 'off' });
  });

  it('forgets the numbers of a list that was shown once the history is cleared', async () => {
    const world = await holding();
    world.history.list();
    await world.history.clear();
    expect(world.history.pin({ number: 1 }, true)).toEqual({ ok: false, reason: 'stale' });
  });
});

describe('status', () => {
  it('says whether it is recording, paused or off, and how much it holds', async () => {
    const world = await holding();
    expect(world.history.status()).toEqual({
      enabled: true,
      recording: true,
      paused: false,
      count: 3,
      keepOnDisk: false,
      diskProblem: false,
      saveProblem: false,
    });
    world.flags.private = true;
    expect(world.history.status()).toMatchObject({ recording: false, paused: true, count: 3 });
    world.flags.private = false;
    world.policy.enabled = false;
    expect(world.history.status()).toMatchObject({
      enabled: false,
      recording: false,
      paused: false,
      count: 0,
    });
  });
});
