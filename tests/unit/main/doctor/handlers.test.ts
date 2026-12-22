import { describe, expect, it } from 'vitest';
import { registerDoctorHandlers } from '@main/doctor/handlers';
import type { DiagnoseResult } from '@main/hive/doctor/service';
import { createFakeLogger } from '../commands/helpers';

const FOUND: DiagnoseResult = {
  ok: true,
  diagnosis: {
    id: 'd1',
    takenAt: 1_700_000_000_000,
    findings: [
      {
        id: 'memory-full',
        rule: 'memory-full',
        severity: 'problem',
        title: 'Memory is almost full',
        summary: '96% of the memory is in use.',
        spoken: 'Memory is almost full.',
        evidence: ['mem.used'],
        fixes: [],
      },
    ],
    evidence: [
      {
        id: 'mem.used',
        kind: 'metric',
        label: 'Memory in use',
        value: '96%',
        at: 1_700_000_000_000,
      },
    ],
    proposals: [],
    gaps: [{ part: 'disks', code: 'failed' }],
  },
};

function world(look: () => Promise<DiagnoseResult> = () => Promise.resolve(FOUND)) {
  const state = { enabled: true, allowed: true };
  const handlers = new Map<string, () => unknown>();
  registerDoctorHandlers({
    router: {
      handle: (channel, handler) => {
        handlers.set(channel, handler as () => unknown);
      },
    },
    enabled: () => state.enabled,
    allowed: () => state.allowed,
    sample: () =>
      Promise.resolve({
        cpuPercent: 3,
        memory: { usedBytes: 1, totalBytes: 2 },
        systemDrive: null,
        uptimeSeconds: 60,
      }),
    look: () => look(),
    logger: createFakeLogger(),
  });
  const ask = (channel: string): Promise<unknown> => Promise.resolve(handlers.get(channel)?.());
  return { state, ask };
}

describe('the health view of Settings > Doctor', () => {
  it('gives the figures, and a check in words', async () => {
    const { ask } = world();
    await expect(ask('doctor:live')).resolves.toMatchObject({
      ok: true,
      health: { cpuPercent: 3 },
    });
    await expect(ask('doctor:check')).resolves.toEqual({
      ok: true,
      takenAt: 1_700_000_000_000,
      headline: expect.any(String) as string,
      findings: [
        {
          severity: 'problem',
          title: 'Memory is almost full',
          summary: '96% of the memory is in use.',
        },
      ],
      figures: [{ label: 'Memory in use', value: '96%' }],
      unread: [expect.stringContaining('disks') as string],
    });
  });

  it('shows nothing while the doctor is off or Guardian is set to Never', async () => {
    const { state, ask } = world();
    state.allowed = false;
    await expect(ask('doctor:live')).resolves.toEqual({ ok: false, reason: 'not-allowed' });
    await expect(ask('doctor:check')).resolves.toEqual({ ok: false, reason: 'not-allowed' });
    state.enabled = false;
    await expect(ask('doctor:live')).resolves.toEqual({ ok: false, reason: 'off' });
    await expect(ask('doctor:check')).resolves.toEqual({ ok: false, reason: 'off' });
  });

  it('shows nothing of a check that was under way when Never was set, and makes one check at a time', async () => {
    let finish: (value: DiagnoseResult) => void = () => undefined;
    const { state, ask } = world(
      () =>
        new Promise<DiagnoseResult>((resolve) => {
          finish = resolve;
        }),
    );
    const first = ask('doctor:check');
    await expect(ask('doctor:check')).resolves.toEqual({ ok: false, reason: 'busy' });
    state.allowed = false;
    finish(FOUND);
    await expect(first).resolves.toEqual({ ok: false, reason: 'not-allowed' });
  });

  it('says that it could not, when the check fails', async () => {
    const { ask } = world(() => Promise.reject(new Error('C:\\Users\\me went wrong')));
    await expect(ask('doctor:check')).resolves.toEqual({ ok: false, reason: 'failed' });
  });
});
