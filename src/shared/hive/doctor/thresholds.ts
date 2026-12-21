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
  /** How long an offer of a fix stays good. */
  offerMs: 30 * 60_000,
} as const;
