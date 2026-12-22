/**
 * Fakes and builders for the tests of the PC doctor: a clock, drafts of offers, readings, and a PC that is a function of what was done to it (a program that is
 * closed frees its memory), so that a scenario can be told from the first reading to the verdict.
 */
import { createHash } from 'node:crypto';
import type { FixTarget, ProgramTarget, ProposalDraft } from '@shared/hive/doctor/fixes';
import type { EventLevel } from '@shared/hive/doctor/events';
import type {
  AdapterReading,
  ActivityReading,
  BackgroundReading,
  CrashGroup,
  CrashesReading,
  EventGroup,
  EventsReading,
  Gap,
  HealthReading,
  NetworkReading,
  ProbeReading,
  ProgramReading,
  ProgramUse,
  Reading,
  ServiceIdRead,
  ServiceItem,
  ServicesReading,
  StartupIdentity,
  StartupItem,
  StartupReading,
} from '@shared/hive/doctor/readings';
import { SERVICES, SERVICE_FAILURES } from '@shared/hive/doctor/services';
import { THRESHOLDS } from '@shared/hive/doctor/thresholds';
import type {
  CloseOutcome,
  CloseRequest,
  DoctorCollectors,
  FixPorts,
  ProgramPolicy,
  StartupOffRequest,
  StartupOutcome,
} from '@main/hive/doctor/ports';
import type { HistoryStore } from '@main/hive/doctor/recurrence';
import { createDoctorService, type DoctorService } from '@main/hive/doctor/service';
import type { TrendReader } from '@main/hive/doctor/ports';
import { createFakeLogger } from '../../commands/helpers';

export const GIB = 1024 ** 3;
export const START = Date.UTC(2026, 11, 21, 12, 0, 0);

export class FakeClock {
  constructor(public now = START) {}
  readonly read = (): number => this.now;
  advance(ms: number): void {
    this.now += ms;
  }
}

/** Timers that the clock drives: what was asked to run after a while runs when the clock has come to it, in the order of the times, and can be called off. */
export class FakeTimers {
  private readonly timers: Array<{ at: number; run: () => void; off: boolean }> = [];

  constructor(private readonly clock: FakeClock) {}

  readonly later = (milliseconds: number, run: () => void): (() => void) => {
    const timer = { at: this.clock.now + milliseconds, run, off: false };
    this.timers.push(timer);
    return () => {
      timer.off = true;
    };
  };

  /** Moves the clock, and runs what came due on the way, each at its own time. */
  advance(milliseconds: number): void {
    const end = this.clock.now + milliseconds;
    for (;;) {
      const due = this.timers
        .filter((timer) => !timer.off && timer.at <= end)
        .sort((a, b) => a.at - b.at)[0];
      if (due === undefined) break;
      due.off = true;
      this.clock.now = Math.max(this.clock.now, due.at);
      due.run();
    }
    this.clock.now = end;
  }

  /** How many are waiting. */
  get pending(): number {
    return this.timers.filter((timer) => !timer.off).length;
  }
}

/** What a fix of a program is done to: the processes that were measured. A target of another kind is a test that is wrong. */
export function programsOfTarget(target: FixTarget): ProgramTarget {
  if (target.kind !== 'programs') throw new Error(`the target is of kind ${target.kind}`);
  return target;
}

export function closeDraft(overrides: Partial<ProposalDraft> = {}): ProposalDraft {
  return {
    kind: 'close-app',
    title: 'Close Chrome',
    preview: [
      'Asks Chrome to close, the way the X button of its window does.',
      'Anything in it that is not saved may be lost.',
    ],
    target: {
      kind: 'programs',
      name: 'chrome',
      members: [
        { pid: 4100, startedAt: START - 3_600_000 },
        { pid: 4188, startedAt: START - 3_599_000 },
      ],
    },
    evidence: ['mem.used', 'prog.chrome'],
    expect: {
      settleMs: THRESHOLDS.settleMs,
      symptom: { metric: 'memory-used-percent', before: 93, expected: 26, noise: 3 },
    },
    ...overrides,
  };
}

/** The numbers of a PC as a person would give them: 16 GB, a lot of it taken by one browser. */
export interface Machine {
  totalBytes: number;
  /** Bytes in use by what is not a listed program. */
  baseBytes: number;
  baseCpu: number;
  cores: number;
  uptimeSeconds: number;
  programs: Array<{
    name: string;
    workingSetBytes: number;
    cpuPercent: number;
    hasWindow: boolean;
    pids: number[];
    startedAt: number | null;
  }>;
}

export function machine(overrides: Partial<Machine> = {}): Machine {
  return {
    totalBytes: 16 * GIB,
    baseBytes: 3.5 * GIB,
    baseCpu: 6,
    cores: 8,
    uptimeSeconds: 3 * 86_400,
    programs: [
      {
        name: 'chrome',
        workingSetBytes: 9.8 * GIB,
        cpuPercent: 4,
        hasWindow: true,
        pids: [4100, 4188, 4202],
        startedAt: START - 3_600_000,
      },
      {
        name: 'Code',
        workingSetBytes: 1.2 * GIB,
        cpuPercent: 1,
        hasWindow: true,
        pids: [5100],
        startedAt: START - 7_200_000,
      },
      {
        name: 'MsMpEng',
        workingSetBytes: 0.4 * GIB,
        cpuPercent: 0.5,
        hasWindow: false,
        pids: [1800],
        startedAt: START - 86_400_000,
      },
    ],
    ...overrides,
  };
}

/** The readings of a machine as they are now. A reading is never more than the whole: the memory in use is at most the memory there is. */
export function healthOf(world: Machine, at: number): HealthReading {
  const asked = world.baseBytes + world.programs.reduce((sum, one) => sum + one.workingSetBytes, 0);
  const used = Math.min(world.totalBytes, asked);
  const cpu = world.baseCpu + world.programs.reduce((sum, one) => sum + one.cpuPercent, 0);
  return {
    at,
    cpu: { percent: Math.min(100, cpu), cores: world.cores, windowMs: 1200 },
    memory: {
      totalBytes: world.totalBytes,
      availableBytes: world.totalBytes - used,
      usedPercent: (used / world.totalBytes) * 100,
      commitPercent: null,
    },
    disks: [],
    uptimeSeconds: world.uptimeSeconds,
    gaps: [],
  };
}

export function programsOf(world: Machine, at: number): ProgramReading {
  const programs: ProgramUse[] = world.programs.map((one) => ({
    name: one.name,
    count: one.pids.length,
    cpuPercent: one.cpuPercent,
    workingSetBytes: one.workingSetBytes,
    hasWindow: one.hasWindow,
    members: one.pids.map((pid) => ({ pid, startedAt: one.startedAt, hasWindow: one.hasWindow })),
    membersCut: false,
  }));
  return {
    at,
    windowMs: 1200,
    cores: world.cores,
    totalMemoryBytes: world.totalBytes,
    programs,
    cut: false,
    gaps: [],
  };
}

export interface FakeWorld {
  world: Machine;
  collectors: DoctorCollectors;
  fixes: FixPorts;
  /** What was asked of the fix port, in order. */
  closes: CloseRequest[];
  /** What was asked of the port that turns a startup entry off, in order. */
  startups: StartupOffRequest[];
  /** Reads that were made, in order: "internet" is a reading of the network that was asked to make the internet checks. */
  reads: string[];
  /** What each reading of the network was asked, in order. */
  networkCalls: Array<{ probes: boolean }>;
  /** What the next readings are, instead of the machine: a gap, or a reading made by the test. */
  override: {
    health?: Reading<HealthReading>;
    programs?: Reading<ProgramReading>;
    network?: Reading<NetworkReading>;
    events?: Reading<EventsReading>;
    startup?: Reading<StartupReading>;
    services?: Reading<ServicesReading>;
    crashes?: Reading<CrashesReading>;
    background?: Reading<BackgroundReading>;
    activity?: Reading<ActivityReading>;
  };
  /** What the next close does, instead of closing: its outcome, or a function that runs (and may change the machine, or wait). */
  closeBehaviour: ((request: CloseRequest, signal: AbortSignal) => Promise<CloseOutcome>) | null;
  /** What the next change of a startup entry does, instead of turning it off. */
  startupBehaviour:
    ((request: StartupOffRequest, signal: AbortSignal) => Promise<StartupOutcome>) | null;
  /** Runs when a reading is begun, with its part ("programs"): a test changes the machine here between two checks. */
  onRead: ((part: string) => void) | null;
}

/** A Wi-Fi adapter that is joined, has an address and a router that gives the way out: what a PC that is online has. */
export function adapter(overrides: Partial<AdapterReading> = {}): AdapterReading {
  return {
    kind: 'wifi',
    up: true,
    speedMbps: 866,
    address: 'assigned',
    gateway: true,
    dns: 'router',
    ...overrides,
  };
}

/** The network of a PC that is online by Wi-Fi, and what a test changes of it. The internet checks were not made. */
export function networkOf(overrides: Partial<NetworkReading> = {}, at = START): NetworkReading {
  return {
    at,
    adapters: [adapter()],
    connectivity: 'internet',
    proxy: 'none',
    probes: null,
    gaps: [],
    ...overrides,
  };
}

/** What the internet checks find on a PC that is online: the router answers fast, a name is found at once and the page is the one that was expected. */
export function probesOf(overrides: Partial<ProbeReading> = {}): ProbeReading {
  return {
    router: { sent: 4, lost: 0, ms: 3 },
    lookup: { result: 'ok', ms: 24 },
    fetch: { result: 'ok', ms: 83 },
    ...overrides,
  };
}

/** What was read of the system log for one pair at one level: one record, five hours ago, on one day, as a test says it. */
export function eventGroup(
  provider: string,
  id: number,
  level: EventLevel,
  count = 1,
  extra: Partial<EventGroup> = {},
): EventGroup {
  return {
    provider,
    id,
    level,
    count,
    days: 1,
    lastAt: START - 5 * 3_600_000,
    code: null,
    cut: false,
    ...extra,
  };
}

/** The system log of a PC with what a test says in it (nothing by default: a quiet log), read in full. */
export function eventsOf(
  groups: EventGroup[] = [],
  overrides: Partial<EventsReading> = {},
  at = START,
): EventsReading {
  return {
    at,
    windowDays: THRESHOLDS.events.windowDays,
    groups,
    unread: [],
    gaps: [],
    ...overrides,
  };
}

/** The identity that an entry of the user's own list has when it may be turned off: made of its name and its command in a way that a test can tell apart (the name in hex, a hash of the command). */
export function identityOf(
  name: string,
  extra: Partial<StartupIdentity> = {},
  command = `"C:\\apps\\${name}.exe"`,
): StartupIdentity {
  return {
    hexName: Buffer.from(name, 'utf8').toString('hex'),
    valueKind: 'string',
    fingerprint: createHash('sha256').update(command, 'utf8').digest('hex'),
    prior: 'none',
    ...extra,
  };
}

/** One entry that starts with Windows, as a test says it: of the user's own list, on, and called by the name of the program. It has no identity unless the test gives one (`identityOf`). */
export function startupItem(program: string | null, extra: Partial<StartupItem> = {}): StartupItem {
  return {
    source: 'run-user',
    name: program,
    program,
    state: 'on',
    identity: null,
    ...extra,
  };
}

/** What starts with Windows on a PC, as a test says it (nothing by default), read in full. */
export function startupOf(
  items: StartupItem[] = [],
  overrides: Partial<StartupReading> = {},
  at = START,
): StartupReading {
  return { at, items, cut: [], unread: [], gaps: [], ...overrides };
}

/** A service of the table as Windows usually has it (running; by itself for the ones that always run, when it is needed for the others), unless a patch says another. */
export function serviceItem(name: string, patch: Partial<ServiceItem> = {}): ServiceItem {
  const known = SERVICES.find((one) => one.name === name);
  return {
    name,
    state: 'running',
    start: known?.always === true ? 'auto' : 'manual',
    needs: [],
    needsOthers: false,
    ...patch,
  };
}

/** The services of a PC that has them as Windows usually does, with what a test changes of them (by name) and of the reading; the log was read in full and held nothing. */
export function servicesReading(
  patches: Record<string, Partial<ServiceItem>> = {},
  overrides: Partial<ServicesReading> = {},
  at = START,
): ServicesReading {
  const ids: ServiceIdRead[] = SERVICE_FAILURES.map((one) => ({
    id: one.id,
    returned: 0,
    cut: false,
  }));
  return {
    at,
    windowDays: THRESHOLDS.services.windowDays,
    services: SERVICES.map((one) => serviceItem(one.name, patches[one.name] ?? {})),
    absent: [],
    failures: [],
    ids,
    unread: [],
    gaps: [],
    ...overrides,
  };
}

/** What the Application log held of the programs that crashed or froze. */
export function crashesReading(
  groups: CrashGroup[] = [],
  overrides: Partial<CrashesReading> = {},
  at = START,
): CrashesReading {
  return {
    at,
    windowDays: THRESHOLDS.crashes.windowDays,
    groups,
    others: 0,
    cut: false,
    unread: false,
    gaps: [],
    ...overrides,
  };
}

/** One group of the Application log, as a test says it: chrome crashed three times on one day unless it says otherwise. */
export function crashGroup(extra: Partial<CrashGroup> = {}): CrashGroup {
  return {
    kind: 'crash',
    program: 'chrome',
    code: '0xc0000005',
    count: 3,
    days: [20261222],
    lastAt: START - 3_600_000,
    ...extra,
  };
}

export function fakeWorld(clock: FakeClock, initial: Machine = machine()): FakeWorld {
  const state: FakeWorld = {
    world: initial,
    closes: [],
    startups: [],
    reads: [],
    networkCalls: [],
    override: {},
    closeBehaviour: null,
    startupBehaviour: null,
    onRead: null,
    collectors: {
      health: (signal) => {
        state.reads.push('health');
        state.onRead?.('health');
        if (signal.aborted) return Promise.resolve(gap('health', 'stopped'));
        return Promise.resolve(
          state.override.health ?? { status: 'ok', data: healthOf(state.world, clock.now) },
        );
      },
      programs: (signal) => {
        state.reads.push('programs');
        state.onRead?.('programs');
        if (signal.aborted) return Promise.resolve(gap('programs', 'stopped'));
        return Promise.resolve(
          state.override.programs ?? { status: 'ok', data: programsOf(state.world, clock.now) },
        );
      },
      network: (signal, options) => {
        state.reads.push(options.probes ? 'internet' : 'network');
        state.onRead?.('network');
        state.networkCalls.push({ probes: options.probes });
        if (signal.aborted) return Promise.resolve(gap('network', 'stopped'));
        return Promise.resolve(
          state.override.network ?? { status: 'ok', data: networkOf({}, clock.now) },
        );
      },
      events: (signal) => {
        state.reads.push('events');
        state.onRead?.('events');
        if (signal.aborted) return Promise.resolve(gap('system-log', 'stopped'));
        return Promise.resolve(
          state.override.events ?? { status: 'ok', data: eventsOf([], {}, clock.now) },
        );
      },
      startup: (signal) => {
        state.reads.push('startup');
        state.onRead?.('startup');
        if (signal.aborted) return Promise.resolve(gap('startup', 'stopped'));
        return Promise.resolve(
          state.override.startup ?? { status: 'ok', data: startupOf([], {}, clock.now) },
        );
      },
      services: (signal) => {
        state.reads.push('services');
        state.onRead?.('services');
        if (signal.aborted) return Promise.resolve(gap('services', 'stopped'));
        return Promise.resolve(
          state.override.services ?? {
            status: 'ok',
            data: servicesReading({}, {}, clock.now),
          },
        );
      },
      crashes: (signal) => {
        state.reads.push('crashes');
        state.onRead?.('crashes');
        if (signal.aborted) return Promise.resolve(gap('application-log', 'stopped'));
        return Promise.resolve(
          state.override.crashes ?? {
            status: 'ok',
            data: crashesReading([], {}, clock.now),
          },
        );
      },
      background: (signal) => {
        state.reads.push('background');
        state.onRead?.('background');
        if (signal.aborted) return Promise.resolve(gap('background', 'stopped'));
        return Promise.resolve(
          state.override.background ?? {
            status: 'ok',
            data: { at: clock.now, programs: [], unread: 0, cut: false, gaps: [] },
          },
        );
      },
      // Quiet unless a test says otherwise: no drive or graphics processor that a rule would say anything of.
      activity: (signal) => {
        state.reads.push('activity');
        state.onRead?.('activity');
        if (signal.aborted) return Promise.resolve(gap('activity', 'stopped'));
        return Promise.resolve(
          state.override.activity ?? {
            status: 'ok',
            data: {
              at: clock.now,
              windowMs: 1000,
              disks: [{ disk: 0, drives: ['C:'], busyPercent: 2 }],
              gpu: { percent: 1, programs: [] },
              gaps: [],
            },
          },
        );
      },
    },
    fixes: {
      closePrograms: (request, signal) => {
        state.closes.push(request);
        if (state.closeBehaviour !== null) return state.closeBehaviour(request, signal);
        // The programs that match what was asked, by id, name and time of start, end.
        let ended = 0;
        state.world = {
          ...state.world,
          programs: state.world.programs.filter((one) => {
            const matches =
              one.name === request.name &&
              one.pids.every((pid) =>
                request.members.some(
                  (member) => member.pid === pid && member.startedAt === one.startedAt,
                ),
              );
            if (matches) ended += 1;
            return !matches;
          }),
        };
        return Promise.resolve<CloseOutcome>({ status: ended > 0 ? 'closed' : 'not-running' });
      },
      disableStartup: (request, signal) => {
        state.startups.push(request);
        if (state.startupBehaviour !== null) return state.startupBehaviour(request, signal);
        return Promise.resolve<StartupOutcome>({ status: 'turned-off' });
      },
    },
  };
  return state;
}

export function gap(part: Gap['part'], code: Gap['code']): { status: 'gap'; gap: Gap } {
  return { status: 'gap', gap: { part, code } };
}

export const PROTECTED = new Set(['msmpeng', 'svchost', 'explorer', 'beekeeper']);

export const policy: ProgramPolicy = {
  protectedName: (name) => PROTECTED.has(name.toLowerCase()),
  noForce: (name) => name.toLowerCase() === 'explorer',
  isSelf: (pid) => pid === 999,
};

export interface Setup {
  service: DoctorService;
  world: FakeWorld;
  clock: FakeClock;
  state: { enabled: boolean; internetChecks: boolean };
  sleeps: number[];
  logger: ReturnType<typeof createFakeLogger>;
  /** The timers that the doctor was given, when they were asked for. */
  timers: FakeTimers | undefined;
}

/** The doctor over a fake PC, with a clock that a wait moves forward: on, and not stopped. */
export function setup(
  initial: Machine = machine(),
  options: {
    sleep?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
    /** The doctor is given timers that the clock drives (see `FakeTimers`), and the setup says them. Not asked for: the doctor sets no timer. */
    timers?: boolean;
    /** Where the doctor remembers its checks; none is given unless a test is about that. */
    history?: HistoryStore;
    /** The history of how busy the PC is (DO-11); none is given unless a test is about that. */
    trends?: TrendReader;
  } = {},
): Setup {
  const clock = new FakeClock();
  const world = fakeWorld(clock, initial);
  const state = { enabled: true, internetChecks: false };
  const sleeps: number[] = [];
  const logger = createFakeLogger();
  const timers = options.timers === true ? new FakeTimers(clock) : undefined;
  let counter = 0;
  const service = createDoctorService({
    collectors: world.collectors,
    fixes: world.fixes,
    policy,
    enabled: () => state.enabled,
    internetChecks: () => state.internetChecks,
    now: clock.read,
    sleep:
      options.sleep ??
      ((milliseconds, signal) => {
        sleeps.push(milliseconds);
        if (signal.aborted) return Promise.reject(signal.reason as Error);
        clock.advance(milliseconds);
        return Promise.resolve();
      }),
    ...(timers === undefined ? {} : { later: timers.later }),
    ...(options.history === undefined ? {} : { history: options.history }),
    ...(options.trends === undefined ? {} : { trends: options.trends }),
    newId: () => `d${(counter += 1).toString()}`,
    logger,
  });
  return { service, world, clock, state, sleeps, logger, timers };
}
