/**
 * What the helper scripts of the doctor say, checked before anything is made of it. A reply is data written by a script on the PC, and what a script read is data
 * written by someone else (the name of a process): each reply is held to a strict shape (a field that is not named is refused, a number must be a number in the
 * range that it can be), and a reply that does not fit is no reading, whatever else it says: it is a gap, told by one word. What is made of a good reply is made of
 * numbers and of names that `programName` keeps, and of nothing else.
 */
import { win32 } from 'node:path';
import { z } from 'zod';
import { CRASH_SOURCES } from '@shared/hive/doctor/crashes';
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
  MAX_CRASH_GROUPS,
  MAX_EVENT_GROUPS,
  MAX_MEMBERS,
  MAX_PINGS,
  MAX_PROGRAMS,
  MAX_STARTUP_ITEMS,
  MAX_STARTUP_PER_SOURCE,
  MAX_UNUSUAL,
  PROXY_KINDS,
  SERVICE_STARTS,
  SERVICE_STATES,
  SIGNATURE_STATES,
  STARTUP_SOURCES,
  STARTUP_STATES,
  UNUSUAL_PLACES,
  type AdapterReading,
  type ActivityReading,
  type BackgroundReading,
  type CrashGroup,
  type CrashesReading,
  type EventGroup,
  type EventsReading,
  type Gap,
  type HealthReading,
  type NetworkReading,
  type ProgramMember,
  type ProgramReading,
  type ProgramUse,
  type Reading,
  type ServiceFailure,
  type ServiceIdRead,
  type ServiceItem,
  type ServicesReading,
  type StartupItem,
  type StartupReading,
} from '@shared/hive/doctor/readings';
import { SERVICES, SERVICE_FAILURES, failureOf, serviceNamed } from '@shared/hive/doctor/services';
import { normalStopCode } from '@shared/hive/doctor/stopcodes';
import { packagedApp } from '@shared/hive/doctor/startup';
import { entryName, programName, startupProgramName } from '@shared/hive/doctor/text';
import type { CloseOutcome, StartupOffRequest, StartupOutcome } from '../hive/doctor/ports';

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

const BackgroundReplySchema = z
  .object({
    takenAt: epochMs,
    programs: z
      .array(
        z
          .object({
            name: z.string().min(1).max(260),
            where: z.enum(UNUSUAL_PLACES),
            signature: z.enum(SIGNATURE_STATES),
          })
          .strict(),
      )
      .max(MAX_UNUSUAL),
    unread: z.number().int().min(0).max(100_000),
    cut: z.boolean(),
    gaps: GapsSchema,
  })
  .strict();

/** The programs of the background that run from an unusual place, each by a name that the doctor tells (a name that is not a plain name is none). */
export function parseBackground(data: unknown, now: number): Reading<BackgroundReading> {
  const parsed = BackgroundReplySchema.safeParse(data);
  if (!parsed.success) return invalid('background');
  const reply = parsed.data;
  const programs = reply.programs.flatMap((row) => {
    const name = programName(row.name);
    return name === null ? [] : [{ name, where: row.where, signature: row.signature }];
  });
  return {
    status: 'ok',
    data: {
      at: stamp(reply.takenAt, now),
      programs,
      unread: reply.unread,
      cut: reply.cut,
      gaps: reply.gaps,
    },
  };
}

const ActivityReplySchema = z
  .object({
    takenAt: epochMs,
    windowMs: z.number().int().min(0).max(600_000),
    disks: z
      .array(
        z
          .object({
            disk: z.number().int().min(0).max(999),
            drives: z.array(z.string().regex(/^[A-Z]:$/)).max(26),
            busyPercent: percent,
          })
          .strict(),
      )
      .max(32)
      .nullable(),
    gpu: z
      .object({
        percent,
        programs: z.array(z.object({ name: z.string().min(1).max(260), percent }).strict()).max(3),
      })
      .strict()
      .nullable(),
    gaps: GapsSchema,
  })
  .strict();

/** How busy the drives and the graphics processor were (DO-02); a program by a name that the doctor tells (a name that is not a plain name is left out). */
export function parseActivity(data: unknown, now: number): Reading<ActivityReading> {
  const parsed = ActivityReplySchema.safeParse(data);
  if (!parsed.success) return invalid('activity');
  const reply = parsed.data;
  const gpu =
    reply.gpu === null
      ? null
      : {
          percent: reply.gpu.percent,
          programs: reply.gpu.programs.flatMap((row) => {
            const name = programName(row.name);
            return name === null ? [] : [{ name, percent: row.percent }];
          }),
        };
  return {
    status: 'ok',
    data: {
      at: stamp(reply.takenAt, now),
      windowMs: reply.windowMs,
      disks: reply.disks,
      gpu,
      gaps: reply.gaps,
    },
  };
}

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
    ...(rows.some((row) => row.window === true) || rows.every((row) => row.window === false)
      ? {}
      : { unsureWindow: true as const }),
    members,
    membersCut: rows.length > MAX_MEMBERS,
  };
}

/**
 * The programs that use the PC: the processes grouped by the name of the file that they run from (a name that is not a plain name is no program that the doctor
 * tells, and its processes are left out), the heaviest first, as many as a reading holds. The list holds the biggest users of the processor and then the biggest
 * of the memory, so that what a rule looks for in either is in it.
 */
export function parsePrograms(
  data: unknown,
  now: number,
  pick?: 'windowless',
): Reading<ProgramReading> {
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
  // The background check takes the heaviest of those without a window, not those of them that happen to be among the heaviest of all (c-cor 105851 F2).
  const all = [...groups.values()]
    .map(({ name, rows }) => programOf(name, rows))
    .filter((use) => pick === undefined || (!use.hasWindow && use.unsureWindow !== true));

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

const CrashRowSchema = z
  .object({
    kind: z.enum(['crash', 'hang']),
    program: z.string().max(80).nullable(),
    code: z
      .string()
      .regex(/^[0-9a-f]{8}$/)
      .nullable(),
    count: z.number().int().min(1).max(100_000),
    days: z.array(z.number().int()).min(1).max(32),
    lastAt: epochMs,
  })
  .strict();

const CrashesReplySchema = z
  .object({
    takenAt: epochMs,
    windowDays: z.number().int().min(1).max(31),
    groups: z.array(CrashRowSchema).max(MAX_CRASH_GROUPS),
    others: z.number().int().min(0).max(1_000_000),
    ids: z
      .array(
        z
          .object({
            id: z.number().int(),
            returned: z.number().int().min(0).max(100_000),
            cut: z.boolean(),
          })
          .strict(),
      )
      .max(CRASH_SOURCES.length),
    unread: z.boolean(),
    gaps: GapsSchema,
  })
  .strict();

export interface CrashesReplyOptions {
  /** How many days of the log the helper was asked to read: a reply for another window is no reading. */
  windowDays: number;
}

/**
 * What the Application log holds of the programs that crashed or stopped responding, or why it could not be read. The schema has no field for a path, a version or the text of a
 * record, and a name is kept only when it is a plain name of a program (else it is no name): any program can write to that log. A code with a hang, a day that is no day, more days than
 * records or than the window spans, or a window that was not asked for make the reply no reading.
 */
export function parseCrashes(
  data: unknown,
  now: number,
  options: CrashesReplyOptions,
): Reading<CrashesReading> {
  const parsed = CrashesReplySchema.safeParse(data);
  if (!parsed.success) return invalid('application-log');
  const reply = parsed.data;
  if (reply.windowDays !== options.windowDays) return invalid('application-log');
  if (new Set(reply.ids.map((one) => one.id)).size !== reply.ids.length) {
    return invalid('application-log');
  }
  if (reply.ids.some((one) => !CRASH_SOURCES.some((source) => source.id === one.id))) {
    return invalid('application-log');
  }
  const at = stamp(reply.takenAt, now);
  const groups: CrashGroup[] = [];
  for (const row of reply.groups) {
    if (row.kind === 'hang' && row.code !== null) return invalid('application-log');
    if (row.days.length > row.count || row.days.length > reply.windowDays + 1) {
      return invalid('application-log');
    }
    if (!row.days.every(isDayNumber) || new Set(row.days).size !== row.days.length) {
      return invalid('application-log');
    }
    groups.push({
      kind: row.kind,
      program: row.program === null ? null : programName(row.program),
      code: row.code === null ? null : `0x${row.code}`,
      count: row.count,
      days: [...row.days],
      lastAt: Math.min(row.lastAt, at),
    });
  }
  return {
    status: 'ok',
    data: {
      at,
      windowDays: reply.windowDays,
      groups,
      others: reply.others,
      cut: reply.ids.some((one) => one.cut),
      // A query that was not answered is a part that was not read, whether or not the script said so.
      unread: reply.unread || reply.ids.length < CRASH_SOURCES.length,
      gaps: reply.gaps,
    },
  };
}

/**
 * The shapes of the parts of the private identity that the script gives to an entry that may be turned off: the name as hex of its UTF-8 (a name of at most 64 characters is at most 192 bytes:
 * 384 digits, and the shape allows 512), the SHA-256 of the command as it is written, and the approval as it was ("none", or its twelve bytes). The script that turns the entry off holds its
 * argument to the same shapes, and so does the port that hands it over.
 */
const STARTUP_HEX_NAME = /^(?:[0-9a-f]{2}){1,256}$/;
const STARTUP_FINGERPRINT = /^[0-9a-f]{64}$/;
const STARTUP_PRIOR = /^(?:none|[0-9a-f]{24})$/;

/** The identity as the script prints it: "n" the name in hex, "k" the kind of the value ("s" for text, "e" for text with variables), "h" the fingerprint and "p" the approval as it was. */
const StartupPinSchema = z
  .object({
    n: z.string().regex(STARTUP_HEX_NAME),
    k: z.enum(['s', 'e']),
    h: z.string().regex(STARTUP_FINGERPRINT),
    p: z.string().regex(STARTUP_PRIOR),
  })
  .strict();

/**
 * One entry that starts with Windows, as the script tells it. The name and the program are text that someone else wrote and are held to a length here, and to what a plain name is when the
 * reading is made (see `parseStartup`); nothing else of an entry has a field, so a script that sent a command, a path or an argument would make the reply no reading.
 */
const StartupRowSchema = z
  .object({
    source: z.enum(STARTUP_SOURCES),
    name: z.string().max(256).nullable(),
    program: z.string().max(256).nullable(),
    state: z.enum(STARTUP_STATES),
    pin: StartupPinSchema.nullable(),
  })
  .strict();

const StartupSourcesSchema = z.array(z.enum(STARTUP_SOURCES)).max(STARTUP_SOURCES.length);

const StartupReplySchema = z
  .object({
    takenAt: epochMs,
    items: z.array(StartupRowSchema).max(MAX_STARTUP_ITEMS),
    cut: StartupSourcesSchema,
    unread: StartupSourcesSchema,
    gaps: GapsSchema,
  })
  .strict();

/**
 * What starts when the user signs in, or why it could not be read. A name or a program that is not a plain name (one that a reader would see otherwise than it is written, a path, a quote) is
 * told as none, and never cleaned: the entry is kept, since it is there. The program is the file name that the script made (its ending already taken off): one that cleaning would
 * change (a blank at its ends, a second ending) is none too, and an entry whose program is none has no identity. A reply that no script that is right could write makes it no reading: a source twice in the lists of those cut
 * or unread, a source that is both, a source that is unread and has entries, one that has more entries than a source may be read for, a name twice in a source (Windows does not tell
 * two names apart that differ in case), a program for the entry of a Startup folder (nothing is made of the command of a file), and a source that is unread or cut with no word that says
 * so among the gaps (a reading that is not whole is never told as one that is).
 */
export function parseStartup(data: unknown, now: number): Reading<StartupReading> {
  const parsed = StartupReplySchema.safeParse(data);
  if (!parsed.success) return invalid('startup');
  const reply = parsed.data;
  const cut = new Set(reply.cut);
  const unread = new Set(reply.unread);
  if (cut.size !== reply.cut.length || unread.size !== reply.unread.length) {
    return invalid('startup');
  }
  if (reply.cut.some((source) => unread.has(source))) return invalid('startup');
  const told = (code: Gap['code'] | null): boolean =>
    reply.gaps.some((gap) => gap.part === 'startup' && (code === null || gap.code === code));
  if (unread.size > 0 && !told(null)) return invalid('startup');
  if (cut.size > 0 && !told('partial')) return invalid('startup');
  const perSource = new Map<string, Set<string>>();
  const count = new Map<string, number>();
  const items: StartupItem[] = [];
  for (const row of reply.items) {
    if (unread.has(row.source)) return invalid('startup');
    const taken = (count.get(row.source) ?? 0) + 1;
    if (taken > MAX_STARTUP_PER_SOURCE) return invalid('startup');
    count.set(row.source, taken);
    // Nothing is made of the command of a file of a Startup folder, and an app from the Microsoft Store has none.
    if (row.program !== null && !row.source.startsWith('run-')) return invalid('startup');
    // An identity is for an entry of the user's own list that is on, whose program is told and whose name is the one that it is the identity of: anywhere else it is a script that is wrong.
    if (
      row.pin !== null &&
      (row.source !== 'run-user' ||
        row.state !== 'on' ||
        row.program === null ||
        row.name === null ||
        row.pin.n !== Buffer.from(row.name, 'utf8').toString('hex'))
    ) {
      return invalid('startup');
    }
    // An app from the Microsoft Store is told by the name that a person knows it by, from the name of its package.
    const packaged = row.source === 'packaged' && row.name !== null ? packagedApp(row.name) : null;
    const name = entryName(packaged === null ? row.name : packaged.label);
    // The script has taken the ending off the program already: the name is held to what it is, as it is (see `startupProgramName`), and an entry whose program is none has no identity,
    // since nothing is ever offered for it.
    const program =
      packaged !== null
        ? packaged.program
        : row.program === null
          ? null
          : startupProgramName(row.program);
    if (row.name !== null) {
      // A name that is told is told once for a source: Windows has no two entries of a name that differs only in case.
      const seen = perSource.get(row.source) ?? new Set<string>();
      const key = row.name.toLowerCase();
      if (seen.has(key)) return invalid('startup');
      seen.add(key);
      perSource.set(row.source, seen);
    }
    items.push({
      source: row.source,
      name,
      program,
      state: row.state,
      identity:
        row.pin === null || name === null || program === null
          ? null
          : {
              hexName: row.pin.n,
              valueKind: row.pin.k === 'e' ? 'expand' : 'string',
              fingerprint: row.pin.h,
              prior: row.pin.p,
            },
    });
  }
  return {
    status: 'ok',
    data: {
      at: stamp(reply.takenAt, now),
      items,
      cut: [...cut],
      unread: [...unread],
      gaps: reply.gaps,
    },
  };
}

const ServiceRowSchema = z
  .object({
    name: z.string().min(1).max(40),
    state: z.enum(SERVICE_STATES),
    start: z.enum(SERVICE_STARTS),
    needs: z.array(z.string().min(1).max(40)).max(SERVICES.length),
    needsOthers: z.boolean(),
  })
  .strict();

const ServiceFailureRowSchema = z
  .object({
    service: z.string().min(1).max(40).nullable(),
    id: z.number().int(),
    count: z.number().int().min(1).max(100_000),
    days: z.array(z.number().int()).max(32),
    lastAt: epochMs,
  })
  .strict();

const ServiceIdReadSchema = z
  .object({
    id: z.number().int(),
    returned: z.number().int().min(0).max(100_000),
    cut: z.boolean(),
  })
  .strict();

const ServicesReplySchema = z
  .object({
    takenAt: epochMs,
    windowDays: z.number().int().min(1).max(31),
    services: z.array(ServiceRowSchema).max(SERVICES.length),
    absent: z.array(z.string().min(1).max(40)).max(SERVICES.length),
    failures: z.array(ServiceFailureRowSchema).max((SERVICES.length + 1) * SERVICE_FAILURES.length),
    ids: z.array(ServiceIdReadSchema).max(SERVICE_FAILURES.length),
    unread: z.array(z.enum(['services', 'failures'])).max(2),
    gaps: GapsSchema,
  })
  .strict();

/** A day as a number like 20261222 (year, month, day of this PC): the shape of one, and no more (the script makes them from real dates). */
function isDayNumber(day: number): boolean {
  const month = Math.floor(day / 100) % 100;
  return (
    day >= 20_000_101 &&
    day <= 99_991_231 &&
    month >= 1 &&
    month <= 12 &&
    day % 100 >= 1 &&
    day % 100 <= 31
  );
}

export interface ServicesReplyOptions {
  /** The number of days that the log was asked for: a reply for another number is not the answer to the question. */
  windowDays: number;
}

/**
 * The services of the table (and what the Service Control Manager wrote of them), or why they could not be read. A reply that no script that is right could write is no reading: a name that
 * is not in the table, a service twice, a state that is not in the closed lists, an id that is not one of the eight, a day that is no day, more days than records, records of one id
 * that are more than the log gave for it, and a reply that does not account for every service of the table (each is there, or is said to be absent) or for every id (each gave what it gave)
 * without saying that the states or the log were not read in full.
 */
export function parseServices(
  data: unknown,
  now: number,
  options: ServicesReplyOptions,
): Reading<ServicesReading> {
  const parsed = ServicesReplySchema.safeParse(data);
  if (!parsed.success) return invalid('services');
  const reply = parsed.data;
  if (reply.windowDays !== options.windowDays) return invalid('services');
  if (new Set(reply.unread).size !== reply.unread.length) return invalid('services');
  const at = stamp(reply.takenAt, now);

  const known = new Set<string>();
  const services: ServiceItem[] = [];
  for (const row of reply.services) {
    const one = serviceNamed(row.name);
    if (one === undefined || known.has(one.name)) return invalid('services');
    known.add(one.name);
    const needs: string[] = [];
    for (const name of row.needs) {
      const needed = serviceNamed(name);
      if (needed === undefined) return invalid('services');
      if (needed.name !== one.name && !needs.includes(needed.name)) needs.push(needed.name);
    }
    services.push({
      name: one.name,
      state: row.state,
      start: row.start,
      needs,
      needsOthers: row.needsOthers,
    });
  }
  const absent: string[] = [];
  for (const name of reply.absent) {
    const one = serviceNamed(name);
    if (one === undefined || known.has(one.name)) return invalid('services');
    known.add(one.name);
    absent.push(one.name);
  }
  if (!reply.unread.includes('services') && known.size !== SERVICES.length) {
    return invalid('services');
  }

  const read = new Map<number, ServiceIdRead>();
  for (const row of reply.ids) {
    if (failureOf(row.id) === undefined || read.has(row.id)) return invalid('services');
    read.set(row.id, { id: row.id, returned: row.returned, cut: row.cut });
  }
  if (!reply.unread.includes('failures') && read.size !== SERVICE_FAILURES.length) {
    return invalid('services');
  }

  const kept = new Set<string>();
  const matched = new Map<number, number>();
  const failures: ServiceFailure[] = [];
  for (const row of reply.failures) {
    if (!read.has(row.id)) return invalid('services');
    let service: string | null = null;
    if (row.service !== null) {
      const one = serviceNamed(row.service);
      if (one === undefined) return invalid('services');
      service = one.name;
    }
    const key = `${service ?? ''}|${row.id.toString()}`;
    if (kept.has(key)) return invalid('services');
    kept.add(key);
    const days = row.days;
    const ordered = days.every(
      (day, index) => isDayNumber(day) && (index === 0 || (days[index - 1] ?? 0) < day),
    );
    if (!ordered || days.length > row.count || days.length > reply.windowDays + 1) {
      return invalid('services');
    }
    matched.set(row.id, (matched.get(row.id) ?? 0) + row.count);
    failures.push({
      service,
      id: row.id,
      count: row.count,
      days,
      lastAt: Math.min(row.lastAt, at),
    });
  }
  for (const [id, count] of matched) {
    if (count > (read.get(id)?.returned ?? 0)) return invalid('services');
  }

  return {
    status: 'ok',
    data: {
      at,
      windowDays: reply.windowDays,
      services,
      absent,
      failures,
      ids: [...read.values()],
      unread: reply.unread,
      gaps: reply.gaps,
    },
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

/** What the request to turn off a startup entry is held to before it is handed over: the one source that is changed, and the shapes of the identity (see `STARTUP_HEX_NAME`). */
const StartupOffRequestSchema = z
  .object({
    source: z.literal('run-user'),
    hexName: z.string().regex(STARTUP_HEX_NAME),
    valueKind: z.enum(['string', 'expand']),
    fingerprint: z.string().regex(STARTUP_FINGERPRINT),
    prior: z.string().regex(STARTUP_PRIOR),
  })
  .strict();

/**
 * The one argument of the helper that turns a startup entry off: "run-user:<name in hex>:<s or e>:<fingerprint>:<none or the approval in hex>", or null for a request that is not an identity
 * that a reading made (another source, a text that is not hex, a fingerprint or an approval of another shape): such a request is no business of the helper, and nothing is handed over.
 */
export function startupTargetOf(request: StartupOffRequest): string | null {
  const parsed = StartupOffRequestSchema.safeParse(request);
  if (!parsed.success) return null;
  const { source, hexName, valueKind, fingerprint, prior } = parsed.data;
  return `${source}:${hexName}:${valueKind === 'expand' ? 'e' : 's'}:${fingerprint}:${prior}`;
}

/** The words that the helper that turns a startup entry off ends with: what it found and did, and nothing else. */
const StartupOffReplySchema = z
  .object({
    outcome: z.enum(['turned-off', 'already-off', 'changed', 'denied', 'not-confirmed', 'unknown']),
  })
  .strict();

/** What came of a request to turn off a startup entry, from the one word that the helper said. A reply that is not that is an answer that cannot be told: what was done is not known. */
export function parseStartupOff(data: unknown): StartupOutcome {
  const parsed = StartupOffReplySchema.safeParse(data);
  return parsed.success ? { status: parsed.data.outcome } : { status: 'unknown' };
}

const DocumentsReplySchema = z.object({ path: z.string().min(1).max(32_767) }).strict();

/** The user's Documents folder as Windows has it now, as `doctor-documents` says it, or null. */
export function parseDocuments(data: unknown): string | null {
  const parsed = DocumentsReplySchema.safeParse(data);
  return parsed.success && win32.isAbsolute(parsed.data.path) ? parsed.data.path : null;
}
