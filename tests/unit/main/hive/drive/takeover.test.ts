import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EngineState } from '@shared/hive/drive';
import { TakeoverWatch, type Takeover } from '@main/hive/drive/takeover';
import { createFakeLogger } from '../../commands/helpers';

const INTERVAL = 100;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

type Probe = EngineState | null | Error;

/** An engine whose state follows a script, one answer per poll; the last answer stays. */
function setup(script: readonly Probe[], options: { slowMs?: number } = {}) {
  const told: Array<[string, Takeover]> = [];
  const queue = [...script];
  let inFlight = 0;
  let mostInFlight = 0;
  const answer = (): EngineState | null => {
    inFlight -= 1;
    const next = queue.length > 1 ? queue.shift() : queue[0];
    if (next instanceof Error) throw next;
    return next ?? null;
  };
  const peek = vi.fn((_signal: AbortSignal): Promise<EngineState | null> => {
    inFlight += 1;
    mostInFlight = Math.max(mostInFlight, inFlight);
    if (options.slowMs === undefined) return Promise.resolve().then(answer);
    return new Promise((resolve, reject) => {
      setTimeout(() => {
        try {
          resolve(answer());
        } catch (error) {
          reject(error instanceof Error ? error : new Error('the probe failed'));
        }
      }, options.slowMs);
    });
  });
  const watch = new TakeoverWatch({
    peek,
    react: (taskId, what) => told.push([taskId, what]),
    logger: createFakeLogger(),
    intervalMs: INTERVAL,
  });
  const polls = async (count: number): Promise<void> => {
    await vi.advanceTimersByTimeAsync(INTERVAL * count);
  };
  return { watch, peek, told, polls, mostInFlight: () => mostInFlight };
}

describe('watching for a user who takes over', () => {
  it('polls while a task works the screen, and tells once that the user took over', async () => {
    const { watch, peek, told, polls } = setup(['running', 'running', 'paused']);
    watch.begin('t1');
    await polls(2);
    expect(told).toEqual([]);
    await polls(1);
    expect(told).toEqual([['t1', 'paused']]);
    // It goes on watching, and does not say it twice.
    await polls(4);
    expect(told).toEqual([['t1', 'paused']]);
    expect(peek.mock.calls.length).toBeGreaterThanOrEqual(7);
    watch.end();
  });

  it('tells again when the user takes over a second time, after the engine was let go on', async () => {
    const { watch, told, polls } = setup(['paused', 'paused', 'ready', 'running', 'paused']);
    watch.begin('t1');
    await polls(6);
    expect(told).toEqual([
      ['t1', 'paused'],
      ['t1', 'paused'],
    ]);
    watch.end();
  });

  it('tells a second takeover that came before any poll saw the engine go on: the resume is told, not guessed from the polls', async () => {
    // Every poll sees "paused": the engine was let go on and taken over again between two of them.
    const { watch, told, polls } = setup(['paused']);
    watch.begin('t1');
    await polls(2);
    expect(told).toEqual([['t1', 'paused']]);
    watch.resumed('t1');
    await polls(2);
    expect(told).toEqual([
      ['t1', 'paused'],
      ['t1', 'paused'],
    ]);
    watch.end();
  });

  it('tells a takeover that a tool met right after a resume, which a poll has not seen the end of', async () => {
    const { watch, told, polls } = setup(['paused']);
    watch.begin('t1');
    await polls(1);
    watch.resumed('t1');
    watch.seen('t1', 'paused');
    expect(told).toEqual([
      ['t1', 'paused'],
      ['t1', 'paused'],
    ]);
    watch.end();
  });

  it('does not take a probe that was under way before the resume for a new takeover: it saw the engine before it went on', async () => {
    const { watch, told } = setup(['paused'], { slowMs: 80 });
    watch.begin('t1');
    // The first poll is sent at 100 ms and answers "paused" at 180 ms.
    await vi.advanceTimersByTimeAsync(INTERVAL + 10);
    watch.resumed('t1');
    await vi.advanceTimersByTimeAsync(80);
    expect(told).toEqual([]);
    // The next poll was sent after the resume, so what it sees is news.
    await vi.advanceTimersByTimeAsync(180);
    expect(told).toEqual([['t1', 'paused']]);
    watch.end();
  });

  it('forgets nothing about another task when it is told that a task resumed', async () => {
    const { watch, told, polls } = setup(['paused']);
    watch.begin('t1');
    await polls(2);
    watch.resumed('t2');
    await polls(2);
    expect(told).toEqual([['t1', 'paused']]);
    watch.end();
  });

  it('tells that the user stopped the engine, and watches no more', async () => {
    const { watch, peek, told, polls } = setup(['running', 'stopped', 'running']);
    watch.begin('t1');
    await polls(3);
    expect(told).toEqual([['t1', 'stopped']]);
    const calls = peek.mock.calls.length;
    await polls(5);
    expect(peek.mock.calls.length).toBe(calls);
    expect(watch.isWatching('t1')).toBe(false);
  });

  it('watches nothing before it is told to, and nothing once the task is over', async () => {
    const { watch, peek, told, polls } = setup(['paused']);
    await polls(3);
    expect(peek).not.toHaveBeenCalled();

    watch.begin('t1');
    watch.end('t1');
    await polls(3);
    expect(peek).not.toHaveBeenCalled();
    expect(told).toEqual([]);
  });

  it('does not end the watch of the task that runs when it is told that an older one is over', async () => {
    const { watch, polls, told } = setup(['paused']);
    watch.begin('t2');
    watch.end('t1');
    await polls(2);
    expect(told).toEqual([['t2', 'paused']]);
    watch.end();
  });

  it('follows the task that began last: one runs at a time', async () => {
    const { watch, told, polls } = setup(['paused']);
    watch.begin('t1');
    watch.begin('t2');
    await polls(2);
    expect(told).toEqual([['t2', 'paused']]);
    watch.end();
  });

  it('begins once for a task that asks again, without a second poll running', async () => {
    const { watch, polls, mostInFlight } = setup(['running'], { slowMs: 30 });
    watch.begin('t1');
    watch.begin('t1');
    await polls(5);
    expect(mostInFlight()).toBe(1);
    watch.end();
  });

  it('does not tell a takeover again when the task asks to be watched again', async () => {
    const { watch, told, polls } = setup(['paused']);
    watch.begin('t1');
    await polls(2);
    expect(told).toEqual([['t1', 'paused']]);
    watch.begin('t1');
    await polls(3);
    expect(told).toEqual([['t1', 'paused']]);
    watch.end();
  });

  it('does not start a poll while the last is still waiting for the engine', async () => {
    const { watch, polls, mostInFlight } = setup(['running'], { slowMs: 250 });
    watch.begin('t1');
    await polls(8);
    expect(mostInFlight()).toBe(1);
    watch.end();
  });

  it('takes a probe that fails, or finds the engine not running, for no news', async () => {
    const { watch, told, polls } = setup([new Error('pipe'), null, 'paused']);
    watch.begin('t1');
    await polls(4);
    expect(told).toEqual([['t1', 'paused']]);
    watch.end();
  });

  it('is told by a tool about a takeover that the tool met, and does not tell it again when it polls', async () => {
    const { watch, told, polls } = setup(['paused']);
    watch.begin('t1');
    watch.seen('t1', 'paused');
    expect(told).toEqual([['t1', 'paused']]);
    await polls(3);
    expect(told).toEqual([['t1', 'paused']]);
    watch.end();
  });

  it('ignores what a tool says about a task that is not the one it watches', () => {
    const { watch, told } = setup(['running']);
    watch.seen('t1', 'paused');
    watch.begin('t2');
    watch.seen('t1', 'stopped');
    expect(told).toEqual([]);
    watch.end();
  });

  it('keeps watching when what it tells a listener makes the listener throw', async () => {
    const queue: Probe[] = ['paused', 'ready', 'paused'];
    const peek = vi.fn((_signal: AbortSignal) =>
      Promise.resolve((queue.length > 1 ? queue.shift() : queue[0]) as EngineState),
    );
    let tellings = 0;
    const watch = new TakeoverWatch({
      peek,
      react: () => {
        tellings += 1;
        throw new Error('the listener broke');
      },
      logger: createFakeLogger(),
      intervalMs: INTERVAL,
    });
    watch.begin('t1');
    await vi.advanceTimersByTimeAsync(INTERVAL * 4);
    expect(tellings).toBe(2);
    watch.end();
  });
});
