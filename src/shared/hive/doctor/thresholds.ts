/**
 * The numbers that the rules of the doctor judge by, in one place. They are judgements and not measurements of anything: where a person would
 * say "that is a lot" is not a law of nature, so each is chosen to be careful in the direction that does no harm (a finding that is said too late
 * costs a minute, one that is said too early costs the user's trust), and each is held by a test, so that a change of one is a change that is seen.
 */
import type { MetricKey } from './readings';

export const THRESHOLDS = {
  /** How much of the memory is in use, in percent: a note, and a problem. */
  memory: { warn: 85, problem: 93 },
  /** How busy the processors are, in percent over the sampling window: a note, and a problem. */
  cpu: { warn: 80, problem: 92 },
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
