/**
 * Looks once a minute at the figures of this PC while the notices or the history of the doctor are on, and says when one of them has been a problem for a while (DO-17) or keeps them
 * in ten-minute buckets (DO-11). The figures come from the runtime of Beekeeper (no helper is started, no program is named). No timer exists while both are off, nothing is read in a
 * private session, with Guardian's permission for what runs on this PC at Never or while the session is locked, and what was under way when that changed is worthless.
 */
import { statfs } from 'node:fs/promises';
import { cpus, freemem, totalmem } from 'node:os';
import { performance } from 'node:perf_hooks';
import { failureForLog } from '@shared/failure';
import { THRESHOLDS } from '@shared/hive/doctor/thresholds';
import { withLook, type TrendBucket } from '@shared/hive/doctor/trends';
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
import type { Notifier, NotifyResult } from '../notifier';
import { busyBetween, processorTotals, systemDriveOf, type LiveSamplerDeps } from './live';
import type { TrendStore, TrendTicket } from './trendStore';

export interface MonitorDeps {
  /** The doctor and its notices are both on. */
  on: () => boolean;
  /** The history of how busy this PC is, when the user keeps one (DO-11): the looks go to it too. */
  history?: {
    on: () => boolean;
    store: Pick<TrendStore, 'ticket' | 'add'>;
  };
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
  const historyOn = (): boolean => deps.history?.on() === true;
  const wanted = (): boolean => deps.on() || historyOn();
  const active = (): boolean => wanted() && deps.allowed();

  let generation = 0;
  let cancel: (() => void) | undefined;
  let sample = makeSampler();
  let streaks: Streaks = noStreaks();
  let lookedAt: number | undefined;
  /** The bucket of the history that is being filled, with the ticket of its first look: it is written when the next one begins. */
  let filling: { bucket: TrendBucket; ticket: TrendTicket } | undefined;
  /** The monotonic time of the last notice of this run: a clock that is moved does not make another. */
  let shownAt: number | undefined;
  let busy = false;
  let wasOn = deps.on();

  const begin = (): void => {
    sample = makeSampler();
    streaks = noStreaks();
    lookedAt = undefined;
    filling = undefined;
  };

  /** A look goes to the bucket of its time; the one before it, when there is one, is written first. */
  const note = async (seen: Look, ticket: TrendTicket, mine: number): Promise<void> => {
    const history = deps.history;
    if (history === undefined || !history.on()) return;
    const { usedBytes, totalBytes } = seen.memory;
    if (totalBytes <= 0) return;
    const before = filling;
    const bucket = withLook(
      before?.bucket ?? null,
      {
        cpuPercent: seen.cpuPercent,
        memoryPercent: (usedBytes / totalBytes) * 100,
        drive:
          seen.systemDrive === null
            ? null
            : { freeBytes: seen.systemDrive.freeBytes, totalBytes: seen.systemDrive.totalBytes },
      },
      now(),
    );
    const same = before !== undefined && before.bucket.at === bucket.at;
    filling = { bucket, ticket: same ? before.ticket : ticket };
    if (before !== undefined && !same) {
      await history.store.add(
        before.bucket,
        before.ticket,
        () => mine === generation && history.on() && deps.allowed() && !deps.locked(),
      );
    }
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
    let before: NoticeState | undefined;
    const quiet = (): boolean => deps.locked() || deps.notifier.holding();
    const written = await deps.store.record<NoticeKind | null>(
      (current) => {
        const kind = choose(streaks, current, time);
        before = current;
        return kind === null
          ? { kind: 'same', result: null }
          : { kind: 'write', next: noted(current, kind, time), result: kind };
      },
      undefined,
      () => mine === generation && active() && !quiet(),
    );
    if (!written.ok || written.result === null) return;
    let outcome: NotifyResult = 'held';
    if (mine === generation && active() && !quiet()) {
      outcome = deps.notifier.notify({
        ...NOTICE_WORDS[written.result],
        kind: 'informational',
        onClick: deps.open,
      });
    }
    // One that was not shown does not count (c-adv 120211 F3, c-cor 105851 F1): the time is taken back, and it may be said later. A PC that cannot show it is not asked again today.
    if (outcome !== 'held') shownAt = monotonic();
    const previous = before;
    if (outcome !== 'shown' && previous !== undefined) {
      await deps.store.record<void>(() => ({ kind: 'write', next: previous, result: undefined }));
    }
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
      // Taken before the look: what is forgotten while it is under way is not written by it.
      const ticket = historyOn() ? deps.history?.store.ticket() : undefined;
      const seen = await sample();
      if (mine !== generation) return;
      if (!active() || deps.locked()) {
        begin();
        return;
      }
      if (ticket !== undefined) await note(seen, ticket, mine);
      if (mine !== generation || !deps.on()) return;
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
