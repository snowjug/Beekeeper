/**
 * The doctor as a whole, over a PC that is a function of what is done to it: from a slow machine to the evidence, an offer, the change that was approved and the
 * measurement that says whether it helped; and the ways that it must not go: an id that is not an offer of this scope, an offer taken up twice, the doctor switched
 * off or stopped in the middle, a process that is not the one that was measured, a last word that is no.
 */
import { describe, expect, it, vi } from 'vitest';
import type { Diagnosis } from '@shared/hive/doctor/findings';
import { THRESHOLDS } from '@shared/hive/doctor/thresholds';
import type { CloseOutcome, CloseRequest } from '@main/hive/doctor/ports';
import { DASHBOARD_SCOPE, taskScope } from '@main/hive/doctor/proposals';
import type { ApplyResult } from '@main/hive/doctor/service';
import { propertyAsync } from '../../../support/property';
import { gap, GIB, machine, setup, START, type Machine, type Setup } from './support';

const TASK = taskScope('t1');
const signal = (): AbortSignal => new AbortController().signal;

async function diagnosed(s: Setup, scope = TASK): Promise<Diagnosis> {
  const result = await s.service.diagnose(scope, signal());
  if (!result.ok) throw new Error(`the diagnosis was refused: ${result.reason}`);
  return result.diagnosis;
}

const fixOf = (result: ApplyResult) => {
  if (!result.ok) throw new Error(`the fix was refused: ${result.refusal}`);
  return result.fix;
};

/** The memory is almost full of a browser, and the processor is busy with an encoder: two findings, and an offer for each. */
const twoProblems = (): Machine =>
  machine({
    baseBytes: 3.5 * GIB,
    baseCpu: 25,
    programs: [
      {
        name: 'chrome',
        workingSetBytes: 9.8 * GIB,
        cpuPercent: 1,
        hasWindow: true,
        pids: [4100],
        startedAt: START - 1000,
      },
      {
        name: 'Handbrake',
        workingSetBytes: 1.5 * GIB,
        cpuPercent: 60,
        hasWindow: true,
        pids: [4300],
        startedAt: START - 2000,
      },
    ],
  });

describe('a slow PC: evidence, an approved fix and a verified result', () => {
  it('reads the PC, says what is wrong and why, and offers the fix with what led to it', async () => {
    const s = setup();
    const diagnosis = await diagnosed(s);
    expect(s.world.reads).toEqual(['health', 'programs', 'activity']);
    expect(diagnosis.id).toBe('d1');
    expect(diagnosis.takenAt).toBe(START);
    expect(diagnosis.gaps).toEqual([]);
    expect(diagnosis.findings.map((finding) => [finding.rule, finding.severity])).toEqual([
      ['memory-full', 'problem'],
    ]);
    const [finding] = diagnosis.findings;
    expect(finding?.fixes).toEqual(['f1']);
    expect(diagnosis.proposals).toEqual([
      expect.objectContaining({
        id: 'f1',
        kind: 'close-app',
        title: 'Close chrome',
        status: 'offered',
      }),
    ]);
    // What the finding and the offer cite is in the evidence, with the figures that were read.
    const ids = diagnosis.evidence.map((record) => record.id);
    for (const id of [...(finding?.evidence ?? []), ...(diagnosis.proposals[0]?.evidence ?? [])]) {
      expect(ids).toContain(id);
    }
    expect(diagnosis.evidence.find((record) => record.id === 'mem.used')?.value).toBe(
      '93% (14.9 GB of 16 GB)',
    );
    expect(s.service.offered(TASK).map((view) => view.id)).toEqual(['f1']);
  });

  it('offers nothing to a look of the health view, and leaves what a task was offered as it is', async () => {
    const s = setup();
    await diagnosed(s);
    const looked = await s.service.look(signal());
    expect(looked).toMatchObject({ ok: true, diagnosis: { proposals: [] } });
    expect(looked.ok && looked.diagnosis.findings.flatMap((finding) => finding.fixes)).toEqual([]);
    expect(looked.ok && looked.diagnosis.findings.map((finding) => finding.id)).toContain(
      'memory-full',
    );
    expect(s.service.offered(TASK).map((view) => view.id)).toEqual(['f1']);
  });

  it('closes what was offered, as it was measured, waits, measures again and says what the figures did', async () => {
    const s = setup();
    await diagnosed(s);
    const fix = fixOf(await s.service.apply(TASK, 'f1', { signal: signal() }));

    expect(s.world.closes).toEqual([
      {
        name: 'chrome',
        mode: 'polite',
        members: [
          { pid: 4100, startedAt: START - 3_600_000 },
          { pid: 4188, startedAt: START - 3_600_000 },
          { pid: 4202, startedAt: START - 3_600_000 },
        ],
      },
    ]);
    expect(s.sleeps).toEqual([THRESHOLDS.settleMs]);
    // The second reading of the health came after the wait, from the PC as it was left.
    expect(s.world.reads).toEqual(['health', 'programs', 'activity', 'health']);
    expect(s.world.world.programs.map((one) => one.name)).toEqual(['Code', 'MsMpEng']);
    expect(fix).toMatchObject({
      completion: 'confirmed',
      partly: false,
      followUp: null,
      proposal: { id: 'f1', status: 'applied' },
      verify: { outcome: 'improved', metric: 'memory-used-percent' },
    });
    expect(fix.verify?.before).toBeCloseTo(93.1, 1);
    expect(fix.verify?.after).toBeCloseTo(31.9, 1);
    expect(s.service.proposal(TASK, 'f1')?.status).toBe('applied');
  });

  it('does it once: the same offer is not taken up again, whoever asks, and nothing more is closed', async () => {
    const s = setup();
    await diagnosed(s);
    await s.service.apply(TASK, 'f1', { signal: signal() });
    expect(await s.service.apply(TASK, 'f1', { signal: signal() })).toEqual({
      ok: false,
      refusal: 'not-offered',
      status: 'applied',
    });
    expect(s.world.closes).toHaveLength(1);
  });

  it('tells a fix that changed nothing for what it is, in the figures that were measured', async () => {
    const s = setup();
    await diagnosed(s);
    // The program ends, and the memory is not given back (something else took it).
    s.world.closeBehaviour = (request) => {
      s.world.world = {
        ...s.world.world,
        baseBytes: s.world.world.baseBytes + 9.8 * GIB,
        programs: s.world.world.programs.filter((one) => one.name !== request.name),
      };
      return Promise.resolve<CloseOutcome>({ status: 'closed' });
    };
    const fix = fixOf(await s.service.apply(TASK, 'f1', { signal: signal() }));
    expect(fix.completion).toBe('confirmed');
    expect(fix.verify?.outcome).toBe('unchanged');
  });

  it('says that it cannot say, when the PC cannot be measured again', async () => {
    const s = setup();
    await diagnosed(s);
    s.world.closeBehaviour = (request) => {
      s.world.world = {
        ...s.world.world,
        programs: s.world.world.programs.filter((one) => one.name !== request.name),
      };
      s.world.override = { health: gap('health', 'timeout') };
      return Promise.resolve<CloseOutcome>({ status: 'closed' });
    };
    const fix = fixOf(await s.service.apply(TASK, 'f1', { signal: signal() }));
    expect(fix).toMatchObject({
      completion: 'confirmed',
      verify: { outcome: 'inconclusive', after: null },
    });
  });

  it('does not credit a fall in memory to a fix that found nothing to close: the program had already gone, or was another one', async () => {
    const s = setup();
    await diagnosed(s);
    // Chrome was started again since: same name, other processes. Nothing of the request is running any more.
    s.world.world = {
      ...s.world.world,
      programs: s.world.world.programs.map((one) =>
        one.name === 'chrome' ? { ...one, pids: [9100, 9101], startedAt: START + 1 } : one,
      ),
    };
    const fix = fixOf(await s.service.apply(TASK, 'f1', { signal: signal() }));
    expect(fix).toMatchObject({
      completion: 'already',
      verify: { outcome: 'inconclusive' },
      proposal: { status: 'applied' },
    });
    // The request still named the processes that were measured, and not the ones that run now.
    expect(s.world.closes[0]?.members.map((member) => member.pid)).toEqual([4100, 4188, 4202]);
    expect(s.world.world.programs.map((one) => one.name)).toContain('chrome');
    // No wait and no measurement for a change that did not happen.
    expect(s.sleeps).toEqual([]);
    expect(s.world.reads).toEqual(['health', 'programs', 'activity']);
  });
});

describe('a program that does not close', () => {
  const stubborn = (s: Setup): void => {
    s.world.closeBehaviour = (request) => {
      if (request.mode === 'polite')
        return Promise.resolve<CloseOutcome>({ status: 'still-running' });
      s.world.world = {
        ...s.world.world,
        programs: s.world.world.programs.filter((one) => one.name !== request.name),
      };
      return Promise.resolve<CloseOutcome>({ status: 'closed' });
    };
  };

  it('is offered to be forced, as that program and no other, and only after it did not close', async () => {
    const s = setup();
    await diagnosed(s);
    stubborn(s);
    expect(s.service.offered(TASK).map((view) => view.kind)).toEqual(['close-app']);
    const first = fixOf(await s.service.apply(TASK, 'f1', { signal: signal() }));
    expect(first).toMatchObject({
      completion: 'not-confirmed',
      verify: { outcome: 'inconclusive' },
      proposal: { id: 'f1', status: 'failed' },
      followUp: {
        id: 'f2',
        kind: 'force-close-app',
        title: 'Force chrome to close',
        status: 'offered',
      },
    });
    expect(s.sleeps).toEqual([]);

    const forced = fixOf(await s.service.apply(TASK, 'f2', { signal: signal() }));
    expect(s.world.closes.map((request) => [request.name, request.mode])).toEqual([
      ['chrome', 'polite'],
      ['chrome', 'force'],
    ]);
    expect(s.world.closes[1]?.members).toEqual(s.world.closes[0]?.members);
    expect(forced).toMatchObject({ completion: 'confirmed', verify: { outcome: 'improved' } });
  });

  it('is never offered to be forced when ending it takes the desktop down', async () => {
    const s = setup(
      machine({
        baseBytes: 1 * GIB,
        programs: [
          {
            name: 'explorer',
            workingSetBytes: 0,
            cpuPercent: 0,
            hasWindow: true,
            pids: [700],
            startedAt: START - 1000,
          },
        ],
      }),
    );
    // The reading is made by hand: a PC whose biggest program is the shell, which the doctor leaves alone: nothing is offered for it at all.
    expect((await diagnosed(s)).proposals).toEqual([]);
  });

  it('leaves the other offers of the scope as they are while a forced close is offered', async () => {
    const s = setup(twoProblems());
    const diagnosis = await diagnosed(s);
    expect(diagnosis.proposals.map((offer) => offer.title)).toEqual([
      'Close chrome',
      'Close Handbrake',
    ]);
    stubborn(s);
    const first = fixOf(await s.service.apply(TASK, 'f1', { signal: signal() }));
    expect(first.followUp?.id).toBe('f3');
    expect(s.service.proposal(TASK, 'f2')?.status).toBe('offered');
  });

  // c-win F2, c-cor F1 (P1): a program of several processes of which some ended and some did not is a program that was partly closed, and is told so: not as one that nothing
  // was done to.
  it('says that a program of which some processes ended and some did not was closed in part, and still offers the force for the rest', async () => {
    const s = setup();
    await diagnosed(s);
    s.world.closeBehaviour = () =>
      Promise.resolve<CloseOutcome>({ status: 'still-running', ended: 2 });
    const first = fixOf(await s.service.apply(TASK, 'f1', { signal: signal() }));
    expect(first).toMatchObject({
      completion: 'not-confirmed',
      someEnded: true,
      partly: false,
      proposal: { status: 'failed' },
      followUp: { kind: 'force-close-app' },
    });
  });

  it('does not say it for a program of which no process ended', async () => {
    const s = setup();
    await diagnosed(s);
    s.world.closeBehaviour = () => Promise.resolve<CloseOutcome>({ status: 'still-running' });
    expect(fixOf(await s.service.apply(TASK, 'f1', { signal: signal() }))).not.toHaveProperty(
      'someEnded',
    );
  });
});

describe('what the doctor refuses to do', () => {
  it('takes an id that is no offer of this scope for nothing, and touches nothing', async () => {
    const s = setup();
    await diagnosed(s);
    for (const id of ['f2', 'F1', '', '__proto__', 'f1 ', 'close chrome']) {
      expect(await s.service.apply(TASK, id, { signal: signal() }), id).toEqual({
        ok: false,
        refusal: 'unknown',
      });
    }
    // The offers of a task are not those of another task, nor of the page.
    expect(await s.service.apply(taskScope('t2'), 'f1', { signal: signal() })).toEqual({
      ok: false,
      refusal: 'unknown',
    });
    expect(await s.service.apply(DASHBOARD_SCOPE, 'f1', { signal: signal() })).toEqual({
      ok: false,
      refusal: 'unknown',
    });
    expect(s.world.closes).toEqual([]);
  });

  it('does not take up an offer that was voided by a newer reading, and says which it is', async () => {
    const s = setup();
    await diagnosed(s);
    // Chrome was closed and Edge started, using as much: the newer reading offers another effect, so the first offer is voided and the new one has a new id.
    s.world.world = {
      ...s.world.world,
      programs: s.world.world.programs.map((one) =>
        one.name === 'chrome' ? { ...one, name: 'edge' } : one,
      ),
    };
    await diagnosed(s);
    expect(await s.service.apply(TASK, 'f1', { signal: signal() })).toEqual({
      ok: false,
      refusal: 'not-offered',
      status: 'voided',
    });
    expect(fixOf(await s.service.apply(TASK, 'f2', { signal: signal() })).completion).toBe(
      'confirmed',
    );
  });

  // c-adv F3 (P1): what a newer reading offers again keeps its id, so that what was said of the offer (a "no", an approval that is being asked) still holds.
  it('keeps the id of an offer that a newer reading offers again, and takes up that one', async () => {
    const s = setup();
    await diagnosed(s);
    await diagnosed(s);
    expect(s.service.offered(TASK).map((offer) => offer.id)).toEqual(['f1']);
    expect(fixOf(await s.service.apply(TASK, 'f1', { signal: signal() })).completion).toBe(
      'confirmed',
    );
  });

  it('does not take up an offer after its time', async () => {
    const s = setup();
    await diagnosed(s);
    s.clock.advance(THRESHOLDS.offerMs);
    expect(await s.service.apply(TASK, 'f1', { signal: signal() })).toEqual({
      ok: false,
      refusal: 'expired',
      status: 'expired',
    });
    expect(s.world.closes).toEqual([]);
  });

  it('runs one fix at a time in the whole program, and one offer once, when two requests come together', async () => {
    const s = setup(twoProblems());
    await diagnosed(s);
    await diagnosed(s, DASHBOARD_SCOPE);
    let release: (outcome: CloseOutcome) => void = () => undefined;
    s.world.closeBehaviour = () =>
      new Promise<CloseOutcome>((resolve) => {
        release = resolve;
      });
    const first = s.service.apply(TASK, 'f1', { signal: signal() });
    // Taken up in the very call, before anything is awaited.
    expect(s.service.busy()).toBe(true);
    expect(await s.service.apply(TASK, 'f1', { signal: signal() })).toEqual({
      ok: false,
      refusal: 'not-offered',
      status: 'applying',
    });
    expect(await s.service.apply(TASK, 'f2', { signal: signal() })).toEqual({
      ok: false,
      refusal: 'busy',
    });
    expect(await s.service.apply(DASHBOARD_SCOPE, 'f1', { signal: signal() })).toEqual({
      ok: false,
      refusal: 'busy',
    });
    await vi.waitFor(() => expect(s.world.closes).toHaveLength(1));
    release({ status: 'closed' });
    expect(fixOf(await first).completion).toBe('confirmed');
    expect(s.service.busy()).toBe(false);
    expect(s.world.closes).toHaveLength(1);
    // Now another one may go, the program being closed the ordinary way.
    s.world.closeBehaviour = null;
    expect(fixOf(await s.service.apply(TASK, 'f2', { signal: signal() })).proposal.id).toBe('f2');
  });

  it('does nothing when the doctor is switched off, before or while it waits for the last word', async () => {
    const s = setup();
    await diagnosed(s);
    s.state.enabled = false;
    expect(await s.service.apply(TASK, 'f1', { signal: signal() })).toEqual({
      ok: false,
      refusal: 'off',
    });
    expect(await s.service.diagnose(TASK, signal())).toEqual({ ok: false, reason: 'off' });

    const t = setup();
    await diagnosed(t);
    const last = vi.fn(() => {
      t.state.enabled = false;
      return Promise.resolve(true);
    });
    expect(await t.service.apply(TASK, 'f1', { signal: signal(), lastWord: last })).toEqual({
      ok: false,
      refusal: 'off',
    });
    expect(last).toHaveBeenCalledOnce();
    expect(t.world.closes).toEqual([]);
    expect(t.service.busy()).toBe(false);
  });

  it.each([
    ['says no', () => Promise.resolve(false)],
    ['cannot be had', () => Promise.reject(new Error('the answer is lost'))],
  ])('does nothing when the last word %s', async (_what, word) => {
    const s = setup();
    await diagnosed(s);
    expect(await s.service.apply(TASK, 'f1', { signal: signal(), lastWord: word })).toEqual({
      ok: false,
      refusal: 'not-allowed',
    });
    expect(s.world.closes).toEqual([]);
    expect(s.service.busy()).toBe(false);
    // It was one attempt: the offer is not left applying, and it is not offered again.
    expect(s.service.proposal(TASK, 'f1')?.status).toBe('failed');
  });

  it('does nothing when a stop comes while the last word is awaited', async () => {
    const s = setup();
    await diagnosed(s);
    const stop = new AbortController();
    const result = await s.service.apply(TASK, 'f1', {
      signal: stop.signal,
      lastWord: () => {
        stop.abort(new Error('stop'));
        return Promise.resolve(true);
      },
    });
    expect(result).toEqual({ ok: false, refusal: 'stopped' });
    expect(s.world.closes).toEqual([]);
  });

  it('does not touch what Windows did not let it touch, and says so', async () => {
    const s = setup();
    await diagnosed(s);
    s.world.closeBehaviour = () => Promise.resolve<CloseOutcome>({ status: 'denied' });
    expect(await s.service.apply(TASK, 'f1', { signal: signal() })).toEqual({
      ok: false,
      refusal: 'denied',
    });
    expect(s.service.proposal(TASK, 'f1')?.status).toBe('failed');
    expect(s.sleeps).toEqual([]);
  });
});

describe('a fix that is cut off', () => {
  it.each([
    [
      'a stop while it runs',
      (s: Setup, stop: AbortController) => {
        s.world.closeBehaviour = (_request, given) =>
          new Promise<CloseOutcome>((_resolve, reject) => {
            stop.abort(new Error('stop'));
            // The stop has reached the signal of the work by now, and an event that came is not heard by a listener that is added after.
            if (given.aborted) reject(given.reason as Error);
            else
              given.addEventListener('abort', () => reject(given.reason as Error), { once: true });
          });
      },
    ],
    [
      'a helper that says it does not know',
      (s: Setup) => {
        s.world.closeBehaviour = () => Promise.resolve<CloseOutcome>({ status: 'unknown' });
      },
    ],
    [
      'a helper that fails',
      (s: Setup) => {
        s.world.closeBehaviour = () => Promise.reject(new Error('the helper fell over'));
      },
    ],
  ])(
    'is told as one that may be done in part, after %s: nothing is measured, and it is not tried again',
    async (_what, arrange) => {
      const s = setup();
      await diagnosed(s);
      const stop = new AbortController();
      arrange(s, stop);
      const fix = fixOf(await s.service.apply(TASK, 'f1', { signal: stop.signal }));
      expect(fix).toMatchObject({
        partly: true,
        completion: 'unknown',
        verify: null,
        followUp: null,
        proposal: { status: 'unknown' },
      });
      expect(s.sleeps).toEqual([]);
      expect(s.service.busy()).toBe(false);
      expect(await s.service.apply(TASK, 'f1', { signal: signal() })).toEqual({
        ok: false,
        refusal: 'not-offered',
        status: 'unknown',
      });
    },
  );

  it('does not write the words of a failure of the helper to the log', async () => {
    const s = setup();
    await diagnosed(s);
    s.world.closeBehaviour = () => Promise.reject(new Error('SECRET-WORDS from the PC'));
    await s.service.apply(TASK, 'f1', { signal: signal() });
    const written = JSON.stringify([
      s.logger.warn.mock.calls,
      s.logger.error.mock.calls,
      s.logger.info.mock.calls,
    ]);
    expect(written).not.toContain('SECRET-WORDS');
  });

  it('is told as done, but not measured, when the stop comes while it waits to measure', async () => {
    const stop = new AbortController();
    const s = setup(machine(), {
      sleep: (_milliseconds, given) => {
        stop.abort(new Error('stop'));
        return Promise.reject(given.reason as Error);
      },
    });
    await diagnosed(s);
    const fix = fixOf(await s.service.apply(TASK, 'f1', { signal: stop.signal }));
    expect(fix).toMatchObject({
      completion: 'confirmed',
      partly: false,
      verify: { outcome: 'inconclusive', after: null },
    });
    // The program was closed: that is not undone by a stop that came after, and it is told as done.
    expect(s.world.closes).toHaveLength(1);
    expect(s.service.proposal(TASK, 'f1')?.status).toBe('applied');
  });
});

describe('a fix is held to read-only mode while its helper runs (c-sec F1)', () => {
  /**
   * What a task's `holdEffect` is for the doctor: asked as the effect begins, it gives the signal to do it with, which read-only mode also ends, and it is let go when
   * the effect is over. `switchOn` is the user switching the mode on.
   */
  function readOnlyMode() {
    const calls: string[] = [];
    const held: { signal?: AbortSignal; source?: AbortController } = {};
    return {
      calls,
      held,
      hold: (outer: AbortSignal) => {
        calls.push('hold');
        const source = new AbortController();
        held.source = source;
        held.signal = source.signal;
        const relay = (): void => source.abort(outer.reason);
        if (outer.aborted) relay();
        else outer.addEventListener('abort', relay, { once: true });
        return {
          signal: source.signal,
          endedByMode: () => source.signal.aborted && !outer.aborted,
          release: () => {
            calls.push('release');
            outer.removeEventListener('abort', relay);
          },
        };
      },
      switchOn: () => held.source?.abort(new Error('read-only mode was switched on')),
    };
  }

  it('asks for the hold as the effect begins, after the last word and before the helper, gives the helper the signal that it makes and lets it go when the helper is done', async () => {
    const s = setup();
    await diagnosed(s);
    const mode = readOnlyMode();
    let given: AbortSignal | undefined;
    s.world.closeBehaviour = (_request, signalOfHelper) => {
      mode.calls.push('helper');
      given = signalOfHelper;
      return Promise.resolve<CloseOutcome>({ status: 'closed' });
    };
    const fix = fixOf(
      await s.service.apply(TASK, 'f1', {
        signal: signal(),
        lastWord: () => {
          mode.calls.push('last word');
          return Promise.resolve(true);
        },
        hold: mode.hold,
      }),
    );
    expect(fix.completion).toBe('confirmed');
    expect(mode.calls).toEqual(['last word', 'hold', 'helper', 'release']);
    // The helper is held to the mode: it is not given the signal of the task but the one that the hold made.
    expect(given).toBe(mode.held.signal);
  });

  it('ends the helper when the mode is switched on while it runs, tells the fix as one that may be done in part, does not measure and does not try again', async () => {
    const s = setup();
    await diagnosed(s);
    const mode = readOnlyMode();
    const task = new AbortController();
    s.world.closeBehaviour = (_request, given) =>
      new Promise<CloseOutcome>((_resolve, reject) => {
        // The helper has been handed the job and has closed nothing yet: the user switches the mode on.
        mode.switchOn();
        given.addEventListener('abort', () => reject(given.reason as Error), { once: true });
        if (given.aborted) reject(given.reason as Error);
      });
    const fix = fixOf(await s.service.apply(TASK, 'f1', { signal: task.signal, hold: mode.hold }));
    expect(fix).toMatchObject({
      partly: true,
      completion: 'unknown',
      verify: null,
      followUp: null,
      proposal: { status: 'unknown' },
    });
    expect(s.sleeps).toEqual([]);
    expect(s.service.busy()).toBe(false);
    // It was the mode that ended it: the task itself was not stopped, and a helper that is ended is no failure to write of.
    expect(task.signal.aborted).toBe(false);
    expect(s.logger.warn).not.toHaveBeenCalled();
    expect(mode.calls).toEqual(['hold', 'release']);
    expect(await s.service.apply(TASK, 'f1', { signal: signal(), hold: mode.hold })).toEqual({
      ok: false,
      refusal: 'not-offered',
      status: 'unknown',
    });
    expect(s.world.closes).toHaveLength(1);
  });

  it('lets the hold go when the helper fails, and when a stop of the task ends it', async () => {
    const failing = setup();
    await diagnosed(failing);
    const first = readOnlyMode();
    failing.world.closeBehaviour = () => Promise.reject(new Error('the helper fell over'));
    expect(
      fixOf(await failing.service.apply(TASK, 'f1', { signal: signal(), hold: first.hold })),
    ).toMatchObject({ partly: true });
    expect(first.calls).toEqual(['hold', 'release']);

    const stopped = setup();
    await diagnosed(stopped);
    const second = readOnlyMode();
    const stop = new AbortController();
    stopped.world.closeBehaviour = (_request, given) =>
      new Promise<CloseOutcome>((_resolve, reject) => {
        stop.abort(new Error('stop'));
        if (given.aborted) reject(given.reason as Error);
        else given.addEventListener('abort', () => reject(given.reason as Error), { once: true });
      });
    expect(
      fixOf(await stopped.service.apply(TASK, 'f1', { signal: stop.signal, hold: second.hold })),
    ).toMatchObject({ partly: true });
    expect(second.calls).toEqual(['hold', 'release']);
  });

  it.each([
    ['the last word says no', (_s: Setup) => ({ lastWord: () => Promise.resolve(false) })],
    [
      'the doctor is switched off while the last word is awaited',
      (s: Setup) => ({
        lastWord: () => {
          s.state.enabled = false;
          return Promise.resolve(true);
        },
      }),
    ],
  ])('holds nothing, and starts nothing, when %s', async (_what, arrange) => {
    const s = setup();
    await diagnosed(s);
    const mode = readOnlyMode();
    const result = await s.service.apply(TASK, 'f1', {
      signal: signal(),
      hold: mode.hold,
      ...arrange(s),
    });
    expect(result.ok).toBe(false);
    expect(mode.calls).toEqual([]);
    expect(s.world.closes).toEqual([]);
  });

  it('holds nothing for an offer that is not taken up, and holds a fix that Windows then refuses only for as long as the helper asked', async () => {
    const s = setup();
    await diagnosed(s);
    const mode = readOnlyMode();
    expect(await s.service.apply(TASK, 'f99', { signal: signal(), hold: mode.hold })).toMatchObject(
      { ok: false, refusal: 'unknown' },
    );
    expect(mode.calls).toEqual([]);
    s.world.closeBehaviour = () => Promise.resolve<CloseOutcome>({ status: 'denied' });
    expect(await s.service.apply(TASK, 'f1', { signal: signal(), hold: mode.hold })).toEqual({
      ok: false,
      refusal: 'denied',
    });
    expect(mode.calls).toEqual(['hold', 'release']);
  });
});

// c-wire F5 (P1): what the doctor offered is let go when its time is over, whether or not anybody asks again (a task that is paused asks nothing), and when it is switched off.
describe('the doctor lets go of what it offered', () => {
  const withTimers = (): { s: Setup; timers: NonNullable<Setup['timers']> } => {
    const s = setup(machine(), { timers: true });
    if (s.timers === undefined) throw new Error('no timers');
    return { s, timers: s.timers };
  };

  it('sets one timer for the end of what it offered, which sweeps it, and sets none when nothing stands', async () => {
    const { s, timers } = withTimers();
    expect(timers.pending).toBe(0);
    await diagnosed(s);
    expect(timers.pending).toBe(1);
    // A newer reading offers the same again (under its id, with the time counted from it): one timer still waits.
    await diagnosed(s);
    expect(timers.pending).toBe(1);
    timers.advance(THRESHOLDS.offerMs - 1);
    expect(timers.pending).toBe(1);
    // The end of the offer came, and the timer is not kept for what is over.
    timers.advance(1);
    timers.advance(1);
    expect(timers.pending).toBe(0);
    expect(s.service.proposal(TASK, 'f1')?.status).toBe('expired');
  });

  it('waits again for the end of the next offer after it swept the first, and sweeps that one too when its time comes', async () => {
    const { s, timers } = withTimers();
    const other = taskScope('t2');
    await diagnosed(s);
    // The second task is offered something later, so its end is later than the end of the first.
    timers.advance(THRESHOLDS.offerMs / 2);
    await diagnosed(s, other);
    expect(timers.pending).toBe(1);
    timers.advance(THRESHOLDS.offerMs / 2 + 1);
    expect(s.service.proposal(TASK, 'f1')?.status).toBe('expired');
    expect(s.service.proposal(other, 'f1')?.status).toBe('offered');
    // The end of the second is waited for, and when it comes nobody has to ask for the offer to be let go.
    expect(timers.pending).toBe(1);
    timers.advance(THRESHOLDS.offerMs / 2);
    expect(timers.pending).toBe(0);
    const kept = s.service.proposal(other, 'f1');
    expect(kept?.status).toBe('expired');
    expect(JSON.stringify(kept)).not.toContain('chrome');
  });

  it('keeps its timer to a single one however often it offers, and does not set one when nothing was offered', async () => {
    const { s, timers } = withTimers();
    const quiet = setup(machine({ baseBytes: 1 * GIB, programs: [] }), { timers: true });
    await diagnosed(quiet);
    expect(quiet.timers?.pending).toBe(0);
    for (let round = 0; round < 5; round += 1) await diagnosed(s);
    expect(timers.pending).toBe(1);
  });

  it('calls its timer off when it is switched off, and what it held is let go', async () => {
    const { s, timers } = withTimers();
    await diagnosed(s);
    expect(timers.pending).toBe(1);
    s.service.disable();
    expect(timers.pending).toBe(0);
    const kept = s.service.proposal(TASK, 'f1');
    expect(kept?.status).toBe('voided');
    expect(JSON.stringify(kept)).not.toContain('chrome');
  });
});

describe('the doctor reads, and is switched off or stopped', () => {
  it('has a gap for a part that cannot be read, and still judges the rest', async () => {
    const s = setup();
    s.world.override = { programs: gap('programs', 'timeout') };
    const diagnosis = await diagnosed(s);
    expect(diagnosis.gaps).toEqual([{ part: 'programs', code: 'timeout' }]);
    expect(diagnosis.findings[0]?.summary).toBe('93% of the memory is in use (14.9 GB of 16 GB).');
    expect(diagnosis.proposals).toEqual([]);
  });

  it('has a gap, and no finding, for a PC that could not be read at all, and does not call it fine', async () => {
    const s = setup();
    s.world.override = { health: gap('health', 'denied'), programs: gap('programs', 'failed') };
    const diagnosis = await diagnosed(s);
    expect(diagnosis.findings).toEqual([]);
    expect(diagnosis.evidence).toEqual([]);
    expect(diagnosis.gaps.map((one) => one.part)).toEqual(['health', 'programs']);
  });

  it('takes what a reader throws for a gap, and does not repeat what it said', async () => {
    const s = setup();
    s.world.collectors.health = () => Promise.reject(new Error('SECRET-WORDS from the PC'));
    const diagnosis = await diagnosed(s);
    expect(diagnosis.gaps).toEqual([{ part: 'health', code: 'failed' }]);
    expect(JSON.stringify([diagnosis, s.logger.warn.mock.calls])).not.toContain('SECRET-WORDS');
  });

  it('drops what a stopped reading brings back, and keeps the offers that it had', async () => {
    const s = setup();
    await diagnosed(s);
    const stop = new AbortController();
    s.world.collectors.programs = () => {
      stop.abort(new Error('stop'));
      return Promise.resolve(gap('programs', 'stopped'));
    };
    expect(await s.service.diagnose(TASK, stop.signal)).toEqual({ ok: false, reason: 'stopped' });
    expect(s.service.proposal(TASK, 'f1')?.status).toBe('offered');
  });

  it('is ended by cancelAll, wherever it is, and the offers that it had are still good', async () => {
    const s = setup();
    await diagnosed(s);
    let release: () => void = () => undefined;
    let started = false;
    s.world.collectors.programs = () =>
      new Promise((resolve) => {
        started = true;
        release = () => {
          resolve(gap('programs', 'stopped'));
        };
      });
    const pending = s.service.diagnose(TASK, signal());
    await vi.waitFor(() => expect(started).toBe(true));
    // It tells how many things it ended, which is what the report of a stop says; and a second stop finds nothing to end.
    expect(s.service.cancelAll()).toBe(1);
    release();
    expect(await pending).toEqual({ ok: false, reason: 'stopped' });
    expect(s.service.cancelAll()).toBe(0);
    expect(s.service.proposal(TASK, 'f1')?.status).toBe('offered');
  });

  it('is ended by the switch, drops the late result, and voids every offer, so that nothing offered before can be taken up after', async () => {
    const s = setup();
    await diagnosed(s);
    await diagnosed(s, DASHBOARD_SCOPE);
    let release: () => void = () => undefined;
    let started = false;
    s.world.collectors.programs = () =>
      new Promise((resolve) => {
        started = true;
        release = () => {
          resolve({
            status: 'ok',
            data: {
              at: START,
              windowMs: 1,
              cores: 8,
              totalMemoryBytes: 16 * GIB,
              programs: [],
              cut: false,
              gaps: [],
            },
          });
        };
      });
    const pending = s.service.diagnose(TASK, signal());
    await vi.waitFor(() => expect(started).toBe(true));
    s.state.enabled = false;
    s.service.disable();
    release();
    expect(await pending).toEqual({ ok: false, reason: 'off' });
    // Switched on again: what was offered before is not good, whichever scope it was in; and what the late reading made was dropped.
    s.state.enabled = true;
    expect(await s.service.apply(TASK, 'f1', { signal: signal() })).toMatchObject({
      refusal: 'not-offered',
      status: 'voided',
    });
    expect(await s.service.apply(TASK, 'f2', { signal: signal() })).toEqual({
      ok: false,
      refusal: 'unknown',
    });
    expect(await s.service.apply(DASHBOARD_SCOPE, 'f1', { signal: signal() })).toMatchObject({
      refusal: 'not-offered',
      status: 'voided',
    });
    expect(s.world.closes).toEqual([]);
  });

  it('ends a fix that is running when the switch goes off or a stop comes, and lets it end as one whose end is not known', async () => {
    for (const end of ['disable', 'cancelAll'] as const) {
      const s = setup();
      await diagnosed(s);
      let seen: AbortSignal | undefined;
      s.world.closeBehaviour = (_request, given) =>
        new Promise<CloseOutcome>((_resolve, reject) => {
          seen = given;
          given.addEventListener('abort', () => reject(given.reason as Error), { once: true });
        });
      const pending = s.service.apply(TASK, 'f1', { signal: signal() });
      await vi.waitFor(() => expect(seen).toBeDefined());
      if (end === 'disable') s.state.enabled = false;
      s.service[end]();
      expect(seen?.aborted, end).toBe(true);
      expect(fixOf(await pending), end).toMatchObject({
        partly: true,
        proposal: { status: 'unknown' },
      });
      expect(s.service.busy(), end).toBe(false);
    }
  });

  it('lets go of the offers of a scope that is over, and not of another', async () => {
    const s = setup();
    await diagnosed(s);
    await diagnosed(s, DASHBOARD_SCOPE);
    s.service.forget(TASK);
    expect(s.service.proposal(TASK, 'f1')).toBeUndefined();
    expect(s.service.offered(TASK)).toEqual([]);
    expect(s.service.proposal(DASHBOARD_SCOPE, 'f1')?.status).toBe('offered');
  });
});

describe('what the doctor says, in findings that cite what they stand on', () => {
  it('puts the most serious first, and names an offer in every finding that it helps', async () => {
    const s = setup(
      machine({
        baseBytes: 1 * GIB,
        baseCpu: 5,
        programs: [
          {
            name: 'Handbrake',
            workingSetBytes: 13.2 * GIB,
            cpuPercent: 88,
            hasWindow: true,
            pids: [4300],
            startedAt: START - 2000,
          },
        ],
      }),
    );
    const diagnosis = await diagnosed(s);
    expect(diagnosis.findings.map((finding) => [finding.rule, finding.severity])).toEqual(
      [
        ['memory-full', 'warning'],
        ['cpu-busy', 'problem'],
      ].reverse(),
    );
    // The same program is offered once, for both.
    expect(diagnosis.proposals).toHaveLength(1);
    for (const finding of diagnosis.findings) expect(finding.fixes).toEqual(['f1']);
  });

  propertyAsync(
    'every finding and every offer cites evidence that is in the diagnosis, whatever the PC is like',
    async (random) => {
      const s = setup(
        machine({
          baseBytes: random.int(0, 8) * GIB,
          baseCpu: random.int(0, 95),
          programs: random.list(0, 5, (index) => ({
            name: ['chrome', 'Code', 'svchost', 'Handbrake', 'slack'][index % 5] ?? 'x',
            workingSetBytes: random.int(0, 12_000) * 1024 * 1024,
            cpuPercent: random.int(0, 70),
            hasWindow: random.chance(0.8),
            pids: [100 + index],
            startedAt: random.chance(0.9) ? START - 1000 * (index + 1) : null,
          })),
        }),
      );
      const diagnosis = await diagnosed(s);
      const ids = new Set(diagnosis.evidence.map((record) => record.id));
      const offers = new Set(diagnosis.proposals.map((offer) => offer.id));
      for (const finding of diagnosis.findings) {
        expect(finding.evidence.length).toBeGreaterThan(0);
        for (const id of finding.evidence) expect(ids.has(id), id).toBe(true);
        for (const id of finding.fixes) expect(offers.has(id), id).toBe(true);
      }
      for (const offer of diagnosis.proposals) {
        for (const id of offer.evidence) expect(ids.has(id), id).toBe(true);
        expect(diagnosis.findings.some((finding) => finding.fixes.includes(offer.id))).toBe(true);
      }
    },
  );
});

describe('whatever is asked, in whatever order', () => {
  propertyAsync(
    'never runs two fixes at once, never closes what was not measured, and never closes for an offer twice',
    async (random) => {
      const s = setup();
      const scopes = [TASK, DASHBOARD_SCOPE];
      const measured = new Set<string>();
      let running = 0;
      let most = 0;
      let reached = 0;
      s.world.closeBehaviour = (request: CloseRequest) => {
        running += 1;
        reached += 1;
        most = Math.max(most, running);
        for (const member of request.members)
          measured.add(`${member.pid.toString()}:${member.startedAt.toString()}`);
        return Promise.resolve().then(() => {
          running -= 1;
          return random.pick<CloseOutcome>([
            { status: 'closed' },
            { status: 'not-running' },
            { status: 'still-running' },
            { status: 'denied' },
            { status: 'unknown' },
          ]);
        });
      };
      const scanned = new Set(
        machine().programs.flatMap((one) =>
          one.pids.map((pid) => `${pid.toString()}:${String(one.startedAt)}`),
        ),
      );
      const asked: Array<{ offer: string; answer: Promise<ApplyResult> }> = [];
      const forgotten = new Map<string, number>();
      const pending: Promise<unknown>[] = [];
      for (let step = 0; step < 25; step += 1) {
        const scope = random.pick(scopes);
        switch (random.int(0, 6)) {
          case 0:
            pending.push(s.service.diagnose(scope, signal()));
            break;
          case 1:
          case 2: {
            const id = `f${random.int(1, 8).toString()}`;
            const answer = s.service.apply(scope, id, {
              signal: signal(),
              ...(random.chance(0.3)
                ? { lastWord: () => Promise.resolve(random.chance(0.5)) }
                : {}),
            });
            asked.push({
              offer: `${scope}#${(forgotten.get(scope) ?? 0).toString()}/${id}`,
              answer,
            });
            pending.push(answer);
            break;
          }
          case 3:
            s.service.forget(scope);
            // A scope that was let go counts its offers from the beginning again.
            forgotten.set(scope, (forgotten.get(scope) ?? 0) + 1);
            break;
          case 4:
            s.service.cancelAll();
            break;
          case 5:
            s.state.enabled = random.chance(0.7);
            if (!s.state.enabled) s.service.disable();
            break;
          default:
            s.clock.advance(random.int(0, THRESHOLDS.offerMs));
        }
        if (random.chance(0.5)) await Promise.resolve();
      }
      await Promise.allSettled(pending);
      expect(most).toBeLessThanOrEqual(1);
      for (const id of measured) expect(scanned.has(id), id).toBe(true);
      expect(s.service.busy()).toBe(false);
      // Every request that got as far as the helper was for an offer of its own, and no offer went there twice: what ended in a way that is no refusal
      // before the helper (it was done, or it is not known, or Windows said no) is what the helper was called for.
      const went = new Map<string, number>();
      let counted = 0;
      for (const { offer, answer } of asked) {
        const result = await answer;
        if (result.ok || result.refusal === 'denied') {
          went.set(offer, (went.get(offer) ?? 0) + 1);
          counted += 1;
        }
      }
      expect(counted).toBe(reached);
      for (const [offer, times] of went) expect(times, offer).toBe(1);
    },
  );
});
