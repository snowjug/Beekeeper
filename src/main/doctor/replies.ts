/**
 * What the helper scripts of the doctor say, checked before anything is made of it. A reply is data written by a script on the PC, and what a script read is data
 * written by someone else (the name of a process): each reply is held to a strict shape (a field that is not named is refused, a number must be a number in the
 * range that it can be), and a reply that does not fit is no reading, whatever else it says: it is a gap, told by one word. What is made of a good reply is made of
 * numbers and of names that `programName` keeps, and of nothing else.
 */
import { z } from 'zod';
import {
  EVENT_LEVELS,
  takesLevel,
  watchedEvent,
  watchedProvider,
} from '@shared/hive/doctor/events';
import {
  ADAPTER_KINDS,
  ADDRESS_STATES,
  CONNECTIVITY_STATES,
  DNS_KINDS,
  FETCH_RESULTS,
  GAP_CODES,
  GAP_PARTS,
  LOOKUP_RESULTS,
  MAX_ADAPTERS,
  MAX_EVENT_GROUPS,
  MAX_MEMBERS,
  MAX_PINGS,
  MAX_PROGRAMS,
  PROXY_KINDS,
  type AdapterReading,
  type EventGroup,
  type EventsReading,
  type Gap,
  type HealthReading,
  type NetworkReading,
  type ProgramMember,
  type ProgramReading,
  type ProgramUse,
  type Reading,
} from '@shared/hive/doctor/readings';
import { normalStopCode } from '@shared/hive/doctor/stopcodes';
import { programName } from '@shared/hive/doctor/text';
import type { CloseOutcome } from '../hive/doctor/ports';

const percent = z.number().min(0).max(100);
const wholeNumber = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const epochMs = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);

const GapSchema = z.object({ part: z.enum(GAP_PARTS), code: z.enum(GAP_CODES) }).strict();
const GapsSchema = z.array(GapSchema).max(10);

const HealthReplySchema = z
  .object({
    takenAt: epochMs,
    cpu: z
      .object({
        percent,
        cores: z.number().int().min(1).max(4096),
        windowMs: z.number().int().min(0).max(120_000),
      })
      .strict()
      .nullable(),
    memory: z
      .object({
        totalBytes: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
        availableBytes: wholeNumber,
        commitPercent: percent.nullable(),
      })
      .strict()
      .nullable(),
    disks: z
      .array(
        z
          .object({
            drive: z.string().regex(/^[A-Za-z]:$/),
            totalBytes: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
            freeBytes: wholeNumber,
          })
          .strict(),
      )
      .max(26),
    uptimeSeconds: z.number().int().min(0).max(3_153_600_000).nullable(),
    gaps: GapsSchema,
  })
  .strict();

/** A clock that disagrees with this one by more than this is not trusted: the reading is stamped with the time here. */
const CLOCK_SLACK_MS = 10 * 60_000;

function stamp(takenAt: number, now: number): number {
  return Math.abs(takenAt - now) <= CLOCK_SLACK_MS ? takenAt : now;
}

const invalid = (part: Gap['part']): Reading<never> => ({
  status: 'gap',
  gap: { part, code: 'invalid' },
});

/** The health of the PC, or why it could not be read. A part that the script could not read is null in it, and said in its gaps. */
export function parseHealth(data: unknown, now: number): Reading<HealthReading> {
  const parsed = HealthReplySchema.safeParse(data);
  if (!parsed.success) return invalid('health');
  const reply = parsed.data;
  const gaps: Gap[] = [...reply.gaps];

  let memory: HealthReading['memory'] = null;
  if (reply.memory !== null) {
    const { totalBytes, availableBytes, commitPercent } = reply.memory;
    if (availableBytes <= totalBytes) {
      memory = {
        totalBytes,
        availableBytes,
        usedPercent: ((totalBytes - availableBytes) / totalBytes) * 100,
        commitPercent,
      };
    } else {
      gaps.push({ part: 'memory', code: 'invalid' });
    }
  }

  const disks = reply.disks.flatMap((disk) =>
    disk.freeBytes <= disk.totalBytes
      ? [
          {
            drive: disk.drive.toUpperCase(),
            totalBytes: disk.totalBytes,
            freeBytes: disk.freeBytes,
          },
        ]
      : [],
  );
  if (disks.length < reply.disks.length) gaps.push({ part: 'disks', code: 'invalid' });

  return {
    status: 'ok',
    data: {
      at: stamp(reply.takenAt, now),
      cpu: reply.cpu,
      memory,
      disks,
      uptimeSeconds: reply.uptimeSeconds,
      gaps,
    },
  };
}

const ProcessRowSchema = z
  .object({
    pid: z.number().int().positive().max(0xffffffff),
    name: z.string().min(1).max(260),
    cpu: percent.nullable(),
    ws: wholeNumber.nullable(),
    start: epochMs.nullable(),
    window: z.boolean().nullable(),
  })
  .strict();

const ProgramsReplySchema = z
  .object({
    takenAt: epochMs,
    windowMs: z.number().int().min(0).max(120_000),
    cores: z.number().int().min(1).max(4096),
    totalMemoryBytes: wholeNumber,
    processes: z.array(ProcessRowSchema).max(1500),
    cut: z.boolean(),
    gaps: GapsSchema,
  })
  .strict();

type ProcessRow = z.infer<typeof ProcessRowSchema>;

const sumKnown = (values: ReadonlyArray<number | null>): number | null => {
  const known = values.flatMap((value) => (value === null ? [] : [value]));
  return known.length === 0 ? null : known.reduce((sum, value) => sum + value, 0);
};

/** One program of all the processes that run from one file, as the list shows it. Processes with a window come first among its members, then the biggest. */
function programOf(name: string, rows: readonly ProcessRow[]): ProgramUse {
  const ordered = [...rows].sort(
    (a, b) =>
      Number(b.window === true) - Number(a.window === true) ||
      (b.ws ?? 0) - (a.ws ?? 0) ||
      a.pid - b.pid,
  );
  const members: ProgramMember[] = ordered.slice(0, MAX_MEMBERS).map((row) => ({
    pid: row.pid,
    startedAt: row.start,
    hasWindow: row.window === true,
  }));
  const cpu = sumKnown(rows.map((row) => row.cpu));
  return {
    name,
    count: rows.length,
    cpuPercent: cpu === null ? null : Math.min(100, cpu),
    workingSetBytes: sumKnown(rows.map((row) => row.ws)),
    hasWindow: rows.some((row) => row.window === true),
    members,
    membersCut: rows.length > MAX_MEMBERS,
  };
}

/**
 * The programs that use the PC: the processes grouped by the name of the file that they run from (a name that is not a plain name is no program that the doctor
 * tells, and its processes are left out), the heaviest first, as many as a reading holds. The list holds the biggest users of the processor and then the biggest
 * of the memory, so that what a rule looks for in either is in it.
 */
export function parsePrograms(data: unknown, now: number): Reading<ProgramReading> {
  const parsed = ProgramsReplySchema.safeParse(data);
  if (!parsed.success) return invalid('programs');
  const reply = parsed.data;

  const groups = new Map<string, { name: string; rows: ProcessRow[] }>();
  for (const row of reply.processes) {
    const name = programName(row.name);
    if (name === null) continue;
    const key = name.toLowerCase();
    const group = groups.get(key);
    if (group === undefined) groups.set(key, { name, rows: [row] });
    else group.rows.push(row);
  }
  const all = [...groups.values()].map(({ name, rows }) => programOf(name, rows));

  const byMemory = [...all].sort((a, b) => (b.workingSetBytes ?? 0) - (a.workingSetBytes ?? 0));
  const byCpu = [...all].sort((a, b) => (b.cpuPercent ?? 0) - (a.cpuPercent ?? 0));
  const chosen = new Map<string, ProgramUse>();
  const take = (use: ProgramUse | undefined): void => {
    if (use !== undefined && chosen.size < MAX_PROGRAMS) chosen.set(use.name.toLowerCase(), use);
  };
  // The first half of the list is the processor's, the rest the memory's: whatever one of them holds, the other cannot push it out.
  const half = Math.floor(MAX_PROGRAMS / 2);
  byCpu.slice(0, half).forEach(take);
  byMemory.forEach(take);
  const programs = [...chosen.values()].sort(
    (a, b) =>
      (b.workingSetBytes ?? 0) - (a.workingSetBytes ?? 0) ||
      (b.cpuPercent ?? 0) - (a.cpuPercent ?? 0) ||
      a.name.localeCompare(b.name),
  );

  return {
    status: 'ok',
    data: {
      at: stamp(reply.takenAt, now),
      windowMs: reply.windowMs,
      cores: reply.cores,
      totalMemoryBytes: reply.totalMemoryBytes,
      programs,
      cut: reply.cut || all.length > programs.length,
      gaps: reply.gaps,
    },
  };
}

const AdapterRowSchema = z
  .object({
    kind: z.enum(ADAPTER_KINDS),
    up: z.boolean(),
    /** Megabits a second; null when Windows gave none. */
    speed: z.number().min(0).max(1_000_000).nullable(),
    address: z.enum(ADDRESS_STATES),
    gateway: z.boolean(),
    dns: z.enum(DNS_KINDS),
  })
  .strict();

/** A time in milliseconds: never negative, and no more than the two minutes that the longest check may take. */
const milliseconds = z.number().int().min(0).max(120_000);

/** The router, asked a few times: how many times, how many it did not answer, and the middle answer (there is one when at least one answer came, and not otherwise). */
const PingSchema = z
  .object({
    sent: z.number().int().min(1).max(MAX_PINGS),
    lost: z.number().int().min(0).max(MAX_PINGS),
    ms: milliseconds.nullable(),
  })
  .strict()
  .refine((ping) => ping.lost <= ping.sent && (ping.lost === ping.sent) === (ping.ms === null));

/** A name that was looked up: found, with how long it took, or not (and then no time is told). */
const LookupSchema = z
  .object({ result: z.enum(LOOKUP_RESULTS), ms: milliseconds.nullable() })
  .strict()
  .refine((lookup) => (lookup.result === 'ok') === (lookup.ms !== null));

/** A page that was fetched: the right one or another one (a page came, and it is told how long it took), or none (and then no time is told). */
const FetchSchema = z
  .object({ result: z.enum(FETCH_RESULTS), ms: milliseconds.nullable() })
  .strict()
  .refine((page) => (page.result === 'ok' || page.result === 'portal') === (page.ms !== null));

/** What the internet checks found. A page is only fetched from a name that was found. */
const ProbesSchema = z
  .object({
    router: PingSchema.nullable(),
    lookup: LookupSchema.nullable(),
    fetch: FetchSchema.nullable(),
  })
  .strict()
  .refine((probes) => probes.fetch === null || probes.lookup?.result === 'ok');

const NetworkReplySchema = z
  .object({
    takenAt: epochMs,
    adapters: z.array(AdapterRowSchema).max(MAX_ADAPTERS),
    connectivity: z.enum(CONNECTIVITY_STATES).nullable(),
    proxy: z.enum(PROXY_KINDS).nullable(),
    probes: ProbesSchema.nullable(),
    gaps: GapsSchema,
  })
  .strict();

export interface NetworkReplyOptions {
  /** The helper was asked to make the internet checks. A reply that has their findings when it was not asked to make them is no reading. */
  probes: boolean;
}

/**
 * How the PC is connected, or why it could not be read. The schema has no field that could hold the name of an adapter or of a network, an address, a name of a server
 * or the text of a proxy setting: a script that sent one would make the reply no reading. An adapter that is not up has nothing, whatever the script said of it. The internet
 * checks are a part of it only when they were asked for: a helper that asked the internet when it was not asked to is not believed, whatever it found.
 */
export function parseNetwork(
  data: unknown,
  now: number,
  options: NetworkReplyOptions = { probes: false },
): Reading<NetworkReading> {
  const parsed = NetworkReplySchema.safeParse(data);
  if (!parsed.success) return invalid('network');
  const reply = parsed.data;
  if (reply.probes !== null && !options.probes) return invalid('network');
  const adapters = reply.adapters.map((row): AdapterReading => {
    if (!row.up) {
      return {
        kind: row.kind,
        up: false,
        speedMbps: null,
        address: 'none',
        gateway: false,
        dns: 'none',
      };
    }
    const speed = row.speed === null ? 0 : Math.round(row.speed);
    return {
      kind: row.kind,
      up: true,
      speedMbps: speed >= 1 ? speed : null,
      address: row.address,
      gateway: row.gateway,
      dns: row.dns,
    };
  });
  return {
    status: 'ok',
    data: {
      at: stamp(reply.takenAt, now),
      adapters,
      connectivity: reply.connectivity,
      proxy: reply.proxy,
      probes: reply.probes,
      gaps: reply.gaps,
    },
  };
}

/** One group of the System log: what the script counted for an id and a level of a provider. Nothing that a record says has a field here. */
const EventRowSchema = z
  .object({
    provider: z.string().min(1).max(64),
    id: z.number().int().min(1).max(65_535),
    level: z.enum(EVENT_LEVELS),
    count: z.number().int().min(1).max(1_000_000),
    days: z.number().int().min(1).max(32),
    lastAt: epochMs,
    /** The stop code of a blue screen, in the one way that the script writes it: "0x" and one to eight digits of hex, in lower case. */
    code: z
      .string()
      .regex(/^0x[0-9a-f]{1,8}$/)
      .nullable(),
    cut: z.boolean(),
  })
  .strict();

const EventsReplySchema = z
  .object({
    takenAt: epochMs,
    windowDays: z.number().int().min(1).max(31),
    groups: z.array(EventRowSchema).max(MAX_EVENT_GROUPS),
    unread: z.array(z.string().max(64)).max(32),
    gaps: GapsSchema,
  })
  .strict();

export interface EventsReplyOptions {
  /** How many days of the log the helper was asked to read: a reply for another window is no reading. */
  windowDays: number;
}

/**
 * What the System log holds of the pairs that the doctor watches, or why it could not be read. The schema has no field that could hold the text of a record, a path or a name:
 * a script that sent one would make the reply no reading. A group of a provider, an id or a level that the table does not name is left out (it was not asked for, and is never told
 * or judged); a stop code with a pair that has none, a group twice, more days than there are records or than the window spans, or a window that was not asked for make the reply
 * no reading, since a script that does that is wrong and not believed. The names of the providers are the table's, whatever the case that the script wrote.
 */
export function parseEvents(
  data: unknown,
  now: number,
  options: EventsReplyOptions,
): Reading<EventsReading> {
  const parsed = EventsReplySchema.safeParse(data);
  if (!parsed.success) return invalid('system-log');
  const reply = parsed.data;
  if (reply.windowDays !== options.windowDays) return invalid('system-log');
  const at = stamp(reply.takenAt, now);
  const kept = new Set<string>();
  const groups: EventGroup[] = [];
  for (const row of reply.groups) {
    if (row.days > row.count || row.days > reply.windowDays + 1) return invalid('system-log');
    const watched = watchedProvider(row.provider);
    const event = watched === undefined ? undefined : watchedEvent(row.provider, row.id);
    if (watched === undefined || event === undefined || !takesLevel(event, row.level)) continue;
    // A code is there for the pair that carries one and for no other.
    if (row.code !== null && event.stopCode !== true) return invalid('system-log');
    const code = row.code === null ? null : normalStopCode(row.code);
    const key = `${watched.provider}|${row.id.toString()}|${row.level}|${code ?? ''}`;
    if (kept.has(key)) return invalid('system-log');
    kept.add(key);
    groups.push({
      provider: watched.provider,
      id: row.id,
      level: row.level,
      count: row.count,
      days: row.days,
      lastAt: Math.min(row.lastAt, at),
      code,
      cut: row.cut,
    });
  }
  const unread = [
    ...new Set(
      reply.unread.flatMap((name) => {
        const watched = watchedProvider(name);
        return watched === undefined ? [] : [watched.provider];
      }),
    ),
  ];
  return {
    status: 'ok',
    data: { at, windowDays: reply.windowDays, groups, unread, gaps: reply.gaps },
  };
}

const CloseReplySchema = z
  .object({
    verified: z.number().int().min(0).max(1000),
    ended: z.number().int().min(0).max(1000),
    remaining: z.number().int().min(0).max(1000),
    denied: z.number().int().min(0).max(1000),
    gone: z.number().int().min(0).max(1000),
  })
  .strict()
  .refine(
    (reply) => reply.ended + reply.remaining === reply.verified && reply.denied <= reply.verified,
  );

/**
 * What came of a request to close, from what the script counted. A reply that does not add up is an answer that cannot be told: what was done is not known.
 * Nothing was running as measured: nothing was done. Everything that was asked has ended: closed. A fix by force that Windows refused for all that were left and
 * of which none had ended: denied. Anything else that is still running: still running, with how many did end when some did (a refusal for what was left is no
 * refusal of the whole when some ended: that was changed, and "nothing was changed" would be false).
 */
export function parseClose(data: unknown, mode: 'polite' | 'force'): CloseOutcome {
  const parsed = CloseReplySchema.safeParse(data);
  if (!parsed.success) return { status: 'unknown' };
  const { verified, ended, remaining, denied } = parsed.data;
  if (verified === 0) return { status: 'not-running' };
  if (remaining === 0) return { status: 'closed' };
  if (mode === 'force' && ended === 0 && denied > 0 && denied >= remaining) {
    return { status: 'denied' };
  }
  return ended > 0 ? { status: 'still-running', ended } : { status: 'still-running' };
}
