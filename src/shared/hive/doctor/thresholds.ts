/**
 * The numbers that the rules of the doctor judge by, in one place. They are judgements and not measurements of anything: where a person would
 * say "that is a lot" is not a law of nature, so each is chosen to be careful in the direction that does no harm (a finding that is said too late
 * costs a minute, one that is said too early costs the user's trust), and each is held by a test, so that a change of one is a change that is seen.
 */
import type { MetricKey } from './readings';

const GIB = 1024 ** 3;
const DAY = 86_400;

export const THRESHOLDS = {
  /** How much of the memory is in use, in percent: a note, and a problem. */
  memory: { warn: 85, problem: 93 },
  /** How busy the processors are, in percent over the sampling window: a note, and a problem. */
  cpu: { warn: 80, problem: 92 },
  /**
   * How little room a drive has left. A drive is low when it has less free than `warnPercent` of what it holds and less than `warnBytes` (a big drive that is 8% free still has
   * a lot of room), and in a bad way when it is down to `problemPercent` and `problemBytes`, or to `criticalBytes` whatever its size.
   */
  disk: {
    warnPercent: 10,
    warnBytes: 25 * GIB,
    problemPercent: 5,
    problemBytes: 10 * GIB,
    criticalBytes: 2 * GIB,
  },
  /** How long the PC has been on without a restart, in seconds: a note, and a warning. A restart clears what builds up, and Windows does not restart on a shutdown that is fast. */
  uptime: { note: 14 * DAY, warn: 45 * DAY },
  /**
   * How slow a link is, in megabits a second, before it is said to be slow: a Wi-Fi link under this is far from its router or behind walls, or old, and a cable that runs
   * at this or less has a bad cable or port (a good one runs at 100 or 1000). A link that Windows gives no speed for is not judged.
   */
  link: { wifiMbps: 50, ethernetMbps: 10 },
  /**
   * When the internet checks are said to be slow: the router answers, but the middle answer takes this long (in milliseconds) or this much of what it was asked (in percent) is lost, which is
   * what a weak Wi-Fi signal does; a name takes this long to be looked up (every page waits for it); a small page takes this long to arrive.
   */
  path: { routerMs: 100, routerLossPercent: 20, lookupMs: 1000, fetchMs: 3000 },
  /** How far a metric moves by itself between two readings a few seconds apart, in its own unit: a change that is no larger than this is no change. */
  noise: { 'memory-used-percent': 3, 'cpu-percent': 10 } satisfies Record<MetricKey, number>,
  /** The smallest share of all the memory that a program must hold to be offered for closing. */
  offerMemoryShare: 0.08,
  /** The smallest share of all the processors (percentage points of the whole) that a program must use to be offered for closing. */
  offerCpuPoints: 20,
  /** How much of the change that a fix is expected to make must be seen, for it to count as having worked. */
  workedShare: 0.5,
  /** How long to wait after a fix before the PC is measured again: programs end, and memory is given back. */
  settleMs: 2500,
  /**
   * When the doctor says by itself that something needs attention (DO-17): it looks every `everyMs`, a level must be a problem in `streak` looks in a row, and a notice is made at most once in
   * `anyMs` and once in `kindMs` for one kind of problem.
   */
  notices: { everyMs: 60_000, streak: 3, anyMs: DAY * 1000, kindMs: 7 * DAY * 1000 },
  /** How busy a physical drive or the graphics processor must be, in percent over the moment measured (DO-02): a note, since a moment does not say that it is always so. */
  activity: { drive: 90, gpu: 90 },
  /** How long an offer of a fix stays good. */
  offerMs: 30 * 60_000,
  /**
   * What the system log is judged by (DO-05). The log is read for the last `windowDays` days, at most `maxPerId` records for each id of each provider that the table names (an id that
   * wrote more is told as "at least": the log is asked once for each id, so that a noisy id does not hide an older, rarer one of its provider). Records are not incidents: a single stall
   * of a drive writes dozens of retries, and a processor held back by its firmware writes a report for each
   * of its cores, so the numbers go by reports where a report is an event of its own (a blue screen, a hardware error that was not corrected), by days where a repeat is what matters
   * (a drive that retries, a processor that is held back), and the shutdowns are counted as incidents (see `eventlog.ts`). Each is a number of reports in the window unless said.
   */
  events: {
    windowDays: 7,
    maxPerId: 1000,
    /** Incidents of an unexpected shutdown: a warning at one, a problem at three. */
    shutdown: { warn: 1, problem: 3 },
    /** Retries of a drive: a note at this many reports, a warning at this many days (at least) or this many reports. */
    retries: { note: 3, warnDays: 3, warnCount: 20 },
    /** The graphics driver that was reset: a warning at this many. */
    display: { warn: 3 },
    /** Hardware errors that the hardware corrected itself: a note at this many, never more. */
    corrected: { note: 5 },
    /** A processor held back by its firmware: a note at this many days. */
    throttle: { noteDays: 2 },
    /** Windows updates that failed: a note at this many. */
    update: { note: 2 },
  },
  /**
   * What starts with Windows, counted as the entries that are on: a note at this many, a warning at this many. A PC has six to a dozen that it needs (drivers, security, sync, the
   * programs of the user), and every one that is on makes signing in take a little longer and keeps some memory; a PC with a score of them is worth a look, and says nothing of which.
   */
  startup: { note: 12, warn: 20 },
  /**
   * The services of the table (`services.ts`) and what the Service Control Manager wrote of them. The log is read for `windowDays` days, `maxPerId` records of each id. A service that
   * should be running and is not is a warning. Records of one service: a warning on any day, a problem on this many different days (the days of every id put together: one failed start can
   * write two records).
   */
  services: { windowDays: 7, maxPerId: 1000, problemDays: 3 },
  /**
   * The programs that crashed or stopped responding (DO-05), over the last days: a program is told when it did so this many times (a warning), or on this many different days (a
   * problem), and all of them together when there are this many.
   */
  crashes: { windowDays: 7, maxPerId: 1000, times: 3, problemDays: 3, many: 20 },
} as const;
