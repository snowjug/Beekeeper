import type { SecretCipher } from '../services/secureKeys';
import type { MemoryCipher } from './ports';

/**
 * The cipher of the memory over the `safeStorage` of Electron: the key of the memory is sealed by Windows (DPAPI) for this user of
 * Windows, and is opened by this user only. `safeStorage` works on text and what it seals is bytes, so the sealed key is kept as
 * base64.
 */
export function createMemoryCipher(secret: SecretCipher): MemoryCipher {
  return {
    seal(text) {
      if (!secret.isEncryptionAvailable())
        throw new Error('Sealing is not available on this machine.');
      return secret.encryptString(text).toString('base64');
    },
    open(sealed) {
      return secret.decryptString(Buffer.from(sealed, 'base64'));
    },
  };
}
