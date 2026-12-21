/**
 * A sealed document: one JSON value of a kind that the caller names, kept in the folder of the files of the memory (`MemoryFiles`) in the way that the memory is kept
 * (`src/main/memory/memoryFile.ts`, which this is the general form of): AES-256-GCM under a key of 32 random bytes that the cipher of the machine seals (DPAPI, for this user of
 * Windows), the header (a mark of five letters of the kind of document and a byte for its version) is the associated data of the seal, so it is as sealed as the rest.
 *
 * It never writes over what it cannot open (a document that is locked, damaged or not readable stays as it is until the user starts again), never makes a second key while there
 * is a key file, and puts a key in place before it seals anything with it. A value is checked by the codec before it is sealed and after it is opened: what is kept is what the
 * codec reads, and a file that holds anything else is damaged.
 */
import { createCipheriv, createDecipheriv } from 'node:crypto';
import {
  MemoryWriteError,
  type MemoryCipher,
  type MemoryDamage,
  type MemoryFileName,
  type MemoryFiles,
} from '../../../memory/ports';

/** What a kind of document is: its mark, its version, how large it may be and what it reads. */
export interface SealedCodec<T> {
  /** Five letters of ASCII that begin the file: another kind of document is not this one. */
  readonly magic: string;
  /** The version of the format, 1 to 255: it is in the header, so that a later version can read this one. */
  readonly version: number;
  /** The most that the text of the document may hold once it is opened, in bytes of UTF-8. A file a little longer than this is not a file of ours. */
  readonly maxBytes: number;
  /** What a value that was read from JSON is as a document of this kind, or null when it is not one. It never throws, and the value that it gives is a copy that nothing else holds. */
  parse(raw: unknown): T | null;
}

/** What opening the document finds. */
export type SealedLoad<T> =
  | { state: 'absent' }
  | { state: 'ready'; value: T }
  | { state: 'locked' }
  | { state: 'damaged'; reason: MemoryDamage }
  | { state: 'unavailable' };

/** Why a value was not sealed, before anything was written: it is not a document of this kind (`invalid`), or it is more than the document may hold (`full`). */
export class SealedRejected extends Error {
  constructor(readonly reason: 'invalid' | 'full') {
    super(`The document was not sealed: it is ${reason}.`);
    this.name = 'SealedRejected';
  }
}

/** The sealed file, as the store of a document sees it. `load` never throws; `commit` and `startFresh` throw a `MemoryWriteError` (`commit` a `SealedRejected` before it writes anything, for a value that may not be kept). */
export interface SealedFileApi<T> {
  load(): SealedLoad<T>;
  /**
   * Seals this value and puts it in place of the file, after the key if there was none. `mayReplace` is asked right before each file is put in place (see `MemoryFiles.write`): a no
   * puts nothing in place, the key included, and the write throws a `MemoryWriteError` of the kind `refused`.
   */
  commit(value: T, mayReplace?: () => boolean): Promise<void>;
  /** Puts the files aside (never deletes them); the next `load` finds nothing. */
  startFresh(): void;
  /** Whether an older copy of the file (a temporary file that a write which was cut off left behind) could not be removed at the last try. It holds an older document sealed with the key that is still in place. */
  leftover?(): boolean;
  /** Tries again to remove what a write that was cut off left behind, when that is still to do, and does nothing else: it reads no file. */
  retryCleanup?(): void;
}

export interface SealedFileDeps<T> {
  codec: SealedCodec<T>;
  files: MemoryFiles;
  cipher: MemoryCipher;
  /** Bytes from a source that cannot be guessed: `crypto.randomBytes`. */
  random: (bytes: number) => Uint8Array;
}

const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;
/** A file may be a little longer than the document that it holds; one that is longer than this is not a file of ours, and is not opened. */
const SLACK_BYTES = 64;

/** What a file is, as the seal and the checks see it. */
interface Known<T> {
  load: SealedLoad<T>;
  key: Buffer | null;
}

const absent = <T>(): SealedLoad<T> => ({ state: 'absent' });
const locked = <T>(): SealedLoad<T> => ({ state: 'locked' });
const unavailable = <T>(): Known<T> => ({ load: { state: 'unavailable' }, key: null });
const damaged = <T>(reason: MemoryDamage): SealedLoad<T> => ({ state: 'damaged', reason });

const noop = (): void => undefined;

/** The key that a sealed text holds: the base64 of 32 bytes, written as `Buffer` writes it and in no other form. */
function keyOf(text: string): Buffer | null {
  const key = Buffer.from(text, 'base64');
  return key.length === KEY_BYTES && key.toString('base64') === text ? key : null;
}

function headerOf(codec: Pick<SealedCodec<unknown>, 'magic' | 'version'>): Buffer {
  return Buffer.concat([Buffer.from(codec.magic, 'ascii'), Buffer.from([codec.version])]);
}

/** Whether a codec is well formed: a mark of five letters of ASCII, a version that is a byte, and a size that is a whole number. */
function assertCodec(codec: Pick<SealedCodec<unknown>, 'magic' | 'version' | 'maxBytes'>): void {
  if (!/^[A-Z]{5}$/.test(codec.magic))
    throw new Error('The mark of a sealed document is five capital letters.');
  if (!Number.isInteger(codec.version) || codec.version < 1 || codec.version > 255) {
    throw new Error('The version of a sealed document is a byte from 1 to 255.');
  }
  if (!Number.isInteger(codec.maxBytes) || codec.maxBytes < 1) {
    throw new Error('A sealed document may hold at least a byte.');
  }
}

export class SealedFile<T> implements SealedFileApi<T> {
  private readonly header: Buffer;
  private readonly smallest: number;
  private readonly largest: number;
  private known: Known<T> | null = null;
  /** The folder was last looked through for what a write that was cut off left, and nothing was left or all of it was removed. */
  private cleaned = false;
  /** What was left could not be removed at the last try. */
  private stale = false;
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly deps: SealedFileDeps<T>) {
    assertCodec(deps.codec);
    this.header = headerOf(deps.codec);
    this.smallest = this.header.length + NONCE_BYTES + TAG_BYTES;
    this.largest = deps.codec.maxBytes + SLACK_BYTES;
  }

  load(): SealedLoad<T> {
    return this.look().load;
  }

  leftover(): boolean {
    return this.stale;
  }

  retryCleanup(): void {
    this.removeLeftovers();
  }

  /** The value is checked when it is asked to be kept, and refused then, so that a document that waits is not one that can be refused. */
  async commit(value: T, mayReplace?: () => boolean): Promise<void> {
    const plain = this.encode(value);
    const turn = this.queue.then(() => this.put(plain, mayReplace));
    this.queue = turn.then(noop, noop);
    await turn;
  }

  startFresh(): void {
    try {
      this.deps.files.moveAside();
    } catch {
      throw new MemoryWriteError('io', 'the document could not be put aside');
    }
    this.known = null;
    // The folder that is there next is another one: what was left in the old one went with it.
    this.cleaned = false;
    this.stale = false;
  }

  /** The bytes to seal for this value: it is a document of this kind, and not more than the kind may hold. */
  private encode(value: T): Buffer {
    const { codec } = this.deps;
    let text: string;
    let checked: T | null;
    try {
      // What the codec reads of the value is what is kept: a field that it does not know is not sealed.
      checked = codec.parse(JSON.parse(JSON.stringify(value)) as unknown);
      if (checked === null) throw new SealedRejected('invalid');
      text = JSON.stringify(checked);
    } catch (error) {
      if (error instanceof SealedRejected) throw error;
      throw new SealedRejected('invalid');
    }
    const plain = Buffer.from(text, 'utf8');
    if (plain.length > codec.maxBytes) throw new SealedRejected('full');
    return plain;
  }

  private decrypt(bin: Uint8Array, key: Buffer): SealedLoad<T> {
    if (bin.length > this.largest) return damaged('size');
    if (bin.length < this.smallest) return damaged('tag');
    const file = Buffer.from(bin.buffer, bin.byteOffset, bin.byteLength);
    if (!file.subarray(0, this.header.length).equals(this.header)) return damaged('parse');
    const nonceEnd = this.header.length + NONCE_BYTES;
    let plain: Buffer;
    try {
      const decipher = createDecipheriv(
        'aes-256-gcm',
        key,
        file.subarray(this.header.length, nonceEnd),
        { authTagLength: TAG_BYTES },
      );
      decipher.setAAD(this.header);
      decipher.setAuthTag(file.subarray(file.length - TAG_BYTES));
      plain = Buffer.concat([
        decipher.update(file.subarray(nonceEnd, file.length - TAG_BYTES)),
        decipher.final(),
      ]);
    } catch {
      return damaged('tag');
    }
    if (plain.length > this.deps.codec.maxBytes) return damaged('size');
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(plain));
    } catch {
      return damaged('parse');
    }
    const value = this.deps.codec.parse(parsed);
    return value === null ? damaged('schema') : { state: 'ready', value };
  }

  /** Reads both files again, and keeps what they said. It does not throw: whatever goes wrong is what the files are said to be. */
  private look(): Known<T> {
    this.removeLeftovers();
    let known: Known<T>;
    try {
      known = this.read();
    } catch {
      known = unavailable();
    }
    this.known = known;
    return known;
  }

  private read(): Known<T> {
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
    const load = this.decrypt(bin, key);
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
      // A leftover does no harm to the document, which is read and written all the same; `leftover()` says that it is still there.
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
    cipher.setAAD(this.header);
    const body = Buffer.concat([cipher.update(plain), cipher.final()]);
    await this.write(
      'memory.bin',
      Buffer.concat([this.header, nonce, body, cipher.getAuthTag()]),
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
      throw new MemoryWriteError('sealing', 'the key of the document could not be sealed');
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
