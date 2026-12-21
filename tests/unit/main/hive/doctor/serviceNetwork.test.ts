/**
 * The doctor's check of the network, over a fake PC: what it reads, what it judges, that it offers nothing and leaves alone what a check of the PC offered, and the ways
 * that it must end (the doctor switched off, a stop, a reader that fails). And the check of the internet, which asks a Microsoft address and so is made only when the user
 * switched it on, is never made by the check that was not asked for it, and ends when the switch goes off.
 */
import { describe, expect, it, vi } from 'vitest';
import type { Diagnosis } from '@shared/hive/doctor/findings';
import { taskScope } from '@main/hive/doctor/proposals';
import { adapter, gap, networkOf, probesOf, setup, START, type Setup } from './support';

const TASK = taskScope('t1');
const signal = (): AbortSignal => new AbortController().signal;

async function checked(s: Setup): Promise<Diagnosis> {
  const result = await s.service.diagnoseNetwork(signal());
  if (!result.ok) throw new Error(`the check was refused: ${result.reason}`);
  return result.diagnosis;
}

async function tested(s: Setup): Promise<Diagnosis> {
  const result = await s.service.diagnoseInternet(signal());
  if (!result.ok) throw new Error(`the check was refused: ${result.reason}`);
  return result.diagnosis;
}

describe('a check of the network', () => {
  it('reads the network and nothing else, says what is wrong and what it stands on, and offers nothing', async () => {
    const s = setup();
    s.world.override = {
      network: {
        status: 'ok',
        data: networkOf({
          adapters: [adapter({ up: false, speedMbps: null, address: 'none', gateway: false })],
          connectivity: 'none',
        }),
      },
    };
    const diagnosis = await checked(s);
    expect(s.world.reads).toEqual(['network']);
    expect(diagnosis).toMatchObject({ id: 'd1', takenAt: START, proposals: [], gaps: [] });
    expect(diagnosis.findings.map((finding) => [finding.rule, finding.fixes])).toEqual([
      ['net-offline', []],
    ]);
    expect(diagnosis.findings[0]?.evidence).toEqual(['net.adapters', 'net.verdict']);
    expect(diagnosis.evidence.map((record) => [record.id, record.kind])).toEqual([
      ['net.adapters', 'network'],
      ['net.verdict', 'network'],
      ['net.proxy', 'network'],
    ]);
  });

  it('says what it looked at when nothing is wrong', async () => {
    const s = setup();
    const diagnosis = await checked(s);
    expect(diagnosis.findings).toEqual([]);
    expect(diagnosis.gaps).toEqual([]);
    expect(diagnosis.evidence.map((record) => record.value)).toEqual([
      'Wi-Fi connected, 866 Mbps',
      'it reaches the internet',
      'none',
    ]);
  });

  it('puts the most serious first, and keeps the order of the rules among the rest', async () => {
    const s = setup();
    s.world.override = {
      network: {
        status: 'ok',
        data: networkOf({
          adapters: [adapter({ speedMbps: 12 })],
          connectivity: 'local',
          proxy: 'manual',
        }),
      },
    };
    const diagnosis = await checked(s);
    expect(diagnosis.findings.map((finding) => [finding.rule, finding.severity])).toEqual([
      ['net-no-internet', 'problem'],
      ['net-proxy', 'warning'],
      ['net-link-slow', 'warning'],
    ]);
  });

  it('leaves the offers of a check of the PC as they are, so that a fix can still be taken up after it', async () => {
    const s = setup();
    const pc = await s.service.diagnose(TASK, signal());
    expect(pc.ok && pc.diagnosis.proposals.map((offer) => offer.id)).toEqual(['f1']);
    await checked(s);
    expect(s.service.offered(TASK).map((offer) => offer.id)).toEqual(['f1']);
    expect(s.service.proposal(TASK, 'f1')?.status).toBe('offered');
    const applied = await s.service.apply(TASK, 'f1', { signal: signal() });
    expect(applied.ok).toBe(true);
    expect(s.world.closes).toHaveLength(1);
  });

  it('does nothing when the doctor is switched off: nothing is read', async () => {
    const s = setup();
    s.state.enabled = false;
    expect(await s.service.diagnoseNetwork(signal())).toEqual({ ok: false, reason: 'off' });
    expect(s.world.reads).toEqual([]);
  });

  it('has a gap, and no finding, for a network that could not be read, and does not call it fine', async () => {
    const s = setup();
    s.world.override = { network: gap('network', 'timeout') };
    const diagnosis = await checked(s);
    expect(diagnosis.findings).toEqual([]);
    expect(diagnosis.evidence).toEqual([]);
    expect(diagnosis.gaps).toEqual([{ part: 'network', code: 'timeout' }]);
  });

  it('says which part could not be read, and judges the rest', async () => {
    const s = setup();
    s.world.override = {
      network: {
        status: 'ok',
        data: networkOf({
          connectivity: 'local',
          proxy: null,
          gaps: [{ part: 'proxy', code: 'denied' }],
        }),
      },
    };
    const diagnosis = await checked(s);
    expect(diagnosis.gaps).toEqual([{ part: 'proxy', code: 'denied' }]);
    expect(diagnosis.findings.map((finding) => finding.rule)).toEqual(['net-no-internet']);
    expect(diagnosis.evidence.some((record) => record.id === 'net.proxy')).toBe(false);
  });

  it('takes what a reader throws for a gap, and does not repeat what it said', async () => {
    const s = setup();
    s.world.collectors.network = () => Promise.reject(new Error('SECRET-WORDS from the PC'));
    const diagnosis = await checked(s);
    expect(diagnosis.gaps).toEqual([{ part: 'network', code: 'failed' }]);
    expect(JSON.stringify([diagnosis, s.logger.warn.mock.calls])).not.toContain('SECRET-WORDS');
  });
});

describe('a check of the network that is stopped or switched off', () => {
  it('drops what a stopped reading brings back', async () => {
    const s = setup();
    const stop = new AbortController();
    s.world.collectors.network = () => {
      stop.abort(new Error('stop'));
      return Promise.resolve(gap('network', 'stopped'));
    };
    expect(await s.service.diagnoseNetwork(stop.signal)).toEqual({
      ok: false,
      reason: 'stopped',
    });
  });

  it('is ended by cancelAll, wherever it is', async () => {
    const s = setup();
    let release: () => void = () => undefined;
    let started = false;
    s.world.collectors.network = () =>
      new Promise((resolve) => {
        started = true;
        release = () => {
          resolve(gap('network', 'stopped'));
        };
      });
    const pending = s.service.diagnoseNetwork(signal());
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
    s.world.collectors.network = () =>
      new Promise((resolve) => {
        started = true;
        release = () => {
          resolve({ status: 'ok', data: networkOf({ connectivity: 'local' }) });
        };
      });
    const pending = s.service.diagnoseNetwork(signal());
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
    s.world.collectors.network = (given) => {
      seen = given;
      return new Promise((resolve) => {
        release = () => {
          resolve(gap('network', 'stopped'));
        };
      });
    };
    const pending = s.service.diagnoseNetwork(own.signal);
    await vi.waitFor(() => expect(seen).toBeDefined());
    expect(seen?.aborted).toBe(false);
    own.abort(new Error('stop'));
    expect(seen?.aborted).toBe(true);
    release();
    expect(await pending).toEqual({ ok: false, reason: 'stopped' });
  });
});

describe('a check of the internet', () => {
  const portal = (): Setup => {
    const s = setup();
    s.state.internetChecks = true;
    s.world.override = {
      network: {
        status: 'ok',
        data: networkOf({ probes: probesOf({ fetch: { result: 'portal', ms: 90 } }) }),
      },
    };
    return s;
  };

  it('asks the reading of the network to make the internet checks, once, and judges what came back with the rest', async () => {
    const s = portal();
    const diagnosis = await tested(s);
    expect(s.world.networkCalls).toEqual([{ probes: true }]);
    expect(s.world.reads).toEqual(['internet']);
    expect(diagnosis.findings.map((finding) => finding.rule)).toEqual(['net-portal']);
    expect(diagnosis).toMatchObject({ id: 'd1', takenAt: START, proposals: [], gaps: [] });
    expect(diagnosis.evidence.map((record) => record.id)).toEqual([
      'net.adapters',
      'net.verdict',
      'net.proxy',
      'net.router',
      'net.lookup',
      'net.fetch',
    ]);
  });

  it('judges what Windows says as well, and puts the most serious first', async () => {
    const s = setup();
    s.state.internetChecks = true;
    s.world.override = {
      network: {
        status: 'ok',
        data: networkOf({
          connectivity: 'local',
          // The page did not come, so nothing contradicts Windows: a page that came would (c-adv F3).
          probes: probesOf({
            router: { sent: 4, lost: 0, ms: 150 },
            fetch: { result: 'failed', ms: null },
          }),
        }),
      },
    };
    const diagnosis = await tested(s);
    expect(diagnosis.findings.map((finding) => [finding.rule, finding.severity])).toEqual([
      ['net-no-internet', 'problem'],
      ['net-web-failed', 'problem'],
      ['net-slow', 'warning'],
    ]);
  });

  // c-adv F3 (P1): a page that came is a fact of this moment: the check does not tell an outage that it has just seen contradicted.
  it('does not tell an outage that a page of Microsoft has just contradicted, and tells that Windows and the test do not agree', async () => {
    const s = setup();
    s.state.internetChecks = true;
    s.world.override = {
      network: { status: 'ok', data: networkOf({ connectivity: 'local', probes: probesOf() }) },
    };
    const diagnosis = await tested(s);
    expect(diagnosis.findings.map((finding) => [finding.rule, finding.severity])).toEqual([
      ['net-verdict-differs', 'info'],
    ]);
  });

  it('is not made when the user did not switch it on, and nothing is read or asked', async () => {
    const s = setup();
    expect(await s.service.diagnoseInternet(signal())).toEqual({
      ok: false,
      reason: 'internet-off',
    });
    expect(s.world.reads).toEqual([]);
    expect(s.world.networkCalls).toEqual([]);
  });

  it('is not made when the doctor is off, whatever the switch says, and the doctor being off is what is said', async () => {
    const s = portal();
    s.state.enabled = false;
    expect(await s.service.diagnoseInternet(signal())).toEqual({ ok: false, reason: 'off' });
    expect(s.world.reads).toEqual([]);
  });

  it('is never made by a check of the network that was not asked for it, and what it is given of the internet is not judged', async () => {
    const s = portal();
    const diagnosis = await checked(s);
    // The switch is on, and the plain check still asks for no internet check: it reads what Windows already knows.
    expect(s.world.networkCalls).toEqual([{ probes: false }]);
    expect(s.world.reads).toEqual(['network']);
    // A reader that gave one anyway (a bug of a reader) is not believed: no finding and no record of it.
    expect(diagnosis.findings).toEqual([]);
    expect(diagnosis.evidence.map((record) => record.id)).toEqual([
      'net.adapters',
      'net.verdict',
      'net.proxy',
    ]);
  });

  it('is ended by the switch of the internet checks, wherever it is, and drops what it brings back, while a check of the network that is under way goes on', async () => {
    const s = setup();
    s.state.internetChecks = true;
    const seen: Array<{ probes: boolean; signal: AbortSignal }> = [];
    const releases: Array<() => void> = [];
    s.world.collectors.network = (given, options) => {
      seen.push({ probes: options.probes, signal: given });
      return new Promise((resolve) => {
        releases.push(() => {
          resolve({ status: 'ok', data: networkOf({ probes: probesOf() }) });
        });
      });
    };
    const internet = s.service.diagnoseInternet(signal());
    const local = s.service.diagnoseNetwork(signal());
    await vi.waitFor(() => expect(seen).toHaveLength(2));
    s.state.internetChecks = false;
    expect(s.service.stopInternet()).toBe(1);
    expect(seen.find((one) => one.probes)?.signal.aborted).toBe(true);
    expect(seen.find((one) => !one.probes)?.signal.aborted).toBe(false);
    for (const release of releases) release();
    expect(await internet).toEqual({ ok: false, reason: 'internet-off' });
    expect(await local).toMatchObject({ ok: true });
    // Nothing is left to stop.
    expect(s.service.stopInternet()).toBe(0);
  });

  it('drops what it brings back when the switch went off while it read, though nobody stopped it', async () => {
    const s = setup();
    s.state.internetChecks = true;
    let started = false;
    let release: () => void = () => undefined;
    s.world.collectors.network = () =>
      new Promise((resolve) => {
        started = true;
        release = () => {
          resolve({ status: 'ok', data: networkOf({ probes: probesOf() }) });
        };
      });
    const pending = s.service.diagnoseInternet(signal());
    await vi.waitFor(() => expect(started).toBe(true));
    s.state.internetChecks = false;
    release();
    expect(await pending).toEqual({ ok: false, reason: 'internet-off' });
  });

  it('is ended by cancelAll and by the switch of the doctor, like every reading of it', async () => {
    for (const end of ['cancelAll', 'disable'] as const) {
      const s = setup();
      s.state.internetChecks = true;
      let seen: AbortSignal | undefined;
      let release: () => void = () => undefined;
      s.world.collectors.network = (given) => {
        seen = given;
        return new Promise((resolve) => {
          release = () => {
            resolve(gap('network', 'stopped'));
          };
        });
      };
      const pending = s.service.diagnoseInternet(signal());
      await vi.waitFor(() => expect(seen).toBeDefined());
      if (end === 'disable') s.state.enabled = false;
      s.service[end]();
      expect(seen?.aborted, end).toBe(true);
      release();
      expect(await pending, end).toEqual({
        ok: false,
        reason: end === 'disable' ? 'off' : 'stopped',
      });
    }
  });

  it('takes what a reader throws for a gap, and does not repeat what it said', async () => {
    const s = setup();
    s.state.internetChecks = true;
    s.world.collectors.network = () => Promise.reject(new Error('SECRET-WORDS from the PC'));
    const diagnosis = await tested(s);
    expect(diagnosis.gaps).toEqual([{ part: 'network', code: 'failed' }]);
    expect(diagnosis.findings).toEqual([]);
    expect(JSON.stringify([diagnosis, s.logger.warn.mock.calls])).not.toContain('SECRET-WORDS');
  });

  it('says that the checks could not be made when the helper said so, and judges the rest', async () => {
    const s = setup();
    s.state.internetChecks = true;
    s.world.override = {
      network: {
        status: 'ok',
        data: networkOf({ connectivity: 'local', gaps: [{ part: 'probes', code: 'timeout' }] }),
      },
    };
    const diagnosis = await tested(s);
    expect(diagnosis.gaps).toEqual([{ part: 'probes', code: 'timeout' }]);
    expect(diagnosis.findings.map((finding) => finding.rule)).toEqual(['net-no-internet']);
  });

  it('leaves the offers of a check of the PC as they are', async () => {
    const s = portal();
    await s.service.diagnose(TASK, signal());
    await tested(s);
    expect(s.service.offered(TASK).map((offer) => offer.id)).toEqual(['f1']);
  });
});
