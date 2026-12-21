/**
 * The doctor's check of the system log, over a fake PC: what it reads, what it judges, that it offers nothing and leaves alone what a check of the PC offered, that what it
 * could not read is told and never taken for a log with nothing in it, and the ways that it must end (the doctor switched off, a stop, a reader that fails).
 */
import { describe, expect, it, vi } from 'vitest';
import type { Diagnosis } from '@shared/hive/doctor/findings';
import { taskScope } from '@main/hive/doctor/proposals';
import { eventGroup, eventsOf, gap, setup, START, type Setup } from './support';

const TASK = taskScope('t1');
const signal = (): AbortSignal => new AbortController().signal;
const POWER = 'Microsoft-Windows-Kernel-Power';

async function checked(s: Setup): Promise<Diagnosis> {
  const result = await s.service.diagnoseEvents(signal());
  if (!result.ok) throw new Error(`the check was refused: ${result.reason}`);
  return result.diagnosis;
}

describe('a check of the system log', () => {
  it('reads the system log and nothing else, says what it found and what it stands on, and offers nothing', async () => {
    const s = setup();
    s.world.override = {
      events: {
        status: 'ok',
        data: eventsOf([
          eventGroup(POWER, 41, 'critical', 3),
          eventGroup('Display', 4101, 'warning', 4),
        ]),
      },
    };
    const diagnosis = await checked(s);
    expect(s.world.reads).toEqual(['events']);
    expect(diagnosis).toMatchObject({ id: 'd1', takenAt: START, proposals: [], gaps: [] });
    expect(
      diagnosis.findings.map((finding) => [finding.rule, finding.severity, finding.fixes]),
    ).toEqual([
      ['ev-unexpected-shutdown', 'problem', []],
      ['ev-display-reset', 'warning', []],
    ]);
    expect(diagnosis.findings[0]?.evidence).toEqual(['ev.shutdown']);
    expect(diagnosis.evidence.every((record) => record.kind === 'event')).toBe(true);
    expect(diagnosis.evidence.map((record) => record.id)).toContain('ev.display');
  });

  it('says what it looked at when there is nothing that it recognises, and that is no gap', async () => {
    const s = setup();
    const diagnosis = await checked(s);
    expect(diagnosis.findings).toEqual([]);
    expect(diagnosis.gaps).toEqual([]);
    expect(diagnosis.evidence).toHaveLength(10);
    expect(new Set(diagnosis.evidence.map((record) => record.value))).toEqual(
      new Set(['none in the last 7 days']),
    );
  });

  it('puts the most serious first, and keeps the order of the rules among the rest', async () => {
    const s = setup();
    s.world.override = {
      events: {
        status: 'ok',
        data: eventsOf([
          eventGroup('Microsoft-Windows-WindowsUpdateClient', 20, 'error', 5),
          eventGroup('Display', 4101, 'warning', 5),
          eventGroup('Microsoft-Windows-WER-SystemErrorReporting', 1001, 'error', 1, {
            code: '0x00000133',
          }),
        ]),
      },
    };
    const diagnosis = await checked(s);
    expect(diagnosis.findings.map((finding) => [finding.rule, finding.severity])).toEqual([
      ['ev-bugcheck', 'problem'],
      ['ev-display-reset', 'warning'],
      ['ev-update-failing', 'info'],
    ]);
  });

  it('leaves the offers of a check of the PC as they are, so that a fix can still be taken up after it', async () => {
    const s = setup();
    const pc = await s.service.diagnose(TASK, signal());
    expect(pc.ok && pc.diagnosis.proposals.map((offer) => offer.id)).toEqual(['f1']);
    await checked(s);
    expect(s.service.offered(TASK).map((offer) => offer.id)).toEqual(['f1']);
    const applied = await s.service.apply(TASK, 'f1', { signal: signal() });
    expect(applied.ok).toBe(true);
    expect(s.world.closes).toHaveLength(1);
  });

  it('does nothing when the doctor is switched off: nothing is read', async () => {
    const s = setup();
    s.state.enabled = false;
    expect(await s.service.diagnoseEvents(signal())).toEqual({ ok: false, reason: 'off' });
    expect(s.world.reads).toEqual([]);
  });

  it('has a gap, and no finding and no record, for a log that could not be read: it is not a log with nothing in it', async () => {
    const s = setup();
    s.world.override = { events: gap('system-log', 'denied') };
    const diagnosis = await checked(s);
    expect(diagnosis.findings).toEqual([]);
    expect(diagnosis.evidence).toEqual([]);
    expect(diagnosis.gaps).toEqual([{ part: 'system-log', code: 'denied' }]);
  });

  it('says which part could not be read, judges the rest, and records no area that a missing provider feeds', async () => {
    const s = setup();
    s.world.override = {
      events: {
        status: 'ok',
        data: eventsOf([eventGroup('Display', 4101, 'warning', 3)], {
          unread: ['disk'],
          gaps: [{ part: 'system-log', code: 'timeout' }],
        }),
      },
    };
    const diagnosis = await checked(s);
    expect(diagnosis.gaps).toEqual([{ part: 'system-log', code: 'timeout' }]);
    expect(diagnosis.findings.map((finding) => finding.rule)).toEqual(['ev-display-reset']);
    const ids = diagnosis.evidence.map((record) => record.id);
    expect(ids).not.toContain('ev.disk');
    expect(ids).not.toContain('ev.retries');
    expect(ids).toContain('ev.shutdown');
  });

  it('takes what a reader throws for a gap, and does not repeat what it said', async () => {
    const s = setup();
    s.world.collectors.events = () => Promise.reject(new Error('SECRET-WORDS from the log'));
    const diagnosis = await checked(s);
    expect(diagnosis.gaps).toEqual([{ part: 'system-log', code: 'failed' }]);
    expect(JSON.stringify([diagnosis, s.logger.warn.mock.calls])).not.toContain('SECRET-WORDS');
  });
});

describe('a check of the system log that is stopped or switched off', () => {
  it('drops what a stopped reading brings back', async () => {
    const s = setup();
    const stop = new AbortController();
    s.world.collectors.events = () => {
      stop.abort(new Error('stop'));
      return Promise.resolve(gap('system-log', 'stopped'));
    };
    expect(await s.service.diagnoseEvents(stop.signal)).toEqual({ ok: false, reason: 'stopped' });
  });

  it('is ended by cancelAll, wherever it is', async () => {
    const s = setup();
    let release: () => void = () => undefined;
    let started = false;
    s.world.collectors.events = () =>
      new Promise((resolve) => {
        started = true;
        release = () => {
          resolve(gap('system-log', 'stopped'));
        };
      });
    const pending = s.service.diagnoseEvents(signal());
    await vi.waitFor(() => expect(started).toBe(true));
    expect(s.service.cancelAll()).toBe(1);
    release();
    expect(await pending).toEqual({ ok: false, reason: 'stopped' });
    expect(s.service.cancelAll()).toBe(0);
  });

  it('is ended by the switch, and drops the late result', async () => {
    const s = setup();
    let release: () => void = () => undefined;
    let started = false;
    s.world.collectors.events = () =>
      new Promise((resolve) => {
        started = true;
        release = () => {
          resolve({ status: 'ok', data: eventsOf([eventGroup(POWER, 41, 'critical', 4)]) });
        };
      });
    const pending = s.service.diagnoseEvents(signal());
    await vi.waitFor(() => expect(started).toBe(true));
    s.state.enabled = false;
    s.service.disable();
    release();
    expect(await pending).toEqual({ ok: false, reason: 'off' });
  });

  it('ends the reader when the work that asked is stopped: its signal is the reader signal', async () => {
    const s = setup();
    const own = new AbortController();
    let seen: AbortSignal | undefined;
    let release: () => void = () => undefined;
    s.world.collectors.events = (given) => {
      seen = given;
      return new Promise((resolve) => {
        release = () => {
          resolve(gap('system-log', 'stopped'));
        };
      });
    };
    const pending = s.service.diagnoseEvents(own.signal);
    await vi.waitFor(() => expect(seen).toBeDefined());
    expect(seen?.aborted).toBe(false);
    own.abort(new Error('stop'));
    expect(seen?.aborted).toBe(true);
    release();
    expect(await pending).toEqual({ ok: false, reason: 'stopped' });
  });

  it('is not an internet check: the switch of the internet checks does not end it', async () => {
    const s = setup();
    let release: () => void = () => undefined;
    let started = false;
    s.world.collectors.events = () =>
      new Promise((resolve) => {
        started = true;
        release = () => {
          resolve({ status: 'ok', data: eventsOf([eventGroup(POWER, 41, 'critical', 1)]) });
        };
      });
    const pending = s.service.diagnoseEvents(signal());
    await vi.waitFor(() => expect(started).toBe(true));
    expect(s.service.stopInternet()).toBe(0);
    release();
    const done = await pending;
    expect(done.ok).toBe(true);
  });
});
