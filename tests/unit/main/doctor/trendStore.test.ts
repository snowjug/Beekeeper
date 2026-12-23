/**
 * Where the history of how busy this PC is is kept (DO-11): sealed, only while the switch is on and no private session is, and gone when it is forgotten.
 */
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createDoctorFiles } from '@main/doctor/files';
import { createTrendStore } from '@main/doctor/trendStore';
import type { TrendBucket } from '@shared/hive/doctor/trends';
import { createFakeLogger } from '../commands/helpers';
import { FakeFiles } from '../hive/extras/support/fakes';

const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 11, 22, 12);
const SAFE = {
  isEncryptionAvailable: () => true,
  encryptString: (text: string) => Buffer.from(text, 'utf8'),
  decryptString: (sealed: Buffer) => sealed.toString('utf8'),
};

const bucket = (at: number): TrendBucket => ({
  at,
  looks: 10,
  memory: 90,
  memoryHigh: 10,
  cpuLooks: 10,
  cpu: 12.5,
  cpuHigh: 0,
  free: 1000,
  size: 5000,
});

/** A marker of a removal that two stores can share, as two runs of the program share the one on the disk. */
const fakeMarker = () => {
  let set = false;
  const fails = { set: false, clear: false };
  return {
    fails,
    exists: () => set,
    set: () => {
      if (fails.set) return false;
      set = true;
      return true;
    },
    clear: () => {
      if (fails.clear) return false;
      set = false;
      return true;
    },
  };
};

function world(files = new FakeFiles(), marker = fakeMarker()) {
  const state = { on: true, private: false, now: NOW, removeFails: false };
  const removed: number[] = [];
  const told: boolean[] = [];
  const store = createTrendStore({
    dir: 'unused',
    secret: SAFE,
    enabled: () => state.on,
    isPrivate: () => state.private,
    days: () => 7,
    now: () => state.now,
    logger: createFakeLogger(),
    files: () => files,
    marker,
    changed: () => told.push(store.failed()),
    remove: () => {
      removed.push(files.stored.size);
      if (state.removeFails) return Promise.reject(new Error('EPERM'));
      files.stored.clear();
      return Promise.resolve();
    },
    dropKey: () => {
      files.stored.delete('memory.key');
      return Promise.resolve();
    },
    keyless: () => files.stored.has('memory.bin') && !files.stored.has('memory.key'),
  });
  const add = (at: number, also: () => boolean = () => true) =>
    store.add(bucket(at), store.ticket(), also);
  return { state, files, marker, removed, told, store, add };
}

describe('the sealed history of this PC', () => {
  it('keeps the buckets, sealed, and gives the days that are kept', async () => {
    const w = world();
    expect(w.store.read()).toBeNull();

    await w.add(NOW - 2 * HOUR);
    await w.add(NOW - HOUR);
    expect(w.store.read()?.buckets.map((one) => one.at)).toEqual([NOW - 2 * HOUR, NOW - HOUR]);
    for (const bytes of w.files.stored.values()) {
      expect(Buffer.from(bytes).toString('utf8')).not.toContain('memoryHigh');
    }
    w.state.now = NOW + 7 * 24 * HOUR - HOUR - 1;
    expect(w.store.read()?.buckets.map((one) => one.at)).toEqual([NOW - HOUR]);
  });

  it('reads and writes nothing while it is off or a private session is on, and reads no file for it', async () => {
    const w = world();
    await w.add(NOW - HOUR);
    const reads = () => w.files.log.filter((line) => line.startsWith('read')).length;

    for (const [on, secret] of [
      [false, false],
      [true, true],
    ] as const) {
      w.state.on = on;
      w.state.private = secret;
      w.store.modeChanged();
      const before = reads();
      expect(w.store.read()).toBeNull();
      expect(reads()).toBe(before);
      await w.add(NOW);
    }
    w.state.on = true;
    w.state.private = false;
    w.store.modeChanged();
    expect(w.store.read()?.buckets.map((one) => one.at)).toEqual([NOW - HOUR]);
  });

  it('reads nothing while it is being removed, so that what was forgotten is not taken up again', async () => {
    const w = world();
    await w.add(NOW - HOUR);
    const read = w.store.read();
    expect(read?.buckets).toHaveLength(1);
    const forgetting = w.store.forget();
    expect(w.store.read()).toBeNull();
    expect(await forgetting).toBe(true);
    expect(w.store.read()).toBeNull();
    expect(w.files.stored.size).toBe(0);
    expect(w.marker.exists()).toBe(false);
  });

  it('keeps a history that could not be removed out of sight, also after a restart, until it is removed', async () => {
    const w = world();
    await w.add(NOW - HOUR);
    w.state.removeFails = true;
    expect(await w.store.forget()).toBe(false);
    expect(w.store.failed()).toBe(true);
    expect(w.told).toEqual([true]);
    // Switched off and on again, nothing of it is read or added to.
    w.state.on = false;
    w.store.modeChanged();
    w.state.on = true;
    w.store.modeChanged();
    expect(w.store.read()).toBeNull();
    const size = w.files.stored.get('memory.bin')?.length;
    await w.add(NOW);
    expect(w.files.stored.get('memory.bin')?.length).toBe(size);

    // The program starts again: the mark keeps it out of sight, and the removal is tried again.
    const again = world(w.files, w.marker);
    expect(again.store.read()).toBeNull();
    again.state.removeFails = true;
    await again.store.expire();
    expect(again.store.failed()).toBe(true);
    again.state.removeFails = false;
    await again.store.expire();
    expect(again.store.failed()).toBe(false);
    expect(again.told).toEqual([true, false]);
    expect(w.files.stored.size).toBe(0);
    expect(again.store.read()).toBeNull();
    expect(w.marker.exists()).toBe(false);
  });

  // c-cor 173309 F1, c-wire 174850 F1: a mark that stays after the folder is gone keeps the store closed, or the next start would remove what was noted since.
  it('notes nothing while the mark of a removal cannot be taken away', async () => {
    const w = world();
    await w.add(NOW - HOUR);
    w.marker.fails.clear = true;
    expect(await w.store.forget()).toBe(false);
    expect(w.store.failed()).toBe(true);
    await w.add(NOW);
    expect(w.files.stored.size).toBe(0);

    w.marker.fails.clear = false;
    await w.store.expire();
    expect(w.store.failed()).toBe(false);
    await w.add(NOW);
    const again = world(w.files, w.marker);
    await again.store.expire();
    expect(again.store.read()?.buckets.map((one) => one.at)).toEqual([NOW]);
  });

  // c-sec 173159 F1: with neither the mark nor the removal, what stays holds no figures.
  it('leaves no figures to read when neither the mark nor the removal can be made', async () => {
    const w = world();
    await w.add(NOW - HOUR);
    w.marker.fails.set = true;
    w.state.removeFails = true;
    expect(await w.store.forget()).toBe(false);
    const again = world(w.files, w.marker);
    expect(again.store.read()?.buckets).toEqual([]);
  });

  // c-cor 181818 F2: when the file cannot be emptied either, its key goes, and a history without its key is taken for a removal to finish.
  it('reads nothing of a history that could neither be marked, emptied nor removed, and removes it at the next start', async () => {
    const w = world();
    await w.add(NOW - HOUR);
    w.marker.fails.set = true;
    w.files.plan('memory.bin', { fail: new Error('EBUSY') });
    w.state.removeFails = true;
    expect(await w.store.forget()).toBe(false);

    const again = world(w.files, w.marker);
    expect(again.store.read()).toBeNull();
    await again.add(NOW);
    expect(again.store.read()).toBeNull();
    await again.store.expire();
    expect(again.store.failed()).toBe(false);
    await again.add(NOW);
    expect(again.store.read()?.buckets.map((one) => one.at)).toEqual([NOW]);
  });

  it('takes the key off the disk when the file cannot be emptied, and finishes at the next start the removal of a history left without it', async () => {
    const root = mkdtempSync(join(tmpdir(), 'beekeeper-trends-'));
    const dir = join(root, 'doctor-trends');
    const disk = createDoctorFiles(dir);
    let held = false;
    const open = (extra: { remove?: () => Promise<void> } = {}) =>
      createTrendStore({
        dir,
        secret: SAFE,
        enabled: () => true,
        isPrivate: () => false,
        days: () => 7,
        now: () => NOW,
        logger: createFakeLogger(),
        files: () => ({
          ...disk,
          write: (name, data, mayReplace) =>
            held ? Promise.reject(new Error('EBUSY')) : disk.write(name, data, mayReplace),
        }),
        marker: fakeMarker(),
        ...extra,
      });
    try {
      const store = open({ remove: () => Promise.reject(new Error('EPERM')) });
      await store.add(bucket(NOW - HOUR), store.ticket(), () => true);
      expect(existsSync(join(dir, 'memory.key'))).toBe(true);
      held = true;
      expect(await store.forget()).toBe(false);
      expect(existsSync(join(dir, 'memory.key'))).toBe(false);
      expect(existsSync(join(dir, 'memory.bin'))).toBe(true);

      held = false;
      const again = open();
      expect(again.read()).toBeNull();
      await again.expire();
      expect(existsSync(dir)).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  // What the file holds, read by a store whose clock is that of the last look, so that nothing is left out of what it reads.
  const storedIn = (files: FakeFiles) =>
    world(files)
      .store.read()
      ?.buckets.map((one) => one.at);

  it('takes what is older than it is kept out of the file in a private session too', async () => {
    const w = world();
    await w.add(NOW - 2 * 24 * HOUR);
    await w.add(NOW - HOUR);
    w.state.private = true;
    w.store.modeChanged();
    w.state.now = NOW + 6 * 24 * HOUR;
    await w.store.expire();
    expect(storedIn(w.files)).toEqual([NOW - HOUR]);
  });

  it('takes out of the file what a look finds to be over its time', async () => {
    const w = world();
    await w.add(NOW - HOUR);
    w.state.now = NOW + 8 * 24 * HOUR;
    expect(w.store.read()?.buckets).toEqual([]);
    await new Promise((resolve) => setImmediate(resolve));
    expect(storedIn(w.files)).toEqual([]);
  });

  it('takes what is older than it is kept out of the file when no look is made (Guardian at Never, a locked screen, a PC that slept)', async () => {
    const w = world();
    await w.add(NOW - 2 * 24 * HOUR);
    await w.add(NOW - HOUR);
    const stored = () => storedIn(w.files);
    w.state.now = NOW + 6 * 24 * HOUR;
    await w.store.expire();
    expect(stored()).toEqual([NOW - HOUR]);

    w.state.now = NOW + 8 * 24 * HOUR;
    await w.store.expire();
    expect(stored()).toEqual([]);
  });

  it('does not keep what was begun before a change of the mode, or before it was forgotten', async () => {
    const w = world();
    const before = w.store.ticket();
    w.store.modeChanged();
    await w.store.add(bucket(NOW - HOUR), before, () => true);
    await w.add(NOW - HOUR, () => false);
    expect(w.store.read()).toBeNull();

    await w.add(NOW - HOUR);
    const held = w.store.ticket();
    await w.store.forget();
    await w.store.add(bucket(NOW), held, () => true);
    expect(w.removed).toHaveLength(1);
    expect(w.store.read()).toBeNull();
    expect(w.files.stored.size).toBe(0);
  });

  it('begins again after a file that cannot be opened', async () => {
    const w = world();
    await w.add(NOW - HOUR);
    const bytes = w.files.stored.get('memory.bin');
    if (bytes === undefined) throw new Error('nothing was written');
    bytes[bytes.length - 1] = (bytes.at(-1) ?? 0) ^ 0xff;
    // A start of the program reads the file anew.
    const again = world(w.files);
    expect(again.store.read()).toBeNull();

    await again.add(NOW);

    expect(w.files.aside).toHaveLength(1);
    expect(again.store.read()?.buckets.map((one) => one.at)).toEqual([NOW]);
  });
});
