import { describe, expect, it, vi } from 'vitest';
import { EmergencyStop, StopError, type StopResult } from '@main/guardian/stop';
import { createFakeLogger, loggedText } from '../commands/helpers';

function fakeLogger() {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

/** A clock that moves forward by `step` every time it is read. */
function steppingClock(step: number) {
  let time = 1000;
  return () => {
    time += step;
    return time;
  };
}

describe('triggering', () => {
  it('tells every operation what the stop said of itself, when it said something, and passes nothing more when it said nothing', () => {
    const stop = new EmergencyStop();
    const seen = vi.fn();
    stop.register({ id: 'a', cancel: seen });
    stop.trigger('voice', { dismissal: true });
    expect(seen).toHaveBeenLastCalledWith('voice', { dismissal: true });
    stop.trigger('voice');
    expect(seen).toHaveBeenLastCalledWith('voice');
    expect(seen.mock.calls.at(-1)).toHaveLength(1);
  });

  it('cancels every registered operation and adds up what each one cancelled', () => {
    const stop = new EmergencyStop();
    const confirmations = vi.fn(() => 2);
    const streams = vi.fn(() => 1);
    const speech = vi.fn();
    stop.register({ id: 'confirmations', cancel: confirmations });
    stop.register({ id: 'ai-streams', cancel: streams });
    stop.register({ id: 'speech', cancel: speech });

    const result = stop.trigger('esc');

    expect(confirmations).toHaveBeenCalledWith('esc');
    expect(streams).toHaveBeenCalledWith('esc');
    expect(speech).toHaveBeenCalledWith('esc');
    expect(result).toMatchObject({
      source: 'esc',
      cancelled: { confirmations: 2, 'ai-streams': 1 },
      failed: [],
      operations: 3,
    });
  });

  it('is harmless when nothing is running, and can be repeated', () => {
    const stop = new EmergencyStop();
    expect(stop.trigger('voice')).toMatchObject({ cancelled: {}, failed: [], operations: 0 });
    expect(stop.trigger('voice').operations).toBe(0);
  });

  it('stops calling an operation that was unregistered', () => {
    const stop = new EmergencyStop();
    const cancel = vi.fn();
    const unregister = stop.register({ id: 'thing', cancel });
    expect(stop.pending).toBe(1);
    unregister();
    expect(stop.pending).toBe(0);
    stop.trigger('ui');
    expect(cancel).not.toHaveBeenCalled();
  });

  it('counts what an operation cancelled, and lists it with those that could not cancel, when it says that some of what it reached could not be wound down', () => {
    const stop = new EmergencyStop();
    stop.register({ id: 'screen-engine', cancel: () => ({ cancelled: 2, incomplete: true }) });
    stop.register({ id: 'speech', cancel: () => 1 });
    const result = stop.trigger('esc');
    expect(result.cancelled).toEqual({ 'screen-engine': 2, speech: 1 });
    expect(result.failed).toEqual(['screen-engine']);
    expect(result.operations).toBe(2);
  });

  it('keeps going when one operation throws, and says which', () => {
    const logger = fakeLogger();
    const stop = new EmergencyStop({ logger });
    const after = vi.fn(() => 1);
    stop.register({
      id: 'broken',
      cancel: () => {
        throw new Error('boom');
      },
    });
    stop.register({ id: 'after', cancel: after });
    const result = stop.trigger('esc');
    expect(result.failed).toEqual(['broken']);
    expect(result.cancelled).toEqual({ after: 1 });
    expect(after).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it('does not wait for an operation that is slow to wind down', async () => {
    const logger = fakeLogger();
    const stop = new EmergencyStop({ logger });
    stop.register({ id: 'slow', cancel: () => new Promise(() => undefined) });
    stop.register({ id: 'rejects', cancel: () => Promise.reject(new Error('late failure')) });
    const result = stop.trigger('esc');
    expect(result.operations).toBe(2);
    expect(result.failed).toEqual([]);
    await new Promise((resolve) => setImmediate(resolve));
    // The late failure is logged, not thrown into the caller.
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it('lets an operation unregister itself, or another, while the stop runs', () => {
    const stop = new EmergencyStop();
    const second = vi.fn();
    let removeSecond = (): void => undefined;
    stop.register({
      id: 'first',
      cancel: () => {
        removeSecond();
      },
    });
    removeSecond = stop.register({ id: 'second', cancel: second });
    stop.trigger('esc');
    expect(second).toHaveBeenCalledTimes(1);
    expect(stop.pending).toBe(1);
  });

  it('measures how long it took to issue every cancel', () => {
    const stop = new EmergencyStop({ now: steppingClock(7) });
    stop.register({ id: 'a', cancel: () => undefined });
    expect(stop.trigger('esc').durationMs).toBe(7);
  });
});

describe('listeners', () => {
  it('hear every stop, until they unsubscribe, and cannot break it', () => {
    const logger = fakeLogger();
    const stop = new EmergencyStop({ logger });
    const heard: StopResult[] = [];
    const off = stop.onStop((result) => heard.push(result));
    stop.onStop(() => {
      throw new Error('listener bug');
    });
    stop.trigger('voice');
    expect(heard).toHaveLength(1);
    expect(heard[0]?.source).toBe('voice');
    expect(logger.warn).toHaveBeenCalledTimes(1);
    off();
    stop.trigger('ui');
    expect(heard).toHaveLength(1);
  });
});

describe('task scopes', () => {
  it('aborts the signal of every running task, with the reason', () => {
    const stop = new EmergencyStop();
    const one = stop.begin('one');
    const two = stop.begin('two');
    expect(one.stopped).toBe(false);
    expect(one.signal.aborted).toBe(false);

    const result = stop.trigger('takeover');

    expect(one.stopped).toBe(true);
    expect(two.stopped).toBe(true);
    expect(one.signal.reason).toBeInstanceOf(StopError);
    expect((one.signal.reason as StopError).source).toBe('takeover');
    expect(result.cancelled).toEqual({ 'task:one': 1, 'task:two': 1 });
  });

  it('leaves a task that already ended, and does not count a stopped task twice', () => {
    const stop = new EmergencyStop();
    const finished = stop.begin('finished');
    finished.end();
    const running = stop.begin('running');
    expect(stop.trigger('esc').cancelled).toEqual({ 'task:running': 1 });
    expect(finished.stopped).toBe(false);
    expect(running.stopped).toBe(true);
    expect(stop.trigger('esc').cancelled).toEqual({});
    expect(stop.pending).toBe(0);
  });

  it('does not touch a task that begins after the stop', () => {
    const stop = new EmergencyStop();
    stop.trigger('esc');
    const later = stop.begin('later');
    expect(later.stopped).toBe(false);
  });

  it('cancels one task by itself and leaves every other task and operation running', () => {
    const stop = new EmergencyStop();
    const cancelled = vi.fn();
    stop.register({ id: 'speech', cancel: cancelled });
    const one = stop.begin('one');
    const two = stop.begin('two');

    one.cancel('ui');

    expect(one.stopped).toBe(true);
    expect((one.signal.reason as StopError).source).toBe('ui');
    expect(two.stopped).toBe(false);
    expect(cancelled).not.toHaveBeenCalled();
    // It is out of the registry, so a later stop does not count it again.
    expect(stop.trigger('esc').cancelled).toEqual({ 'task:two': 1 });
  });

  it('can be cancelled twice, and after it ended, without a fuss', () => {
    const stop = new EmergencyStop();
    const task = stop.begin('t');
    task.cancel('ui');
    task.cancel('esc');
    expect((task.signal.reason as StopError).source).toBe('ui');
    const finished = stop.begin('done');
    finished.end();
    finished.cancel('ui');
    expect(finished.stopped).toBe(false);
  });

  it('frees code that waits on a model that never answers', async () => {
    const stop = new EmergencyStop();
    const task = stop.begin('plan');
    const neverAnswers = new Promise<string>(() => undefined);
    const aborted = new Promise<never>((_resolve, reject) => {
      task.signal.addEventListener('abort', () => reject(task.signal.reason as Error), {
        once: true,
      });
    });
    const waiting = Promise.race([neverAnswers, aborted]);
    stop.trigger('esc');
    await expect(waiting).rejects.toBeInstanceOf(StopError);
  });
});

describe('what the stop writes to the log', () => {
  // The words of a failure may be a file name or the name of a person: the log stays on the disk, so only what kind of
  // failure it was is written, with the name of the operation that is the stop's own.
  it('says which operation failed, and which listener, and no word of what the failure said', async () => {
    const logger = createFakeLogger();
    const stop = new EmergencyStop({ logger });
    stop.register({
      id: 'broken',
      cancel: () => {
        throw new Error('cannot close C:\\Users\\Priya\\divorce.docx');
      },
    });
    stop.register({
      id: 'late',
      cancel: () => Promise.reject(new Error('the file divorce.docx is open')),
    });
    stop.onStop(() => {
      throw new Error('listener of Priya');
    });
    stop.trigger('esc');
    await new Promise((resolve) => setImmediate(resolve));
    const written = loggedText(logger);
    expect(written).toContain('Stopping "broken" failed');
    expect(written).toContain('Stopping "late" failed later');
    expect(written).toContain('A stop listener failed');
    expect(written).not.toContain('divorce');
    expect(written).not.toContain('Priya');
  });
});
