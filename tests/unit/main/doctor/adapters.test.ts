/**
 * The doctor on Windows, over a fake PowerShell: which helper is run with which arguments, what is made of what it says and of what goes wrong with it, what a
 * program that must not be closed is told, and the whole of it put together as the app does (the real runner, with only the program that runs PowerShell faked).
 * The helpers themselves are tried in `scripts.test.ts` (by a real PowerShell that is not Windows) and on Windows in docs/WINDOWS-VERIFICATION.md.
 */
import { describe, expect, it } from 'vitest';
import { MAX_MEMBERS, MAX_STARTUP_PER_SOURCE } from '@shared/hive/doctor/readings';
import { SERVICES, SERVICE_FAILURES } from '@shared/hive/doctor/services';
import { THRESHOLDS } from '@shared/hive/doctor/thresholds';
import { createCollectors, gapCodeOf, SAMPLE_MS } from '@main/doctor/collectors';
import { createFixPorts, hexOf, targetsOf } from '@main/doctor/fixes';
import { createDoctor } from '@main/doctor';
import { createProgramPolicy } from '@main/doctor/policy';
import { taskScope } from '@main/hive/doctor/proposals';
import { SystemError } from '@main/system/types';
import { createFakeLogger, runContext } from '../commands/helpers';
import { childProcessError, fakeExec, fakeRunner, successReply } from '../system/support';

const NOW = Date.UTC(2026, 11, 21, 12, 0, 0);
const GIB = 1024 ** 3;

const healthReply = {
  takenAt: NOW,
  cpu: { percent: 6, cores: 8, windowMs: 1000 },
  memory: { totalBytes: 16 * GIB, availableBytes: 1 * GIB, commitPercent: 90 },
  disks: [],
  uptimeSeconds: 100,
  gaps: [],
};

const programsReply = {
  takenAt: NOW,
  windowMs: 1000,
  cores: 8,
  totalMemoryBytes: 16 * GIB,
  processes: [
    { pid: 4100, name: 'chrome', cpu: 3, ws: 9 * GIB, start: NOW - 3_600_000, window: true },
    { pid: 4188, name: 'chrome', cpu: 1, ws: 1 * GIB, start: NOW - 3_599_000, window: false },
    { pid: 5100, name: 'Code', cpu: 1, ws: 1 * GIB, start: NOW - 7_200_000, window: true },
  ],
  cut: false,
  gaps: [],
};

const activityReply = {
  takenAt: NOW,
  windowMs: 1000,
  disks: [{ disk: 0, drives: ['C:'], busyPercent: 4 }],
  gpu: { percent: 2, programs: [] },
  gaps: [],
};

const signal = (): AbortSignal => new AbortController().signal;

const networkReply = {
  takenAt: NOW,
  adapters: [
    { kind: 'wifi', up: true, speed: 300, address: 'assigned', gateway: true, dns: 'router' },
    { kind: 'ethernet', up: false, speed: null, address: 'none', gateway: false, dns: 'none' },
  ],
  connectivity: 'local',
  proxy: 'none',
  probes: null,
  gaps: [],
};

const probesReply = {
  router: { sent: 4, lost: 0, ms: 3 },
  lookup: { result: 'ok', ms: 24 },
  fetch: { result: 'portal', ms: 90 },
};

describe('the reader of the network', () => {
  it('runs its helper told not to make the internet checks, tells what it says, and holds it to a time', async () => {
    const { runner, calls } = fakeRunner(() => networkReply);
    const reading = await createCollectors({ runner, now: () => NOW, selfPid: 777 }).network(
      signal(),
      { probes: false },
    );
    expect(reading).toMatchObject({
      status: 'ok',
      data: {
        connectivity: 'local',
        probes: null,
        adapters: [
          { kind: 'wifi', up: true, speedMbps: 300 },
          { kind: 'ethernet', up: false },
        ],
      },
    });
    expect(calls.map((call) => [call.script, call.args])).toEqual([
      ['doctor-network', { Probe: 0 }],
    ]);
    expect(calls[0]?.options.timeoutMs).toBeGreaterThan(5000);
  });

  it('asks the helper to make the internet checks only when it is asked to, gives it longer, and tells what they found', async () => {
    const { runner, calls } = fakeRunner(() => ({ ...networkReply, probes: probesReply }));
    const reading = await createCollectors({ runner, now: () => NOW, selfPid: 1 }).network(
      signal(),
      { probes: true },
    );
    expect(reading).toMatchObject({
      status: 'ok',
      data: {
        probes: {
          router: { sent: 4, lost: 0, ms: 3 },
          lookup: { result: 'ok', ms: 24 },
          fetch: { result: 'portal', ms: 90 },
        },
      },
    });
    expect(calls.map((call) => [call.script, call.args])).toEqual([
      ['doctor-network', { Probe: 1 }],
    ]);
    const plain = fakeRunner(() => networkReply);
    await createCollectors({ runner: plain.runner, now: () => NOW, selfPid: 1 }).network(signal(), {
      probes: false,
    });
    expect(calls[0]?.options.timeoutMs).toBeGreaterThan(plain.calls[0]?.options.timeoutMs ?? 0);
  });

  it('does not believe a helper that made the internet checks when it was not asked to: the reply is no reading, and what it found is not told', async () => {
    const { runner } = fakeRunner(() => ({ ...networkReply, probes: probesReply }));
    const reading = await createCollectors({ runner, now: () => NOW, selfPid: 1 }).network(
      signal(),
      { probes: false },
    );
    expect(reading).toEqual({ status: 'gap', gap: { part: 'network', code: 'invalid' } });
  });

  it.each([
    ['unsupported', 'unsupported'],
    ['timeout', 'timeout'],
    ['not-found', 'unavailable'],
    ['failed', 'failed'],
  ] as const)(
    'tells a helper that failed with %s as a gap of the network: %s',
    async (code, gap) => {
      const { runner } = fakeRunner(() => {
        throw new SystemError(code, 'The "doctor-network" helper failed: \\\\PC\\share');
      });
      expect(
        await createCollectors({ runner, now: () => NOW, selfPid: 1 }).network(signal(), {
          probes: false,
        }),
      ).toEqual({ status: 'gap', gap: { part: 'network', code: gap } });
    },
  );

  it('tells a reply that names an adapter as invalid, and never says what it said', async () => {
    const { runner } = fakeRunner(() => ({
      ...networkReply,
      adapters: [{ ...networkReply.adapters[0], name: 'Intel(R) Wi-Fi 6 AX201' }],
    }));
    const reading = await createCollectors({ runner, now: () => NOW, selfPid: 1 }).network(
      signal(),
      { probes: false },
    );
    expect(reading).toEqual({ status: 'gap', gap: { part: 'network', code: 'invalid' } });
    expect(JSON.stringify(reading)).not.toContain('Intel');
  });

  it('is stopped before it begins when the work was stopped, and runs nothing, the internet checks included', async () => {
    const { runner, calls } = fakeRunner(() => networkReply);
    const stopped = new AbortController();
    stopped.abort(new Error('stop'));
    for (const probes of [false, true]) {
      expect(
        await createCollectors({ runner, now: () => NOW, selfPid: 1 }).network(stopped.signal, {
          probes,
        }),
      ).toEqual({ status: 'gap', gap: { part: 'network', code: 'stopped' } });
    }
    expect(calls).toEqual([]);
  });
});

const eventsReply = {
  takenAt: NOW,
  windowDays: 7,
  groups: [
    {
      provider: 'Microsoft-Windows-Kernel-Power',
      id: 41,
      level: 'critical',
      count: 2,
      days: 2,
      lastAt: NOW - 3_600_000,
      code: null,
      cut: false,
    },
  ],
  unread: [],
  gaps: [],
};

describe('the reader of the system log', () => {
  it('runs its helper for the days and the limit that the thresholds say, tells what it counted, and holds it to a time', async () => {
    const { runner, calls } = fakeRunner(() => eventsReply);
    const reading = await createCollectors({ runner, now: () => NOW, selfPid: 1 }).events(signal());
    expect(reading).toMatchObject({
      status: 'ok',
      data: {
        windowDays: 7,
        groups: [{ provider: 'Microsoft-Windows-Kernel-Power', id: 41, count: 2 }],
      },
    });
    expect(calls.map((call) => [call.script, call.args])).toEqual([
      [
        'doctor-events',
        { Days: THRESHOLDS.events.windowDays, MaxPerId: THRESHOLDS.events.maxPerId },
      ],
    ]);
    // Reading a log takes a while on a PC with a big one, and the helper has its own budget inside this one.
    expect(calls[0]?.options.timeoutMs).toBeGreaterThanOrEqual(45_000);
  });

  it('does not believe a helper that answers for another window than the one that it was asked for', async () => {
    const { runner } = fakeRunner(() => ({ ...eventsReply, windowDays: 30 }));
    expect(await createCollectors({ runner, now: () => NOW, selfPid: 1 }).events(signal())).toEqual(
      { status: 'gap', gap: { part: 'system-log', code: 'invalid' } },
    );
  });

  it.each([
    ['unsupported', 'unsupported'],
    ['timeout', 'timeout'],
    ['not-found', 'unavailable'],
    ['failed', 'failed'],
  ] as const)(
    'tells a helper that failed with %s as a gap of the system log: %s',
    async (code, gap) => {
      const { runner } = fakeRunner(() => {
        throw new SystemError(code, 'The "doctor-events" helper failed: \\\\PC\\share');
      });
      const reading = await createCollectors({ runner, now: () => NOW, selfPid: 1 }).events(
        signal(),
      );
      expect(reading).toEqual({ status: 'gap', gap: { part: 'system-log', code: gap } });
      expect(JSON.stringify(reading)).not.toContain('share');
    },
  );

  it('tells a reply that holds the text of a record as invalid, and never says what it said', async () => {
    const { runner } = fakeRunner(() => ({
      ...eventsReply,
      groups: [
        { ...eventsReply.groups[0], message: 'The previous shutdown at 3:14 was unexpected' },
      ],
    }));
    const reading = await createCollectors({ runner, now: () => NOW, selfPid: 1 }).events(signal());
    expect(reading).toEqual({ status: 'gap', gap: { part: 'system-log', code: 'invalid' } });
    expect(JSON.stringify(reading)).not.toContain('3:14');
  });

  it('is stopped before it begins when the work was stopped, and runs nothing', async () => {
    const { runner, calls } = fakeRunner(() => eventsReply);
    const stopped = new AbortController();
    stopped.abort(new Error('stop'));
    expect(
      await createCollectors({ runner, now: () => NOW, selfPid: 1 }).events(stopped.signal),
    ).toEqual({ status: 'gap', gap: { part: 'system-log', code: 'stopped' } });
    expect(calls).toEqual([]);
  });
});

const startupReply = {
  takenAt: NOW,
  items: [
    { source: 'run-user', name: 'Spotify', program: 'Spotify', state: 'on', pin: null },
    { source: 'folder-user', name: 'Dropbox.lnk', program: null, state: 'off', pin: null },
  ],
  cut: [],
  unread: [],
  gaps: [],
};

describe('the reader of what starts with Windows', () => {
  it('runs its helper for as many entries of a source as the doctor reads, tells what it found, and holds it to a time', async () => {
    const { runner, calls } = fakeRunner(() => startupReply);
    const reading = await createCollectors({ runner, now: () => NOW, selfPid: 1 }).startup(
      signal(),
    );
    expect(reading).toEqual({
      status: 'ok',
      data: {
        at: NOW,
        items: [
          {
            source: 'run-user',
            name: 'Spotify',
            program: 'Spotify',
            state: 'on',
            identity: null,
          },
          {
            source: 'folder-user',
            name: 'Dropbox.lnk',
            program: null,
            state: 'off',
            identity: null,
          },
        ],
        cut: [],
        unread: [],
        gaps: [],
      },
    });
    expect(calls.map((call) => [call.script, call.args])).toEqual([
      ['doctor-startup', { MaxPerSource: MAX_STARTUP_PER_SOURCE }],
    ]);
    // The helper has a budget of its own, and PowerShell takes a while to start: this is the time of the helper as a whole.
    expect(calls[0]?.options.timeoutMs).toBeGreaterThanOrEqual(15_000);
  });

  it('does not believe a helper that says what no helper that is right says', async () => {
    const { runner } = fakeRunner(() => ({
      ...startupReply,
      items: [{ ...startupReply.items[0], command: '"C:\\Users\\ana\\x.exe" --token=SECRET' }],
    }));
    const reading = await createCollectors({ runner, now: () => NOW, selfPid: 1 }).startup(
      signal(),
    );
    expect(reading).toEqual({ status: 'gap', gap: { part: 'startup', code: 'invalid' } });
    expect(JSON.stringify(reading)).not.toContain('SECRET');
  });

  it.each([
    ['unsupported', 'unsupported'],
    ['timeout', 'timeout'],
    ['not-found', 'unavailable'],
    ['failed', 'failed'],
  ] as const)(
    'tells a helper that failed with %s as a gap of the startup entries: %s',
    async (code, gap) => {
      const { runner } = fakeRunner(() => {
        throw new SystemError(code, 'The "doctor-startup" helper failed: \\\\PC\\share');
      });
      const reading = await createCollectors({ runner, now: () => NOW, selfPid: 1 }).startup(
        signal(),
      );
      expect(reading).toEqual({ status: 'gap', gap: { part: 'startup', code: gap } });
      expect(JSON.stringify(reading)).not.toContain('share');
    },
  );

  it('is stopped before it begins when the work was stopped, and runs nothing', async () => {
    const { runner, calls } = fakeRunner(() => startupReply);
    const stopped = new AbortController();
    stopped.abort(new Error('stop'));
    expect(
      await createCollectors({ runner, now: () => NOW, selfPid: 1 }).startup(stopped.signal),
    ).toEqual({ status: 'gap', gap: { part: 'startup', code: 'stopped' } });
    expect(calls).toEqual([]);
  });
});

const servicesReply = {
  takenAt: NOW,
  windowDays: 7,
  services: SERVICES.map((one) => ({
    name: one.name,
    state: 'running',
    start: one.always ? 'auto' : 'manual',
    needs: [],
    needsOthers: false,
  })).map((row) =>
    row.name === 'Spooler' ? { ...row, state: 'stopped', start: 'disabled' } : row,
  ),
  absent: [],
  failures: [],
  ids: SERVICE_FAILURES.map((one) => ({ id: one.id, returned: 0, cut: false })),
  unread: [],
  gaps: [],
};

describe('the reader of the services', () => {
  it('runs its helper for the days and the limit that the thresholds say, tells what it found, and holds it to a time', async () => {
    const { runner, calls } = fakeRunner(() => servicesReply);
    const reading = await createCollectors({ runner, now: () => NOW, selfPid: 1 }).services(
      signal(),
    );
    expect(reading).toMatchObject({
      status: 'ok',
      data: { windowDays: 7, absent: [], unread: [] },
    });
    const spooler =
      reading.status === 'ok'
        ? reading.data.services.find((one) => one.name === 'Spooler')
        : undefined;
    expect(spooler).toEqual({
      name: 'Spooler',
      state: 'stopped',
      start: 'disabled',
      needs: [],
      needsOthers: false,
    });
    expect(calls.map((call) => [call.script, call.args])).toEqual([
      [
        'doctor-services',
        { Days: THRESHOLDS.services.windowDays, MaxPerId: THRESHOLDS.services.maxPerId },
      ],
    ]);
    // The helper has a budget of its own (it stops asking the log after 25 seconds), and PowerShell takes a while to start: this is the time of the helper as a whole.
    expect(calls[0]?.options.timeoutMs).toBeGreaterThanOrEqual(30_000);
  });

  it('does not believe a helper that answers for another window than the one that it was asked for, or that names what is not in the table', async () => {
    const other = fakeRunner(() => ({ ...servicesReply, windowDays: 30 }));
    expect(
      await createCollectors({ runner: other.runner, now: () => NOW, selfPid: 1 }).services(
        signal(),
      ),
    ).toEqual({ status: 'gap', gap: { part: 'services', code: 'invalid' } });

    const named = fakeRunner(() => ({
      ...servicesReply,
      services: [
        ...servicesReply.services.slice(1),
        { name: 'AcmeBackupAgent', state: 'running', start: 'auto', needs: [], needsOthers: false },
      ],
    }));
    const reading = await createCollectors({
      runner: named.runner,
      now: () => NOW,
      selfPid: 1,
    }).services(signal());
    expect(reading).toEqual({ status: 'gap', gap: { part: 'services', code: 'invalid' } });
    expect(JSON.stringify(reading)).not.toContain('Acme');
  });

  it.each([
    ['unsupported', 'unsupported'],
    ['timeout', 'timeout'],
    ['not-found', 'unavailable'],
    ['failed', 'failed'],
  ] as const)(
    'tells a helper that failed with %s as a gap of the services: %s',
    async (code, gap) => {
      const { runner } = fakeRunner(() => {
        throw new SystemError(code, 'The "doctor-services" helper failed: \\\\PC\\share');
      });
      const reading = await createCollectors({ runner, now: () => NOW, selfPid: 1 }).services(
        signal(),
      );
      expect(reading).toEqual({ status: 'gap', gap: { part: 'services', code: gap } });
      expect(JSON.stringify(reading)).not.toContain('share');
    },
  );

  it('is stopped before it begins when the work was stopped, and runs nothing', async () => {
    const { runner, calls } = fakeRunner(() => servicesReply);
    const stopped = new AbortController();
    stopped.abort(new Error('stop'));
    expect(
      await createCollectors({ runner, now: () => NOW, selfPid: 1 }).services(stopped.signal),
    ).toEqual({ status: 'gap', gap: { part: 'services', code: 'stopped' } });
    expect(calls).toEqual([]);
  });
});

describe('the readers', () => {
  it('run the helper of each reading, for a short sample, and leave out the program that started it', async () => {
    const { runner, calls } = fakeRunner(({ script }) =>
      script === 'doctor-health' ? healthReply : programsReply,
    );
    const collectors = createCollectors({ runner, now: () => NOW, selfPid: 777 });
    const health = await collectors.health(signal());
    const programs = await collectors.programs(signal());

    expect(health).toMatchObject({ status: 'ok', data: { memory: { usedPercent: 93.75 } } });
    expect(programs).toMatchObject({
      status: 'ok',
      data: {
        programs: [{ name: 'chrome', count: 2, workingSetBytes: 10 * GIB }, { name: 'Code' }],
      },
    });
    expect(calls.map((call) => [call.script, call.args])).toEqual([
      ['doctor-health', { SampleMs: SAMPLE_MS }],
      ['doctor-programs', { SampleMs: SAMPLE_MS, SkipPid: 777 }],
    ]);
    // Each is held to a time that it may take, so that a helper that is stuck does not hold the check.
    for (const call of calls) expect(call.options.timeoutMs).toBeGreaterThan(5000);
  });

  // c-cor 060211 F1: a check is asked for when the PC is slow, where Windows PowerShell alone can take tens of seconds to start.
  it('give every helper time to start on a slow PC, beyond what it gives itself', async () => {
    const { runner, calls } = fakeRunner(() => ({}));
    const collectors = createCollectors({ runner, now: () => NOW, selfPid: 1 });
    type Reader = (stop: AbortSignal, options: { probes: boolean }) => Promise<unknown>;
    for (const read of Object.values(collectors) as Reader[]) {
      await read(signal(), { probes: false });
    }
    await collectors.network(signal(), { probes: true });
    // What a helper gives itself before it tells what it has; the others are done in a few seconds.
    const own: Record<string, number> = {
      'doctor-events': 40_000,
      'doctor-crashes': 30_000,
      'doctor-services': 25_000,
      'doctor-startup': 10_000,
    };
    expect(calls.length).toBeGreaterThan(9);
    for (const call of calls) {
      expect(call.options.timeoutMs, call.script).toBeGreaterThanOrEqual(
        (own[call.script] ?? 5_000) + 40_000,
      );
    }
  });

  it.each([
    ['unsupported', 'unsupported'],
    ['timeout', 'timeout'],
    ['not-found', 'unavailable'],
    ['failed', 'failed'],
    ['invalid-argument', 'failed'],
  ] as const)('tell a helper that failed with %s as a gap: %s', async (code, gap) => {
    const { runner } = fakeRunner(() => {
      throw new SystemError(code, 'The "doctor-health" helper took too long: C:\\Users\\ana\\x');
    });
    const reading = await createCollectors({ runner, now: () => NOW, selfPid: 1 }).health(signal());
    // What the helper said is not in what is told: one word of a closed list.
    expect(reading).toEqual({ status: 'gap', gap: { part: 'health', code: gap } });
  });

  it('tell anything else that goes wrong as a failure, and never throw it', async () => {
    const { runner } = fakeRunner(() => {
      throw new TypeError('boom');
    });
    const collectors = createCollectors({ runner, now: () => NOW, selfPid: 1 });
    expect(await collectors.programs(signal())).toEqual({
      status: 'gap',
      gap: { part: 'programs', code: 'failed' },
    });
    expect(gapCodeOf(new TypeError('x'))).toBe('failed');
  });

  it('tell a reply that does not fit as invalid', async () => {
    const { runner } = fakeRunner(() => ({ takenAt: 1, secret: 'C:\\Users\\ana' }));
    expect(await createCollectors({ runner, now: () => NOW, selfPid: 1 }).health(signal())).toEqual(
      { status: 'gap', gap: { part: 'health', code: 'invalid' } },
    );
  });

  it('are stopped before they begin when the work was stopped, and run nothing', async () => {
    const { runner, calls } = fakeRunner(() => healthReply);
    const stopped = new AbortController();
    stopped.abort(new Error('stop'));
    const collectors = createCollectors({ runner, now: () => NOW, selfPid: 1 });
    expect(await collectors.health(stopped.signal)).toEqual({
      status: 'gap',
      gap: { part: 'health', code: 'stopped' },
    });
    expect(calls).toEqual([]);
  });

  it('say that they were stopped when the stop came while the helper ran, whatever it failed with', async () => {
    const controller = new AbortController();
    const { runner } = fakeRunner(() => {
      controller.abort(new Error('stop'));
      throw new SystemError('failed', 'ended');
    });
    expect(
      await createCollectors({ runner, now: () => NOW, selfPid: 1 }).programs(controller.signal),
    ).toEqual({ status: 'gap', gap: { part: 'programs', code: 'stopped' } });
  });
});

describe('the fix', () => {
  const policy = createProgramPolicy({ selfPids: () => [42, 43], selfName: 'Beekeeper' });
  const request = (patch: Record<string, unknown> = {}) =>
    ({
      name: 'chrome',
      members: [
        { pid: 4100, startedAt: 1_766_318_400_000 },
        { pid: 4188, startedAt: 1_766_318_401_000 },
      ],
      mode: 'polite',
      ...patch,
    }) as const;

  it('names each process by its id, the moment it began and its name as hexadecimal, so that no name can be read as part of the command line', async () => {
    const { runner, calls } = fakeRunner(() => ({
      verified: 2,
      ended: 2,
      remaining: 0,
      denied: 0,
      gone: 0,
    }));
    const ports = createFixPorts({ runner, policy, logger: createFakeLogger() });
    expect(await ports.closePrograms(request(), signal())).toEqual({ status: 'closed' });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.script).toBe('doctor-close');
    expect(calls[0]?.args).toEqual({
      Targets: `4100:1766318400000:${hexOf('chrome')}|4188:1766318401000:${hexOf('chrome')}`,
      Mode: 'polite',
      WaitMs: 5000,
    });
    expect(hexOf('Käse')).toBe('4bc3a47365');
    expect(targetsOf(request({ name: '-rf', members: [{ pid: 1, startedAt: 2 }] }))).toBe(
      `1:2:${hexOf('-rf')}`,
    );
  });

  it('says that a program which Windows would not let end is refused, only when it is a force that was refused for all that were left', async () => {
    const { runner, calls } = fakeRunner(() => ({
      verified: 2,
      ended: 0,
      remaining: 2,
      denied: 2,
      gone: 0,
    }));
    const ports = createFixPorts({ runner, policy, logger: createFakeLogger() });
    expect(await ports.closePrograms(request({ mode: 'force' }), signal())).toEqual({
      status: 'denied',
    });
    expect(calls[0]?.args).toMatchObject({ Mode: 'force', WaitMs: 3000 });
    expect(await ports.closePrograms(request(), signal())).toEqual({ status: 'still-running' });
  });

  // c-win F2, c-cor F1 (P1): a refusal for what was left, after some had ended, was told as a refusal of the whole: "nothing was changed".
  it('says that a force that ended one process and was refused for the other is a program that is partly closed, and not a refusal of the whole', async () => {
    const { runner } = fakeRunner(() => ({
      verified: 2,
      ended: 1,
      remaining: 1,
      denied: 1,
      gone: 0,
    }));
    const ports = createFixPorts({ runner, policy, logger: createFakeLogger() });
    expect(await ports.closePrograms(request({ mode: 'force' }), signal())).toEqual({
      status: 'still-running',
      ended: 1,
    });
  });

  it.each([
    ['a program that is part of Windows', request({ name: 'lsass' })],
    ['a program that is Beekeeper, whatever the case', request({ name: 'BEEKEEPER' })],
    ['a process of this program', request({ members: [{ pid: 43, startedAt: 5 }] })],
    ['a force of the shell', request({ name: 'explorer', mode: 'force' })],
    ['the shell, asked politely', request({ name: 'Explorer', mode: 'polite' })],
    ['no process', request({ members: [] })],
    [
      'more processes than a reading holds',
      request({
        members: Array.from({ length: MAX_MEMBERS + 1 }, (_u, index) => ({
          pid: 1000 + index,
          startedAt: 5,
        })),
      }),
    ],
  ])('is not asked of the helper at all for %s: nothing is done', async (_what, refused) => {
    const logger = createFakeLogger();
    const { runner, calls } = fakeRunner(() => ({
      verified: 1,
      ended: 1,
      remaining: 0,
      denied: 0,
      gone: 0,
    }));
    const ports = createFixPorts({ runner, policy, logger });
    expect(await ports.closePrograms(refused, signal())).toEqual({ status: 'denied' });
    expect(calls).toEqual([]);
    expect(logger.warn).toHaveBeenCalled();
  });

  it('does not ask the shell to close either, though the commands may: what the doctor found by a figure is not what the user said', async () => {
    const { runner, calls } = fakeRunner(() => ({
      verified: 1,
      ended: 1,
      remaining: 0,
      denied: 0,
      gone: 0,
    }));
    const ports = createFixPorts({ runner, policy, logger: createFakeLogger() });
    for (const mode of ['polite', 'force'] as const) {
      expect(await ports.closePrograms(request({ name: 'explorer', mode }), signal())).toEqual({
        status: 'denied',
      });
    }
    expect(calls).toEqual([]);
  });

  it('is told as nothing done where PowerShell cannot run, and as not known for any other failure, so that the doctor says so', async () => {
    const unsupported = fakeRunner(() => {
      throw new SystemError('unsupported', 'x');
    });
    expect(
      await createFixPorts({
        runner: unsupported.runner,
        policy,
        logger: createFakeLogger(),
      }).closePrograms(request(), signal()),
    ).toEqual({ status: 'denied' });
    const stuck = fakeRunner(() => {
      throw new SystemError('timeout', 'x');
    });
    await expect(
      createFixPorts({ runner: stuck.runner, policy, logger: createFakeLogger() }).closePrograms(
        request(),
        signal(),
      ),
    ).rejects.toThrow('x');
  });
});

describe('the fix that turns off a startup entry', () => {
  const policy = createProgramPolicy({ selfPids: () => [42], selfName: 'Beekeeper' });
  const HASH = 'a'.repeat(64);
  const request = (patch: Record<string, unknown> = {}) =>
    ({
      source: 'run-user',
      hexName: hexOf('Spotify'),
      valueKind: 'string',
      fingerprint: HASH,
      prior: 'none',
      ...patch,
    }) as const;

  it('hands the helper the identity as one text and nothing else, and holds it to a time', async () => {
    const { runner, calls } = fakeRunner(() => ({ outcome: 'turned-off' }));
    const ports = createFixPorts({ runner, policy, logger: createFakeLogger() });
    expect(await ports.disableStartup(request(), signal())).toEqual({ status: 'turned-off' });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.script).toBe('doctor-startup-off');
    expect(calls[0]?.args).toEqual({ Target: `run-user:${hexOf('Spotify')}:s:${HASH}:none` });
    expect(calls[0]?.options.timeoutMs).toBeGreaterThanOrEqual(20_000);
    expect(calls[0]?.options.timeoutMs).toBeLessThanOrEqual(60_000);
    await ports.disableStartup(
      request({ valueKind: 'expand', prior: '020000000000000000000000' }),
      signal(),
    );
    expect(calls[1]?.args).toEqual({
      Target: `run-user:${hexOf('Spotify')}:e:${HASH}:020000000000000000000000`,
    });
  });

  it.each(['turned-off', 'already-off', 'changed', 'denied', 'not-confirmed', 'unknown'] as const)(
    'tells %s as it was said',
    async (outcome) => {
      const { runner } = fakeRunner(() => ({ outcome }));
      const ports = createFixPorts({ runner, policy, logger: createFakeLogger() });
      expect(await ports.disableStartup(request(), signal())).toEqual({ status: outcome });
    },
  );

  it.each([
    ['another word', { outcome: 'deleted' }],
    ['a word and more', { outcome: 'turned-off', note: 'C:\\Users\\ana' }],
    ['no word', {}],
    ['nothing', null],
    ['a text', 'turned-off'],
  ])('tells an answer that is %s as not known: nothing is taken for done', async (_what, reply) => {
    const { runner } = fakeRunner(() => reply);
    const ports = createFixPorts({ runner, policy, logger: createFakeLogger() });
    expect(await ports.disableStartup(request(), signal())).toEqual({ status: 'unknown' });
  });

  it.each([
    ['another source', request({ source: 'run-machine' })],
    ['a name that is not hex', request({ hexName: 'Spotify' })],
    ['a name in upper case', request({ hexName: 'ABCD' })],
    ['a name of an odd number of digits', request({ hexName: 'abc' })],
    ['no name', request({ hexName: '' })],
    ['a name that is too long', request({ hexName: 'ab'.repeat(257) })],
    ['a fingerprint that is short', request({ fingerprint: 'a'.repeat(63) })],
    ['a fingerprint that is not hex', request({ fingerprint: 'g'.repeat(64) })],
    ['a prior that is another word', request({ prior: 'on' })],
    ['a prior of the wrong length', request({ prior: '02'.repeat(11) })],
    ['a kind of value that is not one', request({ valueKind: 'binary' })],
    ['a text that would be read as a switch', request({ hexName: '-rf' })],
  ])('is not asked of the helper at all for %s: nothing is done', async (_what, refused) => {
    const logger = createFakeLogger();
    const { runner, calls } = fakeRunner(() => ({ outcome: 'turned-off' }));
    const ports = createFixPorts({ runner, policy, logger });
    expect(await ports.disableStartup(refused, signal())).toEqual({ status: 'denied' });
    expect(calls).toEqual([]);
    expect(logger.warn).toHaveBeenCalled();
  });

  it('is told as nothing done where PowerShell cannot run, and as not known for any other failure, so that the doctor says so', async () => {
    const unsupported = fakeRunner(() => {
      throw new SystemError('unsupported', 'x');
    });
    expect(
      await createFixPorts({
        runner: unsupported.runner,
        policy,
        logger: createFakeLogger(),
      }).disableStartup(request(), signal()),
    ).toEqual({ status: 'denied' });
    const stuck = fakeRunner(() => {
      throw new SystemError('timeout', 'x');
    });
    await expect(
      createFixPorts({ runner: stuck.runner, policy, logger: createFakeLogger() }).disableStartup(
        request(),
        signal(),
      ),
    ).rejects.toThrow('x');
  });
});

describe('the rules for what may be done to a program', () => {
  const live = [100];
  const policy = createProgramPolicy({ selfPids: () => live, selfName: 'Beekeeper' });

  it('hold the programs that the commands hold, and the program itself, whatever the case', () => {
    for (const name of ['lsass', 'MsMpEng', 'svchost', 'Beekeeper', 'beekeeper', 'WINLOGON']) {
      expect(policy.protectedName(name), name).toBe(true);
    }
    for (const name of ['chrome', 'Code', 'notepad']) {
      expect(policy.protectedName(name), name).toBe(false);
    }
  });

  it('keep the desktop shell out of what is offered at all, and never let it be ended by force', () => {
    expect(policy.protectedName('explorer')).toBe(true);
    expect(policy.protectedName('Explorer')).toBe(true);
    expect(policy.noForce('Explorer')).toBe(true);
    expect(policy.noForce('chrome')).toBe(false);
  });

  it('look at the processes of this program as they are now, and not as they were when it was made', () => {
    expect(policy.isSelf(100)).toBe(true);
    expect(policy.isSelf(101)).toBe(false);
    live.push(101);
    expect(policy.isSelf(101)).toBe(true);
  });
});

describe('the doctor, put together as the app does it', () => {
  function powershell() {
    const sleeps: number[] = [];
    const fake = fakeExec(({ args }) => {
      const script = args[args.indexOf('-File') + 1] ?? '';
      if (script.endsWith('doctor-health.ps1'))
        return { stdout: successReply(healthReply), stderr: '' };
      if (script.endsWith('doctor-programs.ps1'))
        return { stdout: successReply(programsReply), stderr: '' };
      if (script.endsWith('doctor-activity.ps1'))
        return { stdout: successReply(activityReply), stderr: '' };
      if (script.endsWith('doctor-close.ps1')) {
        return {
          stdout: successReply({ verified: 2, ended: 2, remaining: 0, denied: 0, gone: 0 }),
          stderr: '',
        };
      }
      throw childProcessError({ code: 'ENOENT' });
    });
    return { ...fake, sleeps };
  }

  const build = (
    exec: ReturnType<typeof powershell>,
    enabled = () => true,
    documents?: () => string,
  ) =>
    createDoctor({
      resourcesDir: 'C:\\Program Files\\Beekeeper\\resources',
      logger: createFakeLogger(),
      enabled,
      ...(documents === undefined ? {} : { documents }),
      selfPids: () => [999],
      selfPid: 999,
      selfName: 'Beekeeper',
      newId: (() => {
        let counter = 0;
        return () => `d${(counter += 1).toString()}`;
      })(),
      exec: exec.exec,
      platform: 'win32',
      env: { SystemRoot: 'C:\\Windows', LOCALAPPDATA: 'C:\\Users\\ana\\AppData\\Local' },
      now: () => NOW,
      sleep: (milliseconds) => {
        exec.sleeps.push(milliseconds);
        return Promise.resolve();
      },
    });

  it('reads the PC with the helpers of the app, offers the fix, closes what was measured and measures again', async () => {
    const exec = powershell();
    const doctor = build(exec);
    const diagnosed = await doctor.service.diagnose('task:t1', signal());
    if (!diagnosed.ok) throw new Error('no diagnosis');
    expect(diagnosed.diagnosis.findings[0]).toMatchObject({ rule: 'memory-full' });
    expect(diagnosed.diagnosis.proposals[0]).toMatchObject({ id: 'f1', title: 'Close chrome' });

    const applied = await doctor.service.apply('task:t1', 'f1', { signal: signal() });
    expect(applied).toMatchObject({ ok: true, fix: { completion: 'confirmed' } });

    const runs = exec.calls.map((call) => ({
      file: call.file,
      script: call.args[call.args.indexOf('-File') + 1],
      rest: call.args.slice(call.args.indexOf('-File') + 2),
    }));
    expect(runs.map((run) => run.script)).toEqual([
      'C:\\Program Files\\Beekeeper\\resources\\scripts\\doctor-health.ps1',
      'C:\\Program Files\\Beekeeper\\resources\\scripts\\doctor-programs.ps1',
      'C:\\Program Files\\Beekeeper\\resources\\scripts\\doctor-activity.ps1',
      'C:\\Program Files\\Beekeeper\\resources\\scripts\\doctor-close.ps1',
      'C:\\Program Files\\Beekeeper\\resources\\scripts\\doctor-health.ps1',
    ]);
    expect(runs[0]?.file).toBe('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
    expect(runs[0]?.rest).toEqual(['-SampleMs', '1000']);
    expect(runs[1]?.rest).toEqual(['-SampleMs', '1000', '-SkipPid', '999']);
    expect(runs[2]?.rest).toEqual(['-SampleMs', '1000']);
    // The closing helper is told which processes, as they were measured, and where it keeps what it compiles.
    expect(runs[3]?.rest).toEqual([
      '-Targets',
      `4100:${NOW - 3_600_000}:${hexOf('chrome')}|4188:${NOW - 3_599_000}:${hexOf('chrome')}`,
      '-Mode',
      'polite',
      '-WaitMs',
      '5000',
      '-CacheDir',
      'C:\\Users\\ana\\AppData\\Local\\Beekeeper\\cache',
    ]);
    // It waits for the PC to settle before it measures again.
    expect(exec.sleeps).toEqual([2500]);
  });

  // c-win f90e1e5..3fd9315 F1: Windows PowerShell alone can take tens of seconds to start, so a 5 s limit left the report in the folder of the start.
  it('gives the lookup of the Documents folder the same time to start as the readings', async () => {
    const exec = powershell();
    const doctor = build(exec, undefined, () => 'C:\\Users\\ana\\Documents');
    const check = doctor.family.modules.find((candidate) => candidate.id === 'doctor-check');
    await check?.run({ scope: 'task:t1' }, runContext({ now: new Date(NOW) }));

    const lookup = exec.calls.find((call) =>
      call.args.some((arg) => arg.endsWith('doctor-documents.ps1')),
    );
    expect(lookup?.options?.timeout).toBeGreaterThanOrEqual(45_000);
  });

  it('does not read anything while the doctor is switched off, and the tools are not there', async () => {
    const exec = powershell();
    const doctor = build(exec, () => false);
    expect(await doctor.service.diagnose('task:t1', signal())).toEqual({
      ok: false,
      reason: 'off',
    });
    expect(await doctor.service.diagnoseEvents(signal())).toEqual({ ok: false, reason: 'off' });
    expect(await doctor.service.diagnoseStartup(taskScope('t1'), signal())).toEqual({
      ok: false,
      reason: 'off',
    });
    expect(exec.calls).toEqual([]);
    expect(doctor.family.visible?.(doctor.family.tools[0]!, { taskId: 't1' })).toBe(false);
  });

  it('reads the system log with the helper of the app, told how far back to read and how many records to take, and tells what it counted: the check of the log is reachable through the real composition', async () => {
    const exec = fakeExec(({ args }) => {
      const script = args[args.indexOf('-File') + 1] ?? '';
      if (script.endsWith('doctor-events.ps1')) {
        return { stdout: successReply(eventsReply), stderr: '' };
      }
      throw childProcessError({ code: 'ENOENT' });
    });
    const doctor = build({ ...exec, sleeps: [] });
    const checked = await doctor.service.diagnoseEvents(signal());
    if (!checked.ok) throw new Error('no diagnosis');
    expect(checked.diagnosis.findings.map((finding) => finding.rule)).toEqual([
      'ev-unexpected-shutdown',
    ]);
    expect(checked.diagnosis.gaps).toEqual([]);
    expect(
      exec.calls.map((call) => [
        call.args[call.args.indexOf('-File') + 1],
        call.args.slice(call.args.indexOf('-File') + 2),
      ]),
    ).toEqual([
      [
        'C:\\Program Files\\Beekeeper\\resources\\scripts\\doctor-events.ps1',
        ['-Days', '7', '-MaxPerId', '1000'],
      ],
    ]);
    // The tool is among the ones that the family hands to the Queen, and is a look at this PC.
    expect(doctor.family.tools.map((tool) => tool.name)).toContain('check_events');
  });

  it('reads what starts with Windows with the helper of the app, told how many entries of a source to tell, and tells what it found: the check of the startup entries is reachable through the real composition', async () => {
    const exec = fakeExec(({ args }) => {
      const script = args[args.indexOf('-File') + 1] ?? '';
      if (script.endsWith('doctor-startup.ps1')) {
        return { stdout: successReply(startupReply), stderr: '' };
      }
      throw childProcessError({ code: 'ENOENT' });
    });
    const doctor = build({ ...exec, sleeps: [] });
    const checked = await doctor.service.diagnoseStartup(taskScope('t1'), signal());
    if (!checked.ok) throw new Error('no diagnosis');
    expect(checked.diagnosis.findings.map((finding) => finding.rule)).toEqual(['startup-optional']);
    expect(checked.diagnosis.gaps).toEqual([]);
    // The entry has no identity (the script told none), so nothing is offered for it.
    expect(checked.diagnosis.proposals).toEqual([]);
    expect(
      exec.calls.map((call) => [
        call.args[call.args.indexOf('-File') + 1],
        call.args.slice(call.args.indexOf('-File') + 2),
      ]),
    ).toEqual([
      [
        'C:\\Program Files\\Beekeeper\\resources\\scripts\\doctor-startup.ps1',
        ['-MaxPerSource', '40'],
      ],
    ]);
    expect(doctor.family.tools.map((tool) => tool.name)).toContain('check_startup');
  });

  it('reads the services with the helper of the app, told how far back to read the log and how many records of each id to take, and tells what it found: the check of the services is reachable through the real composition', async () => {
    const exec = fakeExec(({ args }) => {
      const script = args[args.indexOf('-File') + 1] ?? '';
      if (script.endsWith('doctor-services.ps1')) {
        return { stdout: successReply(servicesReply), stderr: '' };
      }
      throw childProcessError({ code: 'ENOENT' });
    });
    const doctor = build({ ...exec, sleeps: [] });
    const checked = await doctor.service.diagnoseServices('printing', signal());
    if (!checked.ok) throw new Error('no diagnosis');
    expect(checked.diagnosis.findings.map((finding) => finding.rule)).toEqual(['sv-disabled']);
    expect(checked.diagnosis.gaps).toEqual([]);
    // Nothing is offered: no service is started, stopped or changed by the doctor.
    expect(checked.diagnosis.proposals).toEqual([]);
    expect(
      exec.calls.map((call) => [
        call.args[call.args.indexOf('-File') + 1],
        call.args.slice(call.args.indexOf('-File') + 2),
      ]),
    ).toEqual([
      [
        'C:\\Program Files\\Beekeeper\\resources\\scripts\\doctor-services.ps1',
        ['-Days', '7', '-MaxPerId', '1000'],
      ],
    ]);
    expect(doctor.family.tools.map((tool) => tool.name)).toContain('check_services');
  });

  it('turns off a startup entry with the helper of the app, which is handed the identity that the reading made and nothing else: the fix is reachable through the real composition', async () => {
    const hex = hexOf('Spotify');
    const fingerprint = 'b'.repeat(64);
    const exec = fakeExec(({ args }) => {
      const script = args[args.indexOf('-File') + 1] ?? '';
      if (script.endsWith('doctor-startup.ps1')) {
        return {
          stdout: successReply({
            ...startupReply,
            items: [
              {
                source: 'run-user',
                name: 'Spotify',
                program: 'Spotify',
                state: 'on',
                pin: { n: hex, k: 's', h: fingerprint, p: 'none' },
              },
            ],
          }),
          stderr: '',
        };
      }
      if (script.endsWith('doctor-startup-off.ps1')) {
        return { stdout: successReply({ outcome: 'turned-off' }), stderr: '' };
      }
      throw childProcessError({ code: 'ENOENT' });
    });
    const doctor = build({ ...exec, sleeps: [] });
    const scope = taskScope('t1');
    const checked = await doctor.service.diagnoseStartup(scope, signal());
    if (!checked.ok) throw new Error('no diagnosis');
    expect(checked.diagnosis.proposals.map((offer) => [offer.id, offer.title])).toEqual([
      ['f1', 'Turn off Spotify when Windows starts'],
    ]);
    const applied = await doctor.service.apply(scope, 'f1', { signal: signal() });
    expect(applied).toMatchObject({
      ok: true,
      fix: { completion: 'confirmed', verify: null, partly: false, followUp: null },
    });
    expect(
      exec.calls.map((call) => [
        call.args[call.args.indexOf('-File') + 1]?.split('\\').pop(),
        call.args.slice(call.args.indexOf('-File') + 2),
      ]),
    ).toEqual([
      ['doctor-startup.ps1', ['-MaxPerSource', '40']],
      ['doctor-startup-off.ps1', ['-Target', `run-user:${hex}:s:${fingerprint}:none`]],
    ]);
  });

  it('is told as a program that is not running when nothing was as measured, and never claims the fix helped', async () => {
    const exec = fakeExec(({ args }) => {
      const script = args[args.indexOf('-File') + 1] ?? '';
      if (script.endsWith('doctor-health.ps1'))
        return { stdout: successReply(healthReply), stderr: '' };
      if (script.endsWith('doctor-programs.ps1'))
        return { stdout: successReply(programsReply), stderr: '' };
      return {
        stdout: successReply({ verified: 0, ended: 0, remaining: 0, denied: 0, gone: 2 }),
        stderr: '',
      };
    });
    const doctor = build({ ...exec, sleeps: [] });
    await doctor.service.diagnose('task:t1', signal());
    const applied = await doctor.service.apply('task:t1', 'f1', { signal: signal() });
    expect(applied).toMatchObject({ ok: true, fix: { completion: 'already' } });
    expect(JSON.stringify(applied)).not.toMatch(/"outcome":"improved"/);
  });

  it('is stopped in the middle of a helper: the stop reaches the runner, and nothing more is done', async () => {
    const controller = new AbortController();
    const exec = fakeExec(({ args }) => {
      const script = args[args.indexOf('-File') + 1] ?? '';
      if (script.endsWith('doctor-health.ps1'))
        return { stdout: successReply(healthReply), stderr: '' };
      if (script.endsWith('doctor-programs.ps1'))
        return { stdout: successReply(programsReply), stderr: '' };
      if (script.endsWith('doctor-activity.ps1'))
        return { stdout: successReply(activityReply), stderr: '' };
      controller.abort(new Error('stop'));
      throw childProcessError({ code: 'ABORT_ERR' });
    });
    const doctor = build({ ...exec, sleeps: [] });
    await doctor.service.diagnose('task:t1', signal());
    const applied = await doctor.service.apply('task:t1', 'f1', { signal: controller.signal });
    // It was started, so what came of it is not known: it may be done in part.
    expect(applied).toMatchObject({ ok: true, fix: { completion: 'unknown', partly: true } });
  });

  it('knows its way around a PC that is not Windows: nothing runs and every reading is a gap', async () => {
    const exec = powershell();
    const doctor = createDoctor({
      resourcesDir: '/opt/beekeeper',
      logger: createFakeLogger(),
      enabled: () => true,
      selfPids: () => [],
      selfName: 'beekeeper',
      newId: () => 'd1',
      exec: exec.exec,
      platform: 'linux',
      env: {},
      now: () => NOW,
    });
    const result = await doctor.service.diagnose('task:t1', signal());
    expect(result).toMatchObject({
      ok: true,
      diagnosis: {
        gaps: [{ code: 'unsupported' }, { code: 'unsupported' }, { code: 'unsupported' }],
      },
    });
    expect(exec.calls).toEqual([]);
  });
});
