import { describe, expect, it } from 'vitest';
import {
  findSets,
  type DuplicateCandidate,
  type GroupOptions,
  type HashPort,
} from '@main/hive/tools/files/duplicates/group';

/** Files of a folder by their content: the size of a file is the length of its content, and its hash is what was read of it. */
function disk(files: Record<string, string>, unreadable: readonly string[] = []) {
  const reads: string[] = [];
  const hashes: HashPort = {
    hash: (path, limit) => {
      reads.push(`${limit === null ? 'all' : 'part'} ${path}`);
      const content = files[path];
      if (content === undefined || unreadable.includes(path)) return Promise.resolve(null);
      return Promise.resolve(limit === null ? content : content.slice(0, limit));
    },
  };
  const candidates: DuplicateCandidate[] = Object.entries(files).map(([path, content]) => ({
    path,
    was: { id: path, sizeBytes: content.length, modifiedAt: 0 },
  }));
  return { candidates, hashes, reads };
}

const signal = new AbortController().signal;

async function sets(files: Record<string, string>, options: GroupOptions = {}) {
  const made = disk(files);
  const found = await findSets(made.candidates, made.hashes, signal, {
    partialBytes: 4,
    ...options,
  });
  if (found === 'stopped') throw new Error('stopped');
  return { ...found, names: found.sets.map((set) => set.files.map((file) => file.path)) };
}

describe('the sets of files that hold the same bytes', () => {
  it('are of files of one size with one content, and an empty file is in none', async () => {
    const found = await sets({
      b: 'same',
      a: 'same',
      c: 'sam!',
      d: 'alone here',
      e: '',
      f: '',
    });
    expect(found.names).toEqual([['a', 'b']]);
    expect(found.sets[0]).toMatchObject({ sizeBytes: 4, hash: 'same' });
    expect(found).toMatchObject({ complete: true, unreadable: 0 });
  });

  it('read a long file whole only when its first part is that of another file of its size', async () => {
    const made = disk({ a: 'headAAAA', b: 'headAAAA', c: 'headBBBB', d: 'tailCCCC' });
    const found = await findSets(made.candidates, made.hashes, signal, { partialBytes: 4 });
    expect(found !== 'stopped' && found.sets.map((set) => set.files.map((f) => f.path))).toEqual([
      ['a', 'b'],
    ]);
    expect(made.reads.filter((read) => read.startsWith('all'))).toEqual([
      'all a',
      'all b',
      'all c',
    ]);
  });

  it('put the sets that would free the most first, and the files of a set in the order of their names', async () => {
    const found = await sets({
      z: 'aa',
      y: 'aa',
      x: 'bbbbbbbb',
      w: 'bbbbbbbb',
      v: 'ccc',
      u: 'ccc',
      t: 'ccc',
    });
    expect(found.names).toEqual([
      ['w', 'x'],
      ['t', 'u', 'v'],
      ['y', 'z'],
    ]);
  });

  it('leave out a file that cannot be read, and still find the others', async () => {
    const made = disk({ a: 'twin', b: 'twin', c: 'twin' }, ['b']);
    const found = await findSets(made.candidates, made.hashes, signal);
    expect(found).toMatchObject({ unreadable: 1, complete: true });
    expect(found !== 'stopped' && found.sets[0]?.files.map((file) => file.path)).toEqual([
      'a',
      'c',
    ]);
  });

  it('say when the bound on the bytes read left files unread, and still look at smaller groups after a larger one that does not fit', async () => {
    const found = await sets(
      { a: 'biggestbiggest', b: 'biggestbiggest', c: 'ab', d: 'ab' },
      // The first parts of the large ones are read (8 bytes), their whole is not (28), and the small ones are (4).
      { maxHashedBytes: 14 },
    );
    expect(found.names).toEqual([['c', 'd']]);
    expect(found.complete).toBe(false);
  });

  it('say when the time was up before everything was read', async () => {
    let looks = 0;
    const found = await sets(
      { a: 'aa', b: 'aa', c: 'bbbb', d: 'bbbb' },
      {
        expired: () => (looks += 1) > 2,
      },
    );
    expect(found.names).toEqual([['c', 'd']]);
    expect(found.complete).toBe(false);
  });

  it('are not looked for any more once stopped', async () => {
    const stop = new AbortController();
    const made = disk({ a: 'aa', b: 'aa', c: 'bb', d: 'bb' });
    const hashes: HashPort = {
      hash: (path, limit, at) => {
        stop.abort();
        return made.hashes.hash(path, limit, at);
      },
    };
    expect(await findSets(made.candidates, hashes, stop.signal)).toBe('stopped');
    expect(made.reads).toHaveLength(1);
  });

  it('end a read that is under way when the time is up, and say that not everything was read', async () => {
    const deadline = new AbortController();
    const made = disk({ a: 'aa', b: 'aa' });
    const hashes: HashPort = {
      hash: (_path, _limit, at) => {
        deadline.abort();
        return Promise.resolve(at.aborted ? null : 'x');
      },
    };
    const found = await findSets(made.candidates, hashes, signal, { deadline: deadline.signal });
    expect(found).toEqual({ sets: [], complete: false, unreadable: 0 });
  });

  it('are what a plain comparison of the contents finds, whatever the files', async () => {
    let seed = 20261222;
    const random = (below: number): number => {
      seed = (seed * 48271) % 2147483647;
      return seed % below;
    };
    for (let round = 0; round < 300; round += 1) {
      const started = seed;
      const files: Record<string, string> = {};
      const count = random(12);
      for (let n = 0; n < count; n += 1) {
        files[`f${String(n)}`] = Array.from({ length: random(7) }, () => 'ab'[random(2)]).join('');
      }
      const same = new Map<string, string[]>();
      for (const [name, content] of Object.entries(files)) {
        if (content !== '') same.set(content, [...(same.get(content) ?? []), name]);
      }
      const expected = [...same.values()].filter((names) => names.length > 1).map((n) => n.sort());
      const found = await sets(files, { partialBytes: 1 + random(4) });
      expect(
        found.names.map((names) => names.join()).sort(),
        `seed ${String(started)}: ${JSON.stringify(files)}`,
      ).toEqual(expected.map((names) => names.join()).sort());
    }
  });
});
