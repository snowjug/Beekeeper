import { describe, expect, it } from 'vitest';
import type { StopResult } from '@main/guardian/stop';
import {
  cancelledTotal,
  describeStop,
  pendingCounts,
  STOP_OPERATIONS,
  stopMattered,
} from '@main/guardian/stopReport';

function result(overrides: Partial<StopResult> = {}): StopResult {
  return { source: 'esc', cancelled: {}, failed: [], operations: 3, durationMs: 1, ...overrides };
}

describe('what a stop reports', () => {
  it('adds up everything that was cancelled', () => {
    expect(cancelledTotal(result())).toBe(0);
    expect(cancelledTotal(result({ cancelled: { confirmations: 2, 'ai-streams': 1 } }))).toBe(3);
  });

  it('matters only when it reached something or something refused to stop', () => {
    expect(stopMattered(result())).toBe(false);
    expect(stopMattered(result({ cancelled: { confirmations: 0 } }))).toBe(false);
    expect(stopMattered(result({ cancelled: { 'task:7f3a': 1 } }))).toBe(true);
    expect(stopMattered(result({ failed: ['speech'] }))).toBe(true);
  });

  it('gives the stop command the two counts it has always returned', () => {
    expect(
      pendingCounts(
        result({
          cancelled: {
            [STOP_OPERATIONS.confirmations]: 2,
            [STOP_OPERATIONS.streams]: 1,
            'task:x': 4,
          },
        }),
      ),
    ).toEqual({ confirmations: 2, streams: 1 });
    expect(pendingCounts(result())).toEqual({ confirmations: 0, streams: 0 });
  });

  it('describes it in one line for the audit log', () => {
    expect(describeStop(result())).toBe('nothing was running');
    expect(
      describeStop(result({ cancelled: { confirmations: 1, 'task:7f3a': 1, speech: 0 } })),
    ).toBe('cancelled confirmations 1, task:7f3a 1');
    expect(describeStop(result({ cancelled: { 'ai-streams': 2 }, failed: ['speech'] }))).toBe(
      'cancelled ai-streams 2; could not cancel speech',
    );
    expect(describeStop(result({ failed: ['a', 'b'] }))).toBe('could not cancel a, b');
  });

  it('says that an operation that cancelled some of what it reached could not cancel all of it, and not that it cancelled nothing', () => {
    expect(
      describeStop(result({ cancelled: { 'screen-engine': 1 }, failed: ['screen-engine'] })),
    ).toBe('cancelled screen-engine 1; could not cancel all of screen-engine');
    expect(describeStop(result({ cancelled: { a: 2, b: 1 }, failed: ['a', 'speech'] }))).toBe(
      'cancelled a 2, b 1; could not cancel all of a, speech',
    );
  });
});
