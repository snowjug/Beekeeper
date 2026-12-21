import { describe, expect, it } from 'vitest';
import { EvidenceBook } from '@shared/hive/doctor/evidence';
import {
  ADAPTER_KINDS,
  ADDRESS_STATES,
  CONNECTIVITY_STATES,
  DNS_KINDS,
  PROXY_KINDS,
  type AdapterReading,
  type NetworkReading,
} from '@shared/hive/doctor/readings';
import { THRESHOLDS } from '@shared/hive/doctor/thresholds';
import type { RuleOutput } from '@main/hive/doctor/analyze';
import { analyzeNetwork } from '@main/hive/doctor/network';
import { property, type Random } from '../../../support/property';
import { adapter, networkOf } from './support';

function run(network: NetworkReading | null) {
  const book = new EvidenceBook();
  const outputs = analyzeNetwork({ network, book });
  return { book, outputs };
}

const rules = (outputs: RuleOutput[]): string[] => outputs.map((output) => output.finding.rule);

const only = (outputs: RuleOutput[], rule: string): RuleOutput => {
  const found = outputs.find((output) => output.finding.rule === rule);
  if (found === undefined) throw new Error(`no finding for ${rule}`);
  return found;
};

const gap = (part: 'adapters' | 'connectivity' | 'proxy') => ({ part, code: 'denied' as const });

describe('a network that is fine', () => {
  it('has no finding, and says what it looked at: the figures are recorded all the same', () => {
    const { outputs, book } = run(networkOf());
    expect(outputs).toEqual([]);
    expect(book.get('net.adapters')).toMatchObject({
      kind: 'network',
      label: 'Network adapters',
      value: 'Wi-Fi connected, 866 Mbps',
    });
    expect(book.get('net.verdict')).toMatchObject({
      kind: 'network',
      label: 'What Windows says of the connection',
      value: 'it reaches the internet',
    });
    expect(book.get('net.proxy')).toMatchObject({
      kind: 'network',
      label: 'Proxy',
      value: 'none',
    });
  });

  it('says the speed of a cable in the unit that a person reads it in', () => {
    const { book } = run(networkOf({ adapters: [adapter({ kind: 'ethernet', speedMbps: 1000 })] }));
    expect(book.get('net.adapters')?.value).toBe('Ethernet connected, 1 Gbps');
  });

  it('is not troubled by a cable that is out when the Wi-Fi works', () => {
    const { outputs, book } = run(
      networkOf({
        adapters: [adapter(), adapter({ kind: 'ethernet', up: false, speedMbps: null })],
      }),
    );
    expect(outputs).toEqual([]);
    expect(book.get('net.adapters')?.value).toBe(
      'Wi-Fi connected, 866 Mbps; Ethernet not connected',
    );
  });

  it('does not say what it was not told: a part that could not be read has no record', () => {
    const { outputs, book } = run(
      networkOf({
        adapters: [],
        connectivity: null,
        proxy: null,
        gaps: [gap('adapters'), gap('connectivity'), gap('proxy')],
      }),
    );
    expect(outputs).toEqual([]);
    expect(book.size).toBe(0);
  });

  it('has nothing to say of a reading that was not made at all', () => {
    const { outputs, book } = run(null);
    expect(outputs).toEqual([]);
    expect(book.size).toBe(0);
  });
});

describe('a PC that is not connected', () => {
  const down = (kind: AdapterReading['kind']) =>
    adapter({ kind, up: false, speedMbps: null, address: 'none', gateway: false, dns: 'none' });

  it('says that Wi-Fi is off, and what to do about it', () => {
    const { outputs } = run(networkOf({ adapters: [down('wifi')], connectivity: 'none' }));
    const { finding, drafts } = only(outputs, 'net-offline');
    expect(drafts).toEqual([]);
    expect(finding).toMatchObject({
      id: 'net-offline',
      severity: 'problem',
      title: 'This PC is not connected to a network',
      evidence: ['net.adapters', 'net.verdict'],
    });
    expect(finding.summary).toBe(
      'No network adapter is connected. Wi-Fi is off or not joined to a network: turn it on, check that airplane mode is off, and pick your network in the Wi-Fi menu of the taskbar.',
    );
    expect(finding.spoken).toBe(
      'This PC is not connected to a network. Turn Wi-Fi on and pick your network.',
    );
  });

  it('says that the cable is out, and not a word about Wi-Fi', () => {
    const { outputs } = run(networkOf({ adapters: [down('ethernet')], connectivity: 'none' }));
    const { finding } = only(outputs, 'net-offline');
    expect(finding.summary).toBe(
      'No network adapter is connected. The network cable is not connected: check that it is plugged in at both ends and that the router or switch is on.',
    );
    expect(finding.summary).not.toMatch(/Wi-Fi/);
    expect(finding.spoken).toBe('This PC is not connected to a network. Check the network cable.');
  });

  it('says both when both are out', () => {
    const { outputs } = run(
      networkOf({ adapters: [down('wifi'), down('ethernet')], connectivity: 'none' }),
    );
    const { finding } = only(outputs, 'net-offline');
    expect(finding.summary).toContain('Wi-Fi is off or not joined');
    expect(finding.summary).toContain('The network cable is not connected');
  });

  it('says that there is no adapter when Windows finds none, and does not blame a cable', () => {
    const { outputs, book } = run(networkOf({ adapters: [], connectivity: 'none' }));
    const { finding } = only(outputs, 'net-offline');
    expect(finding.summary).toBe(
      'No network adapter is connected. Windows finds no Wi-Fi or Ethernet adapter in this PC.',
    );
    expect(book.get('net.adapters')?.value).toBe('none found');
  });

  it('is told when Windows could not say what it reaches: the adapters are enough', () => {
    const { outputs } = run(networkOf({ adapters: [down('wifi')], connectivity: null }));
    expect(only(outputs, 'net-offline').finding.evidence).toEqual(['net.adapters']);
  });

  it('is not told when Windows says that it reaches something, whatever the adapters say', () => {
    // A virtual switch can carry the whole connection of a PC: what Windows says of the connection counts.
    expect(
      rules(run(networkOf({ adapters: [down('wifi')], connectivity: 'internet' })).outputs),
    ).toEqual([]);
    expect(
      rules(run(networkOf({ adapters: [down('ethernet')], connectivity: 'local' })).outputs),
    ).not.toContain('net-offline');
  });

  it('is not told when the adapters could not be read: not known is not off', () => {
    const { outputs } = run(
      networkOf({ adapters: [], connectivity: 'none', gaps: [gap('adapters')] }),
    );
    expect(rules(outputs)).not.toContain('net-offline');
  });
});

describe('a PC with no address', () => {
  it('says that the network gave it none, and what usually fixes that', () => {
    const { outputs } = run(
      networkOf({
        adapters: [adapter({ address: 'self', gateway: false, dns: 'none' })],
        connectivity: 'none',
      }),
    );
    const { finding } = only(outputs, 'net-no-address');
    expect(finding).toMatchObject({
      severity: 'problem',
      title: 'The network did not give this PC an address',
      evidence: ['net.adapters', 'net.verdict'],
    });
    expect(finding.summary).toBe(
      'Wi-Fi is connected, but the network has not given this PC an address, so nothing can be reached. Restarting the router, or turning Wi-Fi off and on again (or taking the network cable out and putting it back in), usually fixes it.',
    );
    expect(finding.spoken).toBe('The network did not give this PC an address. Restart the router.');
  });

  it('names every adapter that has none', () => {
    const { outputs, book } = run(
      networkOf({
        adapters: [
          adapter({ address: 'self', speedMbps: 300 }),
          adapter({ kind: 'ethernet', address: 'none', speedMbps: 1000 }),
        ],
        connectivity: 'none',
      }),
    );
    expect(only(outputs, 'net-no-address').finding.summary).toMatch(
      /^Wi-Fi and Ethernet are connected, but/,
    );
    expect(book.get('net.adapters')?.value).toBe(
      'Wi-Fi connected, 300 Mbps, with no address from the network; Ethernet connected, 1 Gbps, with no address from the network',
    );
  });

  it('does not say it when another adapter has an address: the one that works counts', () => {
    const { outputs } = run(
      networkOf({
        adapters: [adapter(), adapter({ kind: 'ethernet', address: 'self', gateway: false })],
      }),
    );
    expect(outputs).toEqual([]);
  });

  it('does not say that it reaches the local network as well: one finding for one cause', () => {
    const { outputs } = run(
      networkOf({
        adapters: [adapter({ address: 'self', gateway: false })],
        connectivity: 'local',
      }),
    );
    expect(rules(outputs)).toEqual(['net-no-address']);
  });
});

describe('a PC that is on the network but not on the internet', () => {
  it('says that Windows says so, and starts with the router', () => {
    const { outputs } = run(networkOf({ connectivity: 'local' }));
    const { finding } = only(outputs, 'net-no-internet');
    expect(finding).toMatchObject({
      severity: 'problem',
      title: 'Connected to the network, but not to the internet',
      evidence: ['net.adapters', 'net.verdict'],
    });
    expect(finding.summary).toBe(
      'Windows says that this PC reaches the local network but not the internet. The fault is most likely the router or the internet provider, or a sign-in page is waiting (on public Wi-Fi, open a web page to sign in). Restarting the router and waiting a minute is the first thing to try.',
    );
    expect(finding.spoken).toBe(
      'This PC is connected to the network but not to the internet. Restart the router and wait a minute.',
    );
  });

  it('says that there is no way out when no router is set, and says the two together', () => {
    const noWay = networkOf({
      adapters: [adapter({ gateway: false })],
      connectivity: 'none',
    });
    expect(only(run(noWay).outputs, 'net-no-internet').finding.summary).toBe(
      'This connection has no router set as the way out (a gateway), so nothing beyond the local network can be reached. If its address was set by hand, check it; otherwise restart the router.',
    );
    const both = networkOf({ adapters: [adapter({ gateway: false })], connectivity: 'local' });
    const summary = only(run(both).outputs, 'net-no-internet').finding.summary;
    expect(summary).toMatch(
      /^Windows says that this PC reaches the local network but not the internet\./,
    );
    expect(summary).toMatch(/This connection has no router set as the way out/);
  });

  it('is told from what Windows says alone when the adapters could not be read', () => {
    const { outputs } = run(
      networkOf({ adapters: [], connectivity: 'local', gaps: [gap('adapters')] }),
    );
    expect(only(outputs, 'net-no-internet').finding.evidence).toEqual(['net.verdict']);
  });

  it('is not told when the internet is reached, whatever the cable is like', () => {
    // A phone that shares its connection has no gateway of the kind that a router has, and works.
    expect(
      run(networkOf({ adapters: [adapter({ gateway: false })], connectivity: 'internet' })).outputs,
    ).toEqual([]);
  });

  it('is not told when nothing is known of what Windows reaches and the way out is there', () => {
    expect(run(networkOf({ connectivity: null, gaps: [gap('connectivity')] })).outputs).toEqual([]);
  });
});

describe('a connection with no DNS server', () => {
  it('says that names cannot be looked up, when the internet is not reached', () => {
    const { outputs } = run(
      networkOf({ adapters: [adapter({ dns: 'none' })], connectivity: 'local' }),
    );
    const { finding } = only(outputs, 'net-no-dns');
    expect(finding).toMatchObject({
      severity: 'problem',
      title: 'No DNS server is set',
      evidence: ['net.adapters', 'net.verdict'],
    });
    expect(finding.summary).toBe(
      'This connection has no DNS server, so names such as the address of a website cannot be looked up and nothing loads by name. The router normally gives it: restart the router, or set the DNS server of the connection to automatic in Settings > Network & internet.',
    );
    expect(finding.spoken).toBe(
      'No DNS server is set, so websites cannot be found. Restart the router.',
    );
  });

  it('is not told when Windows reaches the internet: names are being looked up', () => {
    expect(run(networkOf({ adapters: [adapter({ dns: 'none' })] })).outputs).toEqual([]);
  });

  it('is not told for an adapter that is not up or has no address: that is another finding', () => {
    const { outputs } = run(
      networkOf({
        adapters: [adapter({ dns: 'none', address: 'self' })],
        connectivity: 'none',
      }),
    );
    expect(rules(outputs)).toEqual(['net-no-address']);
  });
});

describe('a proxy', () => {
  it.each([
    ['manual', 'set by hand'],
    ['script', 'set by a script'],
  ] as const)(
    'is a warning when it is %s and Windows does not reach the internet',
    (proxy, how) => {
      const { outputs, book } = run(networkOf({ proxy, connectivity: 'local' }));
      const { finding } = only(outputs, 'net-proxy');
      expect(finding).toMatchObject({
        severity: 'warning',
        title: 'A proxy is set',
        evidence: ['net.proxy', 'net.verdict'],
      });
      expect(finding.summary).toBe(
        `A proxy is ${how} in Windows, and Windows says that this PC does not reach the internet. Programs that use it send their traffic through that server, and when it does not work pages do not load. If you do not use a proxy on purpose, switch it off in Settings > Network & internet > Proxy.`,
      );
      expect(finding.spoken).toBe('A proxy is set in Windows, which may be why pages do not load.');
      expect(book.get('net.proxy')?.value).toBe(`${how} in Windows`);
    },
  );

  it('is only a record when the internet is reached: a proxy that is there on purpose is no finding', () => {
    const { outputs, book } = run(networkOf({ proxy: 'manual', connectivity: 'internet' }));
    expect(outputs).toEqual([]);
    expect(book.get('net.proxy')?.value).toBe('set by hand in Windows');
  });

  it('is no finding when it is not known what Windows reaches, or there is no proxy, or no adapter is up', () => {
    expect(run(networkOf({ proxy: 'manual', connectivity: null })).outputs).toEqual([]);
    expect(rules(run(networkOf({ proxy: 'none', connectivity: 'local' })).outputs)).not.toContain(
      'net-proxy',
    );
    const offline = run(
      networkOf({
        proxy: 'manual',
        connectivity: 'none',
        adapters: [adapter({ up: false, speedMbps: null })],
      }),
    );
    expect(rules(offline.outputs)).toEqual(['net-offline']);
  });
});

describe('a slow link', () => {
  const slow = (patch: Partial<AdapterReading>): string[] =>
    rules(run(networkOf({ adapters: [adapter(patch)] })).outputs);

  it('says that a Wi-Fi link below the limit is slow, and what usually helps', () => {
    const { outputs } = run(networkOf({ adapters: [adapter({ speedMbps: 24 })] }));
    const { finding } = only(outputs, 'net-link-slow');
    expect(finding).toMatchObject({
      severity: 'warning',
      title: 'The network link is slow',
      evidence: ['net.adapters'],
    });
    expect(finding.summary).toBe(
      'The Wi-Fi link runs at only 24 Mbps, which is slow. A weak signal (far from the router, or walls in between) or an old router is the usual cause. Moving closer to the router, or using a network cable, usually helps.',
    );
    expect(finding.spoken).toBe('The network link is slow: Wi-Fi runs at 24 megabits a second.');
  });

  it('says that a cable at the lowest speed has a bad cable or port', () => {
    const { outputs } = run(
      networkOf({ adapters: [adapter({ kind: 'ethernet', speedMbps: 10 })] }),
    );
    expect(only(outputs, 'net-link-slow').finding.summary).toBe(
      'The network cable link runs at only 10 Mbps, which is slow for a cable. A damaged cable or port is the usual cause: try another cable.',
    );
  });

  it('is told at the edges of the limits, and not a point before', () => {
    const wifi = THRESHOLDS.link.wifiMbps;
    const cable = THRESHOLDS.link.ethernetMbps;
    expect(slow({ speedMbps: wifi - 1 })).toEqual(['net-link-slow']);
    expect(slow({ speedMbps: wifi })).toEqual([]);
    expect(slow({ kind: 'ethernet', speedMbps: cable })).toEqual(['net-link-slow']);
    expect(slow({ kind: 'ethernet', speedMbps: cable + 1 })).toEqual([]);
    expect(slow({ kind: 'ethernet', speedMbps: 100 })).toEqual([]);
  });

  it('does not judge a link that has no speed, is not up, or leads nowhere', () => {
    expect(slow({ speedMbps: null })).toEqual([]);
    expect(slow({ speedMbps: Number.NaN })).toEqual([]);
    expect(slow({ speedMbps: 0, up: false })).toEqual([]);
    expect(slow({ speedMbps: 5, gateway: false })).toEqual([]);
    expect(slow({ kind: 'other', speedMbps: 2 })).toEqual([]);
  });

  it('says both when both are slow, and the first of them aloud', () => {
    const { outputs } = run(
      networkOf({
        adapters: [adapter({ speedMbps: 12 }), adapter({ kind: 'ethernet', speedMbps: 10 })],
      }),
    );
    const { finding } = only(outputs, 'net-link-slow');
    expect(finding.summary).toContain('The Wi-Fi link runs at only 12 Mbps');
    expect(finding.summary).toContain('The network cable link runs at only 10 Mbps');
    expect(finding.spoken).toBe('The network link is slow: Wi-Fi runs at 12 megabits a second.');
  });
});

describe('what the model is told', () => {
  it('holds no name, no address and no setting of the PC: only fixed words and numbers', () => {
    const { outputs, book } = run(
      networkOf({
        adapters: [adapter({ speedMbps: 24 }), adapter({ kind: 'ethernet', up: false })],
        connectivity: 'local',
        proxy: 'manual',
      }),
    );
    const words = [
      ...outputs.flatMap(({ finding }) => [finding.title, finding.summary, finding.spoken]),
      ...book.records().flatMap((record) => [record.label, record.value]),
    ].join(' ');
    expect(words).not.toMatch(/\d+\.\d+\.\d+\.\d+/);
    expect(words).not.toMatch(/[0-9a-f]{2}[:-][0-9a-f]{2}[:-][0-9a-f]{2}/i);
    expect(words).not.toMatch(/NaN|undefined|null|Infinity/);
  });

  it('records the same words for the same reading, so that a second check cites the same records', () => {
    const book = new EvidenceBook();
    const reading = networkOf({ connectivity: 'local', proxy: 'script' });
    analyzeNetwork({ network: reading, book });
    expect(() => analyzeNetwork({ network: reading, book })).not.toThrow();
  });
});

function randomAdapter(random: Random): AdapterReading {
  const up = random.chance(0.7);
  return {
    kind: random.pick(ADAPTER_KINDS),
    up,
    speedMbps: random.chance(0.2)
      ? null
      : random.pick([Number.NaN, -3, 0, 1, 9, 10, 11, 49, 50, 54, 300, 866, 1000, 2500, 10_000]),
    address: random.pick(ADDRESS_STATES),
    gateway: random.chance(0.7),
    dns: random.pick(DNS_KINDS),
  };
}

describe('whatever Windows says', () => {
  property(
    'every finding cites records that exist, offers nothing and says nothing that is not a word or a number',
    (random) => {
      const reading: NetworkReading = {
        at: 1,
        adapters: random.list(0, 5, () => randomAdapter(random)),
        connectivity: random.chance(0.2) ? null : random.pick(CONNECTIVITY_STATES),
        proxy: random.chance(0.2) ? null : random.pick(PROXY_KINDS),
        gaps: random.chance(0.2) ? [gap('adapters')] : [],
      };
      const { outputs, book } = run(reading);
      const seen = new Set<string>();
      for (const { finding, drafts } of outputs) {
        expect(drafts).toEqual([]);
        expect(seen.has(finding.id), finding.id).toBe(false);
        seen.add(finding.id);
        expect(finding.evidence.length).toBeGreaterThan(0);
        for (const id of finding.evidence) expect(book.has(id), id).toBe(true);
        const words = finding.title + finding.summary + finding.spoken;
        expect(words).not.toMatch(/[\p{Cc}\p{Cf}]/u);
        expect(words).not.toMatch(/NaN|undefined|null|Infinity|\[object/);
        expect(finding.summary.length).toBeGreaterThan(0);
        expect(finding.spoken.length).toBeGreaterThan(0);
      }
    },
  );
});
