/**
 * Where the history of how busy this PC is is kept (DO-11): sealed, only while the switch is on and no private session is, and gone when it is forgotten.
 */
import { describe, expect, it } from 'vitest';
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

function world(files = new FakeFiles()) {
  const state = { on: true, private: false, now: NOW };
  const removed: number[] = [];
  const store = createTrendStore({
    dir: 'unused',
    secret: SAFE,
    enabled: () => state.on,
    isPrivate: () => state.private,
    days: () => 7,
    now: () => state.now,
    logger: createFakeLogger(),
    files: () => files,
    remove: () => {
      removed.push(files.stored.size);
      files.stored.clear();
      return Promise.resolve();
    },
  });
  const add = (at: number, also: () => boolean = () => true) =>
    store.add(bucket(at), store.ticket(), also);
  return { state, files, removed, store, add };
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

  it('takes what is older than it is kept out of the file when no look is made (Guardian at Never, a locked screen, a PC that slept)', async () => {
    const w = world();
    await w.add(NOW - 2 * 24 * HOUR);
    await w.add(NOW - HOUR);
    // What is in the file, read by a store whose clock is that of the last look, so that nothing is left out of what it reads.
    const stored = () =>
      world(w.files)
        .store.read()
        ?.buckets.map((one) => one.at);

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
