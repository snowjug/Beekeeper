import { describe, expect, it } from 'vitest';
import { maskSecret } from '@shared/redact';

describe('maskSecret', () => {
  it('shows only the last four characters', () => {
    expect(maskSecret('abcdefgh1234')).toBe('••••••••1234');
    expect(maskSecret('abc')).toBe('••••');
  });

  it('shows nothing of a secret of four characters or less, and never more than the last four of a longer one', () => {
    expect(maskSecret('')).toBe('••••');
    expect(maskSecret('abcd')).toBe('••••');
    expect(maskSecret('abcde')).toBe('••••••••bcde');
    const hint = maskSecret('a-long-secret-value-9876');
    expect(hint).toBe('••••••••9876');
    expect(hint).not.toContain('secret');
  });
});
