import { describe, expect, it } from 'vitest';
import { isOnLink, isPublicAddress } from '@main/net/address';

describe('an address that a page may be read from', () => {
  it.each([
    '1.1.1.1',
    '8.8.8.8',
    '93.184.216.34',
    '172.15.255.255',
    '172.32.0.1',
    '100.63.255.255',
    '100.128.0.1',
    '169.253.255.255',
    '192.169.0.1',
    '198.17.255.255',
    '198.20.0.1',
    '223.255.255.255',
    '2606:4700:4700::1111',
    '2001:4860:4860::8888',
    '2a00:1450:4001:81b::200e',
    '2620:fe::fe',
    '::ffff:8.8.8.8',
    '::ffff:808:808',
    '64:ff9b::808:808',
    '2002:808:808::1',
  ])('is public: %s', (address) => {
    expect(isPublicAddress(address)).toBe(true);
  });

  it.each([
    '0.0.0.0',
    '0.1.2.3',
    '0.255.255.255',
    '10.0.0.1',
    '10.255.255.255',
    '100.64.0.1',
    '100.127.255.255',
    '127.0.0.1',
    '127.255.255.254',
    '169.254.169.254',
    '169.254.0.1',
    '172.16.0.1',
    '172.31.255.255',
    '192.0.0.1',
    '192.0.0.200',
    '192.0.2.1',
    '192.88.99.1',
    '192.168.0.1',
    '192.168.255.255',
    '198.18.0.1',
    '198.19.255.255',
    '198.51.100.1',
    '203.0.113.1',
    '224.0.0.1',
    '239.255.255.255',
    '240.0.0.1',
    '255.255.255.255',
  ])('is not public (a network, this PC, a name for tests or a group): %s', (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  it.each([
    '::',
    '::1',
    '::2',
    '0:0:0:0:0:0:0:1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::ffff:10.0.0.1',
    '::ffff:a00:1',
    '::ffff:169.254.169.254',
    '64:ff9b::7f00:1',
    '64:ff9b::a00:1',
    '64:ff9b:1::1',
    '64:ff9b:1::808:808',
    '100::1',
    '2001::1',
    '2001:10::1',
    '2001:20::1',
    '2001:2::1',
    '2001:db8::1',
    '2001:db8:abcd::1',
    '3fff::1',
    '2002:7f00:1::1',
    '2002:a00:1::1',
    '2002:a9fe:a9fe::1',
    'fc00::1',
    'fd12:3456:789a::1',
    'fe80::1',
    'febf::1',
    'fec0::1',
    'ff02::1',
    'ff00::',
    'fe80::1%eth0',
    '4000::1',
    '8000::1',
  ])('is not public (IPv6): %s', (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  it.each([
    '',
    'abc',
    'localhost',
    '1.2.3',
    '1.2.3.4.5',
    '256.1.1.1',
    '1.2.3.-4',
    '01.2.3.4',
    '1.2.3.04',
    '0x7f.0.0.1',
    '2130706433',
    '1.2.3.4/8',
    ' 8.8.8.8',
    '::g',
    '1::2::3',
    '12345::1',
    '2001:db8:::1',
    ':::1',
    '1:2:3:4:5:6:7:8:9',
    '2606:4700:4700:1111:1:2:3::4',
    '2606:4700::1.2.3.4:5',
    '[::1]',
  ])('is not taken for one when it is not an address: %j', (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  it('answers for an address as it is written in either form, and in any case', () => {
    expect(isPublicAddress('2606:4700:4700:0000:0000:0000:0000:1111')).toBe(true);
    expect(isPublicAddress('2606:4700:4700::1111'.toUpperCase())).toBe(true);
    expect(isPublicAddress('FE80::1')).toBe(false);
    expect(isPublicAddress('::FFFF:7F00:1')).toBe(false);
  });
});

describe('an address that lies on a network that this PC is on', () => {
  // A number that looks public says nothing about where Windows sends the connection: an address inside the network of one of the adapters of this PC (a LAN, a VPN) is on that network.
  it.each([
    ['the same network of IPv4', '93.184.216.77', ['93.184.216.34/24']],
    ['the address of this PC itself', '93.184.216.34', ['93.184.216.34/32']],
    [
      'the last address of a network that is not a whole byte wide',
      '93.184.219.255',
      ['93.184.216.34/22'],
    ],
    ['the first address of the same network', '93.184.216.0', ['93.184.216.34/24']],
    [
      'the network of one adapter among others',
      '93.184.216.77',
      ['10.0.0.5/8', '93.184.216.34/24'],
    ],
    ['the same /64 of IPv6', '2a00:1450:4001:81b::200e', ['2a00:1450:4001:81b::5/64']],
    [
      'a network of IPv6 that is not a whole group wide',
      '2a00:1450:4001:81f::1',
      ['2a00:1450:4001:810::5/60'],
    ],
    ['IPv4 in IPv6 clothes', '::ffff:93.184.216.77', ['93.184.216.34/24']],
    ['an IPv6 address in capitals', '2A00:1450:4001:81B::200E', ['2a00:1450:4001:81b::5/64']],
    ['the widest network of IPv4 that is counted', '93.1.2.3', ['93.184.216.34/8']],
    ['the widest network of IPv6 that is counted', '2a00:1450:1::1', ['2a00:1450:4001:81b::5/32']],
  ])('is on it: %s', (_what, address, networks) => {
    expect(isOnLink(address, networks)).toBe(true);
  });

  it.each([
    ['the next network of IPv4', '93.184.217.1', ['93.184.216.34/24']],
    [
      'an address beside this PC, on a network that is one address wide',
      '93.184.216.35',
      ['93.184.216.34/32'],
    ],
    [
      'the address after a network that is not a whole byte wide',
      '93.184.220.1',
      ['93.184.216.34/22'],
    ],
    ['another /64', '2a00:1450:4001:81c::200e', ['2a00:1450:4001:81b::5/64']],
    [
      'an address after a network of IPv6 that is not a whole group wide',
      '2a00:1450:4001:820::1',
      ['2a00:1450:4001:810::5/60'],
    ],
    ['IPv6 for a network of IPv4', '2a00:1450:4001:81b::200e', ['93.184.216.34/24']],
    ['IPv4 for a network of IPv6', '93.184.216.77', ['2a00:1450:4001:81b::5/64']],
    [
      'an IPv6 address that holds the number of an IPv4 one, and is not IPv4 in IPv6 clothes',
      '::5db8:d84d',
      ['93.184.216.34/24'],
    ],
    ['no network at all', '93.184.216.77', []],
    ['an address that is not one', 'example.org', ['93.184.216.34/24']],
    [
      'a network that is too wide to be a LAN (IPv4): it would stop every site',
      '92.1.2.3',
      ['93.184.216.34/7'],
    ],
    ['a network that is everything (IPv4)', '8.8.8.8', ['0.0.0.0/0']],
    [
      'a network that is too wide to be a LAN (IPv6)',
      '2a00:1450:1::1',
      ['2a00:1450:4001:81b::5/31'],
    ],
    ['a network that is everything (IPv6)', '2a00:1450:4001:81b::200e', ['::/0']],
    [
      'a network that is written wrongly',
      '93.184.216.77',
      [
        '93.184.216.34',
        '93.184.216.34/',
        '93.184.216.34/x',
        '93.184.216.34/24x',
        '93.184.216.34/-1',
        '93.184.216.34/33',
        'nonsense/24',
        '2a00:1450:4001:81b::5/129',
        '/24',
      ],
    ],
  ])('is not on it: %s', (_what, address, networks) => {
    expect(isOnLink(address, networks)).toBe(false);
  });
});
