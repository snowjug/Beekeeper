import { describe, expect, it } from 'vitest';
import type { StopResult } from '@main/guardian/stop';
import {
  cancelledTotal,
  describeStop,
  incompleteStopNotice,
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

  // c-wire 043204 F1 [P1]: a bar that Esc or "stop" has closed cannot show what the stop could not end, so it is told in a notice of Windows.
  describe('what the user is told of a stop that could not end everything', () => {
    it('is nothing when the stop ended all of what it reached, whatever it cancelled', () => {
      expect(incompleteStopNotice(result())).toBeNull();
      expect(incompleteStopNotice(result({ cancelled: { 'task:7f3a': 1 } }))).toBeNull();
    });

    it('says that a change of the memory that had begun was not stopped, and where to see whether it was made, and does not say that it was made or tell the user to stop again', () => {
      const notice = incompleteStopNotice(result({ failed: [STOP_OPERATIONS.memory] }));
      expect(notice).toEqual({
        title: 'Not everything could be stopped',
        body: 'A change to your memory had already begun and could not be stopped. Settings > Memory shows whether it was made.',
      });
    });

    it('says that something may run still, and what to do, for anything else that could not be ended', () => {
      expect(incompleteStopNotice(result({ failed: ['task:7f3a', 'speech'] }))).toEqual({
        title: 'Not everything could be stopped',
        body: 'Something may still be running. Stop it again, and if it stays, restart Beekeeper.',
      });
    });

    it('says both, the memory first, when both could not be ended', () => {
      const body = incompleteStopNotice(
        result({ failed: ['speech', STOP_OPERATIONS.memory] }),
      )?.body;
      expect(body).toBe(
        'A change to your memory had already begun and could not be stopped. Settings > Memory shows whether it was made. Something may still be running. Stop it again, and if it stays, restart Beekeeper.',
      );
    });
  });
});
