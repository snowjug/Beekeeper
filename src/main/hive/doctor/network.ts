/**
 * The rules for the network: pure functions over what Windows says of the adapters, of what the PC reaches and of the proxy, each giving a finding that cites the
 * records that led to it and says in fixed words what the user can do (restart the router, turn Wi-Fi off and on, switch the proxy off): the doctor changes nothing of
 * the network, so no fix is offered. A part that could not be read has no record and is never taken for one that is fine, or for one that is bad. Nothing here reads the
 * PC, asks a model or names anything of the PC: what is told is the kind of adapter, numbers, and words that are written here.
 */
import type { EvidenceBook } from '@shared/hive/doctor/evidence';
import {
  ADAPTER_KINDS,
  type AdapterKind,
  type AdapterReading,
  type Connectivity,
  type NetworkReading,
  type PingResult,
  type ProbeReading,
  type ProxyKind,
} from '@shared/hive/doctor/readings';
import { formatMillis, formatSpeed, spokenSpeed } from '@shared/hive/doctor/text';
import { THRESHOLDS } from '@shared/hive/doctor/thresholds';
import type { RuleOutput } from './analyze';

export interface NetworkInput {
  /** What was read of the network, or null when it could not be read at all. */
  network: NetworkReading | null;
  book: EvidenceBook;
}

const KIND_WORDS: Readonly<Record<AdapterKind, string>> = {
  wifi: 'Wi-Fi',
  ethernet: 'Ethernet',
  other: 'Another adapter',
};

const VERDICT_WORDS: Readonly<Record<Connectivity, string>> = {
  internet: 'it reaches the internet',
  local: 'it reaches the local network but not the internet',
  none: 'there is no connection',
};

const PROXY_WORDS: Readonly<Record<ProxyKind, string>> = {
  none: 'none',
  manual: 'set by hand in Windows',
  script: 'set by a script in Windows',
};

const finite = (value: number | null | undefined): value is number =>
  typeof value === 'number' && Number.isFinite(value);

/** The kinds of a list of adapters, each once, in the order of the list of kinds. */
function kindWordsOf(adapters: readonly AdapterReading[]): string[] {
  return ADAPTER_KINDS.filter((kind) => adapters.some((adapter) => adapter.kind === kind)).map(
    (kind) => KIND_WORDS[kind],
  );
}

/** "Wi-Fi", "Wi-Fi and Ethernet", "Wi-Fi, Ethernet and Another adapter". */
function listOf(words: readonly string[]): string {
  if (words.length <= 1) return words.join('');
  return `${words.slice(0, -1).join(', ')} and ${words[words.length - 1] ?? ''}`;
}

/** What an adapter is doing, as a short phrase: its kind, whether it is connected, how fast it runs and whether the network gave it an address. */
function adapterWords(adapter: AdapterReading): string {
  const name = KIND_WORDS[adapter.kind];
  if (!adapter.up) return `${name} not connected`;
  const speed =
    finite(adapter.speedMbps) && adapter.speedMbps > 0 ? `, ${formatSpeed(adapter.speedMbps)}` : '';
  return adapter.address === 'assigned'
    ? `${name} connected${speed}`
    : `${name} connected${speed}, with no address from the network`;
}

const cited = (...ids: Array<string | null>): string[] =>
  ids.flatMap((id) => (id === null ? [] : [id]));

/** How the router answered, in words: "4 of 4 answered, the middle one in 3 ms", or "none of 4 answered". */
function routerWords(router: PingResult, pageCame: boolean): string {
  if (router.lost >= router.sent) {
    // A router that answers no ping can still carry the traffic: some are set not to answer one.
    return `none of ${router.sent.toString()} answered${pageCame ? ' (some routers never do)' : ''}`;
  }
  return `${(router.sent - router.lost).toString()} of ${router.sent.toString()} answered, the middle one in ${formatMillis(router.ms ?? 0)}`;
}

function lookupWords(lookup: NonNullable<ProbeReading['lookup']>): string {
  if (lookup.result === 'ok') return `found in ${formatMillis(lookup.ms ?? 0)}`;
  return lookup.result === 'failed' ? 'not found' : 'took too long';
}

function fetchWords(page: NonNullable<ProbeReading['fetch']>): string {
  switch (page.result) {
    case 'ok':
      return `the page that was expected, in ${formatMillis(page.ms ?? 0)}`;
    case 'portal':
      return `another page than the one that was expected, in ${formatMillis(page.ms ?? 0)}`;
    case 'failed':
      return 'could not be fetched';
    case 'timeout':
      return 'took too long';
  }
}

/** The link is slow for what it is: a Wi-Fi link under the limit, a cable at the lowest speed. A link that Windows gives no speed for is not judged. */
function isSlow(adapter: AdapterReading): boolean {
  if (!adapter.up || !adapter.gateway) return false;
  if (!finite(adapter.speedMbps) || adapter.speedMbps <= 0) return false;
  if (adapter.kind === 'wifi') return adapter.speedMbps < THRESHOLDS.link.wifiMbps;
  if (adapter.kind === 'ethernet') return adapter.speedMbps <= THRESHOLDS.link.ethernetMbps;
  return false;
}

/**
 * The findings for what was read of the network. The records of what was read (the adapters, what Windows says of the connection, the proxy) are made whether or not
 * anything is wrong, so that "nothing looks wrong" can say what it looked at.
 */
export function analyzeNetwork(input: NetworkInput): RuleOutput[] {
  const { network, book } = input;
  if (network === null) return [];
  const at = network.at;
  // Adapters that could not be read are not "none": nothing is concluded from them.
  const known = !network.gaps.some((gap) => gap.part === 'adapters');
  const adapters = known ? network.adapters : [];
  const up = adapters.filter((adapter) => adapter.up);
  const assigned = up.filter((adapter) => adapter.address === 'assigned');
  const verdict = network.connectivity;
  const proxy = network.proxy;

  const adaptersId = known
    ? book.cite({
        id: 'net.adapters',
        kind: 'network',
        label: 'Network adapters',
        value: adapters.length === 0 ? 'none found' : adapters.map(adapterWords).join('; '),
        at,
      })
    : null;
  const verdictId =
    verdict === null
      ? null
      : book.cite({
          id: 'net.verdict',
          kind: 'network',
          label: 'What Windows says of the connection',
          value: VERDICT_WORDS[verdict],
          at,
        });
  const proxyId =
    proxy === null
      ? null
      : book.cite({
          id: 'net.proxy',
          kind: 'network',
          label: 'Proxy',
          value: PROXY_WORDS[proxy],
          at,
        });

  const outputs: RuleOutput[] = [];
  const add = (output: RuleOutput['finding']): void => {
    outputs.push({ finding: output, drafts: [] });
  };

  // What the internet checks found, if they were made: the records come after the others, and are made whether or not anything is wrong.
  const probes = network.probes;
  const router = probes?.router ?? null;
  const lookup = probes?.lookup ?? null;
  const page = probes?.fetch ?? null;
  // A page of Microsoft that came as it should, and a name that was found, are facts of this moment: they beat what Windows keeps of an outage (it checks now and then) and what
  // the configuration of an adapter that is listed says (the connection may be one that is not listed). Neither is a reason to say that something is out.
  const reached = page?.result === 'ok';
  const nameFound = lookup?.result === 'ok';
  const routerId =
    router === null
      ? null
      : book.cite({
          id: 'net.router',
          kind: 'probe',
          label: 'The router answers',
          value: routerWords(router, page?.result === 'ok'),
          at,
        });
  const lookupId =
    lookup === null
      ? null
      : book.cite({
          id: 'net.lookup',
          kind: 'probe',
          label: 'Looking up a Microsoft test name',
          value: lookupWords(lookup),
          at,
        });
  const pageId =
    page === null
      ? null
      : book.cite({
          id: 'net.fetch',
          kind: 'probe',
          label: 'Fetching a small test page from Microsoft',
          value: fetchWords(page),
          at,
        });

  // Nothing is connected, and Windows does not say that anything is reached (a virtual switch can carry the whole connection of a PC).
  if (known && up.length === 0 && verdict !== 'internet' && verdict !== 'local' && !reached) {
    const hasWifi = adapters.some((adapter) => adapter.kind === 'wifi');
    const hasCable = adapters.some((adapter) => adapter.kind === 'ethernet');
    const sentences = ['No network adapter is connected.'];
    if (hasWifi) {
      sentences.push(
        'Wi-Fi is off or not joined to a network: turn it on, check that airplane mode is off, and pick your network in the Wi-Fi menu of the taskbar.',
      );
    }
    if (hasCable) {
      sentences.push(
        'The network cable is not connected: check that it is plugged in at both ends and that the router or switch is on.',
      );
    }
    if (!hasWifi && !hasCable)
      sentences.push('Windows finds no Wi-Fi or Ethernet adapter in this PC.');
    add({
      id: 'net-offline',
      rule: 'net-offline',
      severity: 'problem',
      title: 'This PC is not connected to a network',
      summary: sentences.join(' '),
      spoken: `This PC is not connected to a network.${hasWifi ? ' Turn Wi-Fi on and pick your network.' : ''}${hasCable ? ' Check the network cable.' : ''}`,
      evidence: cited(adaptersId, verdictId),
    });
  }

  // Connected, but the network gave no address: nothing can be reached, and the other findings are about what is past it. Only the real adapters are listed, so a PC that reaches the
  // internet over one that is not (a virtual switch, a PPP link) has an adapter that is up and has no address and a Windows that says that the internet is reached: it is not told then.
  if (known && up.length > 0 && assigned.length === 0 && verdict !== 'internet' && !reached) {
    const kinds = kindWordsOf(up);
    add({
      id: 'net-no-address',
      rule: 'net-no-address',
      severity: 'problem',
      title: 'The network did not give this PC an address',
      summary: `${listOf(kinds)} ${kinds.length === 1 ? 'is' : 'are'} connected, but the network has not given this PC an address, so nothing can be reached. Restarting the router, or turning Wi-Fi off and on again (or taking the network cable out and putting it back in), usually fixes it.`,
      spoken: 'The network did not give this PC an address. Restart the router.',
      evidence: cited(adaptersId, verdictId),
    });
  }

  // `local` with no connection that is up (none is listed: the connection may be one that is not, a virtual switch; or every one is down) is an outage too. A connection that is up and has no
  // address is `net-no-address`'s, and is not told twice.
  const localOnly =
    verdict === 'local' && (!known || up.length === 0 || assigned.length > 0) && !reached;
  const noWayOut =
    known &&
    assigned.length > 0 &&
    !assigned.some((adapter) => adapter.gateway) &&
    verdict !== 'internet' &&
    !reached;
  if (localOnly || noWayOut) {
    const sentences: string[] = [];
    if (localOnly) {
      sentences.push(
        'Windows says that this PC reaches the local network but not the internet. The fault is most likely the router or the internet provider, or a sign-in page is waiting (on public Wi-Fi, open a web page to sign in). Restarting the router and waiting a minute is the first thing to try.',
      );
    }
    if (noWayOut) {
      sentences.push(
        'This connection has no router set as the way out (a gateway), so nothing beyond the local network can be reached. If its address was set by hand, check it; otherwise restart the router.',
      );
    }
    add({
      id: 'net-no-internet',
      rule: 'net-no-internet',
      severity: 'problem',
      title: 'Connected to the network, but not to the internet',
      summary: sentences.join(' '),
      spoken:
        'This PC is connected to the network but not to the internet. Restart the router and wait a minute.',
      evidence: cited(adaptersId, verdictId),
    });
  }

  // Windows keeps the DNS servers of each connection apart: a connection that has none is no reason to say that names cannot be looked up while another one that has an address has them
  // (the router's, on the one that carries the internet). Said when none of the connections that have an address has one, and the internet is not reached, and no name was found.
  if (
    known &&
    verdict !== 'internet' &&
    !nameFound &&
    assigned.length > 0 &&
    assigned.every((adapter) => adapter.dns === 'none')
  ) {
    add({
      id: 'net-no-dns',
      rule: 'net-no-dns',
      severity: 'problem',
      title: 'No DNS server is set',
      summary:
        'This connection has no DNS server, so names such as the address of a website cannot be looked up and nothing loads by name. The router normally gives it: restart the router, or set the DNS server of the connection to automatic in Settings > Network & internet.',
      spoken: 'No DNS server is set, so websites cannot be found. Restart the router.',
      evidence: cited(adaptersId, verdictId),
    });
  }

  // A proxy is only said to be a suspect when Windows does not reach the internet: one that is there on purpose is no finding while everything works, and a page that came through it
  // shows that it works.
  if (
    (proxy === 'manual' || proxy === 'script') &&
    (verdict === 'local' || verdict === 'none') &&
    (!known || up.length > 0) &&
    !reached
  ) {
    add({
      id: 'net-proxy',
      rule: 'net-proxy',
      severity: 'warning',
      title: 'A proxy is set',
      summary: `A proxy is ${proxy === 'manual' ? 'set by hand' : 'set by a script'} in Windows, and Windows says that this PC does not reach the internet. Programs that use it send their traffic through that server, and when it does not work pages do not load. If you do not use a proxy on purpose, switch it off in Settings > Network & internet > Proxy.`,
      spoken: 'A proxy is set in Windows, which may be why pages do not load.',
      evidence: cited(proxyId, verdictId),
    });
  }

  // Windows keeps its own verdict for a while and it can be wrong (a proxy or a filter can fool it): when a page of Microsoft came as it should and Windows says that the internet is not
  // reached, the internet works, and the disagreement is told in place of an outage that was contradicted.
  if (reached && (verdict === 'local' || verdict === 'none')) {
    add({
      id: 'net-verdict-differs',
      rule: 'net-verdict-differs',
      severity: 'info',
      title: 'The internet works, though Windows says that it does not',
      summary:
        'Windows says that this PC does not reach the internet, but the test page of Microsoft came as it should, so the internet works for this PC now. What Windows says is kept for a while and can be out of date or wrong (its icon in the taskbar may still show a warning). If a program still cannot connect, the fault is more likely in that program or its settings.',
      spoken: 'The internet works for this PC, though Windows says that it does not.',
      evidence: cited(verdictId, pageId, lookupId),
    });
  }

  const slow = adapters.filter(isSlow);
  const first = slow[0];
  if (first !== undefined) {
    const sentences = slow.map((adapter) => {
      const speed = formatSpeed(adapter.speedMbps ?? 0);
      return adapter.kind === 'wifi'
        ? `The Wi-Fi link runs at only ${speed}, which is slow. A weak signal (far from the router, or walls in between) or an old router is the usual cause. Moving closer to the router, or using a network cable, usually helps.`
        : `The network cable link runs at only ${speed}, which is slow for a cable. A damaged cable or port is the usual cause: try another cable.`;
    });
    add({
      id: 'net-link-slow',
      rule: 'net-link-slow',
      severity: 'warning',
      title: 'The network link is slow',
      summary: sentences.join(' '),
      spoken: `The network link is slow: ${first.kind === 'wifi' ? 'Wi-Fi' : 'the cable'} runs at ${spokenSpeed(first.speedMbps ?? 0)}.`,
      evidence: cited(adaptersId),
    });
  }

  // The internet checks. A router that answers no ping is only a suspect while the internet is not reached: some routers are set not to answer one.
  const routerSilent = router !== null && router.lost >= router.sent;
  const lookupFailed = lookup !== null && lookup.result !== 'ok';
  const pageFailed = page !== null && (page.result === 'failed' || page.result === 'timeout');

  if (page?.result === 'portal') {
    add({
      id: 'net-portal',
      rule: 'net-portal',
      severity: 'problem',
      title: 'A sign-in page is in the way',
      summary:
        'The small test page of Microsoft came back as another page, which is what the sign-in page of a public Wi-Fi (a hotel, a cafe, an office) or a filter does. Open a web page in your browser: the sign-in page should appear. Until you sign in, programs cannot use the internet.',
      spoken:
        'A sign-in page is in the way. Open a web page in your browser and sign in to the Wi-Fi.',
      evidence: cited(pageId, verdictId),
    });
  }

  if (router !== null && routerSilent && (lookupFailed || pageFailed)) {
    add({
      id: 'net-router-silent',
      rule: 'net-router-silent',
      severity: 'problem',
      title: 'The router does not answer',
      summary: `The router was asked ${router.sent.toString()} times and did not answer once, and the internet could not be reached. The router may be off, hung or out of range. Restart it (unplug it for ten seconds), and if you are on Wi-Fi, move closer to it.`,
      spoken: 'The router does not answer. Restart it.',
      evidence: cited(routerId, lookupId, pageId),
    });
  }

  if (lookup !== null && lookupFailed && !routerSilent) {
    add({
      id: 'net-dns-failing',
      rule: 'net-dns-failing',
      severity: 'problem',
      title: 'Names cannot be looked up',
      summary: `Looking up the name of a Microsoft test address ${lookup.result === 'timeout' ? 'took too long' : 'failed'}. Either the DNS server, which turns the name of a website into an address, is not answering, or the internet behind the router is down. Restart the router and wait a minute; if it stays so, set the DNS server of the connection to automatic (or to a public one) in Settings > Network & internet.`,
      spoken: 'Names cannot be looked up, so websites cannot be found. Restart the router.',
      evidence: cited(lookupId, routerId),
    });
  }

  if (page !== null && pageFailed && !routerSilent) {
    add({
      id: 'net-web-failed',
      rule: 'net-web-failed',
      severity: 'problem',
      title: 'The internet cannot be reached',
      summary: `${router === null ? 'The name is found' : 'The router answers and the name is found'}, but a small test page of Microsoft ${page.result === 'timeout' ? 'took too long to come' : 'could not be fetched'}. The internet connection of your provider may be down, or something that sits in the way (a proxy, a firewall) lets no web request through. Wait a few minutes and try again, restart the router, and look at Settings > Network & internet > Proxy.`,
      spoken:
        'The internet cannot be reached, though names are found. Wait a few minutes and restart the router.',
      evidence: cited(pageId, lookupId, routerId),
    });
  }

  // What answers, and slowly: the router (a weak signal), the lookup of a name (the DNS server) and the page (the line of the provider).
  const legs: Array<{ id: string | null; sentence: string; spoken: string }> = [];
  if (router !== null && !routerSilent) {
    const slowAnswer = finite(router.ms) && router.ms >= THRESHOLDS.path.routerMs;
    const lossy =
      router.lost > 0 && (router.lost / router.sent) * 100 >= THRESHOLDS.path.routerLossPercent;
    if (slowAnswer || lossy) {
      const parts: string[] = [];
      if (lossy) {
        parts.push(
          `${router.lost.toString()} of ${router.sent.toString()} pings ${router.lost === 1 ? 'was' : 'were'} lost`,
        );
      }
      if (slowAnswer) parts.push(`the middle answer took ${formatMillis(router.ms ?? 0)}`);
      legs.push({
        id: routerId,
        sentence: `The connection to the router is poor: ${parts.join(' and ')}. A weak Wi-Fi signal is the usual cause. Move closer to the router, or use a network cable.`,
        spoken: slowAnswer ? 'the router answers slowly' : 'the router loses answers',
      });
    }
  }
  if (lookup?.result === 'ok' && finite(lookup.ms) && lookup.ms >= THRESHOLDS.path.lookupMs) {
    legs.push({
      id: lookupId,
      sentence: `Looking up a name took ${formatMillis(lookup.ms)}, and every web page waits for that. The DNS server is slow: restart the router, or set the DNS server of the connection to a faster one.`,
      spoken: 'names are slow to be looked up',
    });
  }
  if (page?.result === 'ok' && finite(page.ms) && page.ms >= THRESHOLDS.path.fetchMs) {
    legs.push({
      id: pageId,
      sentence: `A small page of Microsoft took ${formatMillis(page.ms)} to arrive. The line to your provider is slow or busy right now. Wait a while and try again; restart the router if it stays so.`,
      spoken: 'the internet answers slowly',
    });
  }
  const firstLeg = legs[0];
  if (firstLeg !== undefined) {
    add({
      id: 'net-slow',
      rule: 'net-slow',
      severity: 'warning',
      title: 'The connection is slow',
      summary: legs.map((leg) => leg.sentence).join(' '),
      spoken: `The connection is slow: ${firstLeg.spoken}.`,
      evidence: cited(...legs.map((leg) => leg.id)),
    });
  }

  return outputs;
}
