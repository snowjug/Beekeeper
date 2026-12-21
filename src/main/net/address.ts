/**
 * Whether an address is one that a page of the internet may be read from (AG-03). The name of a site is turned into addresses by the resolver of the PC, and any of them may be an
 * address that belongs to this PC or to a network (a name that was made to point at the router, at a service that listens only here, or at the address that cloud machines are told
 * their secrets at): only an address of the public internet is let through, and the connection is made to the address that was checked, and not to the name again.
 *
 * IPv4 is held to a list of the blocks that are not public. IPv6 is held the other way round, since there is far more of it that is not: only the global unicast block (2000::/3) is
 * public, less the blocks of it that are for documentation, tests and protocols, and an address that has an IPv4 address inside it (mapped, NAT64, 6to4) is public only if that one is.
 * Anything that is not an address in its plain written form is not public.
 */

/** [first address, bits of the prefix] of every block of IPv4 that is not the public internet. */
const NON_PUBLIC_V4: ReadonlyArray<readonly [number, number]> = [
  [0x00000000, 8], // this network
  [0x0a000000, 8], // private
  [0x64400000, 10], // shared address space of carriers
  [0x7f000000, 8], // this PC
  [0xa9fe0000, 16], // link-local, and the address that cloud machines are told their secrets at
  [0xac100000, 12], // private
  [0xc0000000, 24], // protocol assignments
  [0xc0000200, 24], // documentation
  [0xc0586300, 24], // relays of 6to4
  [0xc0a80000, 16], // private
  [0xc6120000, 15], // tests of networks
  [0xc6336400, 24], // documentation
  [0xcb007100, 24], // documentation
  [0xe0000000, 4], // groups
  [0xf0000000, 4], // reserved, and the broadcast
];

function parseV4(text: string): number | null {
  const parts = text.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    // Plain decimal only: a leading zero is read as octal by some and as decimal by others, and no resolver gives one.
    if (!/^(?:0|[1-9]\d{0,2})$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    value = value * 256 + octet;
  }
  return value;
}

function isPublicV4(value: number): boolean {
  return !NON_PUBLIC_V4.some(([first, bits]) => {
    const size = 2 ** (32 - bits);
    return value >= first && value < first + size;
  });
}

/** The eight groups of an IPv6 address, or null when the text is not one in its plain form (no brackets, no zone). */
function parseV6(text: string): number[] | null {
  if (!/^[0-9a-f:.]+$/i.test(text)) return null;
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const read = (side: string): number[] | null => {
    if (side === '') return [];
    const groups: number[] = [];
    const pieces = side.split(':');
    for (const [at, piece] of pieces.entries()) {
      if (piece.includes('.')) {
        // An IPv4 address may stand in the last two groups.
        if (at !== pieces.length - 1) return null;
        const v4 = parseV4(piece);
        if (v4 === null) return null;
        groups.push(Math.floor(v4 / 65536), v4 % 65536);
      } else {
        if (!/^[0-9a-f]{1,4}$/i.test(piece)) return null;
        groups.push(parseInt(piece, 16));
      }
    }
    return groups;
  };
  const head = read(halves[0] ?? '');
  if (head === null) return null;
  if (halves.length === 1) return head.length === 8 ? head : null;
  const tail = read(halves[1] ?? '');
  if (tail === null || head.length + tail.length > 7) return null;
  return [...head, ...new Array<number>(8 - head.length - tail.length).fill(0), ...tail];
}

/** The IPv4 address that stands in two groups of an IPv6 one. */
const embedded = (high: number | undefined, low: number | undefined): number =>
  (high ?? 0) * 65536 + (low ?? 0);

function isPublicV6(groups: readonly number[]): boolean {
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6, g7] = groups;
  // ::ffff:a.b.c.d: an IPv4 address in IPv6 clothes is held to the rules of IPv4.
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
    return isPublicV4(embedded(g6, g7));
  }
  // NAT64 (64:ff9b::/96) carries an IPv4 address; its local-use block (64:ff9b:1::/48) is a network's own.
  if (g0 === 0x64 && g1 === 0xff9b) {
    return g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && isPublicV4(embedded(g6, g7));
  }
  // 6to4 carries an IPv4 address in the groups after its prefix.
  if (g0 === 0x2002) return isPublicV4(embedded(g1, g2));
  // Only the global unicast block (2000::/3) is public, less what it holds that is not.
  if ((g0 & 0xe000) !== 0x2000) return false;
  // 2001::/23 is for protocols (Teredo, the names of ORCHID, tests), and 2001:db8::/32 and 3fff::/20 are for documentation.
  if (g0 === 0x2001 && (g1 < 0x200 || g1 === 0xdb8)) return false;
  if (g0 === 0x3fff && (g1 & 0xf000) === 0) return false;
  return true;
}

/** Whether the text is an address of the public internet (see the head of this file): false for anything else, and for what is not an address. */
export function isPublicAddress(address: string): boolean {
  if (address.includes(':')) {
    const groups = parseV6(address);
    return groups !== null && isPublicV6(groups);
  }
  const value = parseV4(address);
  return value !== null && isPublicV4(value);
}

/** An address as a number of `width` bits: 32 for IPv4 and 128 for IPv6. */
interface Bits {
  width: 32 | 128;
  value: bigint;
}

function bitsOf(address: string): Bits | null {
  if (address.includes(':')) {
    const groups = parseV6(address);
    if (groups === null) return null;
    return { width: 128, value: groups.reduce((sum, group) => (sum << 16n) | BigInt(group), 0n) };
  }
  const value = parseV4(address);
  return value === null ? null : { width: 32, value: BigInt(value) };
}

/** A network that wide is no LAN or VPN of a PC: counted, it would stop every site, so it is not counted. */
const NARROWEST_NETWORK_BITS = { 32: 8, 128: 32 } as const;

/**
 * Whether an address lies inside a network that this PC is on, as a list of `address/bits` (what the adapters of the PC say of themselves). A number that looks public says nothing
 * about where the connection goes: the printer of a home network has an address of the same /64 as the PC, and a VPN may put a service on numbers of the public internet. What is
 * not an address, and a network that is written wrongly or is wider than any LAN, is not counted.
 */
export function isOnLink(address: string, networks: readonly string[]): boolean {
  const target = bitsOf(address);
  if (target === null) return false;
  // ::ffff:a.b.c.d is an IPv4 address that is written in IPv6, and is on the networks of IPv4 that hold it.
  const mapped =
    target.width === 128 && target.value >> 32n === 0xffffn
      ? ({ width: 32, value: target.value & 0xffffffffn } as const)
      : null;
  return networks.some((network) => {
    const [text = '', prefixText = ''] = network.split('/');
    const own = bitsOf(text);
    if (own === null || !/^\d{1,3}$/.test(prefixText)) return false;
    const prefix = Number(prefixText);
    if (prefix < NARROWEST_NETWORK_BITS[own.width] || prefix > own.width) return false;
    const shift = BigInt(own.width - prefix);
    return [target, mapped].some(
      (candidate) =>
        candidate !== null &&
        candidate.width === own.width &&
        candidate.value >> shift === own.value >> shift,
    );
  });
}
