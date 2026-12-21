/**
 * Fakes for the sealed documents of builder `extras`: a folder in memory whose reads and writes can fail, wait, or stop half way, a cipher that can be switched off, and a
 * source of random bytes that is the same for the same seed. They are what the Windows boundary is replaced with in the tests of the learned data and of the kept context.
 */
import {
  MemoryWriteError,
  type MemoryCipher,
  type MemoryFileName,
  type MemoryFiles,
} from '@main/memory/ports';
import { Random } from '../../../../support/property';

export function raise(reason: unknown): never {
  throw reason;
}

export async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('It was not refused.');
}

/** Lets everything that can run without a timer run: all that waits on a promise that is already settled. */
export const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

export interface Gate {
  promise: Promise<void>;
  open: () => void;
}

export function gate(): Gate {
  let open: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

/**
 * A cipher that can be switched off, and that gives back only what it sealed. What it seals is not readable (each byte is changed and written in hex) and begins with a
 * mark that is not ASCII, so that a text written in another encoding is not read back as it was.
 */
export class FakeCipher implements MemoryCipher {
  cannotSeal = false;
  cannotOpen = false;
  readonly calls: Array<{ op: 'seal' | 'open'; text: string }> = [];

  seal(text: string): string {
    this.calls.push({ op: 'seal', text });
    if (this.cannotSeal) throw new Error('sealing is not available');
    const hex = [...Buffer.from(text, 'utf8')]
      .map((byte) => (byte ^ 0x5a).toString(16).padStart(2, '0'))
      .join('');
    return `sealed\u20AC${hex}`;
  }

  open(sealed: string): string {
    this.calls.push({ op: 'open', text: sealed });
    if (this.cannotOpen) throw new Error('sealed for another user');
    const match = /^sealed\u20AC((?:[0-9a-f]{2})*)$/.exec(sealed);
    if (match === null) throw new Error('not a sealed text');
    const pairs = (match[1] ?? '').match(/[0-9a-f]{2}/g) ?? [];
    return Buffer.from(pairs.map((pair) => parseInt(pair, 16) ^ 0x5a)).toString('utf8');
  }
}

/** What the next write of a file does: it puts the file in place, fails before that, fails after it, or waits to be let go on. */
export type Plan = 'ok' | { fail: Error } | { replaceThenFail: Error } | { wait: Promise<void> };

/** A folder in memory whose reads and writes can fail, wait, or stop half way. */
export class FakeFiles implements MemoryFiles {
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
        // The one who writes is asked again after a wait, as the disk adapter asks before each try.
        if (mayReplace?.() === false) {
          throw new MemoryWriteError('refused', `${name} was not put in place`);
        }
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
export class Draws {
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
