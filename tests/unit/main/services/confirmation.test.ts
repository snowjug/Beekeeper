import { describe, expect, it, vi } from 'vitest';
import type { Card } from '@shared/cards';
import type { ConfirmRequest } from '@main/commands/types';
import {
  CONFIRM_TTL_MS,
  createConfirmationService,
  type ConfirmationServiceOptions,
  type ConfirmationSettledEvent,
} from '@main/services/confirmation';
import { createFakeLogger, loggedText } from '../commands/helpers';
import { FakeClock } from '../commands/productivity/fakes';

const START = Date.UTC(2026, 10, 10, 10, 0, 0);

function flush(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function setup(extra: Partial<ConfirmationServiceOptions> = {}) {
  const clock = new FakeClock(START);
  let counter = 0;
  const settled: ConfirmationSettledEvent[] = [];
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const service = createConfirmationService({
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    newId: () => {
      counter += 1;
      return `id${counter}`;
    },
    logger,
    onSettled: (event) => settled.push(event),
    ...extra,
  });
  return { service, clock, settled, logger };
}

function build(overrides: Partial<ConfirmRequest> = {}) {
  const run = vi.fn<() => Promise<void>>(() => Promise.resolve());
  const request: ConfirmRequest = {
    action: 'empty-recycle-bin',
    title: 'Empty the Recycle Bin?',
    confirmLabel: 'Empty it',
    danger: true,
    run,
    ...overrides,
  };
  return { request, run };
}

describe('request', () => {
  it('returns a confirm card for the pending action', () => {
    const { service } = setup();
    const { request } = build({
      action: 'shutdown',
      title: 'Shut down your PC?',
      detail: 'Unsaved work will be lost.',
      confirmLabel: 'Shut down',
      countdownSeconds: 10,
    });
    expect(service.request(request)).toEqual({
      kind: 'confirm',
      id: 'id2',
      createdAt: START,
      confirmId: 'id1',
      action: 'shutdown',
      title: 'Shut down your PC?',
      detail: 'Unsaved work will be lost.',
      confirmLabel: 'Shut down',
      danger: true,
      countdownSeconds: 10,
    });
    expect(service.pendingCount()).toBe(1);
  });

  it('leaves out the optional fields that were not requested', () => {
    const { service } = setup();
    const card = service.request(build({ countdownSeconds: 0 }).request);
    expect('detail' in card).toBe(false);
    expect('countdownSeconds' in card).toBe(false);
  });

  it('does not run anything until the user confirms', () => {
    const { service } = setup();
    const { request, run } = build();
    service.request(request);
    expect(run).not.toHaveBeenCalled();
  });
});

describe('confirm without a countdown', () => {
  it('runs the action once and reports it', async () => {
    const { service, settled } = setup();
    const { request, run } = build();
    const card = service.request(request);

    await expect(service.confirm(card.confirmId)).resolves.toEqual({ status: 'executed' });
    expect(run).toHaveBeenCalledTimes(1);
    expect(settled).toEqual([
      { confirmId: card.confirmId, action: 'empty-recycle-bin', status: 'executed' },
    ]);
    expect(service.pendingCount()).toBe(0);
  });

  it('hands on what the action says of itself, in the answer and in the settled event, once it has run', async () => {
    const { service, settled } = setup();
    const said: Card = {
      kind: 'status',
      id: 's1',
      createdAt: START,
      tone: 'success',
      icon: 'check',
      title: 'Moved 3 files',
    };
    let ran = false;
    const outcome = vi.fn(() => (ran ? said : undefined));
    const { request } = build({
      action: 'file-changes',
      run: () => {
        ran = true;
        return Promise.resolve();
      },
      outcome,
    });
    const card = service.request(request);
    expect(outcome).not.toHaveBeenCalled();
    await expect(service.confirm(card.confirmId)).resolves.toEqual({
      status: 'executed',
      card: said,
    });
    expect(settled).toEqual([
      { confirmId: card.confirmId, action: 'file-changes', status: 'executed', card: said },
    ]);
    // A double click gets the same answer and does not ask again.
    await expect(service.confirm(card.confirmId)).resolves.toEqual({
      status: 'executed',
      card: said,
    });
    expect(outcome).toHaveBeenCalledTimes(1);
  });

  it('is only "executed" when the action has nothing to say, and when what it says cannot be had', async () => {
    const { service, logger } = setup();
    const silent = service.request(build({ outcome: () => undefined }).request);
    await expect(service.confirm(silent.confirmId)).resolves.toEqual({ status: 'executed' });
    const broken = service.request(
      build({
        outcome: () => {
          throw new Error('no words');
        },
      }).request,
    );
    await expect(service.confirm(broken.confirmId)).resolves.toEqual({ status: 'executed' });
    expect(logger.error).toHaveBeenCalledWith('Confirmation outcome failed', expect.anything());
  });

  it('does not ask an action that failed, or was stopped, what it says of itself', async () => {
    const { service } = setup();
    const outcome = vi.fn(() => undefined);
    const failing = service.request(
      build({ run: () => Promise.reject(new Error('disk full')), outcome }).request,
    );
    await expect(service.confirm(failing.confirmId)).resolves.toMatchObject({ status: 'failed' });
    expect(outcome).not.toHaveBeenCalled();
  });

  it('never runs the action twice when the button is double clicked', async () => {
    const { service, settled } = setup();
    const { request, run } = build();
    const card = service.request(request);

    const outcomes = await Promise.all([
      service.confirm(card.confirmId),
      service.confirm(card.confirmId),
      service.confirm(card.confirmId),
    ]);
    expect(outcomes).toEqual([
      { status: 'executed' },
      { status: 'executed' },
      { status: 'executed' },
    ]);
    await expect(service.confirm(card.confirmId)).resolves.toEqual({ status: 'executed' });
    expect(run).toHaveBeenCalledTimes(1);
    expect(settled).toHaveLength(1);
  });

  it('forgets finished requests after a short while', async () => {
    const { service, clock } = setup();
    const card = service.request(build().request);
    await service.confirm(card.confirmId);
    clock.advance(31_000);
    await expect(service.confirm(card.confirmId)).resolves.toEqual({ status: 'unknown' });
  });

  it('reports a failing action with a friendly message', async () => {
    const { service, settled, logger } = setup();
    const { request, run } = build();
    run.mockRejectedValue(new Error('Access is denied.'));
    const card = service.request(request);

    const expected = {
      status: 'failed',
      message: "I couldn't empty the Recycle Bin. Access is denied.",
    };
    await expect(service.confirm(card.confirmId)).resolves.toEqual(expected);
    await expect(service.confirm(card.confirmId)).resolves.toEqual(expected);
    expect(run).toHaveBeenCalledTimes(1);
    expect(settled).toEqual([
      {
        confirmId: card.confirmId,
        action: 'empty-recycle-bin',
        status: 'failed',
        message: expected.message,
      },
    ]);
    expect(logger.error).toHaveBeenCalled();
  });

  it.each<[ConfirmRequest['action'], string]>([
    ['shutdown', "I couldn't shut down the PC."],
    ['restart', "I couldn't restart the PC."],
    ['sleep', "I couldn't put the PC to sleep."],
    ['force-close', "I couldn't close that app."],
  ])('words the failure of %s without leaking odd error values', async (action, message) => {
    const { service } = setup();
    const { request, run } = build({ action });
    run.mockRejectedValue('not an error object');
    const card = service.request(request);
    await expect(service.confirm(card.confirmId)).resolves.toEqual({ status: 'failed', message });
  });

  it('treats an action that throws synchronously as failed', async () => {
    const { service } = setup();
    const { request } = build({
      run: () => {
        throw new Error('sync failure');
      },
    });
    const card = service.request(request);
    await expect(service.confirm(card.confirmId)).resolves.toMatchObject({ status: 'failed' });
  });

  it('does not expire once confirmed', async () => {
    const { service, clock, settled } = setup();
    const card = service.request(build().request);
    await service.confirm(card.confirmId);
    clock.advance(CONFIRM_TTL_MS + 1);
    expect(settled.map((event) => event.status)).toEqual(['executed']);
  });

  it('answers "unknown" for ids it never issued', async () => {
    const { service } = setup();
    await expect(service.confirm('nope')).resolves.toEqual({ status: 'unknown' });
    expect(service.cancel('nope')).toBe(false);
  });
});

describe('confirm with a countdown', () => {
  function shutdown(extra: Partial<ConfirmRequest> = {}) {
    return build({
      action: 'shutdown',
      title: 'Shut down your PC?',
      detail: 'Your PC will shut down.',
      confirmLabel: 'Shut down',
      countdownSeconds: 10,
      ...extra,
    });
  }

  it('starts a countdown card and runs the action when it elapses', async () => {
    const { service, clock, settled } = setup();
    const { request, run } = shutdown();
    const card = service.request(request);

    const outcome = await service.confirm(card.confirmId);
    expect(outcome).toEqual({
      status: 'countdown',
      card: {
        kind: 'countdown',
        id: 'id3',
        createdAt: START,
        confirmId: card.confirmId,
        action: 'shutdown',
        title: 'Shutting down',
        detail: 'Your PC will shut down.',
        startedAt: START,
        endsAt: START + 10_000,
      },
    });
    expect(run).not.toHaveBeenCalled();
    expect(service.pendingCount()).toBe(1);

    clock.advance(9_900);
    await flush();
    expect(run).not.toHaveBeenCalled();

    clock.advance(100);
    await flush();
    expect(run).toHaveBeenCalledTimes(1);
    expect(settled).toEqual([
      { confirmId: card.confirmId, action: 'shutdown', status: 'executed' },
    ]);
    expect(service.pendingCount()).toBe(0);
  });

  it('hands the same countdown to a double click and still runs once', async () => {
    const { service, clock } = setup();
    const { request, run } = shutdown();
    const card = service.request(request);
    const [first, second] = await Promise.all([
      service.confirm(card.confirmId),
      service.confirm(card.confirmId),
    ]);
    expect(second).toEqual(first);

    clock.advance(10_000);
    await flush();
    await expect(service.confirm(card.confirmId)).resolves.toEqual({ status: 'executed' });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('can be cancelled during the countdown', async () => {
    const { service, clock, settled } = setup();
    const { request, run } = shutdown();
    const card = service.request(request);
    await service.confirm(card.confirmId);

    clock.advance(4_000);
    expect(service.cancel(card.confirmId)).toBe(true);
    expect(service.cancel(card.confirmId)).toBe(false);
    clock.advance(60_000);
    await flush();

    expect(run).not.toHaveBeenCalled();
    expect(settled).toEqual([
      { confirmId: card.confirmId, action: 'shutdown', status: 'cancelled' },
    ]);
    expect(service.pendingCount()).toBe(0);
    await expect(service.confirm(card.confirmId)).resolves.toEqual({ status: 'unknown' });
  });

  it('cannot be cancelled once the action is running', async () => {
    const { service, clock } = setup();
    let release: () => void = () => undefined;
    const run = vi.fn<() => Promise<void>>(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const { request } = shutdown({ run });
    const card = service.request(request);
    await service.confirm(card.confirmId);
    clock.advance(10_000);

    expect(service.cancel(card.confirmId)).toBe(false);
    expect(service.pendingCount()).toBe(0);
    release();
    await flush();
    await expect(service.confirm(card.confirmId)).resolves.toEqual({ status: 'executed' });
    expect(run).toHaveBeenCalledTimes(1);
  });

  describe('the stop, once the action is running', () => {
    /** An action that works until it is told to stop, as the helper of a program that is being ended does. */
    function working() {
      const seen: AbortSignal[] = [];
      const run = vi.fn((signal: AbortSignal) => {
        seen.push(signal);
        return new Promise<void>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason as Error), { once: true });
        });
      });
      return { run, seen };
    }

    it('ends the action with a signal that it was given, says that it was stopped, and not that it failed', async () => {
      const { service, settled } = setup();
      const { run, seen } = working();
      const card = service.request(build({ run }).request);
      const confirming = service.confirm(card.confirmId);
      await flush();
      expect(seen).toHaveLength(1);
      expect(seen[0]?.aborted).toBe(false);

      expect(service.endRunning()).toBe(1);
      expect(seen[0]?.aborted).toBe(true);
      await expect(confirming).resolves.toEqual({
        status: 'stopped',
        message: 'It was stopped before it was done.',
      });
      expect(settled).toEqual([
        {
          confirmId: card.confirmId,
          action: 'empty-recycle-bin',
          status: 'stopped',
          message: 'It was stopped before it was done.',
        },
      ]);
      // What was stopped is not done again by a second click, and a second stop finds nothing to end.
      await expect(service.confirm(card.confirmId)).resolves.toMatchObject({ status: 'stopped' });
      expect(run).toHaveBeenCalledTimes(1);
      expect(service.endRunning()).toBe(0);
    });

    it('ends only what is running: what waits for a click or counts down is cancelled by stopAll, and what is done is left alone', async () => {
      const { service, clock } = setup();
      const finished = service.request(build().request);
      await service.confirm(finished.confirmId);
      const { run } = working();
      const running = service.request(build({ run }).request);
      void service.confirm(running.confirmId);
      await flush();
      const waiting = service.request(build().request);
      const counting = service.request(build({ action: 'shutdown', countdownSeconds: 10 }).request);
      await service.confirm(counting.confirmId);
      clock.advance(1_000);

      expect(service.endRunning()).toBe(1);
      expect(service.pendingCount()).toBe(2);
      // Everything at once, as the stop does it: what was waiting or counting is cancelled, what ran is ended.
      expect(service.stopAll()).toBe(2);
      expect(service.pendingCount()).toBe(0);
      expect(service.cancel(waiting.confirmId)).toBe(false);
    });

    it('gives a signal to an action that nobody stops, which stays quiet until the end', async () => {
      const { service } = setup();
      const seen: boolean[] = [];
      const card = service.request(
        build({
          run: (signal: AbortSignal) => {
            seen.push(signal.aborted);
            return Promise.resolve();
          },
        }).request,
      );
      await expect(service.confirm(card.confirmId)).resolves.toEqual({ status: 'executed' });
      expect(seen).toEqual([false]);
      expect(service.endRunning()).toBe(0);
    });

    it('counts what a stop would reach: what waits for a click, counts down or runs, and not what is over', async () => {
      const { service, clock } = setup();
      expect(service.activeCount()).toBe(0);
      const finished = service.request(build().request);
      await service.confirm(finished.confirmId);
      expect(service.activeCount()).toBe(0);
      const { run } = working();
      const running = service.request(build({ run }).request);
      void service.confirm(running.confirmId);
      await flush();
      expect(service.activeCount()).toBe(1);
      const waiting = service.request(build().request);
      expect(service.activeCount()).toBe(2);
      const counting = service.request(build({ action: 'shutdown', countdownSeconds: 10 }).request);
      await service.confirm(counting.confirmId);
      expect(service.activeCount()).toBe(3);
      // What is cancelled, and what is ended, is no longer counted.
      expect(service.cancel(waiting.confirmId)).toBe(true);
      expect(service.activeCount()).toBe(2);
      clock.advance(1_000);
      expect(service.stopAll()).toBe(2);
      await flush();
      expect(service.activeCount()).toBe(0);
    });
  });

  it('reports a failing action after the countdown', async () => {
    const { service, clock, settled } = setup();
    const { request, run } = shutdown();
    run.mockRejectedValue(new Error('Not allowed.'));
    const card = service.request(request);
    await service.confirm(card.confirmId);
    clock.advance(10_000);
    await flush();

    expect(settled).toEqual([
      {
        confirmId: card.confirmId,
        action: 'shutdown',
        status: 'failed',
        message: "I couldn't shut down the PC. Not allowed.",
      },
    ]);
    await expect(service.confirm(card.confirmId)).resolves.toMatchObject({ status: 'failed' });
  });

  it('does not let the confirmation expire while counting down', async () => {
    const { service, clock, settled } = setup();
    const { request, run } = shutdown({ countdownSeconds: 30 });
    const card = service.request(request);
    clock.advance(CONFIRM_TTL_MS - 1_000);
    await service.confirm(card.confirmId);
    clock.advance(30_000);
    await flush();
    expect(run).toHaveBeenCalledTimes(1);
    expect(settled.map((event) => event.status)).toEqual(['executed']);
  });
});

describe('cancel and expiry', () => {
  it('never runs a cancelled action, even if its timer still fires', async () => {
    const callbacks: Array<() => void> = [];
    const service = createConfirmationService({
      setTimer: (fn) => {
        callbacks.push(fn);
        return callbacks.length;
      },
      clearTimer: () => undefined,
    });
    const { request, run } = build({ countdownSeconds: 10 });
    const card = service.request(request);
    await service.confirm(card.confirmId);
    expect(service.cancel(card.confirmId)).toBe(true);

    callbacks.forEach((fn) => fn());
    await flush();
    expect(run).not.toHaveBeenCalled();
  });

  it('cancels a request that was never confirmed', async () => {
    const { service, settled } = setup();
    const { request, run } = build();
    const card = service.request(request);

    expect(service.cancel(card.confirmId)).toBe(true);
    await expect(service.confirm(card.confirmId)).resolves.toEqual({ status: 'unknown' });
    expect(run).not.toHaveBeenCalled();
    expect(settled).toEqual([
      { confirmId: card.confirmId, action: 'empty-recycle-bin', status: 'cancelled' },
    ]);
  });

  it('cancels everything that has not run and reports how many', async () => {
    const { service, clock, settled } = setup();
    const waiting = service.request(build().request);
    const counting = service.request(build({ action: 'sleep', countdownSeconds: 10 }).request);
    const done = service.request(build({ action: 'restart' }).request);
    await service.confirm(counting.confirmId);
    await service.confirm(done.confirmId);

    expect(service.pendingCount()).toBe(2);
    expect(service.cancelAll()).toBe(2);
    expect(service.cancelAll()).toBe(0);
    expect(service.pendingCount()).toBe(0);
    expect(settled.filter((event) => event.status === 'cancelled').map((e) => e.confirmId)).toEqual(
      [waiting.confirmId, counting.confirmId],
    );
    clock.advance(60_000);
    await flush();
  });

  it('expires after two minutes without an answer', async () => {
    const { service, clock, settled } = setup();
    const { request, run } = build();
    const card = service.request(request);

    clock.advance(CONFIRM_TTL_MS - 1);
    expect(service.pendingCount()).toBe(1);
    clock.advance(1);

    expect(service.pendingCount()).toBe(0);
    expect(settled).toHaveLength(1);
    expect(settled[0]).toMatchObject({
      confirmId: card.confirmId,
      action: 'empty-recycle-bin',
      status: 'expired',
    });
    expect(settled[0]?.message).toMatch(/expired/i);
    await expect(service.confirm(card.confirmId)).resolves.toEqual({ status: 'unknown' });
    expect(run).not.toHaveBeenCalled();
  });

  it('keeps going when the settled listener throws', async () => {
    const clock = new FakeClock(START);
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const service = createConfirmationService({
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
      logger,
      onSettled: () => {
        throw new Error('ui closed');
      },
    });
    const { request, run } = build();
    await expect(service.confirm(service.request(request).confirmId)).resolves.toEqual({
      status: 'executed',
    });
    expect(run).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalled();
  });
});

describe('the cancel hook of a request', () => {
  it('is told when the request is cancelled, once, and never when it runs', async () => {
    const { service } = setup();
    const onCancel = vi.fn();
    const cancelled = service.request(build({ onCancel }).request);
    expect(onCancel).not.toHaveBeenCalled();
    expect(service.cancel(cancelled.confirmId)).toBe(true);
    expect(service.cancel(cancelled.confirmId)).toBe(false);
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onCancel).toHaveBeenCalledWith('cancelled');

    const ran = vi.fn();
    const executed = service.request(build({ onCancel: ran }).request);
    await service.confirm(executed.confirmId);
    expect(ran).not.toHaveBeenCalled();
  });

  it('is told when cancelAll sweeps the request up', () => {
    const { service } = setup();
    const onCancel = vi.fn();
    service.request(build({ onCancel }).request);
    service.cancelAll();
    expect(onCancel).toHaveBeenCalledWith('cancelled');
  });

  it('is told when only the questions of one kind are cancelled, and the others stay', async () => {
    const { service, settled } = setup();
    const agentCancel = vi.fn();
    const powerCancel = vi.fn();
    const asked = service.request(build({ action: 'agent-action', onCancel: agentCancel }).request);
    const second = service.request(build({ action: 'agent-action' }).request);
    const power = service.request(build({ action: 'shutdown', onCancel: powerCancel }).request);

    expect(service.cancelAction('agent-action')).toBe(2);
    expect(service.cancelAction('agent-action')).toBe(0);

    expect(agentCancel).toHaveBeenCalledTimes(1);
    expect(agentCancel).toHaveBeenCalledWith('cancelled');
    expect(powerCancel).not.toHaveBeenCalled();
    expect(service.pendingCount()).toBe(1);
    expect(settled.map((event) => [event.confirmId, event.action, event.status])).toEqual([
      [asked.confirmId, 'agent-action', 'cancelled'],
      [second.confirmId, 'agent-action', 'cancelled'],
    ]);
    // The power question can still be answered.
    await expect(service.confirm(power.confirmId)).resolves.toEqual({ status: 'executed' });
  });

  it('does not cancel a question of that kind that is already running', async () => {
    const { service } = setup();
    let finish: () => void = () => undefined;
    const running = service.request(
      build({
        action: 'agent-action',
        run: () =>
          new Promise<void>((resolve) => {
            finish = resolve;
          }),
      }).request,
    );
    const outcome = service.confirm(running.confirmId);

    expect(service.cancelAction('agent-action')).toBe(0);
    finish();
    await expect(outcome).resolves.toEqual({ status: 'executed' });
  });

  it('is told when the request expires', () => {
    const { service, clock } = setup();
    const onCancel = vi.fn();
    service.request(build({ onCancel }).request);
    clock.advance(CONFIRM_TTL_MS);
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onCancel).toHaveBeenCalledWith('expired');
  });

  it('is told when a counting-down request is cancelled before it ran', async () => {
    const { service, clock } = setup();
    const onCancel = vi.fn();
    const { request, run } = build({ countdownSeconds: 10, onCancel });
    const card = service.request(request);
    await service.confirm(card.confirmId);
    clock.advance(4_000);
    service.cancel(card.confirmId);
    expect(onCancel).toHaveBeenCalledWith('cancelled');
    clock.advance(20_000);
    await flush();
    expect(run).not.toHaveBeenCalled();
  });

  it('cannot break the cancel when it throws', () => {
    const clock = new FakeClock(START);
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const service = createConfirmationService({
      now: clock.now,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
      logger,
    });
    const card = service.request(
      build({
        onCancel: () => {
          throw new Error('hook bug');
        },
      }).request,
    );
    expect(service.cancel(card.confirmId)).toBe(true);
    expect(service.pendingCount()).toBe(0);
    expect(logger.error).toHaveBeenCalledTimes(1);
  });
});

describe('read-only mode', () => {
  const REFUSED =
    "I couldn't empty the Recycle Bin. Read-only mode is on, so nothing was changed. You can turn it off in Settings > Guardian.";
  const CANCELLED =
    'Read-only mode was turned on, so nothing was changed. Ask again after you turn it off in Settings > Guardian.';

  function withReadOnly() {
    const mode = { on: false };
    return { mode, ...setup({ readOnly: () => mode.on }) };
  }

  it('does not run what was asked about before read-only mode was turned on, and says that it did not', async () => {
    const { service, mode, settled } = withReadOnly();
    const { request, run } = build();
    const card = service.request(request);
    mode.on = true;

    await expect(service.confirm(card.confirmId)).resolves.toEqual({
      status: 'failed',
      message: REFUSED,
    });
    expect(run).not.toHaveBeenCalled();
    expect(settled).toEqual([
      {
        confirmId: card.confirmId,
        action: 'empty-recycle-bin',
        status: 'failed',
        message: REFUSED,
      },
    ]);
  });

  it('does not start the countdown of a power action once read-only mode is on', async () => {
    const { service, mode } = withReadOnly();
    const { request, run } = build({ action: 'shutdown', countdownSeconds: 10 });
    const card = service.request(request);
    mode.on = true;

    const outcome = await service.confirm(card.confirmId);
    expect(outcome.status).toBe('failed');
    expect(run).not.toHaveBeenCalled();
    expect(service.pendingCount()).toBe(0);
  });

  it('does not run a power action whose countdown ends while read-only mode is on', async () => {
    const { service, mode, clock, settled } = withReadOnly();
    const { request, run } = build({ action: 'restart', countdownSeconds: 10 });
    const card = service.request(request);
    await expect(service.confirm(card.confirmId)).resolves.toMatchObject({ status: 'countdown' });

    mode.on = true;
    clock.advance(10_000);
    await flush();
    expect(run).not.toHaveBeenCalled();
    expect(settled.map((event) => event.status)).toEqual(['failed']);
  });

  it('runs what was agreed to while read-only mode is off, even if it was on and was turned off again', async () => {
    const { service, mode } = withReadOnly();
    const { request, run } = build();
    const card = service.request(request);
    mode.on = true;
    mode.on = false;
    await expect(service.confirm(card.confirmId)).resolves.toEqual({ status: 'executed' });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('does not run what was agreed to when the mode cannot be read: a check that cannot be made is a no', async () => {
    const { service, logger } = setup({
      readOnly: () => {
        throw new Error('the settings cannot be read');
      },
    });
    const { request, run } = build();
    const card = service.request(request);
    await expect(service.confirm(card.confirmId)).resolves.toMatchObject({ status: 'failed' });
    expect(run).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalled();
  });

  it('leaves the questions of Guardian to the gate, which looks at read-only mode again once they are answered', async () => {
    const { service, mode } = withReadOnly();
    const { request, run } = build({ action: 'agent-action' });
    const card = service.request(request);
    mode.on = true;
    await expect(service.confirm(card.confirmId)).resolves.toEqual({ status: 'executed' });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('cancels what was waiting or counting down when read-only mode begins, and keeps the questions of Guardian', async () => {
    const { service, settled, clock } = withReadOnly();
    const waiting = build();
    const counting = build({ action: 'shutdown', countdownSeconds: 10 });
    const question = build({ action: 'agent-action' });
    const waitingCard = service.request(waiting.request);
    const countingCard = service.request(counting.request);
    await service.confirm(countingCard.confirmId);
    const questionCard = service.request(question.request);

    expect(service.cancelChanges()).toBe(2);
    expect(service.cancelChanges()).toBe(0);
    expect(settled).toEqual([
      {
        confirmId: waitingCard.confirmId,
        action: 'empty-recycle-bin',
        status: 'cancelled',
        message: CANCELLED,
      },
      {
        confirmId: countingCard.confirmId,
        action: 'shutdown',
        status: 'cancelled',
        message: CANCELLED,
      },
    ]);
    // The countdown that was cancelled does not run when its time comes.
    clock.advance(10_000);
    await flush();
    expect(counting.run).not.toHaveBeenCalled();
    expect(waiting.run).not.toHaveBeenCalled();
    // What Guardian asked is still open, and is answered as before.
    expect(service.pendingCount()).toBe(1);
    await expect(service.confirm(questionCard.confirmId)).resolves.toEqual({ status: 'executed' });
  });

  it.each(['workspace', 'file-changes', 'empty-recycle-bin'] as const)(
    'holds back what changes something (%s) while the mode is on, as it holds back everything but a forgetting and the questions of Guardian',
    async (action) => {
      const { service, mode } = withReadOnly();
      const { request, run } = build({ action });
      const card = service.request(request);
      mode.on = true;
      await expect(service.confirm(card.confirmId)).resolves.toMatchObject({ status: 'failed' });
      expect(run).not.toHaveBeenCalled();
    },
  );

  it.each(['clipboard-history', 'workspace-delete'] as const)(
    'lets a request that only makes Beekeeper forget what it kept (%s) go on while the mode is on: what the user asked to be forgotten can always be',
    async (action) => {
      const { service, mode } = withReadOnly();
      const forgetting = build({ action });
      const changing = build();
      const forgettingCard = service.request(forgetting.request);
      const changingCard = service.request(changing.request);
      mode.on = true;
      await expect(service.confirm(forgettingCard.confirmId)).resolves.toEqual({
        status: 'executed',
      });
      expect(forgetting.run).toHaveBeenCalledTimes(1);
      await expect(service.confirm(changingCard.confirmId)).resolves.toMatchObject({
        status: 'failed',
      });
      expect(changing.run).not.toHaveBeenCalled();
    },
  );

  it.each(['clipboard-history', 'workspace-delete'] as const)(
    'does not cancel a request that only makes Beekeeper forget what it kept (%s) when the mode begins',
    (action) => {
      const { service, mode, settled } = withReadOnly();
      const forgetting = service.request(build({ action }).request);
      const changing = service.request(build().request);
      mode.on = true;
      expect(service.cancelChanges()).toBe(1);
      expect(settled.map((event) => event.confirmId)).toEqual([changing.confirmId]);
      expect(service.pendingCount()).toBe(1);
      expect(forgetting.kind).toBe('confirm');
    },
  );
});

describe('with real timers', () => {
  it('runs after a short countdown', async () => {
    const service = createConfirmationService();
    const { request, run } = build({ countdownSeconds: 0.02 });
    const card = service.request(request);
    expect(card.confirmId).toMatch(/^[0-9a-f-]{36}$/);

    await service.confirm(card.confirmId);
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
  });

  it('does not run when cancelled in time', async () => {
    const service = createConfirmationService();
    const { request, run } = build({ countdownSeconds: 0.2 });
    const card = service.request(request);
    await service.confirm(card.confirmId);
    expect(service.cancel(card.confirmId)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(run).not.toHaveBeenCalled();
  });
});

describe('what the confirmation service writes to the log', () => {
  // The words of the failure of a confirmed command may be a file name or the name of an app: the log stays on the disk, so
  // only what kind of failure it was is written, with the action, which is one of a few words of the code.
  const SECRET = 'C:\\Users\\Priya\\Documents\\divorce-papers.docx';
  const said = (written: string): void => {
    expect(written).not.toContain('divorce');
    expect(written).not.toContain('Priya');
  };

  it('writes that a confirmed action failed, and which, but no word of why', async () => {
    const logger = createFakeLogger();
    const { service } = setup({ logger });
    const { request } = build({
      action: 'force-close',
      run: () => Promise.reject(new Error(`Could not close ${SECRET}`)),
    });
    await service.confirm(service.request(request).confirmId);
    const written = loggedText(logger);
    expect(written).toContain('Confirmed action failed');
    expect(written).toContain('force-close');
    said(written);
  });

  it('writes that the read-only check failed, that a cancel hook failed and that a listener failed, but no word of why', async () => {
    const logger = createFakeLogger();
    const { service } = setup({
      logger,
      readOnly: () => {
        throw new Error(`the settings at ${SECRET} cannot be read`);
      },
      onSettled: () => {
        throw new Error(`the window of ${SECRET} is closed`);
      },
    });
    const hooked = build({
      onCancel: () => {
        throw new Error(`hook for ${SECRET}`);
      },
    });
    service.cancel(service.request(hooked.request).confirmId);
    await service.confirm(service.request(build().request).confirmId);
    const written = loggedText(logger);
    expect(written).toContain('Confirmation cancel hook failed');
    expect(written).toContain('Confirmation read-only check failed');
    expect(written).toContain('Confirmation listener failed');
    said(written);
  });
});
