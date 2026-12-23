/**
 * What the doctor reads of the PC, as typed readings. Every part of a reading that could not be read is `null` and never a zero: a part that is not known
 * is not a part that is fine, and not one that is bad. A reading that could not be made at all is a gap, said in one word of a closed list of why and one
 * of what, so that no text of the PC is in it. The real readers (PowerShell helpers, on Windows) are in `src/main/doctor`; the logic is held to these types.
 */
import type { EventLevel } from './events';

/** Why a part could not be read. `declined` is a part that was not looked at, because of where it is kept (a folder on another computer or drive, or behind a link): it is no refusal by Windows. */
export const GAP_CODES = [
  'unsupported',
  'unavailable',
  'denied',
  'declined',
  'timeout',
  'failed',
  'invalid',
  'stopped',
  'partial',
] as const;
export type GapCode = (typeof GAP_CODES)[number];

/** What could not be read. */
export const GAP_PARTS = [
  'health',
  'cpu',
  'memory',
  'disks',
  'programs',
  'network',
  'adapters',
  'connectivity',
  'proxy',
  'probes',
  'system-log',
  'application-log',
  'startup',
  'services',
  'background',
  'activity',
  'drive-activity',
  'gpu',
] as const;
export type GapPart = (typeof GAP_PARTS)[number];

export interface Gap {
  part: GapPart;
  code: GapCode;
}

/** What a reader gives: the reading, or why it could not be made. It never throws what the PC said. */
export type Reading<T> = { status: 'ok'; data: T } | { status: 'gap'; gap: Gap };

export interface CpuReading {
  /** How busy the processors were over `windowMs`, 0 to 100 for all of them together. */
  percent: number;
  /** How many logical processors there are. */
  cores: number;
  /** How long the reading took: the percentage is the middle of the samples taken in it. */
  windowMs: number;
}

export interface MemoryReading {
  totalBytes: number;
  availableBytes: number;
  /** How much of the memory is in use, 0 to 100. */
  usedPercent: number;
  /** How much of what Windows may promise (memory and the paging file together) is promised, 0 to 100; null when it could not be read. */
  commitPercent: number | null;
}

export interface DiskReading {
  /** The drive as Windows writes it: "C:". Only the drives that are in this PC. */
  drive: string;
  totalBytes: number;
  freeBytes: number;
}

export interface HealthReading {
  /** Epoch milliseconds when the reading ended. */
  at: number;
  cpu: CpuReading | null;
  memory: MemoryReading | null;
  disks: DiskReading[];
  uptimeSeconds: number | null;
  gaps: Gap[];
}

/** A physical drive over a moment: its number, the letters on it and the share of the time that it was not idle, 0 to 100. */
export interface DriveActivity {
  disk: number;
  drives: string[];
  busyPercent: number;
}

/** The busiest engine of the graphics processor over a moment, and the programs that used it. */
export interface GpuActivity {
  percent: number;
  programs: Array<{ name: string; percent: number }>;
}

/** How busy the drives and the graphics processor were over a moment (DO-02). A part that could not be measured is null and said in the gaps. */
export interface ActivityReading {
  /** Epoch milliseconds when the reading ended. */
  at: number;
  /** How long the counters were watched. */
  windowMs: number;
  disks: DriveActivity[] | null;
  gpu: GpuActivity | null;
  gaps: Gap[];
}

/** One member of a program: a process, and when it began (null when Windows would not say, which makes it a process that nothing may be done to). */
export interface ProgramMember {
  pid: number;
  startedAt: number | null;
  hasWindow: boolean;
}

/** A program: all the processes that run from the same file, as one line of a list. */
export interface ProgramUse {
  /** The name of the program, as `programName` keeps it. */
  name: string;
  /** How many processes it has. */
  count: number;
  /** How much of all the processors it used over the window, 0 to 100; null when it could not be read. */
  cpuPercent: number | null;
  workingSetBytes: number | null;
  /** At least one of its processes shows a window that a person can close. */
  hasWindow: boolean;
  /** Windows did not say whether one of its processes has a window, and none is known to have one: it is not known to run in the background. */
  unsureWindow?: true;
  /** Its processes, at most `MAX_MEMBERS`. */
  members: ProgramMember[];
  /** It has more processes than `members` holds. */
  membersCut: boolean;
}

/** The most processes of one program that a reading holds. */
export const MAX_MEMBERS = 32;
/** The most programs that a reading holds: the heaviest by processor and by memory. */
export const MAX_PROGRAMS = 20;

export interface ProgramReading {
  at: number;
  windowMs: number;
  cores: number;
  totalMemoryBytes: number;
  programs: ProgramUse[];
  /** The PC runs more programs than the list holds. */
  cut: boolean;
  gaps: Gap[];
}

/** The programs that run without a window from a folder that programs are not usually run from (DO-07): which folder, and whether the file has a signature inside it. No path is held. */
export const UNUSUAL_PLACES = ['temp', 'downloads'] as const;
export type UnusualPlace = (typeof UNUSUAL_PLACES)[number];

/** Whether a file has a signature inside it: it has, it has none, or it could not be told. No chain or revocation is checked, so it is no proof of anything. */
export const SIGNATURE_STATES = ['present', 'absent', 'unknown'] as const;
export type SignatureState = (typeof SIGNATURE_STATES)[number];

/** The most such programs that a reading holds. */
export const MAX_UNUSUAL = 40;

export interface UnusualProgram {
  name: string;
  where: UnusualPlace;
  signature: SignatureState;
}

export interface BackgroundReading {
  at: number;
  programs: UnusualProgram[];
  /** The processes without a window whose file Windows did not name. */
  unread: number;
  /** There were more such programs than the list holds. */
  cut: boolean;
  gaps: Gap[];
}

/** What kind of connection an adapter makes. Anything that is neither is "other" (a cellular modem, a tethered phone). */
export const ADAPTER_KINDS = ['wifi', 'ethernet', 'other'] as const;
export type AdapterKind = (typeof ADAPTER_KINDS)[number];

/** Whether an adapter that is up has an address of its own from the network ("assigned"), one that it made up for itself when no network gave it one ("self"), or none. */
export const ADDRESS_STATES = ['assigned', 'self', 'none'] as const;
export type AddressState = (typeof ADDRESS_STATES)[number];

/** Whose name servers an adapter uses: the router's (the usual), a public service's, any other (a company's, one set by hand), or none. */
export const DNS_KINDS = ['router', 'public', 'other', 'none'] as const;
export type DnsKind = (typeof DNS_KINDS)[number];

/** What Windows itself says that a connection reaches. */
export const CONNECTIVITY_STATES = ['internet', 'local', 'none'] as const;
export type Connectivity = (typeof CONNECTIVITY_STATES)[number];

/** Whether Windows sends the traffic of programs through a proxy: none, one that was set by hand, or one that a script says which. The address of a proxy is never read into a reading. */
export const PROXY_KINDS = ['none', 'manual', 'script'] as const;
export type ProxyKind = (typeof PROXY_KINDS)[number];

/** One adapter of this PC that is a real one (not a virtual switch, a tunnel or a Bluetooth link). Nothing here names the adapter or the network that it is on. */
export interface AdapterReading {
  kind: AdapterKind;
  /** Windows says that the link is up: a cable that is plugged in, a Wi-Fi that is joined. */
  up: boolean;
  /** How fast the link runs, in megabits a second, as Windows says it; null when it did not say or the adapter is not up. */
  speedMbps: number | null;
  address: AddressState;
  /** The adapter has a way out of its own network (a default gateway). */
  gateway: boolean;
  dns: DnsKind;
}

/** The most adapters that a reading holds. */
export const MAX_ADAPTERS = 8;

/** How the router answered when it was asked to, a few times one after the other. */
export interface PingResult {
  /** How many times it was asked. */
  sent: number;
  /** How many of those it did not answer in time. */
  lost: number;
  /** How long the middle answer took, in milliseconds; null when none came. */
  ms: number | null;
}

/** The most that the router is asked in one check, and the most that a reading may say. */
export const MAX_PINGS = 10;

/**
 * The one address that the internet checks ask: the one that Windows itself asks to tell whether it is online. Its name is looked up and a small page of it is fetched, with
 * nothing of the user in either, and no other address is ever asked.
 */
export const INTERNET_CHECK_HOST = 'www.msftconnecttest.com';

/** How the looking up of a name ended: the name was found, it was not, or it took too long. */
export const LOOKUP_RESULTS = ['ok', 'failed', 'timeout'] as const;
export type LookupResult = (typeof LOOKUP_RESULTS)[number];

/**
 * How the fetching of a small test page ended: "ok" (the page that was expected), "portal" (a page that is not it, or a redirect: what a sign-in page of a public network or
 * a filter does), "failed" (the address could not be reached or answered with an error) or "timeout".
 */
export const FETCH_RESULTS = ['ok', 'portal', 'failed', 'timeout'] as const;
export type FetchResult = (typeof FETCH_RESULTS)[number];

/**
 * What the internet checks found: the router was asked to answer, a name of a Microsoft test address was looked up, and a small page of that address was fetched (only once its
 * name was found). They are made only when the user switched them on, and each is null when it could not be made (there is no router to ask, or no name to fetch from).
 */
export interface ProbeReading {
  router: PingResult | null;
  lookup: { result: LookupResult; ms: number | null } | null;
  fetch: { result: FetchResult; ms: number | null } | null;
}

export interface NetworkReading {
  /** Epoch milliseconds when the reading ended. */
  at: number;
  adapters: AdapterReading[];
  /** What Windows itself says that the PC reaches; null when it could not be read. */
  connectivity: Connectivity | null;
  proxy: ProxyKind | null;
  /** What the internet checks found; null when they were not made (they are off unless the user switched them on). */
  probes: ProbeReading | null;
  gaps: Gap[];
}

/**
 * What was read of the System log for one pair of the table (`events.ts`) at one level: how many records there are in the window, on how many different days, when the newest was
 * written, and, for a blue screen only, its stop code. Never a word of a record: the log is data written by someone else, and nothing of it but these numbers, a code in a hex
 * shape and the names that the table holds is kept.
 */
export interface EventGroup {
  /** The provider as the table names it, whatever the reply wrote. */
  provider: string;
  id: number;
  level: EventLevel;
  /** How many records there are in the window: at least this many when `cut`. */
  count: number;
  /** On how many different days (of this PC) there is at least one record. */
  days: number;
  /** Epoch milliseconds when the newest record was written. */
  lastAt: number;
  /** The stop code of a blue screen ("0x0000000a"), for the pair that carries one, and null for every other. */
  code: string | null;
  /** The query for this provider reached its limit: there may be more records than were counted. */
  cut: boolean;
}

/** The most groups that a reading may hold: the table has fewer pairs than this, times three levels, times the codes of the blue screens that a PC may have had. */
export const MAX_EVENT_GROUPS = 200;

export interface EventsReading {
  /** Epoch milliseconds when the reading ended. */
  at: number;
  /** How many days back the log was read. */
  windowDays: number;
  groups: EventGroup[];
  /** The providers of the table whose records could not be read (a gap says why): what they would say is not known, and is never taken for nothing. */
  unread: string[];
  gaps: Gap[];
}

/** The most groups of crashes and hangs that a reading holds: the records of the programs that do not fit are counted in `others`. */
export const MAX_CRASH_GROUPS = 40;

/** What the Application log holds of one program that crashed or stopped responding (DO-05), for one exception code. */
export interface CrashGroup {
  kind: 'crash' | 'hang';
  /** The plain name of the program's file, without ".exe", or null when what the record holds is no plain name of a file. */
  program: string | null;
  /** The code of the exception of a crash ("0xc0000005"), or null. */
  code: string | null;
  count: number;
  /** The days on which there is at least one record, as numbers like 20261222 (of this PC), so that two groups of one program can be put together. */
  days: number[];
  /** Epoch milliseconds when the newest record was written. */
  lastAt: number;
}

export interface CrashesReading {
  /** Epoch milliseconds when the reading ended. */
  at: number;
  /** How many days back the log was read. */
  windowDays: number;
  groups: CrashGroup[];
  /** How many records there are of the programs that are not told one by one. */
  others: number;
  /** A query reached its limit: there may be more records than were counted. */
  cut: boolean;
  /** Some records could not be read (a gap says why): what they would say is not known, and is never taken for nothing. */
  unread: boolean;
  gaps: Gap[];
}

/**
 * Where the programs that start with Windows are read from: the Run keys (of the account, of all accounts, and of all accounts for 32-bit programs), the two Startup folders, and the startup
 * switches of the apps from the Microsoft Store (`packaged`).
 */
export const STARTUP_SOURCES = [
  'run-user',
  'run-machine',
  'run-machine32',
  'folder-user',
  'folder-common',
  'packaged',
] as const;
export type StartupSource = (typeof STARTUP_SOURCES)[number];

/** Whether an entry is on, as Windows keeps it (the approval that Task Manager writes): on, off, or not known (a value that cannot be told, or a key that could not be read). */
export const STARTUP_STATES = ['on', 'off', 'unknown'] as const;
export type StartupState = (typeof STARTUP_STATES)[number];

export interface StartupItem {
  source: StartupSource;
  /** What the entry is called, when that is a plain name (the name of the value of a Run key, the name of a file of a Startup folder); null when it is not one, or too long. */
  name: string | null;
  /** The program that the entry starts: its image name (a plain name, no path, no arguments, no ".exe"); null when the command was not understood, or starts another program (a launcher), or is a folder item. */
  program: string | null;
  state: StartupState;
  /** What a change to this entry is held to (see `StartupIdentity`): only for an entry of the user's own list that is on and whose program is told; never said, never in evidence. */
  identity: StartupIdentity | null;
}

/**
 * The private identity of an entry of the user's own startup list: the literal name of its value (UTF-8, in hex), the kind of the value, the SHA-256 of its command as it is written (not
 * expanded), and the approval as it was (`none`, or its twelve bytes in hex). It is made by the script that reads the entry and is kept in the offer that may turn the entry off; a change
 * is refused when the entry that is there is not the one that it was made of.
 */
export interface StartupIdentity {
  hexName: string;
  valueKind: 'string' | 'expand';
  fingerprint: string;
  prior: string;
}

/** What a source of entries that start with Windows may hold at most, and what a reading of all five may hold at most (a reply that has more is wrong, and is no reading). */
export const MAX_STARTUP_PER_SOURCE = 40;
export const MAX_STARTUP_ITEMS = STARTUP_SOURCES.length * MAX_STARTUP_PER_SOURCE;

export interface StartupReading {
  /** Epoch milliseconds when the reading ended. */
  at: number;
  items: StartupItem[];
  /** The sources that have more entries than were read. */
  cut: StartupSource[];
  /** The sources that could not be read (a gap says why): what they hold is not known, and is never taken for nothing. */
  unread: StartupSource[];
  gaps: Gap[];
}

/** What a service is doing now, as the Service Control Manager says it: running, stopped, going from one to the other (`pending`), paused, or not told. */
export const SERVICE_STATES = ['running', 'stopped', 'pending', 'paused', 'unknown'] as const;
export type ServiceState = (typeof SERVICE_STATES)[number];

/** How a service is set to start: by itself at startup (`auto`, or `delayed` a while after it), when it is needed (`manual`), or never (`disabled`). A start that was not told is `unknown`. */
export const SERVICE_STARTS = ['auto', 'delayed', 'manual', 'disabled', 'unknown'] as const;
export type ServiceStart = (typeof SERVICE_STARTS)[number];

/** One service of the table (`services.ts`) that this PC has: its state and how it is set to start, apart; and the services of the table that it needs directly. */
export interface ServiceItem {
  /** The short name, as the table has it. */
  name: string;
  state: ServiceState;
  start: ServiceStart;
  /** The services of the table that this one needs directly (the registry's `DependOnService`), as the table names them. */
  needs: string[];
  /** It also needs something that is not in the table (a service, a driver group): not named, not looked at. */
  needsOthers: boolean;
}

/**
 * What the Service Control Manager wrote in the System log of one kind of trouble with one service of the table (or with a name that is none of them, `service` null): how many records
 * there are, on which days (the days as numbers like 20261222, so that the days of several kinds can be put together without counting a day twice) and when the newest was written. A
 * record names a service by a name that is only MATCHED, and a name that matches nothing is told as no service: never as the service of another maker.
 */
export interface ServiceFailure {
  service: string | null;
  id: number;
  count: number;
  days: number[];
  lastAt: number;
}

/** What was read of the System log for one id of the Service Control Manager: how many records the log gave (all of them, whoever they were about), and whether the query reached its limit. */
export interface ServiceIdRead {
  id: number;
  returned: number;
  cut: boolean;
}

export interface ServicesReading {
  /** Epoch milliseconds when the reading ended. */
  at: number;
  /** How many days back the log was read for the failures. */
  windowDays: number;
  /** The services of the table that this PC has. */
  services: ServiceItem[];
  /** The services of the table that this PC does not have (a PC with no Wi-Fi has no WLAN service): not a failure of anything. */
  absent: string[];
  failures: ServiceFailure[];
  /** The ids of the Service Control Manager that were asked, with what each gave: an id that is not here was not reached (see `unread`). */
  ids: ServiceIdRead[];
  /** The parts that could not be read in full: the states of the services (`services`) or the records of the log (`failures`); a gap says why. */
  unread: ('services' | 'failures')[];
  gaps: Gap[];
}

/** What a diagnosis may be asked to measure and to compare: the numbers that a fix is held to. */
export const METRICS = ['memory-used-percent', 'cpu-percent'] as const;
export type MetricKey = (typeof METRICS)[number];

export const METRIC_LABELS: Readonly<Record<MetricKey, string>> = {
  'memory-used-percent': 'Memory in use',
  'cpu-percent': 'Processor busy',
};

/** The value of a metric in a reading, or null when the reading does not have it. */
export function metricOf(health: HealthReading | null, metric: MetricKey): number | null {
  if (health === null) return null;
  switch (metric) {
    case 'memory-used-percent':
      return health.memory?.usedPercent ?? null;
    case 'cpu-percent':
      return health.cpu?.percent ?? null;
  }
}
