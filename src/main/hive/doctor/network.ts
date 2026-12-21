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
  type ProxyKind,
} from '@shared/hive/doctor/readings';
import { formatSpeed, spokenSpeed } from '@shared/hive/doctor/text';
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

  // Nothing is connected, and Windows does not say that anything is reached (a virtual switch can carry the whole connection of a PC).
  if (known && up.length === 0 && verdict !== 'internet' && verdict !== 'local') {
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

  // Connected, but the network gave no address: nothing can be reached, and the other findings are about what is past it.
  if (known && up.length > 0 && assigned.length === 0) {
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

  const localOnly = verdict === 'local' && (!known || assigned.length > 0);
  const noWayOut =
    known &&
    assigned.length > 0 &&
    !assigned.some((adapter) => adapter.gateway) &&
    verdict !== 'internet';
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

  if (known && verdict !== 'internet' && assigned.some((adapter) => adapter.dns === 'none')) {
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

  // A proxy is only said to be a suspect when Windows does not reach the internet: one that is there on purpose is no finding while everything works.
  if (
    (proxy === 'manual' || proxy === 'script') &&
    (verdict === 'local' || verdict === 'none') &&
    (!known || up.length > 0)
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

  return outputs;
}
