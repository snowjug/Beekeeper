/**
 * What the doctor reads of the PC, as typed readings. Every part of a reading that could not be read is `null` and never a zero: a part that is not known
 * is not a part that is fine, and not one that is bad. A reading that could not be made at all is a gap, said in one word of a closed list of why and one
 * of what, so that no text of the PC is in it. The real readers (PowerShell helpers, on Windows) are in `src/main/doctor`; the logic is held to these types.
 */

/** Why a part could not be read. */
export const GAP_CODES = [
  'unsupported',
  'unavailable',
  'denied',
  'timeout',
  'failed',
  'invalid',
  'stopped',
] as const;
export type GapCode = (typeof GAP_CODES)[number];

/** What could not be read. */
export const GAP_PARTS = ['health', 'cpu', 'memory', 'disks', 'programs'] as const;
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
