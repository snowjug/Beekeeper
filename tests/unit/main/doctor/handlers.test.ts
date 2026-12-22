import { describe, expect, it } from 'vitest';
import { registerDoctorHandlers, type DoctorHandlerDeps } from '@main/doctor/handlers';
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

function world(
  look: () => Promise<DiagnoseResult> = () => Promise.resolve(FOUND),
  extra: Partial<Pick<DoctorHandlerDeps, 'history' | 'now' | 'trends'>> = {},
) {
  const state = { enabled: true, allowed: true };
  const handlers = new Map<string, () => unknown>();
  registerDoctorHandlers({
    ...extra,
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

  it('shows what is remembered, forgets all of it, and sets a file that cannot be opened aside', async () => {
    const calls: string[] = [];
    const state = { private: false, file: 'ready' as 'ready' | 'locked' };
    const history = {
      view: () => ({
        state: state.file,
        enabled: true,
        private: state.private,
        value: {
          version: 1 as const,
          seen: [{ rule: 'memory-full' as const, day: '2026-12-21' }],
          helped: [
            {
              rule: 'memory-full' as const,
              kind: 'close-app' as const,
              program: 'chrome',
              day: '2026-12-20',
            },
          ],
        },
        problem: null,
      }),
      edit: () => {
        calls.push('edit');
        return Promise.resolve({ ok: false as const, reason: 'off' as const });
      },
      forgetAll: () => {
        calls.push('forgetAll');
        return Promise.resolve({ ok: true as const, result: undefined });
      },
      startFresh: () => {
        calls.push('startFresh');
        return Promise.resolve({ ok: true as const, result: undefined });
      },
    };
    const nothing = { problems: [], helped: [] };
    const { ask } = world(undefined, { history, now: () => Date.UTC(2026, 11, 22, 12) });
    await expect(ask('doctor:memory')).resolves.toEqual({
      state: 'ready',
      problems: [{ label: 'Memory almost full', days: 1, lastDay: '2026-12-21' }],
      helped: [
        { label: 'Memory almost full', program: 'chrome', forced: false, day: '2026-12-20' },
      ],
    });
    state.private = true;
    await expect(ask('doctor:memory')).resolves.toEqual({ state: 'private', ...nothing });
    state.private = false;
    await expect(ask('doctor:forgetMemory')).resolves.toEqual({ ok: true });
    state.file = 'locked';
    await expect(ask('doctor:memory')).resolves.toEqual({ state: 'unreadable', ...nothing });
    await ask('doctor:forgetMemory');
    expect(calls).toEqual(['forgetAll', 'startFresh']);
  });

  it('says when the history of the figures could not be deleted, and tries again only then', async () => {
    let failed = true;
    const tries: number[] = [];
    const { ask } = world(undefined, {
      trends: {
        failed: () => failed,
        forget: () => {
          tries.push(1);
          failed = false;
          return Promise.resolve(true);
        },
      },
    });
    await expect(ask('doctor:history')).resolves.toEqual({ left: true });
    await expect(ask('doctor:removeHistory')).resolves.toEqual({ ok: true });
    await expect(ask('doctor:history')).resolves.toEqual({ left: false });
    await expect(ask('doctor:removeHistory')).resolves.toEqual({ ok: true });
    expect(tries).toHaveLength(1);
  });

  it('says that it could not, when the check fails', async () => {
    const { ask } = world(() => Promise.reject(new Error('C:\\Users\\me went wrong')));
    await expect(ask('doctor:check')).resolves.toEqual({ ok: false, reason: 'failed' });
  });
});
