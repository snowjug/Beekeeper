import { describe, expect, it } from 'vitest';
import { createMemoryCipher } from '@main/memory/cipher';
import type { SecretCipher } from '@main/services/secureKeys';

/** What `safeStorage` does that matters here: it works on bytes, it may be unavailable, and it throws on what it did not seal. */
class FakeSafeStorage implements SecretCipher {
  available = true;
  readonly calls: string[] = [];
  readonly opened: Buffer[] = [];
  private static readonly MARK = Buffer.from('DPAPI');

  isEncryptionAvailable(): boolean {
    this.calls.push('isEncryptionAvailable');
    return this.available;
  }

  encryptString(plain: string): Buffer {
    this.calls.push('encryptString');
    const bytes = Buffer.from(plain, 'utf8').map((byte) => byte ^ 0x2a);
    return Buffer.concat([FakeSafeStorage.MARK, bytes]);
  }

  decryptString(encrypted: Buffer): string {
    this.calls.push('decryptString');
    this.opened.push(encrypted);
    if (!encrypted.subarray(0, FakeSafeStorage.MARK.length).equals(FakeSafeStorage.MARK)) {
      throw new Error(
        'Error while decrypting the ciphertext provided to safeStorage.decryptString',
      );
    }
    const bytes = encrypted.subarray(FakeSafeStorage.MARK.length).map((byte) => byte ^ 0x2a);
    return Buffer.from(bytes).toString('utf8');
  }
}

function raised(action: () => unknown): unknown {
  try {
    action();
  } catch (error) {
    return error;
  }
  throw new Error('It did not throw.');
}

describe('createMemoryCipher', () => {
  it('seals a text as the base64 of what safeStorage makes of it', () => {
    const safe = new FakeSafeStorage();
    const sealed = createMemoryCipher(safe).seal('the key of the memory');
    expect(sealed).toBe(safe.encryptString('the key of the memory').toString('base64'));
    expect(sealed).toMatch(/^[A-Za-z0-9+/]+={0,2}$/);
    expect(sealed).not.toContain('the key');
  });

  it('opens what it sealed, also a text that is not ASCII', () => {
    const cipher = createMemoryCipher(new FakeSafeStorage());
    for (const text of ['abc', 'AbC=/+ 0123', 'é ß א \u{1f41d} €', '']) {
      expect(cipher.open(cipher.seal(text)), text).toBe(text);
    }
  });

  it('gives safeStorage the bytes that the base64 says, to open them', () => {
    const safe = new FakeSafeStorage();
    const bytes = safe.encryptString('x');
    safe.calls.length = 0;
    createMemoryCipher(safe).open(bytes.toString('base64'));
    expect(safe.opened).toEqual([bytes]);
    expect(safe.calls).toEqual(['decryptString']);
  });

  it('does not seal when safeStorage cannot, and does not ask it to', () => {
    const safe = new FakeSafeStorage();
    safe.available = false;
    const error = raised(() => createMemoryCipher(safe).seal('the words that are not sealed'));
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).not.toContain('the words');
    expect(safe.calls).toEqual(['isEncryptionAvailable']);
  });

  it('asks again at every seal whether safeStorage is available', () => {
    const safe = new FakeSafeStorage();
    const cipher = createMemoryCipher(safe);
    expect(cipher.seal('x')).not.toBe('');
    safe.available = false;
    expect(() => cipher.seal('x')).toThrow();
    safe.available = true;
    expect(cipher.open(cipher.seal('x'))).toBe('x');
  });

  it('throws what safeStorage throws when it cannot seal', () => {
    const safe = new FakeSafeStorage();
    const failure = new Error('the store of keys is not open');
    safe.encryptString = (): Buffer => {
      throw failure;
    };
    expect(raised(() => createMemoryCipher(safe).seal('x'))).toBe(failure);
  });

  it.each(['this is not a sealed text', '', '####', 'AAAA'])(
    'throws when it is given %j to open, for it is not what it sealed',
    (text) => {
      expect(() => createMemoryCipher(new FakeSafeStorage()).open(text)).toThrow();
    },
  );

  it('throws what safeStorage throws when it cannot open, whatever the reason', () => {
    const safe = new FakeSafeStorage();
    const failure = new Error('sealed for another user of Windows');
    safe.decryptString = (): string => {
      throw failure;
    };
    expect(raised(() => createMemoryCipher(safe).open('QUJD'))).toBe(failure);
  });
});
