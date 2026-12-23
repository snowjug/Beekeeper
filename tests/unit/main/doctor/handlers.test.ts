import { describe, expect, it, vi } from 'vitest';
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
  const page = registerDoctorHandlers({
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
  return { state, ask, page };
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

  // c-cor 215416 F1, c-adv 221155 F2: a check goes on when its page is left or its window is closed, so a page that asks later is given what it found.
  it('gives what a check under way finds to a page that asks meanwhile, and nothing when none runs', async () => {
    let finish: (value: DiagnoseResult) => void = () => undefined;
    const { ask } = world(
      () =>
        new Promise<DiagnoseResult>((resolve) => {
          finish = resolve;
        }),
    );
    await expect(ask('doctor:checkUnderWay')).resolves.toBe(false);
    await expect(ask('doctor:pendingCheck')).resolves.toBeNull();
    const first = ask('doctor:check');
    await expect(ask('doctor:checkUnderWay')).resolves.toBe(true);
    const later = ask('doctor:pendingCheck');
    finish(FOUND);
    await expect(later).resolves.toEqual(await first);
    await expect(later).resolves.toMatchObject({ ok: true });
    await expect(ask('doctor:checkUnderWay')).resolves.toBe(false);
  });

  // c-cor 225536 F1: the last check is kept for half an hour, for a page that is opened again after it ended, and let go with what it may hold.
  it('gives the last check to a page that asks after it ended, for half an hour and until it is let go', async () => {
    let now = 1_700_000_000_000;
    const { ask, page } = world(undefined, { now: () => now });
    const result = await ask('doctor:check');
    now += 30 * 60_000 - 1;
    await expect(ask('doctor:pendingCheck')).resolves.toEqual(result);
    now += 1;
    await expect(ask('doctor:pendingCheck')).resolves.toBeNull();
    await ask('doctor:check');
    page.letGo();
    await expect(ask('doctor:pendingCheck')).resolves.toBeNull();
  });

  // c-ui 000740 F1: it is not left in memory after the half hour, though nothing asks for it.
  it('drops the last check when the half hour is over, though nothing asks for it', async () => {
    vi.useFakeTimers();
    try {
      // The clock of the handlers stands still here, so only the timer can drop it.
      const { ask } = world(undefined, { now: () => 1_700_000_000_000 });
      await ask('doctor:check');
      await vi.advanceTimersByTimeAsync(30 * 60_000);
      await expect(ask('doctor:pendingCheck')).resolves.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  // c-cor 192159 F1, c-sec 003626 F1: what was found with something that was deleted or hidden while the check ran is told to no one, not to the page that asked either.
  it.each<[string, (w: ReturnType<typeof world>) => unknown]>([
    ['what it may hold is let go', (w) => w.page.letGo()],
    ['the memory is forgotten', (w) => w.ask('doctor:forgetMemory')],
    ['Never is set', (w) => (w.state.allowed = false)],
  ])('tells no one of a check when %s while it runs', async (_, happens) => {
    let finish: (value: DiagnoseResult) => void = () => undefined;
    const history = {
      view: () => ({ state: 'absent' as const, enabled: true, private: false, problem: null }),
      edit: () => Promise.resolve({ ok: false as const, reason: 'off' as const }),
      forgetAll: () => Promise.resolve({ ok: true as const, result: undefined }),
      startFresh: () => Promise.resolve({ ok: true as const, result: undefined }),
    };
    const w = world(
      () =>
        new Promise<DiagnoseResult>((resolve) => {
          finish = resolve;
        }),
      { history: history as never },
    );
    const asked = w.ask('doctor:check');
    const later = w.ask('doctor:pendingCheck');
    await happens(w);
    finish(FOUND);
    await expect(asked).resolves.toMatchObject({ ok: false });
    await expect(later).resolves.toBeNull();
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
