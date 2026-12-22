import { describe, expect, it } from 'vitest';
import { EvidenceBook } from '@shared/hive/doctor/evidence';
import {
  ADAPTER_KINDS,
  ADDRESS_STATES,
  CONNECTIVITY_STATES,
  DNS_KINDS,
  FETCH_RESULTS,
  LOOKUP_RESULTS,
  PROXY_KINDS,
  type AdapterReading,
  type NetworkReading,
  type ProbeReading,
} from '@shared/hive/doctor/readings';
import { THRESHOLDS } from '@shared/hive/doctor/thresholds';
import type { RuleOutput } from '@main/hive/doctor/analyze';
import { analyzeNetwork } from '@main/hive/doctor/network';
import { property, type Random } from '../../../support/property';
import { adapter, networkOf, probesOf } from './support';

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

  // c-win F3, c-adv F2 (P1): the doctor lists the real adapters only. A PC that reaches the internet over a virtual switch (a bridged or Hyper-V connection) or a PPP link has a real
  // adapter that is up and has no address, and Windows says that the internet is reached: "nothing can be reached" and "restart the router" would be false.
  it('does not say it when Windows says that the internet is reached: the connection may be one that is not listed (a virtual switch, a PPP link)', () => {
    const { outputs, book } = run(
      networkOf({
        adapters: [
          adapter({
            kind: 'ethernet',
            address: 'none',
            gateway: false,
            dns: 'none',
            speedMbps: 1000,
          }),
        ],
        connectivity: 'internet',
      }),
    );
    expect(rules(outputs)).toEqual([]);
    // What was seen is still told.
    expect(book.get('net.adapters')?.value).toBe(
      'Ethernet connected, 1 Gbps, with no address from the network',
    );
  });

  it('says it when Windows does not say that the internet is reached, whatever else it says', () => {
    for (const connectivity of ['local', 'none', null] as const) {
      const { outputs } = run(
        networkOf({
          adapters: [adapter({ kind: 'ethernet', address: 'none', gateway: false })],
          connectivity,
        }),
      );
      expect(rules(outputs), String(connectivity)).toContain('net-no-address');
    }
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

  // c-adv F4 (P1): `local` was told only for an adapter that is up and has an address. With no real adapter that is connected (none is listed: the connection is a virtual switch; or all are
  // down) every rule was skipped, and the answer was "nothing looks wrong" beside a record that says that the internet is not reached.
  it.each([
    ['no adapter is listed', []],
    [
      'every adapter is down',
      [
        adapter({ up: false, speedMbps: null, address: 'none', gateway: false, dns: 'none' }),
        adapter({
          kind: 'ethernet',
          up: false,
          speedMbps: null,
          address: 'none',
          gateway: false,
          dns: 'none',
        }),
      ],
    ],
  ])(
    'is told when Windows says that it reaches the local network only and %s',
    (_what, adapters) => {
      const { outputs, book } = run(networkOf({ adapters, connectivity: 'local' }));
      expect(rules(outputs)).toEqual(['net-no-internet']);
      expect(only(outputs, 'net-no-internet').finding.summary).toMatch(
        /^Windows says that this PC reaches the local network but not the internet\./,
      );
      expect(book.get('net.verdict')?.value).toBe(
        'it reaches the local network but not the internet',
      );
    },
  );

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

  // c-win F4 (P1): Windows keeps the DNS servers of each connection apart. A connection that has none (a cable to a local network by an address that was set by hand) is no reason to say
  // that names cannot be looked up when the connection that carries the internet has the router's.
  it('is not told while another connection that has an address has a DNS server: the one that works counts', () => {
    const { outputs } = run(
      networkOf({
        adapters: [
          adapter({ dns: 'router' }),
          adapter({ kind: 'ethernet', gateway: false, dns: 'none' }),
        ],
        connectivity: 'local',
      }),
    );
    expect(rules(outputs)).toEqual(['net-no-internet']);
  });

  it('is told when none of the connections that have an address has a DNS server', () => {
    const { outputs } = run(
      networkOf({
        adapters: [adapter({ dns: 'none' }), adapter({ kind: 'ethernet', dns: 'none' })],
        connectivity: 'local',
      }),
    );
    expect(rules(outputs)).toContain('net-no-dns');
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

describe('the internet checks', () => {
  const probed = (probes: ProbeReading, extra: Partial<NetworkReading> = {}) =>
    run(networkOf({ probes, ...extra }));

  it('say what they found when everything answers, and find nothing wrong', () => {
    const { outputs, book } = probed(probesOf());
    expect(outputs).toEqual([]);
    expect(book.get('net.router')).toMatchObject({
      kind: 'probe',
      label: 'The router answers',
      value: '4 of 4 answered, the middle one in 3 ms',
    });
    expect(book.get('net.lookup')).toMatchObject({
      kind: 'probe',
      label: 'Looking up a Microsoft test name',
      value: 'found in 24 ms',
    });
    expect(book.get('net.fetch')).toMatchObject({
      kind: 'probe',
      label: 'Fetching a small test page from Microsoft',
      value: 'the page that was expected, in 83 ms',
    });
  });

  it('have no record of what was not made: the checks that were off, a router that is not there, a page that could not be asked for', () => {
    for (const reading of [
      networkOf(),
      networkOf({ probes: probesOf({ router: null, lookup: null, fetch: null }) }),
    ]) {
      const { outputs, book } = run(reading);
      expect(outputs).toEqual([]);
      for (const id of ['net.router', 'net.lookup', 'net.fetch']) {
        expect(book.has(id), id).toBe(false);
      }
    }
  });

  describe('a sign-in page in the way', () => {
    it('is said when the test page came back as another page, and is the one finding', () => {
      const { outputs } = probed(probesOf({ fetch: { result: 'portal', ms: 120 } }));
      expect(rules(outputs)).toEqual(['net-portal']);
      const { finding } = only(outputs, 'net-portal');
      expect(finding).toMatchObject({
        severity: 'problem',
        title: 'A sign-in page is in the way',
        evidence: ['net.fetch', 'net.verdict'],
      });
      expect(finding.summary).toBe(
        'The small test page of Microsoft came back as another page, which is what the sign-in page of a public Wi-Fi (a hotel, a cafe, an office) or a filter does. Open a web page in your browser: the sign-in page should appear. Until you sign in, programs cannot use the internet.',
      );
      expect(finding.spoken).toBe(
        'A sign-in page is in the way. Open a web page in your browser and sign in to the Wi-Fi.',
      );
      const records = probed(probesOf({ fetch: { result: 'portal', ms: 120 } })).book;
      expect(records.get('net.fetch')?.value).toBe(
        'another page than the one that was expected, in 120 ms',
      );
    });

    it('is not taken for a router that does not answer: a page that came is traffic that flows', () => {
      const { outputs } = probed(
        probesOf({
          router: { sent: 4, lost: 4, ms: null },
          fetch: { result: 'portal', ms: 120 },
        }),
      );
      expect(rules(outputs)).toEqual(['net-portal']);
    });
  });

  describe('a router that does not answer', () => {
    const silent = { sent: 4, lost: 4, ms: null };

    it('is said when it answered none and the internet could not be reached, and is then the one finding', () => {
      const { outputs, book } = probed(
        probesOf({ router: silent, fetch: { result: 'failed', ms: null } }),
      );
      expect(rules(outputs)).toEqual(['net-router-silent']);
      const { finding } = only(outputs, 'net-router-silent');
      expect(finding).toMatchObject({
        severity: 'problem',
        title: 'The router does not answer',
        evidence: ['net.router', 'net.lookup', 'net.fetch'],
      });
      expect(finding.summary).toBe(
        'The router was asked 4 times and did not answer once, and the internet could not be reached. The router may be off, hung or out of range. Restart it (unplug it for ten seconds), and if you are on Wi-Fi, move closer to it.',
      );
      expect(finding.spoken).toBe('The router does not answer. Restart it.');
      expect(book.get('net.router')?.value).toBe('none of 4 answered');
    });

    it('is the one finding when no name could be looked up either, and then the lookup is its evidence and not another finding', () => {
      const { outputs } = probed(
        probesOf({ router: silent, lookup: { result: 'failed', ms: null }, fetch: null }),
      );
      expect(rules(outputs)).toEqual(['net-router-silent']);
      expect(only(outputs, 'net-router-silent').finding.evidence).toEqual([
        'net.router',
        'net.lookup',
      ]);
    });

    it('is no finding when the page came all the same: some routers never answer a ping, and everything works', () => {
      const { outputs, book } = probed(probesOf({ router: silent }));
      expect(outputs).toEqual([]);
      expect(book.get('net.router')?.value).toBe('none of 4 answered (some routers never do)');
    });
  });

  describe('names that cannot be looked up', () => {
    it.each([
      ['failed', 'failed'],
      ['timeout', 'took too long'],
    ] as const)('are said when the lookup %s while the router answers', (result, how) => {
      const { outputs, book } = probed(probesOf({ lookup: { result, ms: null }, fetch: null }));
      expect(rules(outputs)).toEqual(['net-dns-failing']);
      const { finding } = only(outputs, 'net-dns-failing');
      expect(finding).toMatchObject({
        severity: 'problem',
        title: 'Names cannot be looked up',
        evidence: ['net.lookup', 'net.router'],
      });
      expect(finding.summary).toBe(
        `Looking up the name of a Microsoft test address ${how}. Either the DNS server, which turns the name of a website into an address, is not answering, or the internet behind the router is down. Restart the router and wait a minute; if it stays so, set the DNS server of the connection to automatic (or to a public one) in Settings > Network & internet.`,
      );
      expect(finding.spoken).toBe(
        'Names cannot be looked up, so websites cannot be found. Restart the router.',
      );
      expect(book.get('net.lookup')?.value).toBe(
        result === 'failed' ? 'not found' : 'took too long',
      );
    });

    it('are said when there is no router to ask, with the lookup as the evidence', () => {
      const { outputs } = probed(
        probesOf({ router: null, lookup: { result: 'failed', ms: null }, fetch: null }),
      );
      expect(only(outputs, 'net-dns-failing').finding.evidence).toEqual(['net.lookup']);
    });
  });

  describe('an internet that cannot be reached', () => {
    it.each([
      ['failed', 'could not be fetched'],
      ['timeout', 'took too long to come'],
    ] as const)(
      'is said when the page %s, though the router answers and the name is found',
      (result, how) => {
        const { outputs, book } = probed(probesOf({ fetch: { result, ms: null } }));
        expect(rules(outputs)).toEqual(['net-web-failed']);
        const { finding } = only(outputs, 'net-web-failed');
        expect(finding).toMatchObject({
          severity: 'problem',
          title: 'The internet cannot be reached',
          evidence: ['net.fetch', 'net.lookup', 'net.router'],
        });
        expect(finding.summary).toBe(
          `The router answers and the name is found, but a small test page of Microsoft ${how}. The internet connection of your provider may be down, or something that sits in the way (a proxy, a firewall) lets no web request through. Wait a few minutes and try again, restart the router, and look at Settings > Network & internet > Proxy.`,
        );
        expect(finding.spoken).toBe(
          'The internet cannot be reached, though names are found. Wait a few minutes and restart the router.',
        );
        expect(book.get('net.fetch')?.value).toBe(
          result === 'failed' ? 'could not be fetched' : 'took too long',
        );
      },
    );

    it('does not say that the router answers when there was none to ask', () => {
      const { outputs } = probed(probesOf({ router: null, fetch: { result: 'failed', ms: null } }));
      expect(only(outputs, 'net-web-failed').finding.summary).toMatch(
        /^The name is found, but a small test page of Microsoft could not be fetched\./,
      );
      expect(only(outputs, 'net-web-failed').finding.evidence).toEqual(['net.fetch', 'net.lookup']);
    });
  });

  describe('a connection that is slow', () => {
    it('is said for the router when its middle answer is slow, and what usually helps', () => {
      const { outputs } = probed(probesOf({ router: { sent: 4, lost: 0, ms: 150 } }));
      expect(rules(outputs)).toEqual(['net-slow']);
      const { finding } = only(outputs, 'net-slow');
      expect(finding).toMatchObject({
        severity: 'warning',
        title: 'The connection is slow',
        evidence: ['net.router'],
      });
      expect(finding.summary).toBe(
        'The connection to the router is poor: the middle answer took 150 ms. A weak Wi-Fi signal is the usual cause. Move closer to the router, or use a network cable.',
      );
      expect(finding.spoken).toBe('The connection is slow: the router answers slowly.');
    });

    it('is said for the router when it loses answers, and for both together', () => {
      const lost = only(
        probed(probesOf({ router: { sent: 4, lost: 1, ms: 5 } })).outputs,
        'net-slow',
      );
      expect(lost.finding.summary).toBe(
        'The connection to the router is poor: 1 of 4 pings was lost. A weak Wi-Fi signal is the usual cause. Move closer to the router, or use a network cable.',
      );
      expect(lost.finding.spoken).toBe('The connection is slow: the router loses answers.');
      const both = only(
        probed(probesOf({ router: { sent: 10, lost: 3, ms: 200 } })).outputs,
        'net-slow',
      );
      expect(both.finding.summary).toContain(
        '3 of 10 pings were lost and the middle answer took 200 ms',
      );
      expect(both.finding.spoken).toBe('The connection is slow: the router answers slowly.');
    });

    it('is said for a name that is slow to be looked up, and for a page that is slow to come', () => {
      const lookup = only(
        probed(probesOf({ lookup: { result: 'ok', ms: 1540 } })).outputs,
        'net-slow',
      );
      expect(lookup.finding.summary).toBe(
        'Looking up a name took 1.5 s, and every web page waits for that. The DNS server is slow: restart the router, or set the DNS server of the connection to a faster one.',
      );
      expect(lookup.finding.spoken).toBe('The connection is slow: names are slow to be looked up.');
      expect(lookup.finding.evidence).toEqual(['net.lookup']);
      const page = only(
        probed(probesOf({ fetch: { result: 'ok', ms: 3400 } })).outputs,
        'net-slow',
      );
      expect(page.finding.summary).toBe(
        'A small page of Microsoft took 3.4 s to arrive. The line to your provider is slow or busy right now. Wait a while and try again; restart the router if it stays so.',
      );
      expect(page.finding.spoken).toBe('The connection is slow: the internet answers slowly.');
      expect(page.finding.evidence).toEqual(['net.fetch']);
    });

    it('is one finding for all that are slow, in the order router, lookup, page, and the first of them aloud', () => {
      const { outputs } = probed(
        probesOf({
          router: { sent: 4, lost: 0, ms: 180 },
          lookup: { result: 'ok', ms: 2000 },
          fetch: { result: 'ok', ms: 4000 },
        }),
      );
      expect(rules(outputs)).toEqual(['net-slow']);
      const { finding } = only(outputs, 'net-slow');
      expect(finding.evidence).toEqual(['net.router', 'net.lookup', 'net.fetch']);
      const at = (text: string): number => finding.summary.indexOf(text);
      expect(at('connection to the router')).toBeGreaterThanOrEqual(0);
      expect(at('connection to the router')).toBeLessThan(at('Looking up a name'));
      expect(at('Looking up a name')).toBeLessThan(at('A small page of Microsoft'));
      expect(finding.spoken).toBe('The connection is slow: the router answers slowly.');
    });

    it('is told at the edges of the limits, and not a point before', () => {
      const slow = (probes: Partial<ProbeReading>): string[] =>
        rules(probed(probesOf(probes)).outputs);
      const { routerMs, lookupMs, fetchMs } = THRESHOLDS.path;
      expect(slow({ router: { sent: 4, lost: 0, ms: routerMs - 1 } })).toEqual([]);
      expect(slow({ router: { sent: 4, lost: 0, ms: routerMs } })).toEqual(['net-slow']);
      // One of five is a fifth: the limit, in percent.
      expect(slow({ router: { sent: 5, lost: 1, ms: 5 } })).toEqual(['net-slow']);
      expect(slow({ router: { sent: 10, lost: 1, ms: 5 } })).toEqual([]);
      expect(slow({ lookup: { result: 'ok', ms: lookupMs - 1 } })).toEqual([]);
      expect(slow({ lookup: { result: 'ok', ms: lookupMs } })).toEqual(['net-slow']);
      expect(slow({ fetch: { result: 'ok', ms: fetchMs - 1 } })).toEqual([]);
      expect(slow({ fetch: { result: 'ok', ms: fetchMs } })).toEqual(['net-slow']);
    });

    it('is not told for a router that answers none: that is another finding, or a router that does not answer a ping', () => {
      const { outputs } = probed(probesOf({ router: { sent: 4, lost: 4, ms: null } }));
      expect(rules(outputs)).toEqual([]);
    });
  });

  it('come after what Windows says, and neither takes the place of the other', () => {
    const local = probed(probesOf({ lookup: { result: 'failed', ms: null }, fetch: null }), {
      connectivity: 'local',
    });
    expect(rules(local.outputs)).toEqual(['net-no-internet', 'net-dns-failing']);
    const sign = probed(probesOf({ fetch: { result: 'portal', ms: 90 } }), {
      connectivity: 'local',
    });
    expect(rules(sign.outputs)).toEqual(['net-no-internet', 'net-portal']);
  });

  // c-adv F3 (P1): what Windows says is collected before the checks are made and is a verdict that it keeps for a while; a test page that came is a fact of this moment. A diagnosis of an
  // outage that a page of Microsoft has just contradicted is false, and "restart the router" is a wrong thing to say: the disagreement is told as it is.
  describe('a page that came, against what Windows says', () => {
    it('is no outage when Windows says that only the local network is reached: the disagreement is told instead', () => {
      const { outputs, book } = probed(probesOf(), { connectivity: 'local' });
      expect(rules(outputs)).toEqual(['net-verdict-differs']);
      const { finding } = only(outputs, 'net-verdict-differs');
      expect(finding).toMatchObject({
        severity: 'info',
        title: 'The internet works, though Windows says that it does not',
        evidence: ['net.verdict', 'net.fetch', 'net.lookup'],
      });
      expect(finding.summary).toMatch(/the test page of Microsoft came as it should/);
      expect(finding.spoken).toBe(
        'The internet works for this PC, though Windows says that it does not.',
      );
      expect(book.get('net.fetch')?.value).toMatch(/the page that was expected/);
    });

    it('is no outage, no missing DNS server, no adapter that is off and no proxy at fault when Windows says that nothing is reached', () => {
      const { outputs } = probed(probesOf(), {
        adapters: [adapter({ dns: 'none' })],
        connectivity: 'none',
        proxy: 'manual',
      });
      expect(rules(outputs)).toEqual(['net-verdict-differs']);
      const off = probed(probesOf(), { adapters: [], connectivity: 'none' });
      expect(rules(off.outputs)).toEqual(['net-verdict-differs']);
    });

    it('is no missing address and no missing way out when the page came all the same', () => {
      const noAddress = probed(probesOf(), {
        adapters: [adapter({ address: 'self', gateway: false })],
        connectivity: 'none',
      });
      expect(rules(noAddress.outputs)).toEqual(['net-verdict-differs']);
      const noGateway = probed(probesOf(), {
        adapters: [adapter({ gateway: false })],
        connectivity: 'none',
      });
      expect(rules(noGateway.outputs)).toEqual(['net-verdict-differs']);
      // Without the page, both stand.
      expect(
        rules(
          run(networkOf({ adapters: [adapter({ gateway: false })], connectivity: 'none' })).outputs,
        ),
      ).toEqual(['net-no-internet']);
    });

    it('does not say that names cannot be looked up when a name was looked up, whatever the adapters say', () => {
      const { outputs } = probed(
        probesOf({ lookup: { result: 'ok', ms: 30 }, fetch: { result: 'failed', ms: null } }),
        { adapters: [adapter({ dns: 'none' })], connectivity: 'none' },
      );
      expect(rules(outputs)).not.toContain('net-no-dns');
      // The page did not come, so nothing contradicts the rest of what Windows says.
      expect(rules(outputs)).toContain('net-web-failed');
    });

    it('does not take what Windows says of an outage for a fact when the page did not come: both stand', () => {
      const { outputs } = probed(probesOf({ fetch: { result: 'failed', ms: null } }), {
        connectivity: 'local',
      });
      expect(rules(outputs)).toEqual(['net-no-internet', 'net-web-failed']);
    });

    it('says nothing of a disagreement when Windows says that the internet is reached, or says nothing', () => {
      for (const connectivity of ['internet', null] as const) {
        expect(rules(probed(probesOf(), { connectivity }).outputs), String(connectivity)).toEqual(
          [],
        );
      }
    });
  });

  it('are what they say whatever the model is told: no address, no name, no page, only words and numbers', () => {
    const { outputs, book } = probed(
      probesOf({
        router: { sent: 4, lost: 1, ms: 150 },
        lookup: { result: 'ok', ms: 2500 },
        fetch: { result: 'portal', ms: 3500 },
      }),
    );
    const words = [
      ...outputs.flatMap(({ finding }) => [finding.title, finding.summary, finding.spoken]),
      ...book.records().flatMap((record) => [record.label, record.value]),
    ].join(' ');
    expect(words).not.toMatch(/\d+\.\d+\.\d+\.\d+/);
    expect(words).not.toMatch(/msftconnecttest|https?:/i);
    expect(words).not.toMatch(/NaN|undefined|null|Infinity/);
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

/** What the internet checks may find, in every shape that a good reply can have: a part that is null, a router that answers some or none, a page only from a name that was found. */
function randomProbes(random: Random): ProbeReading {
  const times = [0, 3, 99, 100, 101, 999, 1000, 1500, 2999, 3000, 5000, 120_000];
  const router = random.chance(0.2)
    ? null
    : (() => {
        const sent = random.int(1, 10);
        const lost = random.int(0, sent);
        return { sent, lost, ms: lost === sent ? null : random.pick(times) };
      })();
  const lookupResult = random.pick(LOOKUP_RESULTS);
  const lookup = random.chance(0.15)
    ? null
    : { result: lookupResult, ms: lookupResult === 'ok' ? random.pick(times) : null };
  const fetchResult = random.pick(FETCH_RESULTS);
  const fetch =
    lookup?.result !== 'ok' || random.chance(0.15)
      ? null
      : {
          result: fetchResult,
          ms: fetchResult === 'ok' || fetchResult === 'portal' ? random.pick(times) : null,
        };
  return { router, lookup, fetch };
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
        probes: random.chance(0.4) ? null : randomProbes(random),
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
