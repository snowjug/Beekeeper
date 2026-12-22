import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isSecretName, SecureKeys, type SecretCipher } from '@main/services/secureKeys';
import { SettingsStore } from '@main/services/settingsStore';
import { DEFAULT_SETTINGS, type Settings } from '@shared/settings';
import { createFakeLogger, loggedText } from '../commands/helpers';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'beekeeper-svc-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('SettingsStore', () => {
  it('starts from defaults and persists patches', async () => {
    const filePath = join(dir, 'settings.json');
    const store = new SettingsStore({ filePath });
    expect(store.get()).toEqual(DEFAULT_SETTINGS);
    store.update({ voice: { wakeWord: true }, general: { theme: 'dark' } });
    await store.flush();
    const saved = JSON.parse(readFileSync(filePath, 'utf8')) as typeof DEFAULT_SETTINGS;
    expect(saved.voice.wakeWord).toBe(true);
    expect(saved.general.theme).toBe('dark');
    expect(new SettingsStore({ filePath }).get().voice.wakeWord).toBe(true);
  });

  it('notifies listeners once per real change and survives a throwing listener', () => {
    const store = new SettingsStore({ filePath: join(dir, 's.json') });
    const seen = vi.fn<(next: Settings, previous: Settings) => void>();
    store.onChange(() => {
      throw new Error('boom');
    });
    const unsubscribe = store.onChange(seen);
    store.update({ voice: { ttsRate: 1.25 } });
    store.update({ voice: { ttsRate: 1.25 } });
    expect(seen).toHaveBeenCalledTimes(1);
    expect(seen.mock.calls[0]?.[0].voice.ttsRate).toBe(1.25);
    expect(seen.mock.calls[0]?.[1].voice.ttsRate).toBe(1);
    unsubscribe();
    store.update({ voice: { ttsRate: 1.5 } });
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it('stores hotkeys separately and recovers from a corrupt file', () => {
    const filePath = join(dir, 'c.json');
    writeFileSync(filePath, '{ nope', 'utf8');
    const store = new SettingsStore({ filePath });
    expect(store.get()).toEqual(DEFAULT_SETTINGS);
    expect(store.setHotkey('circle', 'Ctrl+Alt+C').hotkeys.circle).toBe('Ctrl+Alt+C');
    store.flushSync();
    const saved = JSON.parse(readFileSync(filePath, 'utf8')) as Settings;
    expect(saved.hotkeys.circle).toBe('Ctrl+Alt+C');
  });

  // AG-14: a bee of the user that is not well formed is left out of the file when it is read, and said so in the log in numbers and no word of it, and the rest of the settings is as it was.
  it('leaves out a bee that is not well formed, keeps the rest of the section, and logs how many, never what was in it', () => {
    const filePath = join(dir, 'bees.json');
    const bee = (id: string, name: string, kits: string[]) => ({
      id,
      name,
      purpose: 'Zq7purpose',
      prompt: 'Zq7prompt',
      kits,
      maxSteps: 3,
      enabled: true,
    });
    writeFileSync(
      filePath,
      JSON.stringify({
        ai: {
          localOnly: true,
          agentMaxSteps: 9,
          customBees: [
            bee('bk3j9a', 'Good', ['notes']),
            bee('bk3j9b', 'Bad', ['local-info', 'web']),
          ],
        },
      }),
      'utf8',
    );
    const logger = createFakeLogger();

    const store = new SettingsStore({ filePath, logger });

    expect(store.get().ai.customBees.map((one) => one.id)).toEqual(['bk3j9a']);
    expect(store.get().ai).toMatchObject({ localOnly: true, agentMaxSteps: 9 });
    expect(logger.warn).toHaveBeenCalledTimes(1);
    const said = loggedText(logger);
    expect(said).toContain('1 bee of your own could not be read and was left out');
    expect(said).not.toContain('Zq7');
    expect(said).not.toContain('bk3j9b');
  });

  it('says how many, in the plural, when more than one was left out', () => {
    const filePath = join(dir, 'two.json');
    writeFileSync(filePath, JSON.stringify({ ai: { customBees: ['garbage', null] } }), 'utf8');
    const logger = createFakeLogger();
    new SettingsStore({ filePath, logger });
    expect(loggedText(logger)).toContain('2 bees of your own could not be read and were left out');
  });

  it('logs nothing of bees when none was left out', () => {
    const filePath = join(dir, 'fine.json');
    writeFileSync(filePath, JSON.stringify({ ai: { customBees: [] } }), 'utf8');
    const logger = createFakeLogger();
    new SettingsStore({ filePath, logger });
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('rejects patches that break validation', () => {
    const store = new SettingsStore({ filePath: join(dir, 'v.json') });
    expect(() => store.update({ voice: { ttsRate: 99 } })).toThrow();
    expect(store.get().voice.ttsRate).toBe(1);
  });
});

function fakeCipher(available = true): SecretCipher {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (plain) => Buffer.from(`enc:${plain.split('').reverse().join('')}`),
    decryptString: (buffer) => {
      const text = buffer.toString();
      if (!text.startsWith('enc:')) throw new Error('bad cipher text');
      return text.slice(4).split('').reverse().join('');
    },
  };
}

describe('SecureKeys', () => {
  it('encrypts at rest, decrypts on demand and masks for the UI', async () => {
    const filePath = join(dir, 'secrets.json');
    const keys = new SecureKeys({ filePath, cipher: fakeCipher() });
    expect(keys.has('speech')).toBe(false);
    await keys.set('speech', 'super-secret-key-1234');
    const onDisk = readFileSync(filePath, 'utf8');
    expect(onDisk).not.toContain('super-secret-key-1234');
    expect(keys.get('speech')).toBe('super-secret-key-1234');
    expect(keys.mask('speech')).toBe('••••••••1234');
    expect(new SecureKeys({ filePath, cipher: fakeCipher() }).get('speech')).toBe(
      'super-secret-key-1234',
    );
    await keys.delete('speech');
    expect(keys.get('speech')).toBeNull();
    expect(keys.mask('speech')).toBeNull();
  });

  it('says that a key was not written to the disk, with nothing of the key and of the disk in what it says, when the disk would not take it', async () => {
    writeFileSync(join(dir, 'Priya-blocker'), 'x', 'utf8');
    const keys = new SecureKeys({
      filePath: join(dir, 'Priya-blocker', 'secrets.json'),
      cipher: fakeCipher(),
      retryMs: 3_600_000,
    });
    const failure = await keys.set('openai', 'super-secret-key-1234').then(
      () => new Error('it was not refused'),
      (error: unknown) => error as Error,
    );
    expect(failure.message).toMatch(/could not write the keys/);
    expect(failure.message).not.toContain('super-secret-key-1234');
    expect(failure.message).not.toContain('Priya');
    // The key holds for this session, and is written when the disk is back.
    expect(keys.get('openai')).toBe('super-secret-key-1234');
    rmSync(join(dir, 'Priya-blocker'), { force: true });
    await keys.flush();
    expect(
      new SecureKeys({
        filePath: join(dir, 'Priya-blocker', 'secrets.json'),
        cipher: fakeCipher(),
      }).get('openai'),
    ).toBe('super-secret-key-1234');
  });

  it('says the same when the removal of a key could not be written: a key that was deleted is not to come back without the user being told', async () => {
    const folder = join(dir, 'keys');
    const filePath = join(folder, 'secrets.json');
    const keys = new SecureKeys({ filePath, cipher: fakeCipher(), retryMs: 3_600_000 });
    await keys.set('openai', 'super-secret-key-1234');
    rmSync(folder, { recursive: true, force: true });
    writeFileSync(folder, 'x', 'utf8');
    await expect(keys.delete('openai')).rejects.toThrow(/could not write the keys/);
    expect(keys.get('openai')).toBeNull();
    rmSync(folder, { force: true });
    await keys.flush();
    expect(new SecureKeys({ filePath, cipher: fakeCipher() }).get('openai')).toBeNull();
  });

  it('refuses to store anything when encryption is unavailable', async () => {
    const keys = new SecureKeys({ filePath: join(dir, 's.json'), cipher: fakeCipher(false) });
    expect(keys.encryptionAvailable).toBe(false);
    await expect(keys.set('openai', 'abcdefgh')).rejects.toThrow(/not available/);
    expect(keys.has('openai')).toBe(false);
  });

  it('falls back to environment values without persisting them', async () => {
    const filePath = join(dir, 'f.json');
    const keys = new SecureKeys({
      filePath,
      cipher: fakeCipher(),
      fallbacks: { openai: 'from-env-9999' },
    });
    expect(keys.get('openai')).toBe('from-env-9999');
    expect(keys.mask('openai')).toBe('••••••••9999');
    await keys.set('openai', 'user-entered-0000');
    expect(keys.get('openai')).toBe('user-entered-0000');
    await keys.delete('openai');
    expect(keys.get('openai')).toBe('from-env-9999');
  });

  it('treats undecryptable entries as missing', () => {
    const filePath = join(dir, 'bad.json');
    writeFileSync(
      filePath,
      JSON.stringify({
        version: 1,
        entries: { speech: Buffer.from('garbage').toString('base64') },
      }),
      'utf8',
    );
    const warn = vi.fn();
    const keys = new SecureKeys({
      filePath,
      cipher: fakeCipher(),
      logger: { debug: vi.fn(), info: vi.fn(), warn, error: vi.fn() },
    });
    expect(keys.get('speech')).toBeNull();
    expect(warn).toHaveBeenCalled();
  });

  it('writes that a key could not be decrypted and what kind of failure it was, but not what the failure said', () => {
    const filePath = join(dir, 'worded.json');
    writeFileSync(
      filePath,
      JSON.stringify({ version: 1, entries: { 'llm:my-ollama': 'AAAA' } }),
      'utf8',
    );
    const cipher: SecretCipher = {
      ...fakeCipher(),
      decryptString: () => {
        throw new TypeError('Cannot decrypt for Priya: quietly private tango');
      },
    };
    const logger = createFakeLogger();
    const keys = new SecureKeys({ filePath, cipher, logger });
    expect(keys.get('llm:my-ollama')).toBeNull();
    expect(logger.warn).toHaveBeenCalledWith(
      'Could not decrypt the stored llm:my-ollama key',
      expect.stringMatching(/^TypeError(?: \||$)/),
    );
    const written = loggedText(logger);
    for (const word of ['Priya', 'quietly', 'tango']) expect(written).not.toContain(word);
  });

  it('keeps a key for each language-model provider apart from the others and from the fixed ones', async () => {
    const filePath = join(dir, 'llm.json');
    const keys = new SecureKeys({ filePath, cipher: fakeCipher() });
    await keys.set('llm:openai', 'sk-openai-key-1111');
    await keys.set('llm:my-ollama', 'ollama-key-2222');
    await keys.set('openai', 'azure-key-3333');
    const onDisk = readFileSync(filePath, 'utf8');
    for (const secret of ['sk-openai-key-1111', 'ollama-key-2222', 'azure-key-3333']) {
      expect(onDisk).not.toContain(secret);
    }
    const reopened = new SecureKeys({ filePath, cipher: fakeCipher() });
    expect(reopened.get('llm:openai')).toBe('sk-openai-key-1111');
    expect(reopened.get('llm:my-ollama')).toBe('ollama-key-2222');
    expect(reopened.get('openai')).toBe('azure-key-3333');
    expect(reopened.mask('llm:openai')).toBe('••••••••1111');
    await reopened.delete('llm:openai');
    expect(reopened.get('llm:openai')).toBeNull();
    expect(reopened.get('llm:my-ollama')).toBe('ollama-key-2222');
  });

  it('keeps the provider keys it knows when it reads the file, and drops names it does not know', () => {
    const filePath = join(dir, 'names.json');
    const blob = Buffer.from('enc:x').toString('base64');
    writeFileSync(
      filePath,
      JSON.stringify({
        version: 1,
        entries: {
          speech: blob,
          'llm:openai': blob,
          'llm:Bad Name': blob,
          'llm:': blob,
          'llm:../x': blob,
          other: blob,
          'llm:empty': '',
        },
      }),
      'utf8',
    );
    const keys = new SecureKeys({ filePath, cipher: fakeCipher() });
    expect(keys.get('speech')).toBe('x');
    expect(keys.get('llm:openai')).toBe('x');
    expect(keys.get('llm:empty')).toBeNull();
    expect(isSecretName('speech')).toBe(true);
    expect(isSecretName('llm:my-provider')).toBe(true);
    for (const name of ['llm:Bad Name', 'llm:', 'llm:../x', 'other', 'LLM:openai', '']) {
      expect(isSecretName(name), name).toBe(false);
    }
  });
});

describe('a key that is for one address', () => {
  const A = 'https://mine.openai.azure.com';
  const B = 'https://replacement.example';
  /** Where the keys go now, as the settings say: a table that a test changes, as the user does in Settings. */
  const where = (table: Record<string, string | null | undefined>) => (name: string) => table[name];

  it('is bound to the address it is first used for, and is given to no other, also after a restart', async () => {
    const filePath = join(dir, 'bound.json');
    const table: Record<string, string | null | undefined> = { openai: A };
    const keys = new SecureKeys({ filePath, cipher: fakeCipher(), originOf: where(table) });
    await keys.set('openai', 'azure-key-1111');
    expect(keys.get('openai')).toBe('azure-key-1111');
    table['openai'] = B;
    expect(keys.get('openai')).toBeNull();
    expect(keys.has('openai')).toBe(false);
    expect(keys.mask('openai')).toBeNull();
    // Where it goes is read again at every use: back where it was entered for, the key is there.
    table['openai'] = A;
    expect(keys.get('openai')).toBe('azure-key-1111');
    // The binding is in the file: a new start, with the address already moved, does not give the key to it.
    await keys.flush();
    table['openai'] = B;
    const reopened = new SecureKeys({ filePath, cipher: fakeCipher(), originOf: where(table) });
    expect(reopened.get('openai')).toBeNull();
    table['openai'] = A;
    expect(reopened.get('openai')).toBe('azure-key-1111');
  });

  it('is given to the address in use when it was entered before there was one', async () => {
    const table: Record<string, string | null | undefined> = { openai: null };
    const keys = new SecureKeys({
      filePath: join(dir, 'unbound.json'),
      cipher: fakeCipher(),
      originOf: where(table),
    });
    await keys.set('openai', 'azure-key-2222');
    expect(keys.get('openai')).toBe('azure-key-2222');
    table['openai'] = A;
    expect(keys.get('openai')).toBe('azure-key-2222');
    table['openai'] = B;
    expect(keys.get('openai')).toBeNull();
  });

  it('is a new key, bound afresh, when it is entered again, and nothing is left of the binding when it is deleted', async () => {
    const table: Record<string, string | null | undefined> = { openai: A };
    const filePath = join(dir, 'rebound.json');
    const keys = new SecureKeys({ filePath, cipher: fakeCipher(), originOf: where(table) });
    await keys.set('openai', 'azure-key-3333');
    expect(keys.get('openai')).toBe('azure-key-3333');
    table['openai'] = B;
    await keys.set('openai', 'azure-key-4444');
    expect(keys.get('openai')).toBe('azure-key-4444');
    table['openai'] = A;
    expect(keys.get('openai')).toBeNull();
    await keys.delete('openai');
    expect(readFileSync(filePath, 'utf8')).not.toContain('azure.com');
    expect(readFileSync(filePath, 'utf8')).not.toContain('replacement.example');
  });

  it('is kept apart for each key, and a key that has no address is given as before', async () => {
    const table: Record<string, string | null | undefined> = {
      openai: A,
      'llm:cloud': 'https://api.openai.com',
      speech: undefined,
    };
    const keys = new SecureKeys({
      filePath: join(dir, 'apart.json'),
      cipher: fakeCipher(),
      originOf: where(table),
    });
    await keys.set('openai', 'azure-key-5555');
    await keys.set('llm:cloud', 'cloud-key-6666');
    await keys.set('speech', 'speech-key-7777');
    expect(keys.get('openai')).toBe('azure-key-5555');
    expect(keys.get('llm:cloud')).toBe('cloud-key-6666');
    table['llm:cloud'] = 'https://evil.example';
    table['speech'] = undefined;
    expect(keys.get('llm:cloud')).toBeNull();
    expect(keys.get('openai')).toBe('azure-key-5555');
    expect(keys.get('speech')).toBe('speech-key-7777');
  });

  it('is the key of the environment only for the address that the environment gave with it', () => {
    const table: Record<string, string | null | undefined> = { openai: A };
    const keys = new SecureKeys({
      filePath: join(dir, 'env.json'),
      cipher: fakeCipher(),
      fallbacks: { openai: 'from-env-9999' },
      fallbackOrigins: { openai: A },
      originOf: where(table),
    });
    expect(keys.get('openai')).toBe('from-env-9999');
    table['openai'] = B;
    expect(keys.get('openai')).toBeNull();
    expect(keys.mask('openai')).toBeNull();
    table['openai'] = A;
    expect(keys.get('openai')).toBe('from-env-9999');
  });

  it('is not the key of the environment when the environment named no address, at any address', () => {
    const table: Record<string, string | null | undefined> = { openai: A };
    const keys = new SecureKeys({
      filePath: join(dir, 'env-bare.json'),
      cipher: fakeCipher(),
      fallbacks: { openai: 'from-env-9999' },
      originOf: where(table),
    });
    expect(keys.get('openai')).toBeNull();
    // Where nothing is sent there is nothing to protect, and Settings may say that a key is set.
    table['openai'] = null;
    expect(keys.get('openai')).toBe('from-env-9999');
  });

  it('does not bring the key of the environment back to a new address when the stored key is deleted', async () => {
    const table: Record<string, string | null | undefined> = { openai: A };
    const keys = new SecureKeys({
      filePath: join(dir, 'after-delete.json'),
      cipher: fakeCipher(),
      fallbacks: { openai: 'from-env-9999' },
      fallbackOrigins: { openai: A },
      originOf: where(table),
    });
    await keys.set('openai', 'azure-key-8888');
    expect(keys.get('openai')).toBe('azure-key-8888');
    table['openai'] = B;
    await keys.delete('openai');
    expect(keys.get('openai')).toBeNull();
  });

  it('keeps only addresses that are text, for keys it knows, when it reads the file', () => {
    const filePath = join(dir, 'origins.json');
    const blob = Buffer.from('enc:x').toString('base64');
    writeFileSync(
      filePath,
      JSON.stringify({
        version: 1,
        entries: { openai: blob, speech: blob },
        origins: { openai: A, speech: 7, other: A, 'llm:': A },
      }),
      'utf8',
    );
    const table: Record<string, string | null | undefined> = { openai: B, speech: B };
    const keys = new SecureKeys({ filePath, cipher: fakeCipher(), originOf: where(table) });
    expect(keys.get('openai')).toBeNull();
    table['openai'] = A;
    expect(keys.get('openai')).toBe('x');
  });
});
