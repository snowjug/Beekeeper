import { createCipheriv, createDecipheriv } from 'node:crypto';
import {
  MEMORY_FILE_VERSION,
  MEMORY_LIMITS,
  MemoryFileSchema,
  type MemoryItem,
} from '@shared/memory/types';
import {
  MemoryWriteError,
  type MemoryCipher,
  type MemoryDamage,
  type MemoryFileApi,
  type MemoryFileName,
  type MemoryFiles,
  type MemoryLoad,
} from './ports';

const HEADER = Buffer.concat([Buffer.from('BKMEM', 'ascii'), Buffer.from([MEMORY_FILE_VERSION])]);
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;
const SMALLEST_FILE = HEADER.length + NONCE_BYTES + TAG_BYTES;
/** A file may be a little longer than the memory that it holds; one that is longer than this is not a file of ours, and is not opened. */
const LARGEST_FILE = MEMORY_LIMITS.fileBytes + 64;

export interface MemoryFileDeps {
  files: MemoryFiles;
  cipher: MemoryCipher;
  /** Bytes from a source that cannot be guessed: `crypto.randomBytes`. */
  random: (bytes: number) => Uint8Array;
}

/** What the file knows of the files since it last looked or wrote: where they stood, and the key when there is one that opens. */
interface Known {
  load: MemoryLoad;
  key: Buffer | null;
}

const absent = (): MemoryLoad => ({ state: 'absent' });
const locked = (): MemoryLoad => ({ state: 'locked' });
const unavailable = (): Known => ({ load: { state: 'unavailable' }, key: null });
const damaged = (reason: MemoryDamage): MemoryLoad => ({ state: 'damaged', reason });

const noop = (): void => undefined;

/** The key that a sealed text holds: the base64 of 32 bytes, written as `Buffer` writes it and in no other form. */
function keyOf(text: string): Buffer | null {
  const key = Buffer.from(text, 'base64');
  return key.length === KEY_BYTES && key.toString('base64') === text ? key : null;
}

function decrypt(bin: Uint8Array, key: Buffer): MemoryLoad {
  if (bin.length > LARGEST_FILE) return damaged('size');
  if (bin.length < SMALLEST_FILE) return damaged('tag');
  const file = Buffer.from(bin.buffer, bin.byteOffset, bin.byteLength);
  if (!file.subarray(0, HEADER.length).equals(HEADER)) return damaged('parse');
  const nonceEnd = HEADER.length + NONCE_BYTES;
  let plain: Buffer;
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, file.subarray(HEADER.length, nonceEnd), {
      authTagLength: TAG_BYTES,
    });
    decipher.setAAD(HEADER);
    decipher.setAuthTag(file.subarray(file.length - TAG_BYTES));
    plain = Buffer.concat([
      decipher.update(file.subarray(nonceEnd, file.length - TAG_BYTES)),
      decipher.final(),
    ]);
  } catch {
    return damaged('tag');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(plain));
  } catch {
    return damaged('parse');
  }
  const checked = MemoryFileSchema.safeParse(parsed);
  return checked.success ? { state: 'ready', items: checked.data.items } : damaged('schema');
}

/** The bytes to seal for these items: they are valid, and not more than the file may hold. */
function encode(items: readonly MemoryItem[]): Buffer {
  const checked = MemoryFileSchema.safeParse({ version: MEMORY_FILE_VERSION, items });
  if (!checked.success) throw new MemoryWriteError('io', 'the memory to keep is not valid');
  const plain = Buffer.from(JSON.stringify(checked.data), 'utf8');
  if (plain.length > MEMORY_LIMITS.fileBytes) {
    throw new MemoryWriteError('io', 'the memory to keep is too big');
  }
  return plain;
}

/**
 * The sealed file of the memory, over the two files of its folder. `memory.bin` is `BKMEM`, a byte for the version of the format, a
 * nonce of 12 bytes, the ciphertext and the tag of 16 bytes of AES-256-GCM; the six bytes of the header are its associated data, so
 * they are as sealed as the rest, and what is sealed is the UTF-8 of `{ version, items }`. The key is 32 random bytes, kept in
 * `memory.key` sealed by the cipher of the machine (as base64, for that cipher works on text): the memory is only as open as the key.
 *
 * It never writes over what it cannot open (a memory that is locked, damaged or not readable stays as it is until the user starts
 * again), never makes a second key while there is a key file, and puts a key in place before it seals anything with it.
 */
export class MemoryFile implements MemoryFileApi {
  private known: Known | null = null;
  /** The folder was last looked through for what a write that was cut off left, and nothing was left or all of it was removed. */
  private cleaned = false;
  /** What was left could not be removed at the last try. */
  private stale = false;
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly deps: MemoryFileDeps) {}

  load(): MemoryLoad {
    return this.look().load;
  }

  /**
   * Whether a temporary file that a write left behind could not be removed at the last try (a program has it open). It holds an older memory, sealed
   * with the key that is still in place, so what the user forgot may be in it: it is tried again at every look and at every write until it is gone.
   */
  leftover(): boolean {
    return this.stale;
  }

  /**
   * Tries the removal of a leftover again when it is still to do, and reads nothing: what the file knows of the memory stays as it is (`MemoryFileApi.retryCleanup`).
   */
  retryCleanup(): void {
    this.removeLeftovers();
  }

  /** The memory is checked when it is asked to be kept, and refused then, so that a memory that waits is not one that can be refused. */
  async commit(items: readonly MemoryItem[], mayReplace?: () => boolean): Promise<void> {
    const plain = encode(items);
    const turn = this.queue.then(() => this.put(plain, mayReplace));
    this.queue = turn.then(noop, noop);
    await turn;
  }

  startFresh(): void {
    try {
      this.deps.files.moveAside();
    } catch {
      throw new MemoryWriteError('io', 'the memory could not be put aside');
    }
    this.known = null;
    // The folder that is there next is another one: what was left in the old one went with it.
    this.cleaned = false;
    this.stale = false;
  }

  /** Reads both files again, and keeps what they said. It does not throw: whatever goes wrong is what the files are said to be. */
  private look(): Known {
    this.removeLeftovers();
    let known: Known;
    try {
      known = this.read();
    } catch {
      known = unavailable();
    }
    this.known = known;
    return known;
  }

  private read(): Known {
    const { files, cipher } = this.deps;
    let sealed: Uint8Array | null;
    let bin: Uint8Array | null;
    try {
      sealed = files.read('memory.key');
      bin = files.read('memory.bin');
    } catch {
      return unavailable();
    }
    if (sealed === null) return { load: bin === null ? absent() : locked(), key: null };
    let opened: string;
    try {
      opened = cipher.open(Buffer.from(sealed).toString('utf8'));
    } catch {
      return { load: locked(), key: null };
    }
    const key = keyOf(opened);
    if (key === null) return { load: damaged('key'), key: null };
    if (bin === null) return { load: absent(), key };
    const load = decrypt(bin, key);
    return { load, key: load.state === 'ready' ? key : null };
  }

  /**
   * A write that was cut off may have left a temporary file: it goes at the first look, before this file writes one of its own, and when it could not
   * be removed (a program has it open, and lets go soon after) it is tried again at the next look and the next write, until it is removed.
   */
  private removeLeftovers(): void {
    if (this.cleaned) return;
    try {
      this.deps.files.removeStale();
      this.cleaned = true;
      this.stale = false;
    } catch {
      // A leftover does no harm to the memory, which is read and written all the same; `leftover()` says that it is still there.
      this.stale = true;
    }
  }

  private async put(plain: Buffer, mayReplace?: () => boolean): Promise<void> {
    this.removeLeftovers();
    const known = this.known ?? this.look();
    if (known.load.state !== 'absent' && known.load.state !== 'ready') {
      throw new MemoryWriteError('io', 'not open');
    }
    let key = known.key;
    if (key === null) {
      key = await this.makeKey(mayReplace);
      this.known = { load: known.load, key };
    }
    const nonce = this.draw(NONCE_BYTES);
    const cipher = createCipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG_BYTES });
    cipher.setAAD(HEADER);
    const body = Buffer.concat([cipher.update(plain), cipher.final()]);
    await this.write(
      'memory.bin',
      Buffer.concat([HEADER, nonce, body, cipher.getAuthTag()]),
      mayReplace,
    );
  }

  /** The key is sealed and in place before anything is sealed with it. */
  private async makeKey(mayReplace?: () => boolean): Promise<Buffer> {
    const key = this.draw(KEY_BYTES);
    let sealed: string;
    try {
      sealed = this.deps.cipher.seal(key.toString('base64'));
    } catch {
      throw new MemoryWriteError('sealing', 'the key of the memory could not be sealed');
    }
    await this.write('memory.key', Buffer.from(sealed, 'utf8'), mayReplace);
    return key;
  }

  private draw(count: number): Buffer {
    let bytes: Uint8Array;
    try {
      bytes = this.deps.random(count);
    } catch {
      throw new MemoryWriteError('io', 'random bytes could not be had');
    }
    if (bytes.length !== count) throw new MemoryWriteError('io', 'random bytes could not be had');
    return Buffer.from(bytes);
  }

  /** What the files said is not passed on; a write whose outcome is not known makes the file look at the files again. */
  private async write(
    name: MemoryFileName,
    data: Uint8Array,
    mayReplace?: () => boolean,
  ): Promise<void> {
    try {
      await this.deps.files.write(name, data, mayReplace);
    } catch (error) {
      // A write that failed may have left a temporary file that it could not remove itself: the next look or write looks through the folder again.
      this.cleaned = false;
      if (error instanceof MemoryWriteError) {
        if (error.kind === 'unknown-outcome') this.known = null;
        throw error;
      }
      throw new MemoryWriteError('io', `${name} could not be written`);
    }
  }
}
