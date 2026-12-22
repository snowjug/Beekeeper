/**
 * Turning off what starts with Windows, through the service (DO-08, the fix): what a check of the startup entries offers (one offer for each program of the table that starts from the user's
 * own list and has an identity, in a group of its own that a check of the PC does not touch), what taking an offer up asks of the port (the identity that was read, and no word of the
 * doctor), how each end of the port is told, and what the doctor does not do for this kind of fix: wait, measure the PC again, or offer another fix after it.
 */
import { describe, expect, it, vi } from 'vitest';
import type { Diagnosis } from '@shared/hive/doctor/findings';
import type { StartupOutcome } from '@main/hive/doctor/ports';
import { DASHBOARD_SCOPE, taskScope } from '@main/hive/doctor/proposals';
import type { ApplyResult } from '@main/hive/doctor/service';
import { gap, identityOf, setup, startupItem, startupOf, type Setup } from './support';

const TASK = taskScope('t1');
const signal = (): AbortSignal => new AbortController().signal;

const SPOTIFY = identityOf('Spotify');
const STEAM = identityOf('Steam', { valueKind: 'expand', prior: '020000000000000000000000' });

/** Spotify and Steam start from the user's own list and have an identity; OneDrive has one too and is not in the table; the machine's list has Zoom, which is told and never offered. */
const reading = () => ({
  status: 'ok' as const,
  data: startupOf([
    startupItem('Spotify', { identity: SPOTIFY }),
    startupItem('Steam', { identity: STEAM }),
    startupItem('OneDrive', { identity: identityOf('OneDrive') }),
    startupItem('Zoom', { source: 'run-machine' }),
  ]),
});

async function checked(s: Setup, scope = TASK): Promise<Diagnosis> {
  s.world.override = { startup: reading() };
  const result = await s.service.diagnoseStartup(scope, signal());
  if (!result.ok) throw new Error(`the check was refused: ${result.reason}`);
  return result.diagnosis;
}

const fixOf = (result: ApplyResult) => {
  if (!result.ok) throw new Error(`the fix was refused: ${result.refusal}`);
  return result.fix;
};

describe('what a check of the startup entries offers', () => {
  it('offers to turn off each program of the table that starts from the own list of the user and has an identity, and nothing for a program that is not in the table or starts from the list of all accounts', async () => {
    const s = setup();
    const diagnosis = await checked(s);
    expect(
      diagnosis.proposals.map((offer) => [offer.id, offer.kind, offer.title, offer.status]),
    ).toEqual([
      ['f1', 'disable-startup', 'Turn off Spotify when Windows starts', 'offered'],
      ['f2', 'disable-startup', 'Turn off Steam when Windows starts', 'offered'],
    ]);
    expect(diagnosis.findings.map((finding) => [finding.rule, finding.fixes])).toEqual([
      ['startup-optional', ['f1', 'f2']],
    ]);
    expect(s.service.offered(TASK).map((offer) => offer.id)).toEqual(['f1', 'f2']);
  });

  it('says no part of the identity of an entry, in what it offers or in what it says', async () => {
    const s = setup();
    const diagnosis = await checked(s);
    const said = JSON.stringify([diagnosis, s.service.offered(TASK)]);
    for (const secret of [SPOTIFY.hexName, SPOTIFY.fingerprint, STEAM.fingerprint, STEAM.prior]) {
      expect(said).not.toContain(secret);
    }
  });

  it('makes the offers for the scope that checked, and for no other: an offer of one task cannot be taken up in another', async () => {
    const s = setup();
    await checked(s);
    expect(s.service.offered(taskScope('t2'))).toEqual([]);
    expect(s.service.offered(DASHBOARD_SCOPE)).toEqual([]);
    expect(await s.service.apply(taskScope('t2'), 'f1', { signal: signal() })).toEqual({
      ok: false,
      refusal: 'unknown',
    });
    expect(s.world.startups).toEqual([]);
  });

  it('leaves the offers of a check of the PC as they are, and a check of the PC leaves these: each takes back only what it offered before', async () => {
    const s = setup();
    const pc = await s.service.diagnose(TASK, signal());
    expect(pc.ok && pc.diagnosis.proposals.map((offer) => offer.id)).toEqual(['f1']);
    await checked(s);
    expect(s.service.offered(TASK).map((offer) => [offer.id, offer.kind])).toEqual([
      ['f1', 'close-app'],
      ['f2', 'disable-startup'],
      ['f3', 'disable-startup'],
    ]);
    // A newer check of the PC that offers the same fix keeps it under its id, and does not touch the startup entries.
    await s.service.diagnose(TASK, signal());
    expect(s.service.offered(TASK).map((offer) => [offer.id, offer.kind])).toEqual([
      ['f1', 'close-app'],
      ['f2', 'disable-startup'],
      ['f3', 'disable-startup'],
    ]);
    // A newer check of the PC that offers nothing takes back the fix that the earlier one offered, and not the startup entries that were offered.
    s.world.world = { ...s.world.world, programs: [] };
    await s.service.diagnose(TASK, signal());
    expect(s.service.offered(TASK).map((offer) => [offer.id, offer.kind])).toEqual([
      ['f2', 'disable-startup'],
      ['f3', 'disable-startup'],
    ]);
    expect(await s.service.apply(TASK, 'f1', { signal: signal() })).toEqual({
      ok: false,
      refusal: 'not-offered',
      status: 'voided',
    });
  });

  // c-adv F3 (P1): an entry that is checked again keeps its offer and its id (the planner keeps a "no" by the id that was asked); an entry that is not the one that was looked at (its command
  // changed) is another effect, and an id is never used for another offer.
  it('offers an entry again under its id when the startup entries are checked again, and takes back what the newer check does not offer again', async () => {
    const s = setup();
    await checked(s);
    const again = await checked(s);
    expect(again.proposals.map((offer) => offer.id)).toEqual(['f1', 'f2']);
    expect(again.findings.map((finding) => [finding.rule, finding.fixes])).toEqual([
      ['startup-optional', ['f1', 'f2']],
    ]);
    expect(s.service.offered(TASK).map((offer) => offer.id)).toEqual(['f1', 'f2']);
    // The command of Steam is another one now: it is another entry than the one that was looked at, with an offer of its own, and the old offer is taken back. Spotify is as it was.
    s.world.override = {
      startup: {
        status: 'ok',
        data: startupOf([
          startupItem('Spotify', { identity: SPOTIFY }),
          startupItem('Steam', {
            identity: identityOf('Steam', {
              valueKind: 'expand',
              prior: '020000000000000000000000',
              fingerprint: 'cd'.repeat(32),
            }),
          }),
        ]),
      },
    };
    const changed = await s.service.diagnoseStartup(TASK, signal());
    if (!changed.ok) throw new Error('the check was refused');
    expect(changed.diagnosis.proposals.map((offer) => offer.id)).toEqual(['f1', 'f3']);
    expect(s.service.offered(TASK).map((offer) => offer.id)).toEqual(['f1', 'f3']);
    expect(await s.service.apply(TASK, 'f2', { signal: signal() })).toEqual({
      ok: false,
      refusal: 'not-offered',
      status: 'voided',
    });
    expect(s.world.startups).toEqual([]);
  });

  it('takes back what it offered when the entries could not be read: what was offered was made of a reading that is not the last one', async () => {
    const s = setup();
    await checked(s);
    s.world.override = { startup: gap('startup', 'denied') };
    const result = await s.service.diagnoseStartup(TASK, signal());
    expect(result.ok && result.diagnosis.proposals).toEqual([]);
    expect(s.service.offered(TASK)).toEqual([]);
  });

  it('offers nothing for an entry that has no identity, whatever else it says of it', async () => {
    const s = setup();
    s.world.override = { startup: { status: 'ok', data: startupOf([startupItem('Spotify')]) } };
    const result = await s.service.diagnoseStartup(TASK, signal());
    expect(result.ok && result.diagnosis.proposals).toEqual([]);
    expect(result.ok && result.diagnosis.findings.map((finding) => finding.fixes)).toEqual([[]]);
  });
});

describe('taking up an offer to turn off a startup entry', () => {
  it('asks the port for the identity that was read and no more, and tells that it is done, with nothing to compare', async () => {
    const s = setup();
    await checked(s);
    const fix = fixOf(await s.service.apply(TASK, 'f1', { signal: signal() }));
    expect(s.world.startups).toEqual([
      {
        source: 'run-user',
        hexName: SPOTIFY.hexName,
        valueKind: 'string',
        fingerprint: SPOTIFY.fingerprint,
        prior: 'none',
      },
    ]);
    expect(fix).toEqual({
      proposal: expect.objectContaining({
        id: 'f1',
        kind: 'disable-startup',
        status: 'applied',
      }) as unknown,
      completion: 'confirmed',
      verify: null,
      partly: false,
      followUp: null,
    });
  });

  it('holds the next offer to the identity that it was made of: its own kind of value and its own approval', async () => {
    const s = setup();
    await checked(s);
    fixOf(await s.service.apply(TASK, 'f2', { signal: signal() }));
    expect(s.world.startups).toEqual([
      {
        source: 'run-user',
        hexName: STEAM.hexName,
        valueKind: 'expand',
        fingerprint: STEAM.fingerprint,
        prior: '020000000000000000000000',
      },
    ]);
  });

  it('waits for nothing, measures nothing and closes nothing: there is nothing about a sign-in that can be measured now', async () => {
    const s = setup();
    await checked(s);
    fixOf(await s.service.apply(TASK, 'f1', { signal: signal() }));
    expect(s.sleeps).toEqual([]);
    expect(s.world.reads).toEqual(['startup']);
    expect(s.world.closes).toEqual([]);
  });

  it.each([
    ['turned-off', 'confirmed', 'applied', false],
    ['already-off', 'already', 'applied', false],
    ['not-confirmed', 'not-confirmed', 'failed', false],
    ['unknown', 'unknown', 'unknown', true],
  ] as const)(
    'tells the end %s as completion %s, the offer as %s, and as cut off: %s',
    async (status, completion, ended, partly) => {
      const s = setup();
      await checked(s);
      s.world.startupBehaviour = () => Promise.resolve<StartupOutcome>({ status });
      const fix = fixOf(await s.service.apply(TASK, 'f1', { signal: signal() }));
      expect(fix).toMatchObject({
        completion,
        partly,
        verify: null,
        followUp: null,
        proposal: { id: 'f1', status: ended },
      });
      expect(s.service.proposal(TASK, 'f1')?.status).toBe(ended);
      expect(s.service.busy()).toBe(false);
    },
  );

  it.each(['changed', 'denied'] as const)(
    'refuses with %s when the port did, tells that nothing was done, and does not try the offer again',
    async (status) => {
      const s = setup();
      await checked(s);
      s.world.startupBehaviour = () => Promise.resolve<StartupOutcome>({ status });
      expect(await s.service.apply(TASK, 'f1', { signal: signal() })).toEqual({
        ok: false,
        refusal: status,
      });
      expect(await s.service.apply(TASK, 'f1', { signal: signal() })).toEqual({
        ok: false,
        refusal: 'not-offered',
        status: 'failed',
      });
      expect(s.world.startups).toHaveLength(1);
      // The other offer stands: one that was not looked at is not taken back.
      expect(s.service.offered(TASK).map((offer) => offer.id)).toEqual(['f2']);
    },
  );

  it('tells a port that fails as a fix whose end is not known, and does not repeat what it said', async () => {
    const s = setup();
    await checked(s);
    s.world.startupBehaviour = () => Promise.reject(new Error('SECRET-WORDS from the registry'));
    const fix = fixOf(await s.service.apply(TASK, 'f1', { signal: signal() }));
    expect(fix).toMatchObject({
      completion: 'unknown',
      partly: true,
      proposal: { status: 'unknown' },
    });
    expect(JSON.stringify([fix, s.logger.warn.mock.calls])).not.toContain('SECRET-WORDS');
    expect(s.service.busy()).toBe(false);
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
  ])('does not ask the port when %s', async (_what, arrange) => {
    const s = setup();
    await checked(s);
    const result = await s.service.apply(TASK, 'f1', { signal: signal(), ...arrange(s) });
    expect(result.ok).toBe(false);
    expect(s.world.startups).toEqual([]);
  });

  it('does not ask the port when a stop came before it was taken up', async () => {
    const s = setup();
    await checked(s);
    const stop = new AbortController();
    stop.abort(new Error('stop'));
    expect(await s.service.apply(TASK, 'f1', { signal: stop.signal })).toEqual({
      ok: false,
      refusal: 'stopped',
    });
    expect(s.world.startups).toEqual([]);
  });

  it('holds the helper to read-only mode as it begins and lets the hold go when it is done, and when it fails', async () => {
    const s = setup();
    await checked(s);
    const calls: string[] = [];
    const source = new AbortController();
    let given: AbortSignal | undefined;
    s.world.startupBehaviour = (_request, signalOfHelper) => {
      calls.push('helper');
      given = signalOfHelper;
      return Promise.resolve<StartupOutcome>({ status: 'turned-off' });
    };
    const hold = () => {
      calls.push('hold');
      return {
        signal: source.signal,
        release: () => {
          calls.push('release');
        },
      };
    };
    fixOf(await s.service.apply(TASK, 'f1', { signal: signal(), hold }));
    expect(calls).toEqual(['hold', 'helper', 'release']);
    expect(given).toBe(source.signal);

    calls.length = 0;
    s.world.startupBehaviour = () => Promise.reject(new Error('the helper fell over'));
    fixOf(await s.service.apply(TASK, 'f2', { signal: signal(), hold }));
    expect(calls).toEqual(['hold', 'release']);
  });

  it('ends the helper with the mode: a hold that is ended while it works tells the fix as one that may be done in part', async () => {
    const s = setup();
    await checked(s);
    const source = new AbortController();
    s.world.startupBehaviour = (_request, given) =>
      new Promise<StartupOutcome>((_resolve, reject) => {
        source.abort(new Error('read-only mode was switched on'));
        given.addEventListener('abort', () => reject(given.reason as Error), { once: true });
        if (given.aborted) reject(given.reason as Error);
      });
    const fix = fixOf(
      await s.service.apply(TASK, 'f1', {
        signal: signal(),
        hold: () => ({ signal: source.signal, release: () => undefined }),
      }),
    );
    expect(fix).toMatchObject({ partly: true, completion: 'unknown', verify: null });
    expect(s.logger.warn).not.toHaveBeenCalled();
  });

  it('is one fix at a time with every other kind: another offer is refused while the port works', async () => {
    const s = setup();
    await checked(s);
    let release: (outcome: StartupOutcome) => void = () => undefined;
    s.world.startupBehaviour = () =>
      new Promise<StartupOutcome>((resolve) => {
        release = resolve;
      });
    const pending = s.service.apply(TASK, 'f1', { signal: signal() });
    await vi.waitFor(() => expect(s.world.startups).toHaveLength(1));
    expect(s.service.busy()).toBe(true);
    expect(await s.service.apply(TASK, 'f2', { signal: signal() })).toEqual({
      ok: false,
      refusal: 'busy',
    });
    release({ status: 'turned-off' });
    expect(fixOf(await pending).completion).toBe('confirmed');
    expect(s.service.busy()).toBe(false);
  });

  it('keeps nothing of the entry once the fix is over, whatever came of it', async () => {
    const s = setup();
    await checked(s);
    fixOf(await s.service.apply(TASK, 'f1', { signal: signal() }));
    const kept = JSON.stringify(s.service.proposal(TASK, 'f1'));
    for (const secret of [SPOTIFY.hexName, SPOTIFY.fingerprint, 'Spotify']) {
      expect(kept).not.toContain(secret);
    }
    expect(s.service.proposal(TASK, 'f1')?.proposal.target).toEqual({
      kind: 'programs',
      name: '',
      members: [],
    });
  });

  it('is no offer any more once the doctor was switched off, even when it is switched on again', async () => {
    const s = setup();
    await checked(s);
    s.service.disable();
    expect(await s.service.apply(TASK, 'f1', { signal: signal() })).toEqual({
      ok: false,
      refusal: 'not-offered',
      status: 'voided',
    });
    expect(s.world.startups).toEqual([]);
  });
});
