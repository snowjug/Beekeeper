/**
 * The folders of the doctor (history of how busy the PC is, what it remembers, the times of its notices), on a real disk: a file that cannot be opened is removed when the folder begins again and is never
 * put aside in a copy that would outlive what the page of the settings promises (c-docs 143413 F1).
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createRemovalMarker } from '@main/doctor/files';
import { createHistoryStore } from '@main/doctor/historyStore';
import { createNoticeStore } from '@main/doctor/noticeStore';
import { createTrendStore } from '@main/doctor/trendStore';
import { withSeen } from '@shared/hive/doctor/history';
import type { TrendBucket } from '@shared/hive/doctor/trends';
import { noted } from '@main/hive/doctor/notices';
import { createFakeLogger } from '../commands/helpers';

const NOW = Date.UTC(2026, 11, 22, 12);
const SAFE = {
  isEncryptionAvailable: () => true,
  encryptString: (text: string) => Buffer.from(text, 'utf8'),
  decryptString: (sealed: Buffer) => sealed.toString('utf8'),
};
const always = () => true;
const never = () => false;

const bucket: TrendBucket = {
  at: NOW - 600_000,
  looks: 1,
  memory: 50,
  memoryHigh: 0,
  cpuLooks: 1,
  cpu: 10,
  cpuHigh: 0,
  free: 1000,
  size: 5000,
};

let parent = '';
beforeEach(() => {
  parent = mkdtempSync(join(tmpdir(), 'beekeeper-doctor-files-'));
});
afterEach(() => {
  rmSync(parent, { recursive: true, force: true });
});

/** Flips the last byte of the sealed file, so that it cannot be opened. */
function damage(folder: string): void {
  const file = join(parent, folder, 'memory.bin');
  const bytes = readFileSync(file);
  bytes[bytes.length - 1] = (bytes.at(-1) ?? 0) ^ 0xff;
  writeFileSync(file, bytes);
}

// c-win 175519 F3: a mark that Windows holds is still there.
describe('the mark of a removal', () => {
  it.each([
    ['EBUSY', 'there', true],
    ['EPERM', 'there', true],
    ['EACCES', 'there', true],
    ['ENOENT', 'not there', false],
  ])('takes a look that fails with %s as a mark that is %s', (code, _, there) => {
    const marker = createRemovalMarker(join(parent, 'doctor-trends'), createFakeLogger(), () => {
      throw Object.assign(new Error(code), { code });
    });
    expect(marker.exists()).toBe(there);
  });
});

describe('a file of the doctor that cannot be opened', () => {
  it('of the history of the figures is removed as it begins again, and turning it off leaves nothing of it', async () => {
    const make = () =>
      createTrendStore({
        dir: join(parent, 'doctor-trends'),
        secret: SAFE,
        enabled: always,
        isPrivate: never,
        days: () => 7,
        now: () => NOW,
        logger: createFakeLogger(),
      });
    const first = make();
    await first.add(bucket, first.ticket(), always);
    damage('doctor-trends');

    const again = make();
    await again.add({ ...bucket, at: NOW }, again.ticket(), always);

    expect(again.read()?.buckets.map((one) => one.at)).toEqual([NOW]);
    expect(readdirSync(parent)).toEqual(['doctor-trends']);
    await again.forget();
    expect(readdirSync(parent)).toEqual([]);
  });

  it('of what the doctor remembers is removed when the user forgets it', async () => {
    const make = () =>
      createHistoryStore({
        dir: join(parent, 'doctor-history'),
        secret: SAFE,
        enabled: always,
        isPrivate: never,
        logger: createFakeLogger(),
      });
    await make().record((current) => {
      const next = withSeen(current, ['memory-full'], NOW) ?? current;
      return { kind: 'write', next, result: null };
    });
    damage('doctor-history');
    const again = make();
    expect(again.view().state).toBe('damaged');

    expect(await again.startFresh()).toEqual({ ok: true, result: undefined });

    expect(readdirSync(parent)).toEqual([]);
    expect(again.view().state).toBe('absent');
  });

  it('of the times of the notices is removed as they begin again', async () => {
    const make = () =>
      createNoticeStore({
        dir: join(parent, 'doctor-notices'),
        secret: SAFE,
        enabled: always,
        isPrivate: never,
        logger: createFakeLogger(),
      });
    await make().record((current) => ({
      kind: 'write',
      next: noted(current, 'memory', NOW),
      result: null,
    }));
    damage('doctor-notices');
    const again = make();
    expect(again.view().state).toBe('damaged');

    await again.startFresh();

    expect(readdirSync(parent)).toEqual([]);
  });
});
