import { createCipheriv, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { CLIPBOARD_FILE_VERSION, type ClipboardItem } from '@shared/hive/tools/clipboard/item';
import { createClipboardHistory } from '@main/hive/tools/clipboard/history';
import type { ClipboardStorage } from '@main/hive/tools/clipboard/ports';
import {
  createSealedStorage,
  openItems,
  sealItems,
  type KeyCipher,
  type SealedFiles,
  type SealedName,
} from '@main/hive/tools/clipboard/sealed';
import { property } from '../../../../support/property';
import { FakeClipboard, FakeEvery, notepad, SELF_PID } from './support';

const NOW = Date.UTC(2026, 11, 21, 12, 0, 0);

/** Lets everything that can happen without a gate being opened happen. */
const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

const item = (id: string, text: string, extra: Partial<ClipboardItem> = {}): ClipboardItem => ({
  id,
  text,
  at: NOW,
  app: 'notepad',
  pinned: false,
  kind: 'text',
  ...extra,
});

const ITEMS = [
  item('a', 'the quarterly numbers are bad'),
  item('b', 'https://example.com/x', { kind: 'url', pinned: true }),
];

/** The files of the history in a map, which a test can make fail, and hold up. */
class MemFiles implements SealedFiles {
  readonly bytes = new Map<SealedName, Uint8Array>();
  readonly leftovers: string[] = [];
  /** What was done, in order. */
  readonly log: string[] = [];
  failWrite: Error | null = null;
  removable = true;
  leftoversRemovable = true;
  /** A write waits for this before it is made. */
  gate: Promise<void> | null = null;

  read(name: SealedName): Promise<Uint8Array | null> {
    return Promise.resolve(this.bytes.get(name) ?? null);
  }

  async write(name: SealedName, data: Uint8Array): Promise<void> {
    this.log.push(`write ${name}`);
    // Whether the disk refuses a write is settled when it begins, so that a write that is held up and a later one can end differently.
    const refusal = this.failWrite;
    if (this.gate !== null) await this.gate;
    if (refusal !== null) throw refusal;
    this.bytes.set(name, Uint8Array.from(data));
  }

  remove(name: SealedName): Promise<boolean> {
    this.log.push(`remove ${name}`);
    if (!this.removable) return Promise.resolve(false);
    this.bytes.delete(name);
    return Promise.resolve(true);
  }

  removeLeftovers(): Promise<boolean> {
    this.log.push('remove leftovers');
    if (!this.leftoversRemovable) return Promise.resolve(false);
    this.leftovers.length = 0;
    return Promise.resolve(true);
  }

  count(entry: string): number {
    return this.log.filter((line) => line === entry).length;
  }
}

/** A cipher that seals by a change of the text that only it undoes, and that can be made to fail as the real one does. */
class FakeCipher implements KeyCipher {
  canSeal = true;
  /** Another user of Windows sealed what is opened: it cannot be opened. */
  foreign = false;

  seal(text: string): string {
    if (!this.canSeal) throw new Error('Sealing is not available on this machine.');
    return Buffer.from(`sealed:${text}`, 'utf8').toString('base64');
  }

  open(sealed: string): string {
    if (!this.canSeal || this.foreign) throw new Error('The text cannot be opened.');
    const text = Buffer.from(sealed, 'base64').toString('utf8');
    if (!text.startsWith('sealed:')) throw new Error('Not a sealed text.');
    return text.slice('sealed:'.length);
  }
}

function world() {
  const files = new MemFiles();
  const cipher = new FakeCipher();
  const storage = createSealedStorage({ files, cipher, random: (bytes) => randomBytes(bytes) });
  /** Lets the writes that were asked for happen. */
  const settle = (): Promise<unknown> => storage.load();
  return { files, cipher, storage, settle };
}

describe('the sealed file of the clipboard history', () => {
  it('keeps the history over a restart: what was saved is what is loaded, in the same order', async () => {
    const { files, storage, settle } = world();
    storage.save(ITEMS);
    await settle();
    expect(files.bytes.has('clipboard.key')).toBe(true);
    expect(files.bytes.has('clipboard.bin')).toBe(true);
    // A new run of the program over the same files, with a cipher that opens the same key.
    const again = createSealedStorage({
      files,
      cipher: new FakeCipher(),
      random: (bytes) => randomBytes(bytes),
    });
    expect(await again.load()).toEqual({ state: 'ready', items: ITEMS });
  });

  it('writes nothing of what was copied in the clear: not in the file, not in the key file', async () => {
    const { files, storage, settle } = world();
    storage.save(ITEMS);
    await settle();
    for (const bytes of files.bytes.values()) {
      const text = Buffer.from(bytes).toString('latin1');
      expect(text).not.toContain('quarterly');
      expect(text).not.toContain('example.com');
    }
    const bin = files.bytes.get('clipboard.bin');
    expect(
      Buffer.from(bin ?? [])
        .subarray(0, 5)
        .toString('ascii'),
    ).toBe('BKCLP');
  });

  it('puts the key in place before it seals anything with it, makes one key only, and a new nonce for every write', async () => {
    const { files, storage, settle } = world();
    storage.save(ITEMS);
    await settle();
    const key = Buffer.from(files.bytes.get('clipboard.key') ?? []);
    const first = Buffer.from(files.bytes.get('clipboard.bin') ?? []);
    storage.save(ITEMS);
    await settle();
    expect(Buffer.from(files.bytes.get('clipboard.key') ?? []).equals(key)).toBe(true);
    const second = Buffer.from(files.bytes.get('clipboard.bin') ?? []);
    expect(second.equals(first)).toBe(false);
    expect(files.log.filter((line) => line.startsWith('write'))).toEqual([
      'write clipboard.key',
      'write clipboard.bin',
      'write clipboard.bin',
    ]);
  });

  it('says that there is nothing when there is no file, and that there is nothing to use when there is a file and no key', async () => {
    const { files, storage } = world();
    expect(await storage.load()).toEqual({ state: 'absent' });
    files.bytes.set('clipboard.key', Buffer.from('anything'));
    expect(await storage.load()).toEqual({ state: 'absent' });
    files.bytes.set('clipboard.bin', Buffer.alloc(80, 1));
    files.bytes.delete('clipboard.key');
    expect(await storage.load()).toEqual({ state: 'damaged' });
  });

  it('says that a file sealed by another user is of no use, and that nothing can be told when this machine cannot seal at all', async () => {
    const { files, cipher, storage, settle } = world();
    storage.save(ITEMS);
    await settle();
    files.log.length = 0;
    const other = createSealedStorage({ files, cipher, random: (bytes) => randomBytes(bytes) });
    cipher.foreign = true;
    expect(await other.load()).toEqual({ state: 'damaged' });
    cipher.canSeal = false;
    const unable = createSealedStorage({ files, cipher, random: (bytes) => randomBytes(bytes) });
    expect(await unable.load()).toEqual({ state: 'unavailable' });
    // Nothing was removed on the way: the file may well be good when the machine can seal again.
    expect(files.log.some((line) => line.startsWith('remove'))).toBe(false);
  });

  it('writes nothing, and says so, where the machine cannot seal; and writes when it can', async () => {
    const { files, cipher, storage, settle } = world();
    cipher.canSeal = false;
    storage.save(ITEMS);
    await settle();
    expect(files.bytes.size).toBe(0);
    expect(storage.failed()).toBe(true);
    cipher.canSeal = true;
    storage.save(ITEMS);
    await settle();
    expect(files.bytes.has('clipboard.bin')).toBe(true);
    expect(storage.failed()).toBe(false);
  });

  it('says that a write failed, and tries again at the next one', async () => {
    const { files, storage, settle } = world();
    files.failWrite = new Error('The disk is full.');
    storage.save(ITEMS);
    await settle();
    expect(storage.failed()).toBe(true);
    files.failWrite = null;
    storage.save(ITEMS);
    await settle();
    expect(storage.failed()).toBe(false);
    expect(await storage.load()).toMatchObject({ state: 'ready' });
  });

  it('answers a flush once the writes that were asked for are made, and says whether the last one reached the disk', async () => {
    const { files, storage } = world();
    let release: () => void = () => undefined;
    files.gate = new Promise((resolve) => {
      release = resolve;
    });
    storage.save(ITEMS);
    let answered = false;
    const flushed = storage.flush().then((reached) => {
      answered = true;
      return reached;
    });
    await flush();
    expect(answered).toBe(false);
    release();
    expect(await flushed).toBe(true);
    expect(files.bytes.has('clipboard.bin')).toBe(true);
  });

  it('says in a flush that the last write did not reach the disk, as long as that is so, and that nothing was written when there was nothing to write', async () => {
    const { files, cipher, storage } = world();
    expect(await storage.flush()).toBe(true);
    files.failWrite = new Error('The disk is full.');
    storage.save(ITEMS);
    expect(await storage.flush()).toBe(false);
    files.failWrite = null;
    cipher.canSeal = false;
    storage.save(ITEMS);
    expect(await storage.flush()).toBe(false);
    cipher.canSeal = true;
    storage.save(ITEMS);
    expect(await storage.flush()).toBe(true);
  });

  it('does not say in a flush that a write that an erase made unnecessary was lost', async () => {
    const { files, storage } = world();
    files.failWrite = new Error('The disk is full.');
    storage.save(ITEMS);
    expect(await storage.flush()).toBe(false);
    expect(await storage.erase()).toBe(true);
    expect(await storage.flush()).toBe(true);
  });

  it.each<[string, boolean, (files: MemFiles, storage: ClipboardStorage) => void]>([
    ['a write that is made', true, (_files, storage) => storage.save([ITEMS[1] as ClipboardItem])],
    [
      'a write that the disk refuses',
      false,
      (files, storage) => {
        files.failWrite = new Error('The file is locked.');
        storage.save([ITEMS[1] as ClipboardItem]);
      },
    ],
    ['an erase that removes the files', true, (_files, storage) => void storage.erase()],
    [
      'an erase that cannot remove them',
      false,
      (files, storage) => {
        files.removable = false;
        void storage.erase();
      },
    ],
  ])(
    'answers a flush with %s that came in place of the write it waited for, and not before that is done',
    async (_what, reached, replace) => {
      const { files, storage, settle } = world();
      let release: () => void = () => undefined;
      files.gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      // An older write is held by the disk; the deletion of one item waits behind it, and its flush with it.
      storage.save(ITEMS);
      await flush();
      storage.save([ITEMS[1] as ClipboardItem]);
      let done = -1;
      const flushed = storage.flush().then((answer) => {
        done = files.log.length;
        return answer;
      });
      replace(files, storage);
      await flush();
      expect(done).toBe(-1);
      release();
      expect(await flushed).toBe(reached);
      await settle();
      expect(done).toBe(files.log.length);
    },
  );

  it('makes a new key when the one in place cannot be opened, after removing what it sealed', async () => {
    const { files, cipher, storage, settle } = world();
    storage.save(ITEMS);
    await settle();
    const stale = Buffer.from(files.bytes.get('clipboard.bin') ?? []);
    const next = createSealedStorage({ files, cipher, random: (bytes) => randomBytes(bytes) });
    cipher.foreign = true;
    next.save([item('c', 'a new copy')]);
    // The key cannot be opened but the machine can seal: the old files go and new ones are made.
    await next.load();
    const fresh = Buffer.from(files.bytes.get('clipboard.bin') ?? []);
    expect(fresh.equals(stale)).toBe(false);
  });

  it('does not write over what it could not remove when the key cannot be opened', async () => {
    const { files, cipher, storage, settle } = world();
    storage.save(ITEMS);
    await settle();
    const before = Buffer.from(files.bytes.get('clipboard.bin') ?? []);
    const next = createSealedStorage({ files, cipher, random: (bytes) => randomBytes(bytes) });
    cipher.foreign = true;
    files.removable = false;
    next.save([item('c', 'a new copy')]);
    await next.load();
    expect(next.failed()).toBe(true);
    expect(Buffer.from(files.bytes.get('clipboard.bin') ?? []).equals(before)).toBe(true);
  });

  describe('forgetting', () => {
    it('removes the file, the key and what a write that was cut off left, and says that nothing is left', async () => {
      const { files, storage, settle } = world();
      storage.save(ITEMS);
      await settle();
      files.leftovers.push('clipboard.bin.0123456789ab.tmp');
      expect(await storage.erase()).toBe(true);
      expect(files.bytes.size).toBe(0);
      expect(files.leftovers).toEqual([]);
      expect(await storage.load()).toEqual({ state: 'absent' });
    });

    it('says that something is left when a file cannot be removed, and removes it at the next try', async () => {
      const { files, storage, settle } = world();
      storage.save(ITEMS);
      await settle();
      files.removable = false;
      expect(await storage.erase()).toBe(false);
      expect(files.bytes.has('clipboard.bin')).toBe(true);
      files.removable = true;
      files.leftoversRemovable = false;
      expect(await storage.erase()).toBe(false);
      expect(files.bytes.size).toBe(0);
      files.leftoversRemovable = true;
      expect(await storage.erase()).toBe(true);
    });

    it('makes a new key for what is kept after it, so that a copy of the old file stays shut', async () => {
      const { files, storage, settle } = world();
      storage.save(ITEMS);
      await settle();
      const oldKey = Buffer.from(files.bytes.get('clipboard.key') ?? []);
      await storage.erase();
      storage.save(ITEMS);
      await settle();
      expect(files.bytes.has('clipboard.key')).toBe(true);
      expect(Buffer.from(files.bytes.get('clipboard.key') ?? []).equals(oldKey)).toBe(false);
    });

    it('does not go on saying that a write failed once everything is removed', async () => {
      const { files, storage, settle } = world();
      files.failWrite = new Error('The disk is full.');
      storage.save(ITEMS);
      await settle();
      expect(storage.failed()).toBe(true);
      expect(await storage.erase()).toBe(true);
      expect(storage.failed()).toBe(false);
    });

    it('never lets a write that was asked for before it be made after it', async () => {
      const { files, storage } = world();
      let release: () => void = () => undefined;
      files.gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      // The first write is under way (it waits for the disk), two more wait behind it, and then the erase is asked for.
      storage.save(ITEMS);
      await flush();
      storage.save([item('c', 'second')]);
      storage.save([item('d', 'third')]);
      const erased = storage.erase();
      release();
      expect(await erased).toBe(true);
      expect(files.bytes.size).toBe(0);
      expect(await storage.load()).toEqual({ state: 'absent' });
      // Only the write that was under way was made: the two that waited would have been removed at once, so they were not made at all.
      expect(files.count('write clipboard.bin')).toBe(1);
    });

    it('makes a write that was asked for after it, and only the last of those that wait', async () => {
      const { files, storage, settle } = world();
      let release: () => void = () => undefined;
      files.gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      storage.save(ITEMS);
      await flush();
      const erased = storage.erase();
      storage.save([item('c', 'after one')]);
      storage.save([item('d', 'after two')]);
      release();
      await erased;
      files.gate = null;
      await settle();
      const loaded = await storage.load();
      expect(loaded).toEqual({ state: 'ready', items: [item('d', 'after two')] });
      // The writes that were asked for before the erase, and the first of the two after it, were never made.
      expect(files.count('write clipboard.bin')).toBe(2);
    });
  });

  describe('a file that has been changed', () => {
    it('is of no use, whatever byte of it was changed', async () => {
      const { files, storage, settle } = world();
      storage.save(ITEMS);
      await settle();
      const original = Buffer.from(files.bytes.get('clipboard.bin') ?? []);
      for (let at = 0; at < original.length; at += 1) {
        const changed = Buffer.from(original);
        changed[at] = (changed[at] ?? 0) ^ 0x01;
        files.bytes.set('clipboard.bin', changed);
        const loaded = await storage.load();
        if (loaded.state !== 'damaged')
          throw new Error(`byte ${String(at)} was changed and the file was ${loaded.state}`);
      }
    });

    it('is of no use when it is cut short, empty, or longer than a file of ours can be', async () => {
      const { files, storage, settle } = world();
      storage.save(ITEMS);
      await settle();
      const original = Buffer.from(files.bytes.get('clipboard.bin') ?? []);
      for (const bytes of [
        original.subarray(0, 10),
        Buffer.alloc(0),
        original.subarray(0, original.length - 1),
        Buffer.alloc(8 * 1024 * 1024 + 1, 7),
      ]) {
        files.bytes.set('clipboard.bin', bytes);
        expect(await storage.load()).toEqual({ state: 'damaged' });
      }
    });
  });
});

describe('a deletion once the list is no longer to be kept on the disk', () => {
  it('is not said to be off the disk while a file that could not be removed still holds the item, and removes it when it can', async () => {
    const { files, cipher, storage } = world();
    storage.save(ITEMS);
    expect(await storage.flush()).toBe(true);
    const onTheNextStart = (): Promise<unknown> =>
      createSealedStorage({ files, cipher, random: (bytes) => randomBytes(bytes) }).load();
    const clipboard = new FakeClipboard();
    const policy = { enabled: true, keepOnDisk: true, readOnly: false, rules: [] };
    const history = createClipboardHistory({
      storage,
      probe: clipboard,
      text: clipboard,
      foreground: () => Promise.resolve(notepad),
      selfPid: SELF_PID,
      policy: () => policy,
      isPrivate: () => false,
      every: new FakeEvery().every,
      now: () => NOW,
      newId: () => 'new',
    });
    history.refresh();
    await history.poll();

    // The user turns "Keep it when Beekeeper closes" off while another program holds the files.
    files.removable = false;
    policy.keepOnDisk = false;
    history.refresh();
    expect(await history.remove({ id: 'a' })).toMatchObject({ ok: true, onDisk: false });
    expect(await onTheNextStart()).toEqual({ state: 'ready', items: ITEMS });
    expect(history.status().diskProblem).toBe(true);

    files.removable = true;
    expect(await history.remove({ id: 'b' })).toMatchObject({ ok: true, onDisk: true });
    expect(await onTheNextStart()).toEqual({ state: 'absent' });
    expect(history.status().diskProblem).toBe(false);
    history.dispose();
  });
});

describe('a deletion after keeping on the disk was turned off and on while a copy could not be removed (c-adv 125109 F2)', () => {
  it('is not said to be off the disk while the copy is there, by this run of the program or by a later one', async () => {
    const { files, cipher, storage } = world();
    storage.save(ITEMS);
    expect(await storage.flush()).toBe(true);
    // A program holds a copy of the file that a write that was cut off left: the erase cannot remove it.
    files.leftovers.push('clipboard.bin.0123456789ab.tmp');
    files.leftoversRemovable = false;
    expect(await storage.erase()).toBe(false);
    storage.save([ITEMS[1] as ClipboardItem]);
    expect(await storage.flush()).toBe(false);
    const later = createSealedStorage({ files, cipher, random: (bytes) => randomBytes(bytes) });
    later.save([ITEMS[1] as ClipboardItem]);
    expect(await later.flush()).toBe(false);
    files.leftoversRemovable = true;
    storage.save([ITEMS[1] as ClipboardItem]);
    expect(await storage.flush()).toBe(true);
    expect(files.leftovers).toEqual([]);
  });
});

describe('a write that failed and left its copy behind (c-sec 201421 F1, c-win 202033 F1, c-adv 202959 F1)', () => {
  it('is not said to be off the disk by the next write until that copy is removed', async () => {
    const { files, storage } = world();
    storage.save(ITEMS);
    expect(await storage.flush()).toBe(true);
    // The write fails, and the file that it was making cannot be removed (a program holds it).
    files.leftovers.push('clipboard.bin.0123456789ab.tmp');
    files.leftoversRemovable = false;
    files.failWrite = new Error('The file is locked.');
    storage.save(ITEMS);
    expect(await storage.flush()).toBe(false);
    // The page says that the copy is there, not only that the list is in memory (c-sec 213045 F2).
    expect(storage.lingering?.()).toBe(true);
    files.failWrite = null;
    storage.save([ITEMS[1] as ClipboardItem]);
    expect(await storage.flush()).toBe(false);
    files.leftoversRemovable = true;
    storage.save([ITEMS[1] as ClipboardItem]);
    expect(await storage.flush()).toBe(true);
    expect(files.leftovers).toEqual([]);
    expect(storage.lingering?.()).toBe(false);
  });

  it('is not said to be off the disk after a new key is made while a copy will not go (c-sec 213045 F1)', async () => {
    const { files, storage } = world();
    // The list and its key are gone, and a copy that was made before them would not go.
    files.leftovers.push('clipboard.bin.0123456789ab.tmp');
    files.leftoversRemovable = false;
    storage.save(ITEMS);
    expect(await storage.flush()).toBe(false);
    expect(storage.lingering?.()).toBe(true);
    files.leftoversRemovable = true;
    storage.save(ITEMS);
    expect(await storage.flush()).toBe(true);
  });

  it('is found at the next start also when the list itself was never written (c-cor 210317 F2)', async () => {
    const { files, cipher } = world();
    // The first write of a list failed, and the file that it was making would not go: there is no clipboard.bin.
    files.leftovers.push('clipboard.bin.0123456789ab.tmp');
    files.leftoversRemovable = false;
    const later = createSealedStorage({ files, cipher, random: (bytes) => randomBytes(bytes) });
    expect(await later.load()).toEqual({ state: 'absent' });
    expect(later.lingering?.()).toBe(true);
    files.leftoversRemovable = true;
    expect(await later.erase()).toBe(true);
    expect(later.lingering?.()).toBe(false);
  });

  it('is told to the page as something that could not be removed, after a restart too (c-cor 200540 F2)', async () => {
    const { files, cipher, storage } = world();
    storage.save(ITEMS);
    expect(await storage.flush()).toBe(true);
    files.leftovers.push('clipboard.bin.0123456789ab.tmp');
    files.leftoversRemovable = false;
    files.removable = false;
    expect(await storage.erase()).toBe(false);
    const clipboard = new FakeClipboard();
    const history = createClipboardHistory({
      storage: createSealedStorage({ files, cipher, random: (bytes) => randomBytes(bytes) }),
      probe: clipboard,
      text: clipboard,
      foreground: () => Promise.resolve(notepad),
      selfPid: SELF_PID,
      policy: () => ({ enabled: true, keepOnDisk: true, readOnly: false, rules: [] }),
      isPrivate: () => false,
      every: new FakeEvery().every,
      now: () => NOW,
      newId: () => 'new',
    });
    history.refresh();
    await history.poll();
    expect(history.status()).toMatchObject({ diskProblem: true, saveProblem: false });
    files.removable = true;
    files.leftoversRemovable = true;
    expect(await history.clear()).toMatchObject({ diskCleared: true });
    expect(history.status().diskProblem).toBe(false);
    history.dispose();
  });
});

describe('the format of the sealed file', () => {
  const key = randomBytes(32);

  /** A file sealed with this key whose plain text is what is given, which `sealItems` would never make. */
  function sealedWith(plain: string, withKey: Uint8Array = key): Uint8Array {
    const header = Buffer.concat([
      Buffer.from('BKCLP', 'ascii'),
      Buffer.from([CLIPBOARD_FILE_VERSION]),
    ]);
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', withKey, nonce, { authTagLength: 16 });
    cipher.setAAD(header);
    const body = Buffer.concat([cipher.update(Buffer.from(plain, 'utf8')), cipher.final()]);
    return Buffer.concat([header, nonce, body, cipher.getAuthTag()]);
  }

  it('gives back what was sealed, and nothing is sealed that is not valid', () => {
    const file = sealItems(ITEMS, key, randomBytes(12));
    expect(openItems(file, key)).toEqual({ ok: true, items: ITEMS });
    expect(() => sealItems([item('', 'no id')], key, randomBytes(12))).toThrow();
    expect(() =>
      sealItems(
        Array.from({ length: 51 }, (_unused, index) => item(`i${String(index)}`, 'x')),
        key,
        randomBytes(12),
      ),
    ).toThrow();
  });

  it('says why a file cannot be opened', () => {
    const items = JSON.stringify({ version: 1, items: ITEMS });
    expect(openItems(sealedWith(items), key)).toEqual({ ok: true, items: ITEMS });
    expect(openItems(sealedWith(items), randomBytes(32))).toEqual({ ok: false, reason: 'tag' });
    expect(openItems(sealedWith('not json'), key)).toEqual({ ok: false, reason: 'parse' });
    expect(openItems(sealedWith(JSON.stringify({ version: 2, items: [] })), key)).toEqual({
      ok: false,
      reason: 'schema',
    });
    expect(
      openItems(sealedWith(JSON.stringify({ version: 1, items: [{ id: 'a' }] })), key),
    ).toEqual({ ok: false, reason: 'schema' });
    expect(openItems(Buffer.concat([Buffer.from('NOTOURS'), Buffer.alloc(60)]), key)).toEqual({
      ok: false,
      reason: 'parse',
    });
    expect(openItems(Buffer.alloc(10), key)).toEqual({ ok: false, reason: 'tag' });
  });

  property(
    'a file of any items that are valid is opened with its key and with no other, and a changed byte is never read as a history',
    (random) => {
      const items = random.list(0, 8, (index) =>
        item(`n${String(index)}`, random.text(1, 60), {
          pinned: random.chance(0.2),
          app: random.chance(0.8) ? 'notepad' : null,
        }),
      );
      const file = sealItems(items, key, randomBytes(12));
      const opened = openItems(file, key);
      if (
        !opened.ok ||
        opened.items.map((entry) => `${entry.id}|${entry.text}|${String(entry.pinned)}`).join() !==
          items.map((entry) => `${entry.id}|${entry.text}|${String(entry.pinned)}`).join()
      ) {
        throw new Error('the items did not come back');
      }
      if (openItems(file, randomBytes(32)).ok) throw new Error('another key opened the file');
      const changed = Buffer.from(file);
      const at = random.int(0, changed.length - 1);
      changed[at] = (changed[at] ?? 0) ^ (1 << random.int(0, 7));
      if (openItems(changed, key).ok)
        throw new Error(`a change of byte ${String(at)} was read as a history`);
    },
    { runs: 120 },
  );
});
