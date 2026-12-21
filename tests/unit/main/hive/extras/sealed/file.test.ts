import { createCipheriv } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { SealedFile, SealedRejected, type SealedCodec } from '@main/hive/extras/sealed/file';
import { MemoryWriteError } from '@main/memory/ports';
import { propertyAsync } from '../../../../support/property';
import { Draws, FakeCipher, FakeFiles, gate, rejection } from '../support/fakes';

interface Doc {
  words: string[];
}

/** A kind of document with nothing but a list of words, which reads only what it knows and keeps at most 40 of them. */
const codec: SealedCodec<Doc> = {
  magic: 'BKTST',
  version: 1,
  maxBytes: 600,
  parse(raw) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
    const words = (raw as { words?: unknown }).words;
    if (!Array.isArray(words) || words.length > 40) return null;
    if (!words.every((word): word is string => typeof word === 'string')) return null;
    return { words: [...words] };
  },
};

interface World {
  files: FakeFiles;
  cipher: FakeCipher;
  draws: Draws;
  file: SealedFile<Doc>;
}

function setup(seed = 7, kind: SealedCodec<Doc> = codec): World {
  const files = new FakeFiles();
  const cipher = new FakeCipher();
  const draws = new Draws(seed);
  const file = new SealedFile({ codec: kind, files, cipher, random: draws.random });
  return { files, cipher, draws, file };
}

const ONE: Doc = { words: ['tea', 'coffee'] };

describe('SealedFile: what it keeps and how', () => {
  it('finds nothing where nothing was written, and writes nothing to look', () => {
    const { file, files } = setup();
    expect(file.load()).toEqual({ state: 'absent' });
    expect(files.writes()).toEqual([]);
    expect(files.staleCalls).toBe(1);
  });

  it('puts the key in place before it seals anything with it, and opens what it sealed', async () => {
    const { file, files } = setup();
    await file.commit(ONE);
    expect(files.writes()).toEqual([
      'write memory.key',
      'replaced memory.key',
      'write memory.bin',
      'replaced memory.bin',
    ]);
    expect(file.load()).toEqual({ state: 'ready', value: ONE });
  });

  it('begins the file with the mark and the version of its kind, and holds no word of the document in clear', async () => {
    const { file, files } = setup();
    const planted = { words: ['an-unmistakable-marker-word'] };
    await file.commit(planted);
    const bin = Buffer.from(files.stored.get('memory.bin') ?? []);
    expect(bin.subarray(0, 6).toString('latin1')).toBe('BKTST\u0001');
    expect(bin.includes(Buffer.from('an-unmistakable-marker-word'))).toBe(false);
    expect(bin.includes(Buffer.from(JSON.stringify(planted)))).toBe(false);
  });

  it('makes one key for as long as there is a key file, and a new nonce for every write', async () => {
    const { file, draws } = setup();
    await file.commit(ONE);
    await file.commit({ words: ['one more'] });
    await file.commit({ words: [] });
    expect(draws.keys()).toHaveLength(1);
    const nonces = draws.nonces().map((nonce) => Buffer.from(nonce).toString('hex'));
    expect(nonces).toHaveLength(3);
    expect(new Set(nonces).size).toBe(3);
  });

  it('is opened by another object over the same files, with the same cipher', async () => {
    const { file, files, cipher, draws } = setup();
    await file.commit(ONE);
    const other = new SealedFile({ codec, files, cipher, random: draws.random });
    expect(other.load()).toEqual({ state: 'ready', value: ONE });
  });

  it('keeps what the kind reads of a value, and not a field that it does not know', async () => {
    const { file } = setup();
    await file.commit({ words: ['a'], extra: 'not kept' } as unknown as Doc);
    expect(file.load()).toEqual({ state: 'ready', value: { words: ['a'] } });
  });

  it('refuses, before it writes anything, a value that is not a document of its kind or is more than the kind may hold', async () => {
    const { file, files } = setup();
    const invalid = await rejection(file.commit({ words: [1] } as unknown as Doc));
    expect(invalid).toBeInstanceOf(SealedRejected);
    expect((invalid as SealedRejected).reason).toBe('invalid');
    const big = await rejection(file.commit({ words: ['x'.repeat(700)] }));
    expect((big as SealedRejected).reason).toBe('full');
    const unreadable = await rejection(file.commit(undefined as unknown as Doc));
    expect((unreadable as SealedRejected).reason).toBe('invalid');
    expect(files.writes()).toEqual([]);
  });

  it('says that a file it cannot open is locked, never writes over it, and leaves it as it is', async () => {
    const { file, files, cipher } = setup();
    await file.commit(ONE);
    const before = Buffer.from(files.stored.get('memory.bin') ?? []);
    cipher.cannotOpen = true;
    const other = new SealedFile({ codec, files, cipher, random: new Draws(1).random });
    expect(other.load()).toEqual({ state: 'locked' });
    files.log.length = 0;
    const refused = await rejection(other.commit({ words: ['replaces it'] }));
    expect(refused).toBeInstanceOf(MemoryWriteError);
    expect(files.writes()).toEqual([]);
    expect(Buffer.from(files.stored.get('memory.bin') ?? []).equals(before)).toBe(true);
  });

  it('says that a sealed file without a key is locked, and that a key that is no key is damaged', async () => {
    const { file, files } = setup();
    await file.commit(ONE);
    files.stored.delete('memory.key');
    expect(
      new SealedFile({
        codec,
        files,
        cipher: new FakeCipher(),
        random: new Draws(2).random,
      }).load(),
    ).toEqual({
      state: 'locked',
    });
    const cipher = new FakeCipher();
    files.stored.set('memory.key', Buffer.from(cipher.seal('not a key'), 'utf8'));
    expect(new SealedFile({ codec, files, cipher, random: new Draws(3).random }).load()).toEqual({
      state: 'damaged',
      reason: 'key',
    });
  });

  it('says what is wrong with a file that is not a good one, and writes over none of them', async () => {
    const { file, files } = setup();
    await file.commit(ONE);
    const good = Buffer.from(files.stored.get('memory.bin') ?? []);
    const look = (bytes: Uint8Array): unknown => {
      files.stored.set('memory.bin', bytes);
      return new SealedFile({
        codec,
        files,
        cipher: new FakeCipher(),
        random: new Draws(4).random,
      }).load();
    };
    const flipped = (at: number): Buffer => {
      const bytes = Buffer.from(good);
      bytes[at] = (bytes[at] ?? 0) ^ 0x01;
      return bytes;
    };
    expect(look(good.subarray(0, 10))).toEqual({ state: 'damaged', reason: 'tag' });
    expect(look(Buffer.concat([good, Buffer.alloc(700)]))).toEqual({
      state: 'damaged',
      reason: 'size',
    });
    // A byte of the text that was sealed, of the tag, and of the nonce: the seal says no to each.
    expect(look(flipped(good.length - 1))).toEqual({ state: 'damaged', reason: 'tag' });
    expect(look(flipped(20))).toEqual({ state: 'damaged', reason: 'tag' });
    expect(look(flipped(8))).toEqual({ state: 'damaged', reason: 'tag' });
    // The mark and the version are in the header, which is the associated data: another header is another kind of file, and says so before the seal is tried.
    expect(look(flipped(0))).toEqual({ state: 'damaged', reason: 'parse' });
    expect(look(flipped(5))).toEqual({ state: 'damaged', reason: 'parse' });
    files.stored.set('memory.bin', good);
  });

  it('does not open a document of another kind that was sealed with the same key', async () => {
    const mine = setup(11);
    await mine.file.commit(ONE);
    const other = new SealedFile<Doc>({
      codec: { ...codec, magic: 'BKOTH' },
      files: mine.files,
      cipher: mine.cipher,
      random: new Draws(12).random,
    });
    expect(other.load()).toEqual({ state: 'damaged', reason: 'parse' });
  });

  it('says that a file whose text the kind does not read is damaged by its schema, one that is not JSON by its parse, and one that is too long by its size', async () => {
    const world = setup(5);
    await world.file.commit(ONE);
    const key = Buffer.from(world.draws.keys()[0] ?? []);
    const header = Buffer.concat([Buffer.from('BKTST', 'ascii'), Buffer.from([1])]);
    const sealedBy = (plain: Buffer): Buffer => {
      const nonce = Buffer.alloc(12, 9);
      const cipher = createCipheriv('aes-256-gcm', key, nonce, { authTagLength: 16 });
      cipher.setAAD(header);
      const body = Buffer.concat([cipher.update(plain), cipher.final()]);
      return Buffer.concat([header, nonce, body, cipher.getAuthTag()]);
    };
    const look = (plain: Buffer): unknown => {
      world.files.stored.set('memory.bin', sealedBy(plain));
      return new SealedFile({
        codec,
        files: world.files,
        cipher: world.cipher,
        random: new Draws(6).random,
      }).load();
    };
    expect(look(Buffer.from('{"words":"one word"}'))).toEqual({
      state: 'damaged',
      reason: 'schema',
    });
    expect(look(Buffer.from('{not json'))).toEqual({ state: 'damaged', reason: 'parse' });
    expect(look(Buffer.from([0x7b, 0xff, 0x7d]))).toEqual({ state: 'damaged', reason: 'parse' });
    expect(look(Buffer.from(`{"words":["${'x'.repeat(700)}"]}`))).toEqual({
      state: 'damaged',
      reason: 'size',
    });
    expect(look(Buffer.from('{"words":["fine"]}'))).toEqual({
      state: 'ready',
      value: { words: ['fine'] },
    });
  });

  it('says unavailable when the files cannot be read, and writes nothing then', async () => {
    const { file, files } = setup();
    files.readFails.set('memory.bin', Object.assign(new Error('busy'), { code: 'EBUSY' }));
    expect(file.load()).toEqual({ state: 'unavailable' });
    files.log.length = 0;
    expect(await rejection(file.commit(ONE))).toBeInstanceOf(MemoryWriteError);
    expect(files.writes()).toEqual([]);
  });

  it('puts nothing in place, the key included, when the one who changes says no right before', async () => {
    const { file, files } = setup();
    const error = await rejection(file.commit(ONE, () => false));
    expect(error).toBeInstanceOf(MemoryWriteError);
    expect((error as MemoryWriteError).kind).toBe('refused');
    expect(files.stored.size).toBe(0);
    expect(files.asked).toEqual(['memory.key']);
  });

  it('asks the one who changes again before the file, and stops there when the answer has changed meanwhile', async () => {
    const { file, files } = setup();
    let answer = true;
    files.plan('memory.key', { wait: Promise.resolve() });
    const error = await rejection(
      file.commit(ONE, () => {
        const was = answer;
        answer = false;
        return was;
      }),
    );
    expect((error as MemoryWriteError).kind).toBe('refused');
    expect(files.stored.has('memory.bin')).toBe(false);
  });

  it('serialises its writes: no two files are written at once, whatever the order that they were asked in', async () => {
    const { file, files } = setup();
    const hold = gate();
    files.plan('memory.key', { wait: hold.promise });
    const first = file.commit({ words: ['first'] });
    const second = file.commit({ words: ['second'] });
    hold.open();
    await Promise.all([first, second]);
    expect(files.maxActive).toBe(1);
    expect(file.load()).toEqual({ state: 'ready', value: { words: ['second'] } });
  });

  it('reads the files again after a write whose outcome is not known, and says what they hold', async () => {
    const { file, files } = setup();
    await file.commit(ONE);
    files.plan('memory.bin', { replaceThenFail: new MemoryWriteError('unknown-outcome', 'maybe') });
    const error = await rejection(file.commit({ words: ['maybe'] }));
    expect((error as MemoryWriteError).kind).toBe('unknown-outcome');
    files.log.length = 0;
    expect(file.load()).toEqual({ state: 'ready', value: { words: ['maybe'] } });
    expect(files.reads()).toBeGreaterThan(0);
  });

  it('turns a failure that is no error of its own into one that says that the file could not be written', async () => {
    const { file, files } = setup();
    await file.commit(ONE);
    files.plan('memory.bin', { fail: new Error('disk full') });
    const error = await rejection(file.commit({ words: ['x'] }));
    expect(error).toBeInstanceOf(MemoryWriteError);
    expect((error as MemoryWriteError).kind).toBe('io');
    expect(file.load()).toEqual({ state: 'ready', value: ONE });
  });

  it('puts the files aside and begins again, and says so when it cannot', async () => {
    const { file, files } = setup();
    await file.commit(ONE);
    file.startFresh();
    expect(files.aside).toHaveLength(1);
    expect(file.load()).toEqual({ state: 'absent' });
    files.moveAsideError = new Error('in use');
    expect(() => file.startFresh()).toThrow(MemoryWriteError);
  });

  it('says that an older copy stands while a temporary file cannot be removed, and tries again at every look', () => {
    const { file, files } = setup();
    files.staleError = new Error('in use');
    file.load();
    expect(file.leftover()).toBe(true);
    files.staleError = null;
    file.retryCleanup();
    expect(file.leftover()).toBe(false);
    expect(files.staleCalls).toBe(2);
  });

  it('refuses a kind that is not well formed', () => {
    const files = new FakeFiles();
    const make = (changes: Partial<SealedCodec<Doc>>): SealedFile<Doc> =>
      new SealedFile({
        codec: { ...codec, ...changes },
        files,
        cipher: new FakeCipher(),
        random: new Draws(1).random,
      });
    expect(() => make({ magic: 'short' })).toThrow();
    expect(() => make({ magic: 'bktst' })).toThrow();
    expect(() => make({ version: 0 })).toThrow();
    expect(() => make({ version: 256 })).toThrow();
    expect(() => make({ maxBytes: 0 })).toThrow();
    expect(() => make({})).not.toThrow();
  });
});

propertyAsync('SealedFile: opens whatever it sealed, for any list of words', async (random) => {
  const world = setup(random.int(1, 1_000_000));
  const words = random.list(0, 12, () => random.text(0, 24));
  let size = 0;
  const doc: Doc = { words: [] };
  for (const word of words) {
    size += Buffer.byteLength(JSON.stringify(word)) + 1;
    if (size < 400) doc.words.push(word);
  }
  await world.file.commit(doc);
  expect(world.file.load()).toEqual({ state: 'ready', value: doc });
});
