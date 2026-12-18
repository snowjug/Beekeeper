import { describe, expect, it } from 'vitest';
import {
  estimateCost,
  isLoopbackUrl,
  safeBaseUrl,
  unitCost,
  type ProviderInfo,
} from '@shared/ai/providers';

function info(overrides: Partial<ProviderInfo> = {}): ProviderInfo {
  return {
    id: 'p1',
    label: 'Provider',
    kind: 'openai-compatible',
    model: 'm',
    local: false,
    tier: 'balanced',
    capabilities: [],
    price: { inputPerMillion: 2, outputPerMillion: 8 },
    ...overrides,
  };
}

describe('isLoopbackUrl', () => {
  it.each([
    'http://localhost:11434/v1',
    'https://localhost/v1',
    'http://LOCALHOST:1234',
    'http://127.0.0.1:11434/v1',
    'http://127.1.2.3:8080',
    'http://[::1]:8080/v1',
    // The address is judged as the network stack reads it, whatever way it was written.
    'http://127.1:8080',
    'http://2130706433/v1',
    'http://0x7f000001:11434',
  ])('counts %s as this PC', (url) => {
    expect(isLoopbackUrl(url)).toBe(true);
  });

  it.each([
    'http://localhost.evil.com/v1',
    'http://127.0.0.1.evil.com/v1',
    'http://notlocalhost:11434',
    'http://192.168.1.20:11434/v1',
    'http://10.0.0.5:8000',
    'http://0.0.0.0:11434',
    'http://128.0.0.1',
    'http://127.0.0.256',
    'https://api.openai.com/v1',
    'http://[::2]:80',
    'http://[::ffff:127.0.0.1]:80',
    'localhost:11434',
    '',
  ])('does not count %s as this PC', (url) => {
    expect(isLoopbackUrl(url)).toBe(false);
  });

  it('looks at the host, not at what a path or a user name says', () => {
    expect(isLoopbackUrl('https://api.example.com/localhost')).toBe(false);
    expect(isLoopbackUrl('http://localhost@evil.com/v1')).toBe(false);
    expect(isLoopbackUrl('http://127.0.0.1@evil.com/v1')).toBe(false);
  });
});

describe('the addresses a key may be sent to', () => {
  it.each([
    ['https://api.openai.com/v1', 'https://api.openai.com/v1'],
    ['https://api.openai.com/v1/', 'https://api.openai.com/v1'],
    ['  https://example.com/openai/v1///  ', 'https://example.com/openai/v1'],
    ['http://localhost:11434/v1', 'http://localhost:11434/v1'],
    ['http://127.0.0.1:1234/v1/', 'http://127.0.0.1:1234/v1'],
    ['http://[::1]:8080/v1', 'http://[::1]:8080/v1'],
  ])('accepts %s', (value, expected) => {
    expect(safeBaseUrl(value)).toBe(expected);
  });

  it.each([
    ['plain http to another machine', 'http://api.example.com/v1'],
    ['plain http on the home network', 'http://192.168.1.20:11434/v1'],
    ['a name that only starts like localhost', 'http://localhost.evil.com/v1'],
    ['a password inside the address', 'https://user:secret@api.example.com/v1'],
    ['a user name inside the address', 'https://user@api.example.com/v1'],
    ['a query string', 'https://api.example.com/v1?key=abc'],
    ['a fragment', 'https://api.example.com/v1#x'],
    ['another scheme', 'ftp://api.example.com/v1'],
    ['a file', 'file:///etc/passwd'],
    ['not an address', 'api.openai.com/v1'],
    ['nothing', ''],
  ])('refuses %s', (_name, value) => {
    expect(safeBaseUrl(value)).toBeNull();
  });
});

describe('what a model costs', () => {
  it('puts a local model at nothing, whatever price was entered', () => {
    expect(
      unitCost(info({ local: true, price: { inputPerMillion: 9, outputPerMillion: 9 } })),
    ).toBe(0);
    expect(estimateCost(info({ local: true }), 1000, 1000)).toBe(0);
  });

  it('adds the input and output price of a cloud model to compare it with others', () => {
    expect(unitCost(info())).toBe(10);
  });

  it('ranks a cloud model with no price last, and cannot estimate what it cost', () => {
    expect(unitCost(info({ price: null }))).toBe(Number.POSITIVE_INFINITY);
    expect(estimateCost(info({ price: null }), 1000, 1000)).toBeNull();
  });

  it('estimates a request from the tokens and the price per million', () => {
    // 2,000 in at $2 per million + 500 out at $8 per million = $0.004 + $0.004
    expect(estimateCost(info(), 2000, 500)).toBeCloseTo(0.008, 10);
    expect(estimateCost(info(), 0, 0)).toBe(0);
  });
});
