import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { MemoryFile } from '@main/memory/memoryFile';
import {
  MemoryWriteError,
  type MemoryCipher,
  type MemoryFileName,
  type MemoryFiles,
  type MemoryLoad,
} from '@main/memory/ports';
import { MEMORY_LIMITS, type MemoryItem } from '@shared/memory/types';
import { propertyAsync, Random } from '../../support/property';

const NOW = 1_700_000_000_000;

function item(n: number, overrides: Partial<MemoryItem> = {}): MemoryItem {
  return {
    id: `item-${String(n).padStart(6, '0')}`,
    version: 1,
    kind: 'note',
    text: `I like the number ${n}`,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

const utf8 = (value: string): Uint8Array => new TextEncoder().encode(value);
const asText = (bytes: Uint8Array): string => Buffer.from(bytes).toString('utf8');

function raise(reason: unknown): never {
  throw reason;
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('It was not refused.');
}

function raised(action: () => unknown): unknown {
  try {
    action();
  } catch (error) {
    return error;
  }
  throw new Error('It did not throw.');
}

/** Lets everything that can run without a timer run: all that waits on a promise that is already settled. */
const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

interface Gate {
  promise: Promise<void>;
  open: () => void;
}

function gate(): Gate {
  let open: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

/**
 * A cipher that can be switched off, and that gives back only what it sealed. What it seals is not readable (each byte is changed and
 * written in hex) and begins with a mark that is not ASCII, so that a file written in another encoding is not read back as it was.
 */
class FakeCipher implements MemoryCipher {
  cannotSeal = false;
  cannotOpen = false;
  readonly calls: Array<{ op: 'seal' | 'open'; text: string }> = [];

  seal(text: string): string {
    this.calls.push({ op: 'seal', text });
    if (this.cannotSeal) throw new Error('sealing is not available');
    const hex = [...Buffer.from(text, 'utf8')]
      .map((byte) => (byte ^ 0x5a).toString(16).padStart(2, '0'))
      .join('');
    return `sealed€${hex}`;
  }

  open(sealed: string): string {
    this.calls.push({ op: 'open', text: sealed });
    if (this.cannotOpen) throw new Error('sealed for another user');
    const match = /^sealed€((?:[0-9a-f]{2})*)$/.exec(sealed);
    if (match === null) throw new Error('not a sealed text');
    const pairs = (match[1] ?? '').match(/[0-9a-f]{2}/g) ?? [];
    return Buffer.from(pairs.map((pair) => parseInt(pair, 16) ^ 0x5a)).toString('utf8');
  }
}

/** What the next write of a file does: it puts the file in place, fails before that, fails after it, or waits to be let go on. */
type Plan = 'ok' | { fail: Error } | { replaceThenFail: Error } | { wait: Promise<void> };

/** A folder in memory whose reads and writes can fail, wait, or stop half way. */
class FakeFiles implements MemoryFiles {
  readonly stored = new Map<MemoryFileName, Uint8Array>();
  readonly aside: Array<Map<MemoryFileName, Uint8Array>> = [];
  readonly log: string[] = [];
  readonly readFails = new Map<MemoryFileName, unknown>();
  staleError: unknown = null;
  moveAsideError: unknown = null;
  staleCalls = 0;
  /** The files whose write asked whether it may put the file in place, in the order of the questions. */
  readonly asked: MemoryFileName[] = [];
  active = 0;
  maxActive = 0;
  private readonly plans = new Map<MemoryFileName, Plan[]>();

  plan(name: MemoryFileName, ...next: Plan[]): void {
    this.plans.set(name, [...(this.plans.get(name) ?? []), ...next]);
  }

  read(name: MemoryFileName): Uint8Array | null {
    this.log.push(`read ${name}`);
    if (this.readFails.has(name)) throw this.readFails.get(name);
    const bytes = this.stored.get(name);
    return bytes === undefined ? null : new Uint8Array(bytes);
  }

  async write(name: MemoryFileName, data: Uint8Array, mayReplace?: () => boolean): Promise<void> {
    this.log.push(`write ${name}`);
    this.active += 1;
    this.maxActive = Math.max(this.maxActive, this.active);
    try {
      // As the disk adapter does: the one who writes is asked right before the file is put in place, and a no puts nothing in place.
      this.asked.push(name);
      if (mayReplace?.() === false) {
        throw new MemoryWriteError('refused', `${name} was not put in place`);
      }
      const plan = this.plans.get(name)?.shift() ?? 'ok';
      const replace = (): void => {
        this.stored.set(name, new Uint8Array(data));
        this.log.push(`replaced ${name}`);
      };
      if (plan === 'ok') replace();
      else if ('fail' in plan) throw plan.fail;
      else if ('replaceThenFail' in plan) {
        replace();
        throw plan.replaceThenFail;
      } else {
        await plan.wait;
        replace();
      }
    } finally {
      this.active -= 1;
    }
  }

  moveAside(): void {
    this.log.push('moveAside');
    if (this.moveAsideError !== null) raise(this.moveAsideError);
    this.aside.push(new Map(this.stored));
    this.stored.clear();
  }

  removeStale(): void {
    this.log.push('removeStale');
    this.staleCalls += 1;
    if (this.staleError !== null) raise(this.staleError);
  }

  writes(): string[] {
    return this.log.filter((line) => line.startsWith('write ') || line.startsWith('replaced '));
  }

  reads(): number {
    return this.log.filter((line) => line.startsWith('read ')).length;
  }
}

/** What the file asked of its source of random bytes and what it was given: the same bytes for the same seed. */
class Draws {
  readonly sizes: number[] = [];
  readonly made: Uint8Array[] = [];
  private readonly numbers: Random;

  constructor(seed: number) {
    this.numbers = new Random(seed);
  }

  readonly random = (count: number): Uint8Array => {
    const bytes = Uint8Array.from({ length: count }, () => this.numbers.int(0, 255));
    this.sizes.push(count);
    this.made.push(bytes);
    return bytes;
  };

  keys(): Uint8Array[] {
    return this.made.filter((bytes) => bytes.length === 32);
  }

  nonces(): Uint8Array[] {
    return this.made.filter((bytes) => bytes.length === 12);
  }
}

function world(seed = 1) {
  const files = new FakeFiles();
  const cipher = new FakeCipher();
  const draws = new Draws(seed);
  /** A new file over the same folder: what a restart of the app does. */
  const open = (): MemoryFile => new MemoryFile({ files, cipher, random: draws.random });
  return { files, cipher, draws, open, file: open() };
}

type World = ReturnType<typeof world>;

async function committed(items: MemoryItem[], seed = 1): Promise<World> {
  const made = world(seed);
  await made.file.commit(items);
  return made;
}

// What follows reads and makes files of the memory with node:crypto alone: an oracle of the format that does not use the code.

const MAGIC = Buffer.from([0x42, 0x4b, 0x4d, 0x45, 0x4d]);
const HEADER = Buffer.concat([MAGIC, Buffer.from([1])]);
const HEADER_OF_VERSION_2 = Buffer.concat([MAGIC, Buffer.from([2])]);

function keyOf(made: World): Buffer {
  const sealed = made.files.stored.get('memory.key');
  if (sealed === undefined) throw new Error('There is no key.');
  return Buffer.from(new FakeCipher().open(asText(sealed)), 'base64');
}

function binOf(made: World): Buffer {
  const bin = made.files.stored.get('memory.bin');
  if (bin === undefined) throw new Error('There is no memory.');
  return Buffer.from(bin);
}

function decrypt(bin: Buffer, key: Buffer, aad: Buffer = bin.subarray(0, 6)): unknown {
  const decipher = createDecipheriv('aes-256-gcm', key, bin.subarray(6, 18), { authTagLength: 16 });
  decipher.setAAD(aad);
  decipher.setAuthTag(bin.subarray(bin.length - 16));
  const plain = Buffer.concat([
    decipher.update(bin.subarray(18, bin.length - 16)),
    decipher.final(),
  ]);
  return JSON.parse(plain.toString('utf8'));
}

function craft(key: Buffer, plain: string | Buffer, aad: Buffer | null = HEADER): Buffer {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce, { authTagLength: 16 });
  if (aad !== null) cipher.setAAD(aad);
  const body = Buffer.concat([
    cipher.update(typeof plain === 'string' ? Buffer.from(plain, 'utf8') : plain),
    cipher.final(),
  ]);
  return Buffer.concat([HEADER, nonce, body, cipher.getAuthTag()]);
}

const content = (items: unknown): string => JSON.stringify({ version: 1, items });

function put(made: World, bin: Buffer): void {
  made.files.stored.set('memory.bin', new Uint8Array(bin));
}

function flipped(bin: Buffer, at: number, bit = 0): Buffer {
  const copy = Buffer.from(bin);
  copy[at] = (copy[at] ?? 0) ^ (1 << bit);
  return copy;
}

function snapshot(stored: Map<MemoryFileName, Uint8Array>): Record<string, string> {
  return Object.fromEntries(
    [...stored].map(([name, bytes]) => [name, Buffer.from(bytes).toString('hex')]),
  );
}

/** Items that the file holds in exactly this many bytes of JSON: a letter with an accent takes two, a plain one takes one. */
function itemsOfBytes(target: number): MemoryItem[] {
  const full = (n: number): MemoryItem => item(n, { text: 'é'.repeat(MEMORY_LIMITS.textChars) });
  const each = Buffer.byteLength(JSON.stringify(full(0))) + 1;
  const count = Math.ceil((target - Buffer.byteLength(content([])) + 1) / each);
  const items = Array.from({ length: count }, (_unused, n) => full(n));
  let excess = Buffer.byteLength(content(items)) - target;
  for (const one of items) {
    if (excess <= 0) break;
    const plain = Math.min(excess, MEMORY_LIMITS.textChars);
    one.text = 'e'.repeat(plain) + 'é'.repeat(MEMORY_LIMITS.textChars - plain);
    excess -= plain;
  }
  return items;
}

describe('MemoryFile', () => {
  describe('the sealed file', () => {
    it('begins with BKMEM and the version, then the nonce, the ciphertext and the tag of AES-256-GCM', async () => {
      const items = [
        item(1),
        item(2, { kind: 'preference', key: 'default_browser', value: 'Edge' }),
      ];
      const made = await committed(items);
      const bin = binOf(made);
      expect(bin.subarray(0, 6)).toEqual(Buffer.from([0x42, 0x4b, 0x4d, 0x45, 0x4d, 0x01]));
      expect(bin.length).toBe(6 + 12 + Buffer.byteLength(content(items)) + 16);
      expect(bin.subarray(6, 18)).toEqual(Buffer.from(made.draws.nonces()[0] ?? []));
      expect(decrypt(bin, keyOf(made))).toEqual({ version: 1, items });
    });

    it('authenticates the header: the file does not open with other associated data, or with none', async () => {
      const made = await committed([item(1)]);
      const bin = binOf(made);
      expect(() => decrypt(bin, keyOf(made), HEADER_OF_VERSION_2)).toThrow();
      expect(() => decrypt(bin, keyOf(made), Buffer.alloc(0))).toThrow();
      expect(decrypt(bin, keyOf(made), HEADER)).toEqual({ version: 1, items: [item(1)] });
    });

    it('keeps the key as the base64 of 32 random bytes, sealed, and written as UTF-8', async () => {
      const made = await committed([item(1)]);
      const keys = made.draws.keys();
      expect(keys).toHaveLength(1);
      const base64 = Buffer.from(keys[0] ?? []).toString('base64');
      expect(made.cipher.calls.filter((call) => call.op === 'seal')).toEqual([
        { op: 'seal', text: base64 },
      ]);
      expect(asText(made.files.stored.get('memory.key') ?? new Uint8Array())).toBe(
        new FakeCipher().seal(base64),
      );
      expect(keyOf(made)).toEqual(Buffer.from(keys[0] ?? []));
    });

    it('puts the key in place, and waits for it, before it writes the memory', async () => {
      const made = world();
      const slow = gate();
      made.files.plan('memory.key', { wait: slow.promise });
      const done = made.file.commit([item(1)]);
      await flush();
      expect(made.files.log).toContain('write memory.key');
      expect(made.files.log).not.toContain('write memory.bin');
      slow.open();
      await done;
      expect(made.files.writes()).toEqual([
        'write memory.key',
        'replaced memory.key',
        'write memory.bin',
        'replaced memory.bin',
      ]);
    });

    it('uses a new nonce at every commit, also of the same memory', async () => {
      const made = world();
      const seen = new Set<string>();
      for (let count = 0; count < 300; count += 1) {
        await made.file.commit([item(1)]);
        seen.add(binOf(made).subarray(6, 18).toString('hex'));
      }
      expect(seen.size).toBe(300);
      expect(made.draws.nonces()).toHaveLength(300);
    });

    it('keeps the memory of every commit under the one key', async () => {
      const made = world();
      for (let count = 1; count <= 5; count += 1) {
        await made.file.commit([item(count)]);
        expect(decrypt(binOf(made), keyOf(made))).toEqual({ version: 1, items: [item(count)] });
      }
      expect(made.draws.keys()).toHaveLength(1);
    });

    it('lets neither the memory nor the key reach a file as plain text', async () => {
      const words = 'the quick brown owl keeps a hive';
      const items = [item(1, { text: words, key: 'default_browser', value: 'Edge' })];
      const made = await committed(items);
      const key = Buffer.from(made.draws.keys()[0] ?? []);
      for (const name of ['memory.key', 'memory.bin'] as const) {
        const bytes = Buffer.from(made.files.stored.get(name) ?? []);
        for (const secret of [words, 'default_browser', 'Edge', items[0]?.id ?? '', '"items"']) {
          expect(bytes.includes(Buffer.from(secret)), `${name} holds ${secret}`).toBe(false);
        }
        expect(bytes.includes(key), `${name} holds the key`).toBe(false);
        expect(bytes.includes(Buffer.from(key.toString('base64'))), `${name} holds the key`).toBe(
          false,
        );
      }
    });
  });

  describe('load', () => {
    it('finds nothing when there are no files, after it removed what a cut-off write left behind', () => {
      const made = world();
      expect(made.file.load()).toEqual({ state: 'absent' });
      expect(made.files.log[0]).toBe('removeStale');
      expect(made.files.log).toContain('read memory.key');
      expect(made.files.log).toContain('read memory.bin');
    });

    it('gives back what was committed, to a new file over the same folder', async () => {
      const items = [
        item(1),
        item(2, { kind: 'preference', key: 'default_browser', value: 'Edge', version: 3 }),
        item(3, { text: 'tea, é, ß, \u{1f41d} and א' }),
      ];
      const made = await committed(items);
      expect(made.open().load()).toEqual({ state: 'ready', items });
    });

    it('reads the files again at every load, and gives what they hold now', async () => {
      const made = await committed([item(1)]);
      const again = made.open();
      expect(again.load()).toEqual({ state: 'ready', items: [item(1)] });
      await made.open().commit([item(2)]);
      expect(again.load()).toEqual({ state: 'ready', items: [item(2)] });
    });

    it('finds nothing, and reuses the key at the next commit, when there is a key that opens and no memory', async () => {
      const made = await committed([item(1)]);
      made.files.stored.delete('memory.bin');
      const again = made.open();
      expect(again.load()).toEqual({ state: 'absent' });
      const keyBefore = snapshot(made.files.stored)['memory.key'];
      await again.commit([item(2)]);
      expect(made.draws.keys()).toHaveLength(1);
      expect(snapshot(made.files.stored)['memory.key']).toBe(keyBefore);
      expect(decrypt(binOf(made), keyOf(made))).toEqual({ version: 1, items: [item(2)] });
    });

    it('is locked when there is a key that cannot be opened and no memory, and keeps that key', async () => {
      const made = await committed([item(1)]);
      made.files.stored.delete('memory.bin');
      made.cipher.cannotOpen = true;
      const again = made.open();
      const before = snapshot(made.files.stored);
      expect(again.load()).toEqual({ state: 'locked' });
      expect(await rejection(again.commit([item(2)]))).toMatchObject({
        kind: 'io',
        message: 'not open',
      });
      expect(snapshot(made.files.stored)).toEqual(before);
    });

    it('is locked when there is a memory and no key, and a commit does not make a key over it', async () => {
      const made = await committed([item(1)]);
      made.files.stored.delete('memory.key');
      const again = made.open();
      const before = snapshot(made.files.stored);
      const keys = made.draws.keys().length;
      expect(again.load()).toEqual({ state: 'locked' });
      expect(await rejection(again.commit([item(2)]))).toMatchObject({ message: 'not open' });
      expect(snapshot(made.files.stored)).toEqual(before);
      expect(made.draws.keys()).toHaveLength(keys);
    });

    it('is locked when there is a memory and the key cannot be opened', async () => {
      const made = await committed([item(1)]);
      made.cipher.cannotOpen = true;
      expect(made.open().load()).toEqual({ state: 'locked' });
    });

    it('is locked, and not damaged, when the key file is no sealed text at all', async () => {
      const made = await committed([item(1)]);
      made.files.stored.set('memory.key', utf8('this is not a sealed text'));
      expect(made.open().load()).toEqual({ state: 'locked' });
    });

    it('is ready again when the key can be opened again', async () => {
      const made = await committed([item(1)]);
      made.cipher.cannotOpen = true;
      const again = made.open();
      expect(again.load()).toEqual({ state: 'locked' });
      made.cipher.cannotOpen = false;
      expect(again.load()).toEqual({ state: 'ready', items: [item(1)] });
    });

    it('is unavailable, and never absent or damaged, when a file cannot be read', async () => {
      const made = await committed([item(1)]);
      for (const name of ['memory.key', 'memory.bin'] as const) {
        made.files.readFails.set(name, new Error('sharing violation'));
        expect(made.open().load(), name).toEqual({ state: 'unavailable' });
        made.files.readFails.clear();
      }
      for (const name of ['memory.key', 'memory.bin'] as const) {
        const empty = world();
        empty.files.readFails.set(name, new Error('sharing violation'));
        expect(empty.file.load(), `${name} of no memory`).toEqual({ state: 'unavailable' });
      }
    });

    it('never throws, whatever the files and the cipher do', async () => {
      const made = await committed([item(1)]);
      made.files.staleError = 'a text, and no error';
      made.files.readFails.set('memory.bin', 42);
      expect(made.open().load()).toEqual({ state: 'unavailable' });
      made.files.readFails.clear();
      made.cipher.open = (): string => raise('a text, and no error');
      expect(made.open().load()).toEqual({ state: 'locked' });
      made.cipher.open = (): string => 42 as unknown as string;
      expect(made.open().load()).toEqual({ state: 'unavailable' });
    });

    it('removes what a cut-off write left behind once, when it is first asked for the memory', async () => {
      const made = world();
      expect(made.files.staleCalls).toBe(0);
      made.file.load();
      made.file.load();
      await made.file.commit([item(1)]);
      expect(made.files.staleCalls).toBe(1);
      made.open().load();
      expect(made.files.staleCalls).toBe(2);
    });

    it('removes it when the first thing asked is a commit', async () => {
      const made = world();
      await made.file.commit([item(1)]);
      expect(made.files.staleCalls).toBe(1);
      expect(made.files.log[0]).toBe('removeStale');
    });

    it('goes on when what was left behind cannot be removed', async () => {
      const made = world();
      made.files.staleError = new Error('in use');
      expect(made.file.load()).toEqual({ state: 'absent' });
      await made.file.commit([item(1)]);
      const other = world();
      other.files.staleError = new Error('in use');
      await other.file.commit([item(1)]);
      expect(other.open().load()).toEqual({ state: 'ready', items: [item(1)] });
    });

    // p5-code-review P1: what a cut-off write left behind holds an older memory, sealed with the key that is still in place: a leftover that could not be removed once (a program
    // has it open) was given up for the whole run, and what the user forgot stayed on the disk until the next start. It is tried again until it is gone.
    describe('a leftover that cannot be removed', () => {
      it('is tried again at the next look and at every write, until it is removed, and then it is not looked for again', async () => {
        const made = world();
        made.files.staleError = new Error('in use');
        made.file.load();
        expect(made.files.staleCalls).toBe(1);
        made.file.load();
        expect(made.files.staleCalls).toBe(2);
        await made.file.commit([item(1)]);
        expect(made.files.staleCalls).toBe(3);
        made.files.staleError = null;
        await made.file.commit([item(2)]);
        expect(made.files.staleCalls).toBe(4);
        made.file.load();
        await made.file.commit([item(3)]);
        expect(made.files.staleCalls).toBe(4);
      });

      it('is removed again before a write puts a file in place, so that what is written is not written beside it', async () => {
        const made = world();
        made.files.staleError = new Error('in use');
        made.file.load();
        made.files.staleError = null;
        await made.file.commit([item(1)]);
        const log = made.files.log;
        const second = log.indexOf('removeStale', log.indexOf('removeStale') + 1);
        expect(second).toBeGreaterThan(-1);
        expect(second).toBeLessThan(log.findIndex((line) => line.startsWith('write ')));
        expect(made.file.leftover()).toBe(false);
      });

      it('is looked for again after a write that failed, which may have left a file of its own that it could not remove', async () => {
        const made = world();
        await made.file.commit([item(1)]);
        expect(made.files.staleCalls).toBe(1);
        made.files.plan('memory.bin', { fail: new Error('disk full') });
        await rejection(made.file.commit([item(2)]));
        expect(made.files.staleCalls).toBe(1);
        await made.file.commit([item(2)]);
        expect(made.files.staleCalls).toBe(2);
        await made.file.commit([item(3)]);
        expect(made.files.staleCalls).toBe(2);
      });

      it('is told of, while it stands, by leftover(): false before anything was tried, true after a try that failed, false once it is removed', async () => {
        const made = world();
        expect(made.file.leftover()).toBe(false);
        made.files.staleError = new Error('in use');
        made.file.load();
        expect(made.file.leftover()).toBe(true);
        await made.file.commit([item(1)]);
        expect(made.file.leftover()).toBe(true);
        made.files.staleError = null;
        await made.file.commit([item(2)]);
        expect(made.file.leftover()).toBe(false);
      });

      it('is looked for in the new folder when the memory is started again', async () => {
        const made = await committed([item(1)]);
        made.files.staleError = new Error('in use');
        made.file.startFresh();
        made.file.load();
        expect(made.file.leftover()).toBe(true);
        made.files.staleError = null;
        made.file.load();
        expect(made.file.leftover()).toBe(false);
      });

      it('is no longer told of once the folder that held it is put aside, and is told of again if the new folder has one', () => {
        const made = world();
        made.files.staleError = new Error('in use');
        made.file.load();
        expect(made.file.leftover()).toBe(true);
        made.file.startFresh();
        expect(made.file.leftover()).toBe(false);
        made.file.load();
        expect(made.file.leftover()).toBe(true);
      });

      // c-cor 014445 F4 and c-wire 024704 F3 (P1): the store keeps what the file held, and a look at a memory that is kept does not read the file again, so the retry of the removal at
      // "every look" was never made for it. `retryCleanup` is that retry alone: it reads nothing, and what the file knows of the memory stays as it is.
      it('is tried again by retryCleanup alone, until it is removed, and nothing is read for it', () => {
        const made = world();
        made.files.staleError = new Error('in use');
        made.file.load();
        const reads = made.files.reads();
        made.file.retryCleanup();
        expect(made.files.staleCalls).toBe(2);
        expect(made.file.leftover()).toBe(true);
        made.files.staleError = null;
        made.file.retryCleanup();
        expect(made.files.staleCalls).toBe(3);
        expect(made.file.leftover()).toBe(false);
        expect(made.files.reads()).toBe(reads);
      });

      it('is not looked for again by retryCleanup once the folder is clean, so that a look at a memory that is kept costs the folder nothing', () => {
        const made = world();
        made.file.load();
        expect(made.files.staleCalls).toBe(1);
        made.file.retryCleanup();
        made.file.retryCleanup();
        expect(made.files.staleCalls).toBe(1);
      });

      it('is looked for by retryCleanup after a write that failed, which may have left a file of its own that it could not remove', async () => {
        const made = world();
        await made.file.commit([item(1)]);
        made.files.plan('memory.bin', { fail: new Error('disk full') });
        await rejection(made.file.commit([item(2)]));
        expect(made.files.staleCalls).toBe(1);
        const reads = made.files.reads();
        made.file.retryCleanup();
        expect(made.files.staleCalls).toBe(2);
        expect(made.files.reads()).toBe(reads);
      });
    });
  });

  describe('a file that is not what it should be', () => {
    async function damaged(change: (bin: Buffer) => Buffer): Promise<MemoryLoad> {
      const made = await committed([item(1), item(2)]);
      put(made, change(binOf(made)));
      return made.open().load();
    }

    it.each([0, 1, 2, 3, 4])(
      'is damaged as no memory when the byte %i of the magic changes',
      async (at) => {
        expect(await damaged((bin) => flipped(bin, at))).toEqual({
          state: 'damaged',
          reason: 'parse',
        });
      },
    );

    it.each([0, 2, 255])('is damaged as no memory when the version byte is %i', async (version) => {
      const load = await damaged((bin) => {
        const copy = Buffer.from(bin);
        copy[5] = version;
        return copy;
      });
      expect(load).toEqual({ state: 'damaged', reason: 'parse' });
    });

    it.each([
      ['the first byte of the nonce', 6],
      ['the last byte of the nonce', 17],
      ['the first byte of the ciphertext', 18],
    ])('is damaged in its tag when %s changes', async (_where, at) => {
      expect(await damaged((bin) => flipped(bin, at))).toEqual({ state: 'damaged', reason: 'tag' });
    });

    it('is damaged in its tag when the middle or the end of the ciphertext changes', async () => {
      const made = await committed([item(1), item(2)]);
      const bin = binOf(made);
      for (const at of [Math.floor(bin.length / 2), bin.length - 17]) {
        put(made, flipped(bin, at));
        expect(made.open().load(), `byte ${at}`).toEqual({ state: 'damaged', reason: 'tag' });
      }
    });

    it('is damaged in its tag when the first or the last byte of the tag changes', async () => {
      const made = await committed([item(1), item(2)]);
      const bin = binOf(made);
      for (const at of [bin.length - 16, bin.length - 1]) {
        put(made, flipped(bin, at));
        expect(made.open().load(), `byte ${at}`).toEqual({ state: 'damaged', reason: 'tag' });
      }
    });

    it('is damaged when any bit of any byte of it changes, as no memory in the header and in the tag elsewhere', async () => {
      const made = await committed([item(1)]);
      const bin = binOf(made);
      for (let at = 0; at < bin.length; at += 1) {
        for (const bit of [0, 7]) {
          put(made, flipped(bin, at, bit));
          expect(made.open().load(), `bit ${bit} of byte ${at}`).toEqual({
            state: 'damaged',
            reason: at < 6 ? 'parse' : 'tag',
          });
        }
      }
      put(made, bin);
      expect(made.open().load()).toEqual({ state: 'ready', items: [item(1)] });
    });

    it.each([
      ['one byte more', (bin: Buffer) => Buffer.concat([bin, Buffer.from([0])])],
      ['one byte less', (bin: Buffer) => bin.subarray(0, bin.length - 1)],
      ['half of its tag', (bin: Buffer) => bin.subarray(0, bin.length - 8)],
      ['the header, the nonce and half of a tag', (bin: Buffer) => bin.subarray(0, 6 + 12 + 8)],
      ['the header and the nonce', (bin: Buffer) => bin.subarray(0, 6 + 12)],
      ['the header', (bin: Buffer) => bin.subarray(0, 6)],
      ['nothing', () => Buffer.alloc(0)],
    ])('is damaged in its tag when it is cut or made longer: %s', async (_how, change) => {
      expect(await damaged(change)).toEqual({ state: 'damaged', reason: 'tag' });
    });

    it('is damaged in its tag when it was sealed with other associated data, or with none', async () => {
      const made = await committed([item(1)]);
      const key = keyOf(made);
      put(made, craft(key, content([item(1)]), HEADER_OF_VERSION_2));
      expect(made.open().load()).toEqual({ state: 'damaged', reason: 'tag' });
      put(made, craft(key, content([item(1)]), null));
      expect(made.open().load()).toEqual({ state: 'damaged', reason: 'tag' });
      put(made, craft(key, content([item(1)])));
      expect(made.open().load()).toEqual({ state: 'ready', items: [item(1)] });
    });

    it('is damaged in its tag when a valid memory is put with the key of another valid memory', async () => {
      const first = await committed([item(1)], 1);
      const second = await committed([item(2)], 2);
      expect(keyOf(first)).not.toEqual(keyOf(second));
      const keyOfFirst = first.files.stored.get('memory.key') ?? new Uint8Array();
      const keyOfSecond = second.files.stored.get('memory.key') ?? new Uint8Array();
      const swapped = world();
      swapped.files.stored.set('memory.key', keyOfSecond);
      put(swapped, binOf(first));
      expect(swapped.open().load()).toEqual({ state: 'damaged', reason: 'tag' });
      const other = world();
      other.files.stored.set('memory.key', keyOfFirst);
      put(other, binOf(second));
      expect(other.open().load()).toEqual({ state: 'damaged', reason: 'tag' });
      const same = world();
      same.files.stored.set('memory.key', keyOfFirst);
      put(same, binOf(first));
      expect(same.open().load()).toEqual({ state: 'ready', items: [item(1)] });
    });

    it('is damaged in its parse when what was sealed is no JSON, or is not strict UTF-8', async () => {
      const made = await committed([item(1)]);
      const key = keyOf(made);
      const valid = Buffer.from(content([item(1, { text: 'a-b' })]));
      const at = valid.indexOf('a-b');
      const cases: Array<[string, string | Buffer]> = [
        ['text that is no JSON', 'not json'],
        ['nothing', ''],
        ['JSON that stops', '{"version":1,"items":['],
        ['bytes that are neither UTF-8 nor JSON', Buffer.from([0xff, 0xfe, 0x7b])],
        [
          'a byte that is no UTF-8 inside a string of valid JSON',
          Buffer.concat([valid.subarray(0, at + 1), Buffer.from([0xff]), valid.subarray(at + 2)]),
        ],
        [
          'a byte order mark before valid JSON',
          Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), valid]),
        ],
      ];
      for (const [what, plain] of cases) {
        put(made, craft(key, plain));
        expect(made.open().load(), what).toEqual({ state: 'damaged', reason: 'parse' });
      }
      put(made, craft(key, valid));
      expect(made.open().load()).toEqual({ state: 'ready', items: [item(1, { text: 'a-b' })] });
    });

    it.each([
      ['a version that is not 1', { version: 2, items: [] }],
      ['no version', { items: [] }],
      ['no items', { version: 1 }],
      ['a field that is not known', { version: 1, items: [], more: true }],
      ['a memory with a field that is not known', { version: 1, items: [{ ...item(1), more: 1 }] }],
      ['a memory of two lines', { version: 1, items: [item(1, { text: 'one\ntwo' })] }],
      ['two memories with the same id', { version: 1, items: [item(1), item(1, { text: 'x' })] }],
      [
        'more than 500 memories',
        { version: 1, items: Array.from({ length: 501 }, (_unused, n) => item(n)) },
      ],
      ['a key without its value', { version: 1, items: [item(1, { key: 'default_browser' })] }],
      ['a list and no object', []],
      ['null', null],
    ])('is damaged in its schema when what was sealed has %s', async (_what, plain) => {
      const made = await committed([item(1)]);
      put(made, craft(keyOf(made), JSON.stringify(plain)));
      expect(made.open().load()).toEqual({ state: 'damaged', reason: 'schema' });
    });

    it('is damaged in its size when it is longer than the memory may be, even when it opens, and not when it is as long as may be', async () => {
      const made = await committed([item(1)]);
      const key = keyOf(made);
      const padded = (length: number): Buffer => craft(key, content([]).padEnd(length, ' '));
      const around = 6 + 12 + 16;
      const limit = MEMORY_LIMITS.fileBytes + 64;
      put(made, padded(limit - around + 1));
      expect(made.open().load()).toEqual({ state: 'damaged', reason: 'size' });
      put(made, padded(limit - around));
      expect(made.open().load()).toEqual({ state: 'ready', items: [] });
    });

    it('is damaged in its size, before anything else is looked at, when it is longer than that and is only noise', async () => {
      const made = await committed([item(1)]);
      put(made, randomBytes(MEMORY_LIMITS.fileBytes + 65));
      expect(made.open().load()).toEqual({ state: 'damaged', reason: 'size' });
      put(made, Buffer.concat([HEADER, randomBytes(MEMORY_LIMITS.fileBytes * 2)]));
      expect(made.open().load()).toEqual({ state: 'damaged', reason: 'size' });
    });

    const good = Buffer.alloc(32, 7).toString('base64');
    const edge = Buffer.alloc(32, 0xfb).toString('base64');
    const last = good.charAt(42);
    const lastGroup = `${good.slice(0, 42)}${String.fromCharCode(last.charCodeAt(0) + 1)}=`;

    it('has fixtures of keys that are what they are said to be', () => {
      expect(Buffer.from(good, 'base64')).toHaveLength(32);
      expect(Buffer.from(edge, 'base64')).toHaveLength(32);
      expect(edge).toMatch(/\+.*\//);
      expect(Buffer.from(lastGroup, 'base64')).toEqual(Buffer.from(good, 'base64'));
      expect(lastGroup).not.toBe(good);
    });

    it.each([
      ['no base64 at all', 'this is not a key'],
      ['nothing', ''],
      ['31 bytes', Buffer.alloc(31, 7).toString('base64')],
      ['33 bytes', Buffer.alloc(33, 7).toString('base64')],
      ['32 bytes and a line end', `${good}\n`],
      ['32 bytes and a space before them', ` ${good}`],
      ['32 bytes with a line end in the middle', `${good.slice(0, 20)}\n${good.slice(20)}`],
      ['32 bytes without the padding', good.slice(0, 43)],
      ['32 bytes in the alphabet of addresses', edge.replace(/\+/g, '-').replace(/\//g, '_')],
      ['32 bytes whose last group says more than it holds', lastGroup],
    ])(
      'is damaged in its key when the key that opens is %s, with a memory or without',
      async (_what, plain) => {
        for (const withMemory of [true, false]) {
          const made = await committed([item(1)]);
          made.files.stored.set('memory.key', utf8(new FakeCipher().seal(plain)));
          if (!withMemory) made.files.stored.delete('memory.bin');
          expect(made.open().load(), String(withMemory)).toEqual({
            state: 'damaged',
            reason: 'key',
          });
        }
      },
    );

    it('takes a key of 32 bytes in the alphabet of the standard, with the signs that addresses do not have', () => {
      const made = world();
      made.files.stored.set('memory.key', utf8(new FakeCipher().seal(edge)));
      put(made, craft(Buffer.alloc(32, 0xfb), content([item(1)])));
      expect(made.open().load()).toEqual({ state: 'ready', items: [item(1)] });
    });
  });

  describe('commit', () => {
    it('looks at the files itself when nothing was asked of the memory before, and only then', async () => {
      const made = world();
      await made.file.commit([item(1)]);
      const reads = made.files.reads();
      expect(reads).toBeGreaterThan(0);
      await made.file.commit([item(2)]);
      await made.file.commit([item(3)]);
      expect(made.files.reads()).toBe(reads);
      const asked = world();
      asked.file.load();
      const before = asked.files.reads();
      await asked.file.commit([item(1)]);
      expect(asked.files.reads()).toBe(before);
    });

    it('replaces the memory under the key that is there, and does not make a key again', async () => {
      const made = await committed([item(1)]);
      const key = snapshot(made.files.stored)['memory.key'];
      await made.open().commit([item(1), item(2)]);
      expect(made.draws.keys()).toHaveLength(1);
      expect(snapshot(made.files.stored)['memory.key']).toBe(key);
      expect(decrypt(binOf(made), keyOf(made))).toEqual({ version: 1, items: [item(1), item(2)] });
    });

    it('commits no memory at all as an empty memory', async () => {
      const made = await committed([]);
      expect(made.open().load()).toEqual({ state: 'ready', items: [] });
    });

    describe('a memory that is not valid', () => {
      const wrong: Array<[string, unknown[]]> = [
        ['a memory of two lines', [item(1, { text: 'zebra\nzebra' })]],
        ['a memory with no text', [item(1, { text: '' })]],
        ['a memory with a space at its end', [item(1, { text: 'zebra ' })]],
        ['a memory that is too long', [item(1, { text: 'zebra'.repeat(61) })]],
        ['two memories with the same id', [item(1), item(1)]],
        ['more than 500 memories', Array.from({ length: 501 }, (_unused, n) => item(n))],
        ['a memory with a field that is not known', [{ ...item(1), more: 1 }]],
        ['a key without its value', [item(1, { key: 'default_browser' })]],
        ['an id that is no id', [item(1, { id: 'no' })]],
        ['a version of 0', [item(1, { version: 0 })]],
      ];

      it.each(wrong)(
        'refuses %s before it reads, seals or writes anything',
        async (_what, items) => {
          const made = world();
          const error = await rejection(made.file.commit(items as MemoryItem[]));
          expect(error).toBeInstanceOf(MemoryWriteError);
          expect(error).toMatchObject({ kind: 'io' });
          expect((error as Error).message).not.toMatch(/zebra|number/);
          expect(made.files.log).toEqual([]);
          expect(made.draws.sizes).toEqual([]);
          expect(made.cipher.calls).toEqual([]);
        },
      );

      it('leaves the files as they were when it refuses, and the next commit is written', async () => {
        const made = await committed([item(1)]);
        const before = snapshot(made.files.stored);
        const log = made.files.log.length;
        expect(await rejection(made.file.commit([item(1), item(1)]))).toMatchObject({ kind: 'io' });
        expect(snapshot(made.files.stored)).toEqual(before);
        expect(made.files.log).toHaveLength(log);
        await made.file.commit([item(2)]);
        expect(made.open().load()).toEqual({ state: 'ready', items: [item(2)] });
      });

      it('takes a memory as big as the file may hold, and refuses one that is one byte more', async () => {
        const limit = MEMORY_LIMITS.fileBytes;
        const fits = itemsOfBytes(limit);
        expect(Buffer.byteLength(content(fits))).toBe(limit);
        const made = world();
        await made.file.commit(fits);
        expect(made.open().load()).toEqual({ state: 'ready', items: fits });
        const before = snapshot(made.files.stored);
        const over = itemsOfBytes(limit + 1);
        expect(Buffer.byteLength(content(over))).toBe(limit + 1);
        expect(await rejection(made.file.commit(over))).toMatchObject({ kind: 'io' });
        expect(snapshot(made.files.stored)).toEqual(before);
      });

      it('refuses at once, and does not wait for the commits before it', async () => {
        const made = world();
        const slow = gate();
        made.files.plan('memory.key', { wait: slow.promise });
        const first = made.file.commit([item(1)]);
        const refused = made.file.commit([item(1), item(1)]);
        const outcome = await Promise.race([
          refused.then(
            () => 'accepted',
            (error: unknown) => error,
          ),
          flush().then(() => 'still waiting'),
        ]);
        expect(outcome).toMatchObject({ kind: 'io' });
        slow.open();
        await first;
        expect(made.open().load()).toEqual({ state: 'ready', items: [item(1)] });
      });
    });

    describe('a memory that is not open', () => {
      const states: Array<[string, string, (made: World) => void]> = [
        [
          'locked',
          'the key cannot be opened',
          (made) => {
            made.cipher.cannotOpen = true;
          },
        ],
        [
          'locked',
          'the key is gone',
          (made) => {
            made.files.stored.delete('memory.key');
          },
        ],
        ['damaged', 'the memory was changed', (made) => put(made, flipped(binOf(made), 20))],
        [
          'damaged',
          'the key is no key',
          (made) => {
            made.files.stored.set('memory.key', utf8(new FakeCipher().seal('nothing')));
          },
        ],
        [
          'unavailable',
          'a file cannot be read',
          (made) => {
            made.files.readFails.set('memory.bin', new Error('sharing violation'));
          },
        ],
      ];

      it.each(states)(
        'is %s when %s: it refuses, and seals and writes nothing',
        async (state, _why, spoil) => {
          const made = await committed([item(1)]);
          spoil(made);
          const again = made.open();
          expect(again.load().state).toBe(state);
          const before = snapshot(made.files.stored);
          const log = made.files.log.length;
          const draws = made.draws.sizes.length;
          const sealed = made.cipher.calls.filter((call) => call.op === 'seal').length;
          const error = await rejection(again.commit([item(2)]));
          expect(error).toBeInstanceOf(MemoryWriteError);
          expect(error).toMatchObject({ kind: 'io', message: 'not open' });
          expect(snapshot(made.files.stored)).toEqual(before);
          expect(made.files.log.slice(log).filter((line) => line.startsWith('write'))).toEqual([]);
          expect(made.draws.sizes).toHaveLength(draws);
          expect(made.cipher.calls.filter((call) => call.op === 'seal')).toHaveLength(sealed);
        },
      );

      it('looks first, and refuses, when it was not asked for the memory before and the memory is locked', async () => {
        const made = await committed([item(1)]);
        made.cipher.cannotOpen = true;
        const before = snapshot(made.files.stored);
        expect(await rejection(made.open().commit([item(2)]))).toMatchObject({
          message: 'not open',
        });
        expect(snapshot(made.files.stored)).toEqual(before);
      });

      it('writes again when the memory can be read again and has been looked at again', async () => {
        const made = await committed([item(1)]);
        made.files.readFails.set('memory.bin', new Error('held by a program'));
        const again = made.open();
        expect(again.load().state).toBe('unavailable');
        expect(await rejection(again.commit([item(2)]))).toMatchObject({ message: 'not open' });
        made.files.readFails.clear();
        expect(again.load().state).toBe('ready');
        await again.commit([item(2)]);
        expect(made.open().load()).toEqual({ state: 'ready', items: [item(2)] });
      });
    });

    describe('when the key cannot be sealed', () => {
      it('refuses as a failure to seal, and writes nothing', async () => {
        const made = world();
        made.cipher.cannotSeal = true;
        const error = await rejection(made.file.commit([item(1)]));
        expect(error).toBeInstanceOf(MemoryWriteError);
        expect(error).toMatchObject({ kind: 'sealing' });
        expect(made.files.writes()).toEqual([]);
        expect(made.files.stored.size).toBe(0);
        made.cipher.cannotSeal = false;
        await made.file.commit([item(1)]);
        expect(made.open().load()).toEqual({ state: 'ready', items: [item(1)] });
      });

      it('does not need to seal anything when the key is there', async () => {
        const made = await committed([item(1)]);
        made.cipher.cannotSeal = true;
        await made.file.commit([item(2)]);
        expect(made.open().load()).toEqual({ state: 'ready', items: [item(2)] });
      });
    });

    describe('when the source of random bytes does not give what it was asked', () => {
      const ways: Array<[string, (count: number) => Uint8Array]> = [
        ['one byte less', (count) => new Uint8Array(count - 1)],
        ['one byte more', (count) => new Uint8Array(count + 1)],
        ['no bytes', () => new Uint8Array(0)],
        ['an error', () => raise(new Error('no entropy'))],
      ];

      it.each(ways)('refuses the key when it gives %s', async (_how, make) => {
        const files = new FakeFiles();
        const file = new MemoryFile({ files, cipher: new FakeCipher(), random: make });
        const error = await rejection(file.commit([item(1)]));
        expect(error).toBeInstanceOf(MemoryWriteError);
        expect(error).toMatchObject({ kind: 'io' });
        expect(files.stored.size).toBe(0);
      });

      it.each(ways)(
        'refuses the memory, after the key, when it gives %s for the nonce',
        async (_how, make) => {
          const files = new FakeFiles();
          const draws = new Draws(5);
          const file = new MemoryFile({
            files,
            cipher: new FakeCipher(),
            random: (count) => (count === 32 ? draws.random(count) : make(count)),
          });
          const error = await rejection(file.commit([item(1)]));
          expect(error).toBeInstanceOf(MemoryWriteError);
          expect(error).toMatchObject({ kind: 'io' });
          expect(files.stored.has('memory.key')).toBe(true);
          expect(files.stored.has('memory.bin')).toBe(false);
        },
      );
    });

    describe('when a write fails', () => {
      it('refuses as a failure of the files, and the memory that was there is still there', async () => {
        const made = await committed([item(1)]);
        made.files.plan('memory.bin', { fail: new Error('the disk is full') });
        const again = made.open();
        again.load();
        const error = await rejection(again.commit([item(2)]));
        expect(error).toBeInstanceOf(MemoryWriteError);
        expect(error).toMatchObject({ kind: 'io' });
        expect(made.open().load()).toEqual({ state: 'ready', items: [item(1)] });
        await again.commit([item(3)]);
        expect(made.open().load()).toEqual({ state: 'ready', items: [item(3)] });
      });

      it('does not pass on what the files said', async () => {
        const made = world();
        made.files.plan('memory.key', { fail: new Error('C:\\Users\\someone\\private folder') });
        const error = await rejection(made.file.commit([item(1)]));
        expect((error as Error).message).not.toMatch(/someone|private/);
      });

      it.each(['io', 'sealing', 'unknown-outcome'] as const)(
        'passes on an error of the files that says %s as it is',
        async (kind) => {
          const made = world();
          const failure = new MemoryWriteError(kind, 'as the files said it');
          made.files.plan('memory.bin', { fail: failure });
          expect(await rejection(made.file.commit([item(1)]))).toBe(failure);
        },
      );

      it('uses the key that it made again, when the memory could not be put in place', async () => {
        const made = world();
        made.files.plan('memory.bin', { fail: new Error('power lost') });
        expect(await rejection(made.file.commit([item(1)]))).toMatchObject({ kind: 'io' });
        expect(made.files.stored.has('memory.key')).toBe(true);
        expect(made.files.stored.has('memory.bin')).toBe(false);
        await made.file.commit([item(1)]);
        expect(made.draws.keys()).toHaveLength(1);
        expect(decrypt(binOf(made), keyOf(made))).toEqual({ version: 1, items: [item(1)] });
      });

      it('does not make a key again after a crash between the two writes, in a new file over the same folder', async () => {
        const made = world();
        made.files.plan('memory.bin', { fail: new Error('the app was closed') });
        expect(await rejection(made.file.commit([item(1)]))).toMatchObject({ kind: 'io' });
        const key = snapshot(made.files.stored)['memory.key'];
        const restarted = made.open();
        expect(restarted.load()).toEqual({ state: 'absent' });
        await restarted.commit([item(1)]);
        expect(made.draws.keys()).toHaveLength(1);
        expect(snapshot(made.files.stored)['memory.key']).toBe(key);
        expect(made.open().load()).toEqual({ state: 'ready', items: [item(1)] });
      });

      it('leaves no file, and writes no memory, when the key could not be put in place', async () => {
        const made = world();
        made.files.plan('memory.key', { fail: new Error('the app was closed') });
        expect(await rejection(made.file.commit([item(1)]))).toMatchObject({ kind: 'io' });
        expect(made.files.stored.size).toBe(0);
        expect(made.files.log).not.toContain('write memory.bin');
        const restarted = made.open();
        expect(restarted.load()).toEqual({ state: 'absent' });
        await restarted.commit([item(1)]);
        expect(made.open().load()).toEqual({ state: 'ready', items: [item(1)] });
      });

      it('makes another key at the next commit when the first could not be put in place', async () => {
        const made = world();
        made.files.plan('memory.key', { fail: new Error('refused') });
        expect(await rejection(made.file.commit([item(1)]))).toMatchObject({ kind: 'io' });
        await made.file.commit([item(1)]);
        expect(made.draws.keys()).toHaveLength(2);
        expect(decrypt(binOf(made), keyOf(made))).toEqual({ version: 1, items: [item(1)] });
      });
    });

    // p5 delta code review, #6 (P1): the one who changes the memory is asked right before each file is put in place, so that a private session that began
    // while the write waited for a program that has the file open does not see the file replaced. A no puts nothing in place, the key included.
    describe('when the one who changes the memory says no before a file is put in place', () => {
      it('asks before the key and before the memory, and puts them in place when it says yes', async () => {
        const made = world();
        await made.file.commit([item(1)], () => true);
        expect(made.files.asked).toEqual(['memory.key', 'memory.bin']);
        expect(made.files.writes()).toEqual([
          'write memory.key',
          'replaced memory.key',
          'write memory.bin',
          'replaced memory.bin',
        ]);
      });

      it('puts nothing in place for a memory that was never kept, not even the key, and says that it was refused', async () => {
        const made = world();
        expect(await rejection(made.file.commit([item(1)], () => false))).toMatchObject({
          kind: 'refused',
        });
        expect(made.files.stored.size).toBe(0);
        expect(made.files.asked).toEqual(['memory.key']);
        expect(made.file.load()).toEqual({ state: 'absent' });
      });

      it('leaves the memory that is kept as it was, and writes again when it is asked again', async () => {
        const made = await committed([item(1)]);
        const before = binOf(made);
        expect(await rejection(made.file.commit([item(1), item(2)], () => false))).toMatchObject({
          kind: 'refused',
        });
        expect(binOf(made)).toEqual(before);
        expect(made.open().load()).toEqual({ state: 'ready', items: [item(1)] });
        await made.file.commit([item(1), item(2)], () => true);
        expect(made.open().load()).toEqual({ state: 'ready', items: [item(1), item(2)] });
      });
    });

    describe('when it is not known what a write did', () => {
      const unknown = (): MemoryWriteError =>
        new MemoryWriteError('unknown-outcome', 'after the replace');

      it('shows the new memory at the next load when the memory was put in place and the write said that it failed', async () => {
        const made = await committed([item(1)]);
        made.files.plan('memory.bin', { replaceThenFail: unknown() });
        const again = made.open();
        again.load();
        expect(await rejection(again.commit([item(2)]))).toMatchObject({ kind: 'unknown-outcome' });
        expect(again.load()).toEqual({ state: 'ready', items: [item(2)] });
        expect(made.open().load()).toEqual({ state: 'ready', items: [item(2)] });
      });

      it('shows the old memory at the next load when the write said that it failed and nothing was put in place', async () => {
        const made = await committed([item(1)]);
        made.files.plan('memory.bin', { fail: unknown() });
        const again = made.open();
        again.load();
        expect(await rejection(again.commit([item(2)]))).toMatchObject({ kind: 'unknown-outcome' });
        expect(again.load()).toEqual({ state: 'ready', items: [item(1)] });
      });

      it('forgets what it knew, and looks at the files again at the next commit', async () => {
        const made = await committed([item(1)]);
        made.files.plan('memory.bin', { replaceThenFail: unknown() });
        const again = made.open();
        again.load();
        expect(await rejection(again.commit([item(2)]))).toMatchObject({ kind: 'unknown-outcome' });
        const reads = made.files.reads();
        await again.commit([item(3)]);
        expect(made.files.reads()).toBeGreaterThan(reads);
        expect(made.open().load()).toEqual({ state: 'ready', items: [item(3)] });
      });

      it('does not make a key again when the key was put in place and the write said that it failed', async () => {
        const made = world();
        made.files.plan('memory.key', { replaceThenFail: unknown() });
        expect(await rejection(made.file.commit([item(1)]))).toMatchObject({
          kind: 'unknown-outcome',
        });
        await made.file.commit([item(1)]);
        expect(made.draws.keys()).toHaveLength(1);
        expect(decrypt(binOf(made), keyOf(made))).toEqual({ version: 1, items: [item(1)] });
      });

      it('makes a key when the key was not put in place and the write said that it failed', async () => {
        const made = world();
        made.files.plan('memory.key', { fail: unknown() });
        expect(await rejection(made.file.commit([item(1)]))).toMatchObject({
          kind: 'unknown-outcome',
        });
        await made.file.commit([item(1)]);
        expect(made.open().load()).toEqual({ state: 'ready', items: [item(1)] });
      });

      it('refuses the next commit, and writes nothing, when what it finds after the write is locked', async () => {
        const made = await committed([item(1)]);
        made.files.plan('memory.bin', { replaceThenFail: unknown() });
        const again = made.open();
        again.load();
        expect(await rejection(again.commit([item(2)]))).toMatchObject({ kind: 'unknown-outcome' });
        made.cipher.cannotOpen = true;
        const before = snapshot(made.files.stored);
        expect(await rejection(again.commit([item(3)]))).toMatchObject({ message: 'not open' });
        expect(snapshot(made.files.stored)).toEqual(before);
      });
    });

    describe('one at a time', () => {
      it('puts one write in place at a time, in the order of the commits, whatever the writes take', async () => {
        const made = await committed([item(0)]);
        const gates = [gate(), gate(), gate()];
        made.files.plan('memory.bin', ...gates.map((one) => ({ wait: one.promise })));
        const done = [1, 2, 3].map((n) => made.file.commit([item(n)]));
        await flush();
        expect(made.files.active).toBe(1);
        gates[2]?.open();
        gates[1]?.open();
        await flush();
        expect(made.files.active).toBe(1);
        gates[0]?.open();
        await Promise.all(done);
        expect(made.files.maxActive).toBe(1);
        expect(made.open().load()).toEqual({ state: 'ready', items: [item(3)] });
      });

      it('makes one key when the first commits are made together', async () => {
        const made = world();
        await Promise.all([1, 2, 3, 4].map((n) => made.file.commit([item(n)])));
        expect(made.draws.keys()).toHaveLength(1);
        expect(made.files.maxActive).toBe(1);
        expect(made.open().load()).toEqual({ state: 'ready', items: [item(4)] });
      });

      it('does not let a commit that failed hold back the next', async () => {
        const made = await committed([item(0)]);
        const slow = gate();
        made.files.plan('memory.bin', { wait: slow.promise }, { fail: new Error('refused') }, 'ok');
        const results = Promise.allSettled([1, 2, 3].map((n) => made.file.commit([item(n)])));
        slow.open();
        expect((await results).map((one) => one.status)).toEqual([
          'fulfilled',
          'rejected',
          'fulfilled',
        ]);
        expect(made.open().load()).toEqual({ state: 'ready', items: [item(3)] });
      });

      it('does not let a commit that was refused hold back the next', async () => {
        const made = world();
        const refused = made.file.commit([item(1), item(1)]);
        const next = made.file.commit([item(2)]);
        expect(await rejection(refused)).toMatchObject({ kind: 'io' });
        await next;
        expect(made.open().load()).toEqual({ state: 'ready', items: [item(2)] });
      });

      it('writes what the items were when it was asked, and not what they became while it waited', async () => {
        const made = await committed([item(0)]);
        const slow = gate();
        made.files.plan('memory.bin', { wait: slow.promise });
        const items = [item(1)];
        const first = made.file.commit(items);
        items.push(item(2));
        items[0] = item(9);
        slow.open();
        await first;
        expect(made.open().load()).toEqual({ state: 'ready', items: [item(1)] });
      });
    });
  });

  describe('startFresh', () => {
    it('only puts the files aside: it reads, writes and removes nothing else', () => {
      const made = world();
      made.file.startFresh();
      expect(made.files.log).toEqual(['moveAside']);
    });

    it('keeps what was there, and finds nothing at the next load', async () => {
      const made = await committed([item(1)]);
      const before = snapshot(made.files.stored);
      const file = made.open();
      file.load();
      file.startFresh();
      expect(made.files.stored.size).toBe(0);
      expect(snapshot(made.files.aside[0] ?? new Map<MemoryFileName, Uint8Array>())).toEqual(
        before,
      );
      expect(file.load()).toEqual({ state: 'absent' });
    });

    it('makes a key of its own at the next commit, and does not use the one that was put aside', async () => {
      const made = await committed([item(1)]);
      const file = made.open();
      file.load();
      file.startFresh();
      await file.commit([item(2)]);
      expect(made.draws.keys()).toHaveLength(2);
      expect(decrypt(binOf(made), keyOf(made))).toEqual({ version: 1, items: [item(2)] });
      expect(made.open().load()).toEqual({ state: 'ready', items: [item(2)] });
    });

    it('lets a memory that is locked, or damaged, begin again', async () => {
      const made = await committed([item(1)]);
      made.cipher.cannotOpen = true;
      const file = made.open();
      expect(file.load().state).toBe('locked');
      file.startFresh();
      made.cipher.cannotOpen = false;
      await file.commit([item(2)]);
      expect(made.open().load()).toEqual({ state: 'ready', items: [item(2)] });
      put(made, flipped(binOf(made), 20));
      const damaged = made.open();
      expect(damaged.load().state).toBe('damaged');
      damaged.startFresh();
      await damaged.commit([item(3)]);
      expect(made.open().load()).toEqual({ state: 'ready', items: [item(3)] });
    });

    it('refuses, and keeps what it knew, when the files cannot be put aside', async () => {
      const made = await committed([item(1)]);
      const file = made.open();
      file.load();
      made.files.moveAsideError = new Error('a program holds the folder of Marge');
      const error = raised(() => file.startFresh());
      expect(error).toBeInstanceOf(MemoryWriteError);
      expect(error).toMatchObject({ kind: 'io' });
      expect((error as Error).message).not.toContain('Marge');
      expect(made.files.stored.size).toBe(2);
      const reads = made.files.reads();
      made.files.moveAsideError = null;
      await file.commit([item(2)]);
      expect(made.files.reads()).toBe(reads);
      expect(made.open().load()).toEqual({ state: 'ready', items: [item(2)] });
    });
  });

  describe('any order of commits, restarts, failed writes and changed bytes', () => {
    const letters = [
      ...'abcdefghijklmnopqrstuvwxyz ABCXYZ019.,:;-_/()[]{}\'"\\',
      'é',
      'ß',
      'א',
      '\u0301',
      '\u200b',
      '\u202e',
      '\u{1f41d}',
      '€',
    ];

    function items(random: Random, run: number): MemoryItem[] {
      return random.list(0, 8, (n) => {
        const middle = random.text(0, 40, letters);
        return item(n, {
          id: `run${run}-item${n}-${random.int(0, 99999)}`,
          kind: random.pick(['preference', 'fact', 'note'] as const),
          text: `t${middle}z`,
          version: random.int(1, 50),
          ...(random.chance(0.3) ? { key: 'default_browser', value: `v${middle}z` } : {}),
          createdAt: random.int(0, 2_000_000_000_000),
          updatedAt: random.int(0, 2_000_000_000_000),
        });
      });
    }

    propertyAsync(
      'keeps exactly what was committed, never repeats a nonce, and never shows a changed file as a memory',
      async (random, run) => {
        const kept = world(random.int(1, 1_000_000));
        let file = kept.file;
        let expected: MemoryItem[] | null = null;
        const unknown = (): MemoryWriteError => new MemoryWriteError('unknown-outcome', 'after');
        for (let step = 0; step < 25; step += 1) {
          const roll = random.int(0, 8);
          const next = items(random, run);
          if (roll <= 3) {
            await file.commit(next);
            expected = next;
            expect(decrypt(binOf(kept), keyOf(kept))).toEqual({ version: 1, items: next });
            for (const one of next.filter((candidate) => candidate.text.length >= 12)) {
              expect(binOf(kept).includes(Buffer.from(one.text)), 'the text in the file').toBe(
                false,
              );
            }
          } else if (roll === 4) {
            file = kept.open();
          } else if (roll === 5) {
            kept.files.plan('memory.bin', { fail: new Error('refused') });
            file.load();
            expect(await rejection(file.commit(next))).toMatchObject({ kind: 'io' });
          } else if (roll === 6) {
            kept.files.plan('memory.bin', { replaceThenFail: unknown() });
            file.load();
            expect(await rejection(file.commit(next))).toMatchObject({ kind: 'unknown-outcome' });
            expected = next;
          } else if (roll === 7 && expected !== null) {
            const bin = binOf(kept);
            put(kept, flipped(bin, random.int(0, bin.length - 1), random.int(0, 7)));
            expect(kept.open().load().state, 'a changed memory').toBe('damaged');
            const before = snapshot(kept.files.stored);
            expect(await rejection(kept.open().commit(next))).toMatchObject({
              message: 'not open',
            });
            expect(snapshot(kept.files.stored)).toEqual(before);
            put(kept, bin);
          } else if (roll === 8) {
            const drawn = kept.draws.sizes.length;
            file.startFresh();
            expect(kept.draws.sizes).toHaveLength(drawn);
            expected = null;
            file = kept.open();
          }
          expect(file.load(), `after step ${step}`).toEqual(
            expected === null ? { state: 'absent' } : { state: 'ready', items: expected },
          );
        }
        const nonces = kept.draws.nonces().map((nonce) => Buffer.from(nonce).toString('hex'));
        expect(new Set(nonces).size, 'a nonce was used twice').toBe(nonces.length);
      },
      { runs: 40 },
    );
  });
});
