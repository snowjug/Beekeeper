/**
 * The sealed file of the clipboard history (TO-04), for a user who asked for the history to be kept over a restart. What is copied is private, so what is on the disk is
 * sealed: `clipboard.bin` is `BKCLP`, a byte for the version of the format, a nonce of 12 bytes, the ciphertext and the tag of 16 bytes of AES-256-GCM, the six bytes of the
 * header being the associated data, and what is sealed is the UTF-8 of `{ version, items }`. The key is 32 random bytes, kept in `clipboard.key` sealed by the cipher of the
 * machine (for this user of Windows only, as base64, for that cipher works on text): the history is only as open as the key. A new key is made after every erase, so that
 * what was forgotten cannot be read again from a copy of the file that was made before.
 *
 * Deleting is a promise and a write is a convenience, so the order of the two is held: the calls are done one at a time, in the order in which they were made, and a write
 * that is waiting is never made after an erase that was asked for later (only the last of the writes that wait is made at all). A flush answers with what came of the write
 * or erase that was asked for last, so that a write that was not made never counts as one that was. Nothing is ever written in the clear: where the machine cannot seal,
 * nothing is written.
 */
import { createCipheriv, createDecipheriv } from 'node:crypto';
import { failureForLog } from '@shared/failure';
import {
  CLIPBOARD_FILE_VERSION,
  ClipboardFileSchema,
  type ClipboardItem,
} from '@shared/hive/tools/clipboard/item';
import { silentLogger, type Logger } from '@shared/logger';
import type { ClipboardStorage, StorageLoad } from './ports';

export type SealedName = 'clipboard.key' | 'clipboard.bin';

/** The files of the history, in a folder of the user-data folder. Each call may fail (a sharing violation, a refusal, a full disk). */
export interface SealedFiles {
  /** The bytes of the file, or null when there is none. Rejects when the file cannot be read. */
  read(name: SealedName): Promise<Uint8Array | null>;
  /** Puts these bytes in place of the file so that a reader sees the old file or the new one and never a part. Rejects when it cannot. */
  write(name: SealedName, data: Uint8Array): Promise<void>;
  /** Removes the file. True when it is gone (it may never have been there), false when it is still there. Never rejects. */
  remove(name: SealedName): Promise<boolean>;
  /** Removes what a write that was cut off left behind (a temporary file holds an older history, sealed with the key that is in place). True when none is left. Never rejects. */
  removeLeftovers(): Promise<boolean>;
}

/** Seals and opens a text for this user of Windows (`createMemoryCipher` over `safeStorage`). Both throw when the machine cannot do it, or when the text was sealed by another user. */
export interface KeyCipher {
  seal(text: string): string;
  open(sealed: string): string;
}

export interface SealedStorageDeps {
  files: SealedFiles;
  cipher: KeyCipher;
  /** Bytes from a source that cannot be guessed: `crypto.randomBytes`. */
  random: (bytes: number) => Uint8Array;
  logger?: Logger;
}

const HEADER = Buffer.concat([
  Buffer.from('BKCLP', 'ascii'),
  Buffer.from([CLIPBOARD_FILE_VERSION]),
]);
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;
const SMALLEST_FILE = HEADER.length + NONCE_BYTES + TAG_BYTES;
/** Fifty items of the longest text, every character of which is written as an escape of six characters: nothing that is longer than this is a file of ours, and it is not opened. */
const LARGEST_FILE = 8 * 1024 * 1024;

export type SealedDamage = 'size' | 'tag' | 'parse' | 'schema';

export type Opened = { ok: true; items: ClipboardItem[] } | { ok: false; reason: SealedDamage };

/** The key that a sealed text holds: the base64 of 32 bytes, written as `Buffer` writes it and in no other form. */
function keyOf(text: string): Buffer | null {
  const key = Buffer.from(text, 'base64');
  return key.length === KEY_BYTES && key.toString('base64') === text ? key : null;
}

/** The bytes of a file that holds these items, sealed with this key and nonce. Throws when the items are not valid or are too many to be kept. */
export function sealItems(
  items: readonly ClipboardItem[],
  key: Uint8Array,
  nonce: Uint8Array,
): Uint8Array {
  const checked = ClipboardFileSchema.safeParse({ version: CLIPBOARD_FILE_VERSION, items });
  if (!checked.success) throw new Error('The history to keep is not valid.');
  const plain = Buffer.from(JSON.stringify(checked.data), 'utf8');
  const cipher = createCipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG_BYTES });
  cipher.setAAD(HEADER);
  const sealed = Buffer.concat([cipher.update(plain), cipher.final()]);
  const file = Buffer.concat([HEADER, nonce, sealed, cipher.getAuthTag()]);
  if (file.length > LARGEST_FILE) throw new Error('The history to keep is too big.');
  return file;
}

/** The items that a file holds, or why it cannot be opened as what it should be: a file that was changed, sealed with another key or not ours is never half read. */
export function openItems(bin: Uint8Array, key: Uint8Array): Opened {
  if (bin.length > LARGEST_FILE) return { ok: false, reason: 'size' };
  if (bin.length < SMALLEST_FILE) return { ok: false, reason: 'tag' };
  const file = Buffer.from(bin.buffer, bin.byteOffset, bin.byteLength);
  if (!file.subarray(0, HEADER.length).equals(HEADER)) return { ok: false, reason: 'parse' };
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
    return { ok: false, reason: 'tag' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(plain));
  } catch {
    return { ok: false, reason: 'parse' };
  }
  const checked = ClipboardFileSchema.safeParse(parsed);
  return checked.success
    ? { ok: true, items: checked.data.items }
    : { ok: false, reason: 'schema' };
}

const noop = (): void => undefined;

export function createSealedStorage(deps: SealedStorageDeps): ClipboardStorage {
  const logger = deps.logger ?? silentLogger;
  /** How many writes and erases were asked for: a write is made only if neither a later write nor a later erase was asked for. */
  let asked = 0;
  /** What came of the last of them, which is what came of a write that it took the place of too. */
  let outcome: Promise<boolean> = Promise.resolve(true);
  /** The key that opens what is on the disk, once it is known. */
  let known: Buffer | null = null;
  let queue: Promise<void> = Promise.resolve();
  let failed = false;
  /**
   * A copy of the file under another name may be there that the key in use opens: one that an erase could not remove, one that a write that failed made, or one that an earlier run left. Until it is
   * gone, no write is said to leave the disk with what was written and no more. A key made anew opens none of them.
   */
  let leftBehind = false;
  /** The last try to remove such copies failed: one is there, and the page says so. */
  let lingering = false;

  /** Removes what writes left under other names, and says whether nothing of it is left. */
  async function removeLeftovers(): Promise<boolean> {
    const removed = await deps.files.removeLeftovers();
    leftBehind = !removed;
    lingering = !removed;
    return removed;
  }

  /** What an earlier run left is removed as the files are first read, with a list or without one: a copy that will not go is known before anything is written. */
  async function removeWhatAnEarlierRunLeft(): Promise<void> {
    if (asked === 0) await removeLeftovers();
  }

  /** Runs one thing at a time, in the order in which the calls were made. */
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const turn = queue.then(work);
    queue = turn.then(noop, noop);
    return turn;
  };

  /** What the key file holds: nothing, a key, or a file that is no use (sealed by another user of Windows, or damaged). */
  async function readKey(): Promise<Buffer | null | 'unusable'> {
    const bytes = await deps.files.read('clipboard.key');
    if (bytes === null) return null;
    try {
      const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
      return keyOf(deps.cipher.open(text)) ?? 'unusable';
    } catch {
      return 'unusable';
    }
  }

  /** Whether this machine can seal at all: a key that cannot be opened is another thing when nothing can be sealed (the file may well be good). */
  function canSeal(): boolean {
    try {
      deps.cipher.seal('check');
      return true;
    } catch {
      return false;
    }
  }

  async function removeAll(): Promise<boolean> {
    const bin = await deps.files.remove('clipboard.bin');
    const key = await deps.files.remove('clipboard.key');
    const leftovers = await removeLeftovers();
    return bin && key && leftovers;
  }

  /** The key to seal with: the one that is in place, or a new one that is put in place first. Null where nothing can be sealed. */
  async function keyForWriting(): Promise<Buffer | null> {
    if (known !== null) return known;
    let found = await readKey();
    if (found === 'unusable') {
      // What a key that cannot be opened sealed cannot be opened either: it is no history that anyone can use, and it goes before another is made.
      if (!(await removeAll())) throw new Error('A key that cannot be used could not be removed.');
      found = null;
    }
    if (found !== null) {
      known = found;
      leftBehind = true;
      return found;
    }
    // A copy that a key of before sealed may still be there: it goes before a new one is made, or it is said to be there.
    await removeLeftovers();
    const key = Buffer.from(deps.random(KEY_BYTES));
    let sealed: string;
    try {
      sealed = deps.cipher.seal(key.toString('base64'));
    } catch {
      return null;
    }
    // The key is in place before anything is sealed with it.
    await deps.files.write('clipboard.key', Buffer.from(sealed, 'utf8'));
    known = key;
    return key;
  }

  async function write(items: readonly ClipboardItem[]): Promise<void> {
    try {
      const key = await keyForWriting();
      if (key === null) {
        failed = true;
        return;
      }
      await deps.files.write(
        'clipboard.bin',
        sealItems(items, key, Buffer.from(deps.random(NONCE_BYTES))),
      );
      failed = false;
      if (leftBehind) await removeLeftovers();
    } catch (error) {
      failed = true;
      logger.warn('The clipboard history could not be written', failureForLog(error));
      // The file that was being made may still be there: it is tried again now, and the page says so when it stays.
      await removeLeftovers();
    }
  }

  return {
    load(): Promise<StorageLoad> {
      return inTurn(async (): Promise<StorageLoad> => {
        try {
          const bin = await deps.files.read('clipboard.bin');
          if (bin === null) {
            await removeWhatAnEarlierRunLeft();
            return { state: 'absent' };
          }
          const key = known ?? (await readKey());
          if (key === null) return { state: 'damaged' };
          if (key === 'unusable')
            return canSeal() ? { state: 'damaged' } : { state: 'unavailable' };
          await removeWhatAnEarlierRunLeft();
          known = key;
          const opened = openItems(bin, key);
          return opened.ok ? { state: 'ready', items: opened.items } : { state: 'damaged' };
        } catch (error) {
          logger.warn('The clipboard history could not be read', failureForLog(error));
          return { state: 'unavailable' };
        }
      });
    },

    save(items) {
      const mine = (asked += 1);
      outcome = inTurn(async () => {
        // A later write will say it better, and an erase that was asked for after this write is not undone by it.
        if (mine !== asked) return null;
        await write(items);
        return !failed && !leftBehind;
      }).then((reached) => reached ?? outcome);
    },

    erase(): Promise<boolean> {
      asked += 1;
      const erased = inTurn(async () => {
        const removed = await removeAll();
        // What was forgotten is not sealed by the key that stays in a copy: a new key is made for what comes after.
        known = null;
        if (removed) failed = false;
        return removed;
      });
      outcome = erased;
      return erased;
    },

    flush: () => outcome,

    failed: () => failed,

    lingering: () => lingering,
  };
}
