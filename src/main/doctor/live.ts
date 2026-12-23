/**
 * The figures of this PC that are read every few seconds while the health view is open (DO-01, UX-14): how busy the processors are, the memory, the room on the drive that Windows is on
 * and the time since the PC started. They come from the runtime of Beekeeper itself, so that no helper is started for them, and nothing is kept but the times of the processors of the last
 * look, to say how busy they were since.
 */
import { statfs } from 'node:fs/promises';
import { cpus, freemem, totalmem, uptime } from 'node:os';
import type { LiveHealth } from '@shared/hive/doctor/health';

/** A look that is older than this says nothing about now: two looks are taken again. */
const STALE_MS = 5000;
/** How long between the two looks of a first answer. */
const FIRST_GAP_MS = 250;

export interface CpuTimes {
  times: { user: number; nice: number; sys: number; idle: number; irq: number };
}

export interface LiveSamplerDeps {
  cpus?: () => readonly CpuTimes[];
  totalmem?: () => number;
  freemem?: () => number;
  uptime?: () => number;
  statfs?: (path: string) => Promise<{ bsize: number; blocks: number; bavail: number }>;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
}

export interface Totals {
  busy: number;
  all: number;
}

/**
 * What the processors have done since they started, all of them added: the difference of two is how busy they were between. On Windows the system time that Node gives (kernel time less idle time)
 * holds the time of interrupts already, so it is not added again; elsewhere it is apart.
 */
export function processorTotals(
  processors: readonly CpuTimes[],
  platform: string = process.platform,
): Totals {
  let busy = 0;
  let all = 0;
  for (const { times } of processors) {
    const apart = platform === 'win32' ? 0 : times.irq;
    const sum = times.user + times.nice + times.sys + times.idle + apart;
    all += sum;
    busy += sum - times.idle;
  }
  return { busy, all };
}

/** How busy they were between two such sums, 0 to 100, or null when it cannot be told. */
export function busyBetween(before: Totals, after: Totals): number | null {
  const all = after.all - before.all;
  if (all <= 0) return null;
  return Math.round(Math.min(100, Math.max(0, ((after.busy - before.busy) / all) * 100)));
}

/** The drive that Windows is on, by the variable of Windows that names it. */
export async function systemDriveOf(
  readDrive: NonNullable<LiveSamplerDeps['statfs']>,
  env: NodeJS.ProcessEnv,
): Promise<LiveHealth['systemDrive']> {
  const name = /^[A-Za-z]:$/.test(env['SystemDrive'] ?? '') ? (env['SystemDrive'] ?? '') : 'C:';
  try {
    const found = await readDrive(`${name}\\`);
    const totalBytes = found.blocks * found.bsize;
    if (totalBytes <= 0) return null;
    return { name: name.toUpperCase(), freeBytes: found.bavail * found.bsize, totalBytes };
  } catch {
    return null;
  }
}

export function createLiveSampler(deps: LiveSamplerDeps = {}): () => Promise<LiveHealth> {
  const readCpus = deps.cpus ?? cpus;
  const readTotal = deps.totalmem ?? totalmem;
  const readFree = deps.freemem ?? freemem;
  const readUptime = deps.uptime ?? uptime;
  const readDrive = deps.statfs ?? ((path: string) => statfs(path));
  const env = deps.env ?? process.env;
  const now = deps.now ?? Date.now;
  const sleep =
    deps.sleep ??
    ((milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds)));
  let last: (Totals & { at: number }) | undefined;

  const totals = (): Totals & { at: number } => ({ ...processorTotals(readCpus()), at: now() });

  async function processors(): Promise<number | null> {
    if (last === undefined || now() - last.at > STALE_MS) {
      last = totals();
      await sleep(FIRST_GAP_MS);
    }
    const before = last;
    const after = totals();
    last = after;
    return busyBetween(before, after);
  }

  return async () => {
    const [cpuPercent, systemDrive] = await Promise.all([
      processors(),
      systemDriveOf(readDrive, env),
    ]);
    const totalBytes = readTotal();
    return {
      cpuPercent,
      memory: { usedBytes: Math.max(0, totalBytes - readFree()), totalBytes },
      systemDrive,
      uptimeSeconds: Math.floor(readUptime()),
    };
  };
}
