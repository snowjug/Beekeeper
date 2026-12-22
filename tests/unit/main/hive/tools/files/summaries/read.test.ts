import { describe, expect, it } from 'vitest';
import {
  readDocument,
  type ReadDeps,
  type ReadLimits,
} from '@main/hive/tools/files/summaries/read';
import { FakeDisk } from '../../../developer/support/fakeDisk';

const DOWNLOADS = 'C:\\Users\\me\\Downloads';
const FILE = `${DOWNLOADS}\\Work\\notes.txt`;
const signal = new AbortController().signal;
const WHOLE: ReadLimits = { maxBytes: 1000, partial: false };
const HEAD: ReadLimits = { maxBytes: 4, partial: true };

function world(over: Partial<ReadDeps> = {}): { disk: FakeDisk; deps: ReadDeps } {
  const disk = new FakeDisk();
  disk.file(FILE, 'what the notes say');
  disk.file('C:\\Users\\me\\Secret\\keys.txt', 'the keys');
  const deps: ReadDeps = {
    disk,
    roots: () => [DOWNLOADS],
    protectedPaths: () => [`${DOWNLOADS}\\Kept`],
    isLocal: () => Promise.resolve(true),
    resolve: (path) => disk.realpath(path).catch(() => null),
    ...over,
  };
  return { disk, deps };
}

const read = (deps: ReadDeps, path = FILE, limits = WHOLE, stop = signal) =>
  readDocument(deps, path, limits, stop);

describe('the bytes of a document that was found', () => {
  it('are read through the file that was opened, the first of them only when that is enough', async () => {
    const { deps } = world();
    const whole = await read(deps);
    expect(whole).toMatchObject({ ok: true, cut: false });
    expect(whole.ok && whole.bytes.toString()).toBe('what the notes say');
    const head = await read(deps, FILE, HEAD);
    expect(head).toMatchObject({ ok: true, cut: true });
    expect(head.ok && head.bytes.toString()).toBe('what');
    expect(await read(deps, FILE, { maxBytes: 4, partial: false })).toEqual({
      ok: false,
      why: 'too-large',
    });
  });

  it('are not those of a file of secrets, one outside the folders of the user, or one in a protected place', async () => {
    const { disk, deps } = world();
    disk.file(`${DOWNLOADS}\\.env`, 'KEY=1');
    disk.file(`${DOWNLOADS}\\Kept\\plan.txt`, 'x');
    for (const [path, why] of [
      [`${DOWNLOADS}\\.env`, 'secret'],
      ['C:\\Users\\me\\Secret\\keys.txt', 'outside'],
      [DOWNLOADS, 'outside'],
      [`${DOWNLOADS}\\Kept\\plan.txt`, 'outside'],
    ] as const) {
      expect(await read(deps, path), path).toEqual({ ok: false, why });
    }
    expect(disk.calls.filter((call) => call.startsWith('open'))).toEqual([]);
  });

  it('are not asked for on a drive that is not of this PC', async () => {
    const { disk, deps } = world({ isLocal: () => Promise.resolve(false) });
    expect(await read(deps)).toEqual({ ok: false, why: 'outside' });
    expect(disk.calls).toEqual([]);
  });

  it('are not those of a file that is gone, hidden, only in the cloud, or has a second name', async () => {
    const { disk, deps } = world();
    disk.file(`${DOWNLOADS}\\hidden.txt`, 'x', { hidden: true });
    disk.file(`${DOWNLOADS}\\cloud.txt`, 'x', { placeholder: true });
    disk.file(`${DOWNLOADS}\\twice.txt`, 'x');
    disk.hardLink(`${DOWNLOADS}\\again.txt`, `${DOWNLOADS}\\twice.txt`);
    for (const [name, why] of [
      ['gone.txt', 'gone'],
      ['hidden.txt', 'hidden'],
      ['cloud.txt', 'cloud'],
      ['twice.txt', 'linked'],
      ['Work', 'not-a-file'],
    ] as const) {
      expect(await read(deps, `${DOWNLOADS}\\${name}`), name).toEqual({ ok: false, why });
    }
  });

  it('are not read through a folder of the user that was made a link into a protected place, or to another PC', async () => {
    const kept = 'C:\\Users\\me\\AppData\\Roaming\\Beekeeper';
    const { disk, deps } = world({ protectedPaths: () => [kept] });
    disk.file(`${kept}\\Work\\notes.txt`, 'private');
    disk.remove(DOWNLOADS);
    disk.link(DOWNLOADS, kept);
    expect(await read(deps)).toEqual({ ok: false, why: 'outside' });
    expect(disk.calls.filter((call) => call.startsWith('open'))).toEqual([]);

    // A link that leads to another PC: the disk of the app says so without following it, and nothing through it is asked.
    const away = world({ resolve: () => Promise.resolve(null) });
    expect(await read(away.deps)).toEqual({ ok: false, why: 'outside' });
    expect(away.disk.calls).toEqual([]);
    const share = world({
      isLocal: (path) => Promise.resolve(!path.startsWith('\\\\')),
      resolve: () => Promise.resolve('\\\\server\\share'),
    });
    expect(await read(share.deps)).toEqual({ ok: false, why: 'outside' });
    expect(share.disk.calls).toEqual([]);
  });

  it('are not read through a link on the way, however it leads', async () => {
    const { disk, deps } = world();
    disk.link(`${DOWNLOADS}\\Away`, 'C:\\Users\\me\\Secret');
    expect(await read(deps, `${DOWNLOADS}\\Away\\keys.txt`)).toEqual({ ok: false, why: 'linked' });
    // The folder of the user is itself a link to another place: what is read is there, and no link is on the way below it.
    const moved = world();
    moved.disk.file('D:\\Stuff\\Work\\notes.txt', 'moved');
    moved.disk.remove(DOWNLOADS);
    moved.disk.link(DOWNLOADS, 'D:\\Stuff');
    const answer = await read(moved.deps);
    expect(answer.ok && answer.bytes.toString()).toBe('moved');
  });

  it('are not those of another file that took its place before it was opened, or while it was read', async () => {
    const before = world();
    before.disk.before = (op) => {
      if (op === 'open') before.disk.file(FILE, 'another file');
    };
    expect(await read(before.deps)).toEqual({ ok: false, why: 'changed' });
    const during = world();
    during.disk.before = (op) => {
      if (op === 'read') during.disk.file(FILE, 'another file');
    };
    expect(await read(during.deps)).toEqual({ ok: false, why: 'changed' });
    expect(during.disk.calls.at(-1)).toBe(`close ${FILE}`);
    const linked = world();
    linked.disk.before = (op) => {
      if (op === 'read') {
        linked.disk.remove(`${DOWNLOADS}\\Work`);
        linked.disk.link(`${DOWNLOADS}\\Work`, 'C:\\Users\\me\\Secret');
      }
    };
    expect(await read(linked.deps)).toEqual({ ok: false, why: 'changed' });
  });

  it('end at a stop, and a disk that throws is a file that cannot be read', async () => {
    const { deps, disk } = world();
    const stop = new AbortController();
    disk.before = (op) => {
      if (op === 'realpath') stop.abort();
    };
    expect(await read(deps, FILE, WHOLE, stop.signal)).toEqual({ ok: false, why: 'stopped' });
    disk.before = (op) => {
      if (op === 'open') throw new Error('in use');
    };
    expect(await read(deps)).toEqual({ ok: false, why: 'unreadable' });
  });
});
