/**
 * The doctor's check of what starts with Windows, over a fake PC: what it reads, what it judges, that it advises and offers nothing for an entry that has no identity (what is offered for one
 * that has is in `serviceStartupFix.test.ts`) and leaves alone what a check of the PC offered, that what it could not read is told and never taken for a list with nothing in it, and the ways
 * that it must end (the doctor switched off, a stop, a reader that fails).
 */
import { describe, expect, it, vi } from 'vitest';
import type { Diagnosis } from '@shared/hive/doctor/findings';
import { taskScope } from '@main/hive/doctor/proposals';
import { gap, setup, START, startupItem, startupOf, type Setup } from './support';

const TASK = taskScope('t1');
const signal = (): AbortSignal => new AbortController().signal;

async function checked(s: Setup): Promise<Diagnosis> {
  const result = await s.service.diagnoseStartup(TASK, signal());
  if (!result.ok) throw new Error(`the check was refused: ${result.reason}`);
  return result.diagnosis;
}

const reading = (...programs: string[]) => ({
  status: 'ok' as const,
  data: startupOf(programs.map((program) => startupItem(program))),
});

describe('a check of what starts with Windows', () => {
  it('reads the startup entries and nothing else, says what it found and what it stands on, and offers nothing', async () => {
    const s = setup();
    s.world.override = { startup: reading('Spotify', 'steam', 'OneDrive') };
    const diagnosis = await checked(s);
    expect(s.world.reads).toEqual(['startup']);
    expect(diagnosis).toMatchObject({ id: 'd1', takenAt: START, proposals: [], gaps: [] });
    expect(
      diagnosis.findings.map((finding) => [finding.rule, finding.severity, finding.fixes]),
    ).toEqual([['startup-optional', 'info', []]]);
    expect(diagnosis.findings[0]?.evidence).toEqual(['su.optional', 'su.count']);
    expect(diagnosis.evidence.every((record) => record.kind === 'startup')).toBe(true);
    expect(diagnosis.evidence.map((record) => record.id)).toEqual([
      'su.count',
      'su.on',
      'su.optional',
    ]);
  });

  it('says what it looked at when there is nothing to suggest, and that is no gap', async () => {
    const s = setup();
    const diagnosis = await checked(s);
    expect(diagnosis.findings).toEqual([]);
    expect(diagnosis.gaps).toEqual([]);
    expect(diagnosis.evidence.map((record) => [record.id, record.value])).toEqual([
      ['su.count', 'none found in the places that I read'],
    ]);
  });

  it('puts the warning before the notes, and keeps the order of the rules among the rest', async () => {
    const s = setup();
    const many = Array.from({ length: 22 }, (_, index) => `app${index.toString()}`);
    s.world.override = { startup: reading('Spotify', ...many) };
    const diagnosis = await checked(s);
    expect(diagnosis.findings.map((finding) => [finding.rule, finding.severity])).toEqual([
      ['startup-many', 'warning'],
      ['startup-optional', 'info'],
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
    expect(await s.service.diagnoseStartup(TASK, signal())).toEqual({ ok: false, reason: 'off' });
    expect(s.world.reads).toEqual([]);
  });

  it('has a gap, and no finding and no record, for a list that could not be read: it is not a list with nothing in it', async () => {
    const s = setup();
    s.world.override = { startup: gap('startup', 'denied') };
    const diagnosis = await checked(s);
    expect(diagnosis.findings).toEqual([]);
    expect(diagnosis.evidence).toEqual([]);
    expect(diagnosis.gaps).toEqual([{ part: 'startup', code: 'denied' }]);
    // A reading that was not made has no time of its own: it is the time here.
    expect(diagnosis.takenAt).toBe(START);
  });

  it('is dated by the reading, and not by the time that it was judged', async () => {
    const s = setup();
    s.world.override = {
      startup: { status: 'ok', data: startupOf([startupItem('Spotify')], {}, START - 5_000) },
    };
    expect((await checked(s)).takenAt).toBe(START - 5_000);
  });

  it('says which part could not be read, judges the rest, and tells the places that were not read in full', async () => {
    const s = setup();
    s.world.override = {
      startup: {
        status: 'ok',
        data: startupOf([startupItem('Spotify')], {
          unread: ['folder-common'],
          cut: ['run-user'],
          gaps: [
            { part: 'startup', code: 'timeout' },
            { part: 'startup', code: 'partial' },
          ],
        }),
      },
    };
    const diagnosis = await checked(s);
    expect(diagnosis.gaps).toEqual([
      { part: 'startup', code: 'timeout' },
      { part: 'startup', code: 'partial' },
    ]);
    expect(diagnosis.findings.map((finding) => finding.rule)).toEqual(['startup-optional']);
    expect(diagnosis.findings[0]?.evidence).toContain('su.places');
  });

  it('takes what a reader throws for a gap, and does not repeat what it said', async () => {
    const s = setup();
    s.world.collectors.startup = () => Promise.reject(new Error('SECRET-WORDS from the registry'));
    const diagnosis = await checked(s);
    expect(diagnosis.gaps).toEqual([{ part: 'startup', code: 'failed' }]);
    expect(JSON.stringify([diagnosis, s.logger.warn.mock.calls])).not.toContain('SECRET-WORDS');
  });
});

describe('a check of what starts with Windows that is stopped or switched off', () => {
  it('drops what a stopped reading brings back', async () => {
    const s = setup();
    const stop = new AbortController();
    s.world.collectors.startup = () => {
      stop.abort(new Error('stop'));
      return Promise.resolve(gap('startup', 'stopped'));
    };
    expect(await s.service.diagnoseStartup(TASK, stop.signal)).toEqual({
      ok: false,
      reason: 'stopped',
    });
  });

  it('is ended by cancelAll, wherever it is', async () => {
    const s = setup();
    let release: () => void = () => undefined;
    let started = false;
    s.world.collectors.startup = () =>
      new Promise((resolve) => {
        started = true;
        release = () => {
          resolve(gap('startup', 'stopped'));
        };
      });
    const pending = s.service.diagnoseStartup(TASK, signal());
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
    s.world.collectors.startup = () =>
      new Promise((resolve) => {
        started = true;
        release = () => {
          resolve(reading('Spotify'));
        };
      });
    const pending = s.service.diagnoseStartup(TASK, signal());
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
    s.world.collectors.startup = (given) => {
      seen = given;
      return new Promise((resolve) => {
        release = () => {
          resolve(gap('startup', 'stopped'));
        };
      });
    };
    const pending = s.service.diagnoseStartup(TASK, own.signal);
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
    s.world.collectors.startup = () =>
      new Promise((resolve) => {
        started = true;
        release = () => {
          resolve(reading('Spotify'));
        };
      });
    const pending = s.service.diagnoseStartup(TASK, signal());
    await vi.waitFor(() => expect(started).toBe(true));
    expect(s.service.stopInternet()).toBe(0);
    release();
    expect((await pending).ok).toBe(true);
  });
});
