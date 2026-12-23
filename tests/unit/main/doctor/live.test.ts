import { describe, expect, it } from 'vitest';
import {
  busyBetween,
  createLiveSampler,
  processorTotals,
  type CpuTimes,
  type LiveSamplerDeps,
} from '@main/doctor/live';

const core = (busy: number, idle: number): CpuTimes => ({
  times: { user: busy, nice: 0, sys: 0, idle, irq: 0 },
});

function world(extra: Partial<LiveSamplerDeps> = {}) {
  const state = { cores: [core(0, 0), core(0, 0)], now: 1000, slept: 0, asked: [] as string[] };
  const sample = createLiveSampler({
    cpus: () => state.cores,
    totalmem: () => 16_000,
    freemem: () => 4_000,
    uptime: () => 90_061.7,
    statfs: (path) => {
      state.asked.push(path);
      return Promise.resolve({ bsize: 4096, blocks: 1000, bavail: 250 });
    },
    env: { SystemDrive: 'd:' },
    now: () => state.now,
    sleep: (ms) => {
      state.slept += ms;
      state.cores = [core(30, 70), core(10, 90)];
      return Promise.resolve();
    },
    ...extra,
  });
  return { state, sample };
}

describe('the figures of the health view', () => {
  it('counts the time of interrupts once on Windows, where the system time of the processors holds it already', () => {
    const at = (user: number, sys: number, idle: number, irq: number): CpuTimes[] => [
      { times: { user, nice: 0, sys, idle, irq } },
    ];
    const between = (platform: string) =>
      busyBetween(
        processorTotals(at(0, 0, 0, 0), platform),
        processorTotals(at(10, 60, 30, 50), platform),
      );
    expect(between('win32')).toBe(70);
    expect(between('linux')).toBe(80);
  });

  it('takes two looks the first time, and says how busy the processors were between them', async () => {
    const { state, sample } = world();
    await expect(sample()).resolves.toEqual({
      cpuPercent: 20,
      memory: { usedBytes: 12_000, totalBytes: 16_000 },
      systemDrive: { name: 'D:', freeBytes: 1_024_000, totalBytes: 4_096_000 },
      uptimeSeconds: 90_061,
    });
    expect(state.slept).toBeGreaterThan(0);
    expect(state.asked).toEqual(['d:\\']);
  });

  it('measures from the last look, and takes two again when that look is old', async () => {
    const { state, sample } = world();
    await sample();
    state.slept = 0;
    state.now += 2000;
    state.cores = [core(90, 110), core(70, 130)];
    await expect(sample()).resolves.toMatchObject({ cpuPercent: 60 });
    expect(state.slept).toBe(0);
    // The page was hidden for a long time: what happened since says nothing of now.
    state.now += 60_000;
    await sample();
    expect(state.slept).toBeGreaterThan(0);
  });

  it('says that it cannot tell, instead of a figure, when nothing moved or the drive cannot be read', async () => {
    const { sample } = world({
      sleep: () => Promise.resolve(),
      statfs: () => Promise.reject(new Error('no such drive')),
      env: {},
    });
    await expect(sample()).resolves.toMatchObject({ cpuPercent: null, systemDrive: null });
  });
});
