import { failureForLog } from '@shared/failure';
import { maskSecret } from '@shared/redact';
import { silentLogger, type Logger } from '@shared/logger';
import { LLM_KEY_PATTERN } from '@shared/ai/settings';
import { JsonStore } from './jsonStore';

/** The fixed keys, and one per language-model provider: `llm:<provider id>`. */
export type SecretName = 'speech' | 'openai' | 'elevenlabs' | `llm:${string}`;

const FIXED_NAMES: readonly string[] = ['speech', 'openai', 'elevenlabs'];

/** Said when a key (or its removal) could not be written to the disk: the change holds until Beekeeper is closed, and may not after. Nothing of the key is in it. */
const NOT_WRITTEN =
  'Beekeeper could not write the keys to your disk, so that change may be gone when Beekeeper is started again. Try again.';

export function isSecretName(name: string): name is SecretName {
  return FIXED_NAMES.includes(name) || LLM_KEY_PATTERN.test(name);
}

interface SecretsFile {
  version: 1;
  /** base64 of the DPAPI-encrypted value (safeStorage). */
  entries: Partial<Record<SecretName, string>>;
  /** Where each key that goes to an address was first used: the origin (scheme, host, port) it is sent to and no other. */
  origins?: Partial<Record<SecretName, string>>;
}

/** Subset of Electron's safeStorage used here (injected so it can be faked in tests). */
export interface SecretCipher {
  isEncryptionAvailable(): boolean;
  encryptString(plain: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

export interface SecureKeysOptions {
  filePath: string;
  cipher: SecretCipher;
  /**
   * Fallback values (e.g. from .env). Never persisted and never shown, only used when nothing is stored, and for a key
   * that goes to an address only at the address in `fallbackOrigins`.
   */
  fallbacks?: Partial<Record<SecretName, string>>;
  /** The origin that the environment gave each fallback key for: a fallback is used for that origin and no other. */
  fallbackOrigins?: Partial<Record<SecretName, string>>;
  /**
   * Where a key is sent as the settings say now: its origin; null when it is not known yet (no address has been set);
   * undefined for a key that has no address of the user's (speech, ElevenLabs). Asked at every use, so that a change of
   * the address holds at once. Without it no key is bound to an address.
   */
  originOf?: (name: SecretName) => string | null | undefined;
  /** How long before a write that failed is tried again (see `JsonStore`). */
  retryMs?: number;
  logger?: Logger;
}

function parseSecretsFile(raw: unknown): SecretsFile {
  if (typeof raw !== 'object' || raw === null) throw new Error('invalid secrets file');
  const entries = (raw as { entries?: unknown }).entries;
  if (typeof entries !== 'object' || entries === null) throw new Error('invalid secrets file');
  const clean: SecretsFile['entries'] = {};
  for (const [name, value] of Object.entries(entries as Record<string, unknown>)) {
    if (isSecretName(name) && typeof value === 'string' && value.length > 0) clean[name] = value;
  }
  const origins = (raw as { origins?: unknown }).origins;
  const bound: NonNullable<SecretsFile['origins']> = {};
  if (typeof origins === 'object' && origins !== null) {
    for (const [name, value] of Object.entries(origins as Record<string, unknown>)) {
      if (isSecretName(name) && typeof value === 'string' && value.length > 0) bound[name] = value;
    }
  }
  return { version: 1, entries: clean, origins: bound };
}

/**
 * API keys encrypted with Windows DPAPI through Electron safeStorage (spec 4.7/6). The ciphertext
 * lives in its own file next to the settings; plaintext only exists transiently in main memory.
 *
 * A key that goes to an address of the user's (the Azure endpoint, a model's address) is kept with the address it is
 * first used for, in the same file, and is given for that origin and for no other: an address that is changed, in
 * Settings, in the environment or in the file while Beekeeper was not running, does not send the key to a new place.
 */
export class SecureKeys {
  private readonly store: JsonStore<SecretsFile>;
  private readonly cipher: SecretCipher;
  private readonly fallbacks: Partial<Record<SecretName, string>>;
  private readonly fallbackOrigins: Partial<Record<SecretName, string>>;
  private readonly originOf: ((name: SecretName) => string | null | undefined) | undefined;
  private readonly logger: Logger;

  constructor(options: SecureKeysOptions) {
    this.cipher = options.cipher;
    this.fallbacks = options.fallbacks ?? {};
    this.fallbackOrigins = options.fallbackOrigins ?? {};
    this.originOf = options.originOf;
    this.logger = options.logger ?? silentLogger;
    this.store = new JsonStore<SecretsFile>({
      filePath: options.filePath,
      defaults: () => ({ version: 1, entries: {}, origins: {} }),
      parse: parseSecretsFile,
      debounceMs: 50,
      ...(options.retryMs === undefined ? {} : { retryMs: options.retryMs }),
      logger: this.logger,
    });
  }

  get encryptionAvailable(): boolean {
    return this.cipher.isEncryptionAvailable();
  }

  /** Writes what is waiting to be written, such as where a key was first used. */
  async flush(): Promise<void> {
    await this.store.flush();
  }

  /** Stores a key encrypted. Throws when the OS cannot encrypt (never falls back to plaintext), or when the key could not be written to disk. */
  async set(name: SecretName, value: string): Promise<void> {
    if (!this.cipher.isEncryptionAvailable()) {
      throw new Error('Secure storage is not available on this system, so the key was not saved.');
    }
    const encrypted = this.cipher.encryptString(value).toString('base64');
    this.store.update((file) => {
      file.entries[name] = encrypted;
      // A new key is a new key: it is for the address that it is first used for, whatever the old one was for.
      if (file.origins !== undefined) delete file.origins[name];
    });
    if (!(await this.store.flush())) throw new Error(NOT_WRITTEN);
  }

  private stored(name: SecretName): string | null {
    const stored = this.store.get().entries[name];
    if (!stored) return null;
    try {
      return this.cipher.decryptString(Buffer.from(stored, 'base64'));
    } catch (error) {
      this.logger.warn(`Could not decrypt the stored ${name} key`, failureForLog(error));
      return null;
    }
  }

  /**
   * Decrypted value or null. Only call from main-process code paths. A key that goes to an address is given only while
   * the address in use is the one it is bound to: a stored key to the origin it was first given for, a key from the
   * environment to the origin that the environment gave with it. Where no address is set yet nothing is sent, and the
   * key is given as it is.
   */
  get(name: SecretName): string | null {
    const stored = this.stored(name);
    const origin = this.originOf?.(name);
    if (origin === undefined || origin === null) return stored ?? this.fallbacks[name] ?? null;
    const bound = this.store.get().origins?.[name];
    if (stored !== null && (bound === undefined || bound === origin)) {
      if (bound === undefined) this.bind(name, origin);
      return stored;
    }
    const fallback = this.fallbacks[name];
    return fallback !== undefined && this.fallbackOrigins[name] === origin ? fallback : null;
  }

  private bind(name: SecretName, origin: string): void {
    this.store.update((file) => {
      file.origins = { ...file.origins, [name]: origin };
    });
  }

  has(name: SecretName): boolean {
    return this.get(name) !== null;
  }

  async delete(name: SecretName): Promise<void> {
    this.store.update((file) => {
      delete file.entries[name];
      if (file.origins !== undefined) delete file.origins[name];
    });
    if (!(await this.store.flush())) throw new Error(NOT_WRITTEN);
  }

  /** "••••••••abcd" for the UI. */
  mask(name: SecretName): string | null {
    const value = this.get(name);
    return value === null ? null : maskSecret(value);
  }
}
