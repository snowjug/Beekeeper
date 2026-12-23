/**
 * The doctor's check of the services of Windows, over a fake PC: what it reads, what it judges for the part of Windows that was asked about, that it offers nothing and leaves alone what a
 * check of the PC offered, that what it could not read is told and never taken for services that are fine, and the ways that it must end (the doctor switched off, a stop, a reader that fails).
 */
import { describe, expect, it, vi } from 'vitest';
import { describeDiagnosis } from '@shared/hive/doctor/describe';
import type { Diagnosis } from '@shared/hive/doctor/findings';
import type { ServiceTopic } from '@shared/hive/doctor/services';
import { taskScope } from '@main/hive/doctor/proposals';
import { gap, servicesReading, setup, START, type Setup } from './support';

const TASK = taskScope('t1');
const signal = (): AbortSignal => new AbortController().signal;

async function checked(s: Setup, topic: ServiceTopic | 'all' = 'all'): Promise<Diagnosis> {
  const result = await s.service.diagnoseServices(topic, signal());
  if (!result.ok) throw new Error(`the check was refused: ${result.reason}`);
  return result.diagnosis;
}

describe('a check of the services', () => {
  it('reads the services and nothing else, says what it found and what it stands on, and offers nothing', async () => {
    const s = setup();
    s.world.override = {
      services: {
        status: 'ok',
        data: servicesReading({
          Spooler: { start: 'disabled', state: 'stopped' },
          Audiosrv: { state: 'stopped', start: 'auto' },
        }),
      },
    };
    const diagnosis = await checked(s);
    expect(s.world.reads).toEqual(['services']);
    expect(diagnosis).toMatchObject({ id: 'd1', takenAt: START, proposals: [], gaps: [] });
    expect(
      diagnosis.findings.map((finding) => [finding.rule, finding.severity, finding.fixes]),
    ).toEqual([
      ['sv-stopped', 'warning', []],
      ['sv-disabled', 'info', []],
    ]);
    expect(diagnosis.findings[0]?.evidence).toEqual(['sv.audiosrv']);
    expect(diagnosis.evidence.every((record) => record.kind === 'service')).toBe(true);
    expect(diagnosis.evidence.map((record) => record.id)).toContain('sv.spooler');
  });

  it('judges the services of the part of Windows that was asked about, and records only those and the log', async () => {
    const s = setup();
    s.world.override = {
      services: {
        status: 'ok',
        data: servicesReading({ Spooler: { start: 'disabled', state: 'stopped' } }),
      },
    };
    const sound = await checked(s, 'sound');
    expect(sound.findings).toEqual([]);
    expect(sound.evidence.map((record) => record.id)).toEqual([
      'sv.audiosrv',
      'sv.audioendpointbuilder',
      'sv.log',
    ]);
    const printing = await checked(s, 'printing');
    expect(printing.findings.map((finding) => finding.rule)).toEqual(['sv-disabled']);
  });

  it('says what it looked at when everything is as Windows usually has it, and that is no gap', async () => {
    const s = setup();
    const diagnosis = await checked(s);
    expect(diagnosis.findings).toEqual([]);
    expect(diagnosis.gaps).toEqual([]);
    expect(diagnosis.evidence.at(-1)).toMatchObject({
      id: 'sv.log',
      value: 'none in the last 7 days',
    });
  });

  it('does not say that all is well when a part of the log was cut off: the records of another service may have filled the limit, so it could not read everything', async () => {
    const s = setup();
    const full = servicesReading({});
    s.world.override = {
      services: {
        status: 'ok',
        data: {
          ...full,
          // A thousand reports of the print spooler took the limit of the id, and none of the audio services is among what came back.
          failures: [{ service: 'Spooler', id: 7031, count: 1000, days: [0], lastAt: START }],
          ids: full.ids.map((one) =>
            one.id === 7031 ? { ...one, returned: 1000, cut: true } : one,
          ),
        },
      },
    };
    const diagnosis = await checked(s, 'sound');
    expect(diagnosis.findings).toEqual([]);
    expect(diagnosis.gaps).toEqual([{ part: 'system-log', code: 'partial' }]);
    const spoken = describeDiagnosis(diagnosis, 'services');
    expect(spoken.speech).toBe('I could not read everything about the services of Windows.');
    expect(spoken.note).toBe('could not read everything');
    expect(spoken.text).toContain(
      'Could not read: the system log (only part of it could be read).',
    );
    expect(spoken.text).not.toContain('nothing wrong');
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
    expect(await s.service.diagnoseServices('all', signal())).toEqual({ ok: false, reason: 'off' });
    expect(s.world.reads).toEqual([]);
  });

  it('has a gap, and no finding and no record, for services that could not be read: they are not services that are fine', async () => {
    const s = setup();
    s.world.override = { services: gap('services', 'denied') };
    const diagnosis = await checked(s);
    expect(diagnosis.findings).toEqual([]);
    expect(diagnosis.evidence).toEqual([]);
    expect(diagnosis.gaps).toEqual([{ part: 'services', code: 'denied' }]);
  });

  it('says which part could not be read, judges the rest, and makes no record of a service that was not read', async () => {
    const s = setup();
    const full = servicesReading({ Winmgmt: { state: 'stopped' } });
    s.world.override = {
      services: {
        status: 'ok',
        data: {
          ...full,
          services: full.services.filter((one) => one.name !== 'Spooler'),
          unread: ['services'],
          gaps: [{ part: 'services', code: 'timeout' }],
        },
      },
    };
    const diagnosis = await checked(s);
    expect(diagnosis.gaps).toEqual([{ part: 'services', code: 'timeout' }]);
    expect(diagnosis.findings.map((finding) => finding.rule)).toEqual(['sv-core']);
    const ids = diagnosis.evidence.map((record) => record.id);
    expect(ids).not.toContain('sv.spooler');
    expect(ids).toContain('sv.wuauserv');
  });

  it('takes what a reader throws for a gap, and does not repeat what it said', async () => {
    const s = setup();
    s.world.collectors.services = () => Promise.reject(new Error('SECRET-WORDS from a service'));
    const diagnosis = await checked(s);
    expect(diagnosis.gaps).toEqual([{ part: 'services', code: 'failed' }]);
    expect(JSON.stringify([diagnosis, s.logger.warn.mock.calls])).not.toContain('SECRET-WORDS');
  });
});

describe('a check of the services that is stopped or switched off', () => {
  it('drops what a stopped reading brings back', async () => {
    const s = setup();
    const stop = new AbortController();
    s.world.collectors.services = () => {
      stop.abort(new Error('stop'));
      return Promise.resolve(gap('services', 'stopped'));
    };
    expect(await s.service.diagnoseServices('all', stop.signal)).toEqual({
      ok: false,
      reason: 'stopped',
    });
  });

  it('is ended by cancelAll, wherever it is', async () => {
    const s = setup();
    let release: () => void = () => undefined;
    let started = false;
    s.world.collectors.services = () =>
      new Promise((resolve) => {
        started = true;
        release = () => {
          resolve(gap('services', 'stopped'));
        };
      });
    const pending = s.service.diagnoseServices('all', signal());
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
    s.world.collectors.services = () =>
      new Promise((resolve) => {
        started = true;
        release = () => {
          resolve({
            status: 'ok',
            data: servicesReading({ Winmgmt: { state: 'stopped' } }),
          });
        };
      });
    const pending = s.service.diagnoseServices('all', signal());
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
    s.world.collectors.services = (given) => {
      seen = given;
      return new Promise((resolve) => {
        release = () => {
          resolve(gap('services', 'stopped'));
        };
      });
    };
    const pending = s.service.diagnoseServices('all', own.signal);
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
    s.world.collectors.services = () =>
      new Promise((resolve) => {
        started = true;
        release = () => {
          resolve({ status: 'ok', data: servicesReading() });
        };
      });
    const pending = s.service.diagnoseServices('all', signal());
    await vi.waitFor(() => expect(started).toBe(true));
    expect(s.service.stopInternet()).toBe(0);
    release();
    expect((await pending).ok).toBe(true);
  });
});
