/**
 * Looks once a minute at the figures of this PC while the notices of the doctor are on, and says when one of them has been a problem for a while (DO-17). The figures come from the
 * runtime of Beekeeper (no helper is started, no program is named). No timer exists while it is off, nothing is read in a private session, with Guardian's permission for what runs
 * on this PC at Never or while the session is locked, and what was under way when that changed is worthless.
 */
import { statfs } from 'node:fs/promises';
import { cpus, freemem, totalmem } from 'node:os';
import { performance } from 'node:perf_hooks';
import { failureForLog } from '@shared/failure';
import { THRESHOLDS } from '@shared/hive/doctor/thresholds';
import type { Logger } from '@shared/logger';
import type { SealedStore } from '../hive/extras/sealed/store';
import {
  NOTICE_WORDS,
  choose,
  nextStreaks,
  noStreaks,
  noted,
  problemsOf,
  type Look,
  type NoticeKind,
  type NoticeState,
  type Streaks,
} from '../hive/doctor/notices';
import type { Notifier } from '../notifier';
import { busyBetween, processorTotals, systemDriveOf, type LiveSamplerDeps } from './live';

export interface MonitorDeps {
  /** The doctor and its notices are both on. */
  on: () => boolean;
  /** No private session, and Guardian lets what runs on this PC be looked at. */
  allowed: () => boolean;
  /** The session is locked: nothing is looked at, and nothing is said on a locked screen. */
  locked: () => boolean;
  store: Pick<SealedStore<NoticeState>, 'view' | 'record' | 'startFresh' | 'purge'>;
  notifier: Pick<Notifier, 'notify' | 'holding'>;
  /** What a click on a notice does. */
  open: () => void;
  logger: Logger;
  /** Makes what takes the looks: a new one begins the figure of the processors again. */
  sampler?: () => () => Promise<Look>;
  now?: () => number;
  monotonic?: () => number;
  every?: (milliseconds: number, task: () => void) => () => void;
}

export interface DoctorMonitor {
  /** What decides whether it looks may have changed: what is under way is worthless, and it begins again, or stops. */
  refresh(): void;
  stop(): void;
}

/** The looks of this PC: the figure of the processors is the average since the look before, so the first look has none. */
export function createSampler(
  deps: Pick<LiveSamplerDeps, 'cpus' | 'totalmem' | 'freemem' | 'statfs' | 'env'> = {},
): () => Promise<Look> {
  const readCpus = deps.cpus ?? cpus;
  const readDrive = deps.statfs ?? ((path: string) => statfs(path));
  let last: ReturnType<typeof processorTotals> | undefined;
  return async () => {
    const before = last;
    last = processorTotals(readCpus());
    const cpuPercent = before === undefined ? null : busyBetween(before, last);
    const totalBytes = (deps.totalmem ?? totalmem)();
    const usedBytes = Math.max(0, totalBytes - (deps.freemem ?? freemem)());
    const systemDrive = await systemDriveOf(readDrive, deps.env ?? process.env);
    return { cpuPercent, memory: { usedBytes, totalBytes }, systemDrive };
  };
}

const everyTimer = (milliseconds: number, task: () => void): (() => void) => {
  const timer = setInterval(task, milliseconds);
  timer.unref();
  return () => clearInterval(timer);
};

export function createDoctorMonitor(deps: MonitorDeps): DoctorMonitor & { look(): Promise<void> } {
  const makeSampler = deps.sampler ?? (() => createSampler());
  const now = deps.now ?? Date.now;
  const monotonic = deps.monotonic ?? (() => performance.now());
  const every = deps.every ?? everyTimer;
  const { everyMs, anyMs } = THRESHOLDS.notices;
  const active = (): boolean => deps.on() && deps.allowed();

  let generation = 0;
  let cancel: (() => void) | undefined;
  let sample = makeSampler();
  let streaks: Streaks = noStreaks();
  let lookedAt: number | undefined;
  /** The monotonic time of the last notice of this run: a clock that is moved does not make another. */
  let shownAt: number | undefined;
  let busy = false;
  let wasOn = deps.on();

  const begin = (): void => {
    sample = makeSampler();
    streaks = noStreaks();
    lookedAt = undefined;
  };

  /** The file of the times is put aside when it is damaged, and it is written that a notice was just made: better late than twice. */
  const setAside = async (mine: number): Promise<void> => {
    if (!(await deps.store.startFresh()).ok) return;
    await deps.store.record<void>(
      (current) => ({ kind: 'write', next: { ...current, last: now() }, result: undefined }),
      undefined,
      () => mine === generation,
    );
  };

  const tell = async (mine: number): Promise<void> => {
    // While focus mode asks for quiet none is made, and none is counted as made.
    if (deps.notifier.holding()) return;
    const view = deps.store.view();
    if (view.private || !view.enabled) return;
    if (view.state === 'damaged') return setAside(mine);
    if (view.state !== 'ready' && view.state !== 'absent') return;
    if (shownAt !== undefined && monotonic() - shownAt < anyMs) return;
    const time = now();
    if (choose(streaks, view.value, time) === null) return;
    // The time is written before the notice is shown: one that could not be remembered would be made again at the next start.
    const written = await deps.store.record<NoticeKind | null>(
      (current) => {
        const kind = choose(streaks, current, time);
        return kind === null
          ? { kind: 'same', result: null }
          : { kind: 'write', next: noted(current, kind, time), result: kind };
      },
      undefined,
      () => mine === generation && active(),
    );
    if (!written.ok || written.result === null) return;
    shownAt = monotonic();
    if (mine !== generation || !active() || deps.locked()) return;
    deps.notifier.notify({
      ...NOTICE_WORDS[written.result],
      kind: 'informational',
      onClick: deps.open,
    });
  };

  const look = async (): Promise<void> => {
    if (busy) return;
    busy = true;
    const mine = generation;
    try {
      if (!active() || deps.locked()) {
        begin();
        return;
      }
      const at = monotonic();
      // A look that comes late (the PC slept, or was too busy to look) begins the streaks again: what was seen before is not one stretch with it.
      if (lookedAt !== undefined && at - lookedAt > everyMs * 1.5) begin();
      lookedAt = at;
      const seen = await sample();
      if (mine !== generation) return;
      if (!active() || deps.locked()) {
        begin();
        return;
      }
      streaks = nextStreaks(streaks, problemsOf(seen));
      await tell(mine);
    } catch (error) {
      deps.logger.warn('A look at the figures of this PC failed', failureForLog(error));
      if (mine === generation) begin();
    } finally {
      busy = false;
    }
  };

  const refresh = (): void => {
    generation += 1;
    cancel?.();
    cancel = undefined;
    begin();
    const on = deps.on();
    // Turned off: the times are not kept for what is not done.
    if (wasOn && !on) void deps.store.purge();
    wasOn = on;
    if (active()) cancel = every(everyMs, () => void look());
  };

  return {
    refresh,
    look,
    stop: () => {
      generation += 1;
      cancel?.();
      cancel = undefined;
    },
  };
}
