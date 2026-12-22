/**
 * When the PC doctor says by itself that something needs attention (DO-17): only a level that is a problem, that held for several looks in a row, and seldom. Pure: the looks and the times
 * that are kept go in, what to say comes out. The words are fixed: they name no program, file or figure.
 */
import { z } from 'zod';
import type { LiveHealth } from '@shared/hive/doctor/health';
import { THRESHOLDS } from '@shared/hive/doctor/thresholds';
import { diskSeverity } from './analyze';

/** The kinds that a notice is of, the one that is said first when more than one holds first. */
export const NOTICE_KINDS = ['disk', 'memory', 'processor'] as const;
export type NoticeKind = (typeof NOTICE_KINDS)[number];

export const NOTICE_WORDS: Readonly<Record<NoticeKind, { title: string; body: string }>> = {
  disk: {
    title: 'The drive of Windows is almost full',
    body: 'Free some room (Windows Settings > System > Storage), or ask Beekeeper why your PC is slow.',
  },
  memory: {
    title: 'Your PC’s memory is almost full',
    body: 'Ask Beekeeper “why is my PC slow?” to see what is using it.',
  },
  processor: {
    title: 'The processor has been very busy for a few minutes',
    body: 'Ask Beekeeper “why is my PC slow?” to see what is using it.',
  },
};

const Time = z.number().int().nonnegative();

export const NOTICE_VERSION = 1;

export const NoticeStateSchema = z
  .object({
    version: z.literal(NOTICE_VERSION),
    /** When the last notice of any kind was shown. */
    last: Time.nullable(),
    kinds: z
      .object({ disk: Time.optional(), memory: Time.optional(), processor: Time.optional() })
      .strict(),
  })
  .strict();

export type NoticeState = z.infer<typeof NoticeStateSchema>;

export const emptyNotices = (): NoticeState => ({ version: NOTICE_VERSION, last: null, kinds: {} });

/** What one look reads: the figures of the health view but the time since the start. */
export type Look = Pick<LiveHealth, 'cpuPercent' | 'memory' | 'systemDrive'>;

/** The kinds that are a problem in this look: a figure that could not be read is none. */
export function problemsOf(look: Look): NoticeKind[] {
  const problems: NoticeKind[] = [];
  const drive = look.systemDrive;
  if (drive !== null && diskSeverity(drive.freeBytes, drive.totalBytes) === 'problem') {
    problems.push('disk');
  }
  const { usedBytes, totalBytes } = look.memory;
  if (totalBytes > 0 && (usedBytes / totalBytes) * 100 >= THRESHOLDS.memory.problem) {
    problems.push('memory');
  }
  if (look.cpuPercent !== null && look.cpuPercent >= THRESHOLDS.cpu.problem) {
    problems.push('processor');
  }
  return problems;
}

/** In how many looks in a row each kind was a problem, with this look counted. */
export type Streaks = Readonly<Record<NoticeKind, number>>;

export const noStreaks = (): Streaks => ({ disk: 0, memory: 0, processor: 0 });

export function nextStreaks(streaks: Streaks, problems: readonly NoticeKind[]): Streaks {
  const next = { ...noStreaks() };
  for (const kind of problems) next[kind] = streaks[kind] + 1;
  return next;
}

/** Whether a time is within `window` of now, before it or after it: a clock that was moved is no reason to say it again soon, or to never say it again. */
const within = (time: number | null | undefined, now: number, window: number): boolean =>
  time !== null && time !== undefined && Math.abs(now - time) < window;

/** The first kind that held long enough and was not said lately, or null. */
export function choose(streaks: Streaks, state: NoticeState, now: number): NoticeKind | null {
  const { streak, anyMs, kindMs } = THRESHOLDS.notices;
  if (within(state.last, now, anyMs)) return null;
  return (
    NOTICE_KINDS.find(
      (kind) => streaks[kind] >= streak && !within(state.kinds[kind], now, kindMs),
    ) ?? null
  );
}

/** What is kept once a notice of `kind` is to be shown: its time and that of any, and no time that no longer says anything. */
export function noted(state: NoticeState, kind: NoticeKind, now: number): NoticeState {
  const kinds: NoticeState['kinds'] = {};
  for (const other of NOTICE_KINDS) {
    const time = state.kinds[other];
    if (within(time, now, THRESHOLDS.notices.kindMs)) kinds[other] = time;
  }
  return { version: NOTICE_VERSION, last: now, kinds: { ...kinds, [kind]: now } };
}
