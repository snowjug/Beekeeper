/**
 * The reader of the one project folder (AG-07), over a disk that is a fake of Windows: what it lists, reads and finds, and above all what it does not: links, hard links, protected places, secrets,
 * other drives, placeholders, files that are swapped while they are read, and more than a bound of anything.
 */
import { describe, expect, it } from 'vitest';
import { hideSensitive } from '@main/guardian/mask';
import {
  createProjectReader,
  type ProjectDeps,
  type ProjectLimits,
} from '@main/hive/developer/project';
import { FakeDisk, fakeDrives } from './support/fakeDisk';

const ROOT = 'C:\\Users\\Ana\\code\\app';
const PROFILE = 'C:\\Users\\Ana';
const PROTECTED = [
  'C:\\Windows',
  'C:\\Program Files',
  'C:\\Users\\Ana\\AppData',
  'C:\\Users\\Ana\\.ssh',
];

const signal = new AbortController().signal;
const plain = (text: string): string => text;
const masked = (text: string): string => hideSensitive(text, { keepLines: true }).text;

/** A project with code, a folder of code, and everything that must not be read around it. */
function project(): FakeDisk {
  const disk = new FakeDisk();
  disk.file(`${ROOT}\\package.json`, '{ "name": "app" }\n');
  disk.file(`${ROOT}\\src\\main.ts`, "import { hello } from './hello';\n\nhello();\n");
  disk.file(
    `${ROOT}\\src\\hello.ts`,
    "export function hello() {\n  console.log('Hello, World');\n}\n",
  );
  disk.file(`${ROOT}\\.github\\ci.yml`, 'on: push\n');
  return disk;
}

function reader(
  disk: FakeDisk,
  extra: Partial<ProjectDeps> & { limits?: Partial<ProjectLimits> } = {},
) {
  return createProjectReader({
    disk,
    drives: fakeDrives(),
    protectedRoots: () => PROTECTED,
    profile: () => PROFILE,
    ...extra,
  });
}

const list = (disk: FakeDisk, path: string[] = [], depth = 3, extra = {}) =>
  reader(disk, extra).list(ROOT, path, depth, signal);
const read = (disk: FakeDisk, path: string[], extra = {}, hide = plain) =>
  reader(disk, extra).read(ROOT, path, 1, 400, signal, hide);
const search = (disk: FakeDisk, text: string, extra = {}, hide = plain) =>
  reader(disk, extra).search(ROOT, [], text, 40, signal, hide);

const shown = (result: Awaited<ReturnType<typeof list>>): string[] =>
  result.ok ? result.entries.map((entry) => entry.path + (entry.folder ? '\\' : '')) : [];

describe('the folder that is read', () => {
  it('is a folder of this PC that the rules allow, and it is found as it is written', async () => {
    const result = await list(project(), [], 1);
    expect(result.ok).toBe(true);
    expect(shown(result)).toEqual(['.github\\', 'src\\', 'package.json']);
  });

  it.each([
    ['a whole drive', 'C:\\', 'folder-name'],
    ['a share', '\\\\server\\share\\app', 'folder-name'],
    ['inside Windows', 'C:\\Windows\\System32', 'protected'],
    ['a protected place', 'C:\\Program Files', 'protected'],
    ['a folder of keys, by its name', 'C:\\Users\\Ana\\.ssh', 'folder-name'],
    ['one that holds a protected place', 'C:\\Users\\Ana', 'protected'],
    ['the profile of every user', 'C:\\Users', 'protected'],
    ['not there', `${ROOT}\\nothing`, 'missing'],
    ['a file', `${ROOT}\\package.json`, 'not-a-folder'],
  ])('is refused when it is %s', async (_what, root, reason) => {
    const disk = project();
    disk.mkdir('C:\\Users\\Ana\\.ssh');
    disk.mkdir('C:\\Windows\\System32');
    const result = await reader(disk).list(root, [], 2, signal);
    expect(result).toEqual({ ok: false, reason });
  });

  it('is refused when it is the profile or holds it, whatever else is protected', async () => {
    const disk = project();
    for (const root of ['C:\\Users\\Ana', 'C:\\Users', 'c:\\USERS\\ana']) {
      const result = await reader(disk, { protectedRoots: () => [] }).list(root, [], 1, signal);
      expect(result, root).toEqual({ ok: false, reason: 'too-broad' });
    }
  });

  // c-sec F1: the profile was compared only as it is written, so where it was a junction (a profile that was moved) the folder that it leads to was taken.
  it('is refused when it is where the profile really is, or holds it, and a folder in it is taken', async () => {
    const disk = new FakeDisk();
    disk.file('D:\\Profiles\\Ana\\code\\a.ts', 'x');
    disk.link(PROFILE, 'D:\\Profiles\\Ana');
    const own = reader(disk, { protectedRoots: () => [] });
    for (const root of ['D:\\Profiles\\Ana', 'D:\\Profiles']) {
      expect(await own.list(root, [], 1, signal), root).toEqual({
        ok: false,
        reason: 'too-broad',
      });
    }
    expect((await own.list('D:\\Profiles\\Ana\\code', [], 1, signal)).ok).toBe(true);
  });

  it('is refused while it cannot be told where the profile is', async () => {
    const result = await reader(project(), { profile: () => 'C:\\Users\\Gone' }).list(
      ROOT,
      [],
      1,
      signal,
    );
    expect(result).toEqual({ ok: false, reason: 'unreadable' });
  });

  it('is refused on a drive that is not known to be of this PC, and nothing of that drive is asked', async () => {
    for (const kind of ['remote', 'unknown'] as const) {
      const disk = project();
      disk.file('Z:\\code\\a.ts', 'x');
      disk.calls.length = 0;
      const result = await reader(disk, { drives: fakeDrives({ Z: kind }) }).list(
        'Z:\\code',
        [],
        1,
        signal,
      );
      expect(result, kind).toEqual({ ok: false, reason: 'not-local' });
      expect(disk.calls, kind).toEqual([]);
    }
  });

  it('is refused when a folder on the way to it is a link, which is not followed', async () => {
    const disk = project();
    disk.mkdir('C:\\Users\\Ana\\real\\app');
    disk.file('C:\\Users\\Ana\\real\\app\\a.ts', 'x');
    disk.link('C:\\Users\\Ana\\shortcut', 'C:\\Users\\Ana\\real');
    disk.calls.length = 0;

    const result = await reader(disk).list('C:\\Users\\Ana\\shortcut\\app', [], 1, signal);

    expect(result).toEqual({ ok: false, reason: 'link' });
    // The link is found where it is, and nothing below it is asked, nor is it resolved.
    expect(disk.calls.filter((call) => call.includes('shortcut\\app'))).toEqual([]);
    expect(disk.calls.filter((call) => call.startsWith('realpath'))).toEqual([]);
  });

  // c-adv 075731 F3: a chosen folder that Windows hides afterwards, or one on the way to it, is out of sight as one below it is.
  it.each([
    ['it', ROOT],
    ['a folder on the way to it', 'C:\\Users\\Ana\\code'],
  ])('is refused once Windows hides %s', async (_what, hidden) => {
    const disk = project();
    const own = reader(disk);
    expect(await own.check(ROOT, signal)).toEqual({ ok: true });
    disk.mkdir(hidden, { hidden: true });
    for (const result of [
      await own.check(ROOT, signal),
      await own.list(ROOT, [], 1, signal),
      await own.read(ROOT, ['package.json'], 1, 10, signal, plain),
      await own.search(ROOT, [], 'name', 40, signal, plain),
    ]) {
      expect(result).toEqual({ ok: false, reason: 'hidden' });
    }
  });

  it('is refused when it is not on this PC', async () => {
    const disk = new FakeDisk();
    disk.mkdir('C:\\cloud', { placeholder: true });
    disk.mkdir('C:\\cloud\\app', {});
    expect(await reader(disk).list('C:\\cloud\\app', [], 1, signal)).toEqual({
      ok: false,
      reason: 'not-here',
    });
  });
});

describe('what a list of the folder holds', () => {
  it('has the folders first and then the files, each with its size, down to the depth that was asked', async () => {
    const disk = project();
    const result = await list(disk, [], 2);
    expect(shown(result)).toEqual([
      '.github\\',
      '.github\\ci.yml',
      'src\\',
      'src\\hello.ts',
      'src\\main.ts',
      'package.json',
    ]);
    const file = result.ok
      ? result.entries.find((entry) => entry.path === 'package.json')
      : undefined;
    expect(file?.size).toBe(18);
    expect(shown(await list(disk, [], 1))).toEqual(['.github\\', 'src\\', 'package.json']);
    expect(shown(await list(disk, ['src'], 1))).toEqual(['src\\hello.ts', 'src\\main.ts']);
  });

  it('leaves out, and counts, what must not be read: secrets, what is installed or built, links, hard links, places that are kept out of sight or not on this PC, and names that cannot be read', async () => {
    const disk = project();
    disk.file(`${ROOT}\\.env`, 'KEY=1');
    disk.file(`${ROOT}\\server.pem`, 'x');
    disk.file(`${ROOT}\\node_modules\\a\\index.js`, 'x');
    disk.file(`${ROOT}\\.git\\config`, 'x');
    disk.mkdir('C:\\Users\\Ana\\other');
    disk.file('C:\\Users\\Ana\\other\\keys.txt', 'x');
    disk.link(`${ROOT}\\linked`, 'C:\\Users\\Ana\\other');
    disk.hardLink(`${ROOT}\\twin.txt`, 'C:\\Users\\Ana\\other\\keys.txt');
    disk.file(`${ROOT}\\hidden.txt`, 'x', { hidden: true });
    disk.file(`${ROOT}\\cloud.txt`, 'x', { placeholder: true });
    disk.file(`${ROOT}\\sa\u200bfe.ts`, 'x');
    disk.file(`${ROOT}\\trail. `, 'x');
    disk.calls.length = 0;

    const result = await list(disk, [], 3);

    expect(shown(result)).toEqual([
      '.github\\',
      '.github\\ci.yml',
      'src\\',
      'src\\hello.ts',
      'src\\main.ts',
      'package.json',
    ]);
    expect(result.ok ? result.left : 0).toBe(10);
    // What is left out is not entered.
    expect(disk.calls.filter((call) => /node_modules\\|\.git\\|linked\\/.test(call))).toEqual([]);
  });

  it('is refused as a whole when a protected place is inside it, however deep, as agents are kept out of that place', async () => {
    const disk = project();
    disk.file(`${ROOT}\\src\\private\\k.txt`, 'x');
    disk.calls.length = 0;
    const result = await list(disk, [], 3, { protectedRoots: () => [`${ROOT}\\src\\private`] });
    expect(result).toEqual({ ok: false, reason: 'protected' });
    expect(disk.calls).toEqual([]);
  });

  it('is bounded to what the model can be shown, however long the names are', async () => {
    const disk = new FakeDisk();
    const long = 'n'.repeat(100);
    for (let n = 0; n < 200; n += 1) disk.file(`${ROOT}\\${long}${n}.txt`, 'x');

    const result = await list(disk, [], 1);

    expect(result.ok && result.more).toBe(true);
    const size = result.ok
      ? result.entries.reduce((sum, entry) => sum + entry.path.length + 12, 0)
      : 0;
    expect(size).toBeGreaterThan(10_000);
    expect(size).toBeLessThanOrEqual(11_000);
  });

  it('is bounded in what it shows and in what it looks at, and says that there is more', async () => {
    const disk = new FakeDisk();
    for (let n = 0; n < 500; n += 1) disk.file(`${ROOT}\\f${String(n).padStart(3, '0')}.txt`, 'x');
    const all = await list(disk, [], 1);
    expect(all.ok && all.entries.length).toBe(300);
    expect(all.ok && all.more).toBe(true);

    disk.calls.length = 0;
    const few = await list(disk, [], 1, { limits: { visited: 50 } });
    expect(few.ok && few.entries.length).toBe(50);
    expect(few.ok && few.more).toBe(true);
    // The folder is read one name at a time, and no further than it is looked at.
    expect(disk.calls.filter((call) => call.startsWith('entry ')).length).toBeLessThanOrEqual(51);
  });

  it('stops when the task is stopped, and gives nothing of what it had', async () => {
    const disk = project();
    const stop = new AbortController();
    disk.before = (op, path) => {
      if (op === 'entry' && path.endsWith('src')) stop.abort();
    };
    expect(await reader(disk).list(ROOT, [], 3, stop.signal)).toEqual({
      ok: false,
      reason: 'stopped',
    });
  });

  it('gives up when the time that it has is over', async () => {
    const disk = project();
    let at = 0;
    const result = await list(disk, [], 3, { now: () => (at += 3_000) });
    expect(result).toEqual({ ok: false, reason: 'timeout' });
  });

  it('is refused when the folder is changed for a link while it is read', async () => {
    const disk = project();
    disk.mkdir('C:\\Users\\Ana\\other');
    disk.file('C:\\Users\\Ana\\other\\secret.txt', 'x');
    disk.before = (op, path) => {
      if (op === 'entries' && path === `${ROOT}\\src`) {
        disk.before = () => undefined;
        disk.remove(`${ROOT}\\src`);
        disk.link(`${ROOT}\\src`, 'C:\\Users\\Ana\\other');
      }
    };
    expect(await list(disk, ['src'], 1)).toEqual({ ok: false, reason: 'changed' });
  });

  it('is refused when the folder is swapped for another one while it is read', async () => {
    const disk = project();
    disk.before = (op, path) => {
      if (op === 'entry' && path.startsWith(`${ROOT}\\src\\`)) {
        disk.before = () => undefined;
        disk.remove(`${ROOT}\\src`);
        disk.file(`${ROOT}\\src\\other.ts`, 'x');
      }
    };
    expect(await list(disk, ['src'], 1)).toEqual({ ok: false, reason: 'changed' });
  });

  it('is not followed when it stands for another folder (a subst drive), as no link is, so it is no way into a protected place', async () => {
    const disk = project();
    disk.file('D:\\code\\a.ts', 'x');
    const realpath = disk.realpath.bind(disk);
    disk.realpath = (path) =>
      path.startsWith('D:\\')
        ? Promise.resolve(`C:\\Users\\Ana\\AppData\\Local${path.slice(2)}`)
        : realpath(path);
    expect(await reader(disk).list('D:\\code', [], 1, signal)).toEqual({
      ok: false,
      reason: 'link',
    });
  });

  it('is refused when a folder above it is changed for a junction after it was looked at, so that it leads to another folder', async () => {
    const disk = project();
    disk.file('C:\\Users\\Ana\\other\\app\\notes.txt', 'of another folder');
    disk.before = (op, path) => {
      if (op === 'realpath' && path === ROOT) {
        disk.before = () => undefined;
        disk.remove('C:\\Users\\Ana\\code');
        disk.link('C:\\Users\\Ana\\code', 'C:\\Users\\Ana\\other');
      }
    };
    expect(await read(disk, ['notes.txt'])).toEqual({ ok: false, reason: 'link' });
    expect(disk.calls.filter((call) => call.startsWith('read '))).toEqual([]);
  });

  it('is refused when a protected place is a link that leads into it', async () => {
    const disk = project();
    disk.file(`${ROOT}\\dotfiles\\gh\\hosts.yml`, 'oauth_token: x');
    disk.link('C:\\Users\\Ana\\AppData\\Roaming\\gh', `${ROOT}\\dotfiles\\gh`);
    const result = await reader(disk, {
      protectedRoots: () => ['C:\\Users\\Ana\\AppData\\Roaming\\gh'],
    }).list(ROOT, [], 3, signal);
    expect(result).toEqual({ ok: false, reason: 'protected' });
  });

  // c-win 073020 F1: resolving a link that leads to a share makes Windows contact that server and sign in to it, so no link is opened for this.
  it('reads where a protected place or the profile leads, and opens nothing on a share or on a drive that is not of this PC', async () => {
    const disk = project();
    disk.link('C:\\Users\\Ana\\.ssh', '\\\\server\\keys\\ana');
    disk.link('C:\\Users\\Ana\\AppData\\Local', 'Z:\\ana\\local');
    disk.link('D:\\Profiles\\Ana', '\\\\server\\profiles\\ana');
    const own = reader(disk, {
      drives: fakeDrives({ Z: 'remote' }),
      protectedRoots: () => [
        'C:\\Users\\Ana\\.ssh',
        'C:\\Users\\Ana\\AppData\\Local\\Temp',
        '\\\\server\\roaming\\ana',
      ],
      profile: () => 'D:\\Profiles\\Ana',
    });
    expect((await own.list(ROOT, [], 1, signal)).ok).toBe(true);
    const asked = disk.calls.filter((call) => /server|Z:\\/i.test(call));
    expect(asked).toEqual([]);
    expect(disk.calls.filter((call) => call.startsWith('realpath'))).toEqual([`realpath ${ROOT}`]);
  });

  it.each([
    ['beside it', 'C:\\Users\\Ana\\code', { ok: true }],
    ['inside it', ROOT, { ok: false, reason: 'protected' }],
  ])(
    'follows the whole of a protected place through a link on the way to it: %s the project',
    async (_where, target, expected) => {
      const disk = project();
      disk.link('C:\\Users\\Ana\\AppData\\Roaming', target);
      const result = await reader(disk, {
        protectedRoots: () => ['C:\\Users\\Ana\\AppData\\Roaming\\gh'],
      }).check(ROOT, signal);
      expect(result).toEqual(expected);
    },
  );

  it('is refused while where a protected place leads cannot be read', async () => {
    const disk = project();
    const target = disk.linkTarget.bind(disk);
    disk.linkTarget = (path) =>
      path === 'C:\\Users\\Ana\\.ssh' ? Promise.reject(new Error('EPERM')) : target(path);
    const result = await reader(disk, {
      protectedRoots: () => ['C:\\Users\\Ana\\.ssh'],
    }).list(ROOT, [], 1, signal);
    expect(result).toEqual({ ok: false, reason: 'unreadable' });
  });

  // c-cor 123647 F1, c-sec 122528 F1: where a link leads is written in several ways, and a `..` after a link in it leads elsewhere than the text says.
  it.each([
    ['with the prefix of Win32', `\\\\?\\${ROOT}\\keys`, 'protected'],
    ['with the prefix of NT and the other slashes', '/??/C:/Users/Ana/code/app/keys', 'protected'],
    ['with a `..` after a link', '\\??\\C:\\Users\\Ana\\moved\\..\\keys', 'protected'],
    ['as a volume by its identifier', '\\??\\Volume{6f2c}\\keys', 'unreadable'],
  ])('is held to where a protected link leads, written %s', async (_how, target, reason) => {
    const disk = project();
    disk.mkdir(`${ROOT}\\deep\\er`);
    disk.link('C:\\Users\\Ana\\moved', `${ROOT}\\deep\\er`);
    disk.link('C:\\Users\\Ana\\.ssh', target);
    expect(await reader(disk).check(ROOT, signal)).toEqual({ ok: false, reason });
  });

  // c-adv 132639 F2, c-sec 122528 F1: a substituted drive is no link, so only resolving tells which folder a place on it stands for.
  it.each([
    ['a protected place', { protectedRoots: () => ['X:\\Roaming\\gh'] }, 'protected'],
    ['the profile', { profile: () => 'X:\\Ana' }, 'too-broad'],
  ])(
    'is refused when it is the real folder of %s on a substituted drive',
    async (_what, extra, reason) => {
      const disk = project();
      disk.mkdir('X:\\Roaming\\gh');
      disk.mkdir('X:\\Ana');
      const realpath = disk.realpath.bind(disk);
      disk.realpath = (path) =>
        path.startsWith('X:\\')
          ? Promise.resolve(path === 'X:\\Ana' ? ROOT : `${ROOT}\\keys`)
          : realpath(path);
      expect(await reader(disk, extra).check(ROOT, signal)).toEqual({ ok: false, reason });
    },
  );

  // c-adv 132639 F4: a stop ends the look at where the protected places lead.
  it('asks nothing more about where a protected place leads once the task is stopped', async () => {
    const disk = project();
    const stop = new AbortController();
    disk.before = (op) => {
      if (op === 'readlink') stop.abort();
    };
    const result = await reader(disk, {
      protectedRoots: () => ['C:\\Users\\Ana\\AppData\\Roaming\\gh'],
    }).list(ROOT, [], 1, stop.signal);
    expect(result).toEqual({ ok: false, reason: 'stopped' });
    expect(disk.calls.filter((call) => call.startsWith('readlink'))).toHaveLength(1);
  });

  it.each([
    ['kept out of sight', { hidden: true }, 'hidden'],
    ['not on this PC', { placeholder: true }, 'not-here'],
  ] as const)('is not read inside a folder that is %s', async (_what, marks, reason) => {
    const disk = project();
    disk.mkdir(`${ROOT}\\away`, marks);
    disk.file(`${ROOT}\\away\\a.txt`, 'x');
    expect(await read(disk, ['away', 'a.txt'])).toEqual({ ok: false, reason });
    expect(await list(disk, ['away'])).toEqual({ ok: false, reason });
  });
});

describe('what is read of a file', () => {
  it('is its lines, with their numbers', async () => {
    const result = await read(project(), ['src', 'hello.ts']);
    expect(result).toEqual({
      ok: true,
      path: 'src\\hello.ts',
      from: 1,
      lines: ['export function hello() {', "  console.log('Hello, World');", '}'],
      total: 3,
      more: false,
    });
  });

  it('is a part of them, as many as are asked for, from the line that is asked for', async () => {
    const disk = project();
    disk.file(`${ROOT}\\n.txt`, Array.from({ length: 900 }, (_, n) => `line ${n + 1}`).join('\n'));
    const second = await reader(disk).read(ROOT, ['n.txt'], 401, 2, signal, plain);
    expect(second).toMatchObject({
      ok: true,
      from: 401,
      lines: ['line 401', 'line 402'],
      total: 900,
      more: true,
    });
    const last = await reader(disk).read(ROOT, ['n.txt'], 899, 400, signal, plain);
    expect(last).toMatchObject({ lines: ['line 899', 'line 900'], more: false });
    const past = await reader(disk).read(ROOT, ['n.txt'], 5_000, 10, signal, plain);
    expect(past).toMatchObject({ lines: [], total: 900, more: false });
  });

  it('is no more characters than a model is shown, so that no line is cut by the bound of the answer, and says from where to go on', async () => {
    const disk = project();
    disk.file(`${ROOT}\\long.txt`, `${'y'.repeat(300)}\n`.repeat(400));
    const result = await read(disk, ['long.txt']);
    expect(result.ok && result.lines.join('\n').length).toBeLessThanOrEqual(11_000);
    expect(result.ok && result.lines.length).toBeGreaterThan(30);
    expect(result.ok && result.more).toBe(true);
  });

  it('has its long lines cut, and says so', async () => {
    const disk = project();
    disk.file(`${ROOT}\\min.js`, 'a'.repeat(5_000));
    const result = await read(disk, ['min.js']);
    expect(result.ok && result.lines).toEqual([`${'a'.repeat(400)}\u2026`]);
  });

  it.each([
    [
      'a byte order mark of UTF-8',
      Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('caf\u00e9')]),
      'caf\u00e9',
    ],
    [
      'UTF-16 with the low byte first',
      Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('caf\u00e9', 'utf16le')]),
      'caf\u00e9',
    ],
    [
      'UTF-16 with the high byte first',
      Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from('caf\u00e9', 'utf16le').swap16()]),
      'caf\u00e9',
    ],
    ['lines of Windows', Buffer.from('a\r\nb\r\n'), 'a'],
  ])('is read from %s', async (_what, data, first) => {
    const disk = project();
    disk.file(`${ROOT}\\e.txt`, data);
    const result = await read(disk, ['e.txt']);
    expect(result.ok && result.lines[0]).toBe(first);
  });

  it.each([
    ['binary', Buffer.from([0x4d, 0x5a, 0x00, 0x01, 0x02]), 'binary'],
    ['not text in any letters', Buffer.alloc(100, 0x81), 'binary'],
    ['too large', Buffer.alloc(600 * 1024, 0x61), 'too-large'],
  ])('is refused when it is %s', async (_what, data, reason) => {
    const disk = project();
    disk.file(`${ROOT}\\b.dat`, data);
    expect(await read(disk, ['b.dat'])).toEqual({ ok: false, reason });
  });

  it.each([
    ['a secret', ['.env'], 'secret'],
    ['in a folder that is not read', ['node_modules', 'a.js'], 'skipped'],
    ['not there', ['src', 'none.ts'], 'missing'],
    ['a folder', ['src'], 'not-a-file'],
    ['hidden', ['hidden.txt'], 'hidden'],
    ['not on this PC', ['cloud.txt'], 'not-here'],
    ['another name of a file elsewhere', ['twin.txt'], 'hard-link'],
    ['reached through a link', ['linked', 'keys.txt'], 'link'],
    ['the folder itself', [], 'not-a-file'],
  ])('is refused when it is %s', async (_what, path, reason) => {
    const disk = project();
    disk.file(`${ROOT}\\.env`, 'KEY=1');
    disk.file(`${ROOT}\\node_modules\\a.js`, 'x');
    disk.mkdir('C:\\Users\\Ana\\other');
    disk.file('C:\\Users\\Ana\\other\\keys.txt', 'x');
    disk.link(`${ROOT}\\linked`, 'C:\\Users\\Ana\\other');
    disk.hardLink(`${ROOT}\\twin.txt`, 'C:\\Users\\Ana\\other\\keys.txt');
    disk.file(`${ROOT}\\hidden.txt`, 'x', { hidden: true });
    disk.file(`${ROOT}\\cloud.txt`, 'x', { placeholder: true });
    disk.calls.length = 0;

    expect(await read(disk, path)).toEqual({ ok: false, reason });
    expect(disk.calls.filter((call) => call.startsWith('read '))).toEqual([]);
  });

  it('is not read when it is changed for a link between the check and the opening, though a file is what is opened', async () => {
    const disk = project();
    disk.file('C:\\Users\\Ana\\other\\secret.txt', 'top secret');
    disk.before = (op, path) => {
      if (op === 'open' && path === `${ROOT}\\src\\main.ts`) {
        disk.before = () => undefined;
        disk.remove(path);
        disk.link(path, 'C:\\Users\\Ana\\other\\secret.txt');
      }
    };
    expect(await read(disk, ['src', 'main.ts'])).toEqual({ ok: false, reason: 'changed' });
    expect(disk.calls.filter((call) => call.startsWith('read '))).toEqual([]);
  });

  it('is not read when a folder above it is changed for a link between the check and the opening, and changed back after', async () => {
    const disk = project();
    disk.file('C:\\Users\\Ana\\other\\main.ts', 'top secret');
    let swapped = false;
    disk.before = (op, path) => {
      if (op === 'open' && path === `${ROOT}\\src\\main.ts` && !swapped) {
        swapped = true;
        disk.remove(`${ROOT}\\src`);
        disk.link(`${ROOT}\\src`, 'C:\\Users\\Ana\\other');
      }
      // Back as it was when the check after the opening is made: the opened file is still the other one.
      if (swapped && op === 'facts' && disk.calls.at(-1)?.startsWith('open ')) {
        disk.before = () => undefined;
        disk.remove(`${ROOT}\\src`);
        disk.file(`${ROOT}\\src\\main.ts`, "import { hello } from './hello';\n\nhello();\n");
      }
    };
    expect(await read(disk, ['src', 'main.ts'])).toEqual({ ok: false, reason: 'changed' });
    expect(disk.calls.filter((call) => call.startsWith('read '))).toEqual([]);
  });

  it('is read through the file that was opened, and not through its name again', async () => {
    const disk = project();
    disk.before = (op, path) => {
      if (op === 'read') {
        disk.before = () => undefined;
        disk.remove(path);
        disk.file(path, 'changed after');
      }
    };
    const result = await read(disk, ['src', 'main.ts']);
    expect(result.ok && result.lines[0]).toBe("import { hello } from './hello';");
  });

  it('is not read when a file with another name is put in its place between the look at it and its opening', async () => {
    const disk = project();
    disk.file('C:\\Users\\Ana\\other\\secret.txt', 'top secret');
    disk.before = (op, path) => {
      if (op === 'open' && path === `${ROOT}\\src\\main.ts`) {
        disk.before = () => undefined;
        disk.remove(path);
        disk.hardLink(path, 'C:\\Users\\Ana\\other\\secret.txt');
      }
    };
    expect(await read(disk, ['src', 'main.ts'])).toEqual({ ok: false, reason: 'changed' });
    expect(disk.calls.filter((call) => call.startsWith('read '))).toEqual([]);
  });

  it('is not given when another file is put in its place after it was opened', async () => {
    const disk = project();
    disk.before = (op, path) => {
      if (op === 'realpath' && path === `${ROOT}\\src\\main.ts`) {
        disk.before = () => undefined;
        disk.remove(path);
        disk.file(path, 'another file');
      }
    };
    expect(await read(disk, ['src', 'main.ts'])).toEqual({ ok: false, reason: 'changed' });
  });

  it('is not read from a folder that is never read, when the folder above it is changed for a link to that one as it is looked at', async () => {
    const disk = project();
    disk.file(`${ROOT}\\.git\\main.ts`, 'url = https://someone@example.com/app.git');
    disk.before = (op, path) => {
      // The folder on the way was looked at; as the file is looked at, it is changed for a junction into `.git`, which stays.
      if (op === 'facts' && path === `${ROOT}\\src\\main.ts`) {
        disk.before = () => undefined;
        disk.remove(`${ROOT}\\src`);
        disk.link(`${ROOT}\\src`, `${ROOT}\\.git`);
      }
    };
    expect(await read(disk, ['src', 'main.ts'])).toEqual({ ok: false, reason: 'changed' });
    expect(disk.calls.filter((call) => call.startsWith('read '))).toEqual([]);
  });

  it('is not read from outside the folder, however the way to it is changed for a link and back as it is looked at', async () => {
    const disk = project();
    disk.file('C:\\Users\\Ana\\other\\main.ts', 'top secret');
    const away = (): void => {
      disk.remove(`${ROOT}\\src`);
      disk.link(`${ROOT}\\src`, 'C:\\Users\\Ana\\other');
    };
    let turn = 0;
    disk.before = (op, path) => {
      // Out of the folder as the file is first looked at and opened, back while the way is walked again, out again for where the name leads.
      if (turn === 0 && op === 'facts' && path === `${ROOT}\\src\\main.ts`) {
        turn = 1;
        away();
      } else if (turn === 1 && op === 'facts' && path === `${ROOT}\\src`) {
        turn = 2;
        disk.remove(`${ROOT}\\src`);
        disk.file(`${ROOT}\\src\\main.ts`, 'again');
      } else if (turn === 2 && op === 'realpath' && path === `${ROOT}\\src\\main.ts`) {
        disk.before = () => undefined;
        away();
      }
    };
    expect(await read(disk, ['src', 'main.ts'])).toEqual({ ok: false, reason: 'changed' });
    expect(disk.calls.filter((call) => call.startsWith('read '))).toEqual([]);
  });

  it('is not read where the file system cannot tell one file from another', async () => {
    const disk = project();
    const facts = disk.facts.bind(disk);
    disk.facts = async (path) => {
      const found = await facts(path);
      return found === null ? null : { ...found, id: '' };
    };
    const open = disk.open.bind(disk);
    disk.open = async (path) => {
      const file = await open(path);
      return { ...file, facts: async () => ({ ...(await file.facts()), id: '' }) };
    };
    expect(await read(disk, ['src', 'main.ts'])).toEqual({ ok: false, reason: 'unreadable' });
  });

  // c-adv 132639 F3: an index is unique on one volume only, and a junction that is changed as a file is opened could lead to the same index on another.
  it('is not read from a file on another volume, though it has the same index', async () => {
    const disk = project();
    const open = disk.open.bind(disk);
    disk.open = async (path) => {
      const file = await open(path);
      return { ...file, facts: async () => ({ ...(await file.facts()), volume: 'Z' }) };
    };
    expect(await read(disk, ['src', 'main.ts'])).toEqual({ ok: false, reason: 'changed' });
    expect(disk.calls.filter((call) => call.startsWith('read '))).toEqual([]);
  });

  it('is not read past the bound when it grows as it is read', async () => {
    const disk = project();
    const open = disk.open.bind(disk);
    disk.open = async (path) => {
      const file = await open(path);
      let reads = 0;
      // Each read gives a full buffer, far past the size that the look at the file said.
      return {
        ...file,
        read: (buffer) => Promise.resolve((reads += 1) > 20 ? 0 : buffer.fill(97).length),
      };
    };
    expect(await read(disk, ['src', 'main.ts'])).toEqual({ ok: false, reason: 'too-large' });
  });

  it('gives nothing when the task is stopped as the last of it is read', async () => {
    const disk = project();
    const stop = new AbortController();
    disk.before = (op) => {
      if (op === 'close') stop.abort();
    };
    expect(await reader(disk).read(ROOT, ['src', 'main.ts'], 1, 400, stop.signal, plain)).toEqual({
      ok: false,
      reason: 'stopped',
    });
  });

  it('is no more than the model can be shown, numbers of the lines and all, and says that there is more', async () => {
    const disk = project();
    disk.file(
      `${ROOT}\\many.txt`,
      Array.from({ length: 400 }, () => 'abcdefghijklmnopqrstuvwxyz').join('\n'),
    );
    const result = await read(disk, ['many.txt']);
    expect(result.ok && result.more).toBe(true);
    // Each line is shown as "number| text".
    const size = result.ok
      ? result.lines.reduce((sum, line, at) => sum + String(at + 1).length + 2 + line.length + 1, 0)
      : 0;
    expect(size).toBeGreaterThan(10_000);
    expect(size).toBeLessThanOrEqual(11_000);
  });

  it('is not waited for past its time when Windows does not answer, and ends at once when the task is stopped', async () => {
    const disk = project();
    disk.facts = () => new Promise(() => undefined);
    const stop = new AbortController();

    expect(await read(disk, ['src', 'main.ts'], { limits: { readMs: 50 } })).toEqual({
      ok: false,
      reason: 'timeout',
    });
    const pending = reader(disk).check(ROOT, stop.signal);
    stop.abort();
    expect(await pending).toEqual({ ok: false, reason: 'stopped' });
  });

  it('has its secrets hidden, whole, before it is cut into lines, and its lines stay where they were', async () => {
    const disk = project();
    // The lines of a key are made here, so that no literal that looks like a secret is committed.
    const dashes = '-'.repeat(5);
    const key = [
      `${dashes}BEGIN RSA PRIVATE KEY${dashes}`,
      ...Array.from({ length: 30 }, () => 'QUJD'.repeat(12)),
      `${dashes}END RSA PRIVATE KEY${dashes}`,
    ];
    disk.file(
      `${ROOT}\\deploy.txt`,
      ['start', ...key, 'password: hunter2swordfish', 'end'].join('\n'),
    );
    const page = await reader(disk).read(ROOT, ['deploy.txt'], 10, 40, signal, masked);
    expect(page.ok && page.total).toBe(35);
    const text = page.ok ? page.lines.join('\n') : '';
    expect(text).not.toContain('QUJD');
    expect(text).not.toContain('hunter2');
    expect(page.ok && page.lines[page.lines.length - 1]).toBe('end');
    // The line with the label of the password keeps its place: it was line 34 of the file.
    const whole = await reader(disk).read(ROOT, ['deploy.txt'], 34, 1, signal, masked);
    expect(whole.ok && whole.lines).toEqual(['password: [password hidden]']);
  });
});

describe('what is found in the folder', () => {
  it.each(['.env', 'id_rsa', 'server.pem', 'app.secret'])(
    'is not looked for in %s though the search is aimed at it, and nothing of it is read',
    async (name) => {
      const disk = project();
      disk.file(`${ROOT}\\${name}`, 'token = hello\n');
      const result = await reader(disk).search(ROOT, [name], 'hello', 40, signal, plain);
      expect(result).toEqual({ ok: false, reason: 'secret' });
      expect(disk.calls.filter((call) => call.startsWith('read '))).toEqual([]);
    },
  );

  it('is looked for in the one file that the search is aimed at, or says why that file is not read', async () => {
    const disk = project();
    disk.file(`${ROOT}\\hidden.txt`, 'hello', { hidden: true });
    disk.file('C:\\Users\\Ana\\other\\hello.txt', 'hello');
    disk.hardLink(`${ROOT}\\twin.txt`, 'C:\\Users\\Ana\\other\\hello.txt');
    const aimed = (name: string[]) => reader(disk).search(ROOT, name, 'hello', 40, signal, plain);

    const found = await aimed(['src', 'hello.ts']);
    expect(found.ok && found.matches.map((match) => `${match.path}:${match.line}`)).toEqual([
      'src\\hello.ts:1',
      'src\\hello.ts:2',
    ]);
    expect(await aimed(['hidden.txt'])).toEqual({ ok: false, reason: 'hidden' });
    expect(await aimed(['twin.txt'])).toEqual({ ok: false, reason: 'hard-link' });
  });

  it('counts the files that it could not look in, and says why when it was aimed at one of them', async () => {
    const disk = project();
    disk.file(`${ROOT}\\src\\locked.ts`, 'hello');
    disk.file(`${ROOT}\\src\\huge.ts`, `hello ${'x'.repeat(600 * 1024)}`);
    disk.file(`${ROOT}\\src\\image.bin`, Buffer.from([104, 101, 108, 108, 111, 0, 0]));
    const open = disk.open.bind(disk);
    disk.open = (path) =>
      path.endsWith('locked.ts') ? Promise.reject(new Error('EBUSY')) : open(path);

    const found = await search(disk, 'hello');
    expect(found.ok && found.matches.length).toBeGreaterThan(0);
    // The one that is in use and the one that is too large; what is not text has no words to find.
    expect(found.ok && found.unread).toBe(2);
    const aimed = (name: string) =>
      reader(disk).search(ROOT, ['src', name], 'hello', 40, signal, plain);
    expect(await aimed('locked.ts')).toEqual({ ok: false, reason: 'unreadable' });
    expect(await aimed('huge.ts')).toEqual({ ok: false, reason: 'too-large' });
    expect(await aimed('image.bin')).toEqual({ ok: false, reason: 'binary' });
  });

  it('is no more than the model can be shown, and says that there is more', async () => {
    const disk = new FakeDisk();
    const long = 'x'.repeat(390);
    for (let n = 0; n < 40; n += 1) disk.file(`${ROOT}\\f${n}.ts`, `needle ${n} ${long}\n`);

    const result = await search(disk, 'needle');

    expect(result.ok && result.more).toBe(true);
    const matches = result.ok ? result.matches : [];
    expect(matches.length).toBeGreaterThan(20);
    // Each match is shown as "path:line: text", within what a step may tell the model.
    const size = matches.reduce((sum, match) => sum + match.path.length + match.text.length + 8, 0);
    expect(size).toBeLessThanOrEqual(11_000);
  });

  it('is the lines that have the words, whatever the capitals, with the file and the number of the line', async () => {
    const result = await search(project(), 'hello');
    expect(result.ok && result.matches.map((match) => `${match.path}:${match.line}`)).toEqual([
      'src\\hello.ts:1',
      'src\\hello.ts:2',
      'src\\main.ts:1',
      'src\\main.ts:3',
    ]);
    expect(result.ok && result.matches[1]?.text).toBe("  console.log('Hello, World');");
  });

  it('takes the words as they are written and not as a pattern', async () => {
    const disk = project();
    disk.file(`${ROOT}\\p.txt`, 'axb\na.b\n(x+)\n');
    const dot = await search(disk, 'a.b');
    expect(dot.ok && dot.matches.map((match) => match.line)).toEqual([2]);
    const group = await search(disk, '(x+)');
    expect(group.ok && group.matches.map((match) => match.line)).toEqual([3]);
  });

  it('is only in the part of the folder that is named', async () => {
    const disk = project();
    disk.file(`${ROOT}\\other\\x.ts`, 'hello');
    const result = await reader(disk).search(ROOT, ['other'], 'hello', 40, signal, plain);
    expect(result.ok && result.matches.map((match) => match.path)).toEqual(['other\\x.ts']);
  });

  it('is not in what is not read: secrets, what is installed, links, binaries and large files', async () => {
    const disk = project();
    disk.file(`${ROOT}\\.env`, 'hello');
    disk.file(`${ROOT}\\node_modules\\a.js`, 'hello');
    disk.mkdir('C:\\Users\\Ana\\other');
    disk.file('C:\\Users\\Ana\\other\\o.txt', 'hello');
    disk.link(`${ROOT}\\linked`, 'C:\\Users\\Ana\\other');
    disk.file(`${ROOT}\\blob.bin`, Buffer.from('hello\u0000hello'));
    disk.file(`${ROOT}\\big.txt`, Buffer.alloc(600 * 1024, 'hello '));
    const result = await search(disk, 'hello');
    expect(result.ok && [...new Set(result.matches.map((match) => match.path))]).toEqual([
      'src\\hello.ts',
      'src\\main.ts',
    ]);
  });

  it('looks in the text with its secrets hidden: a guess at a secret finds nothing', async () => {
    const disk = project();
    disk.file(`${ROOT}\\c.txt`, 'password: hunter2swordfish\n');
    const guess = await search(disk, 'hunter2', {}, masked);
    expect(guess.ok && guess.matches).toEqual([]);
    const label = await search(disk, 'password', {}, masked);
    expect(label.ok && label.matches[0]?.text).toBe('password: [password hidden]');
  });

  it('gives no more than a number of matches, and no more than five of one file, and says that there are more', async () => {
    const disk = project();
    for (let n = 0; n < 20; n += 1) disk.file(`${ROOT}\\m${n}.txt`, 'needle\n'.repeat(10));
    const result = await search(disk, 'needle');
    expect(result.ok && result.matches.length).toBe(40);
    expect(result.ok && result.more).toBe(true);
    const counts = new Map<string, number>();
    for (const match of result.ok ? result.matches : []) {
      counts.set(match.path, (counts.get(match.path) ?? 0) + 1);
    }
    expect(Math.max(...counts.values())).toBe(5);
  });

  it('reads no more files and no more bytes than a bound, and says that it did not look at all', async () => {
    const disk = new FakeDisk();
    for (let n = 0; n < 30; n += 1) disk.file(`${ROOT}\\f${n}.txt`, 'x'.repeat(1_000));
    disk.calls.length = 0;
    const files = await search(disk, 'needle', { limits: { files: 10 } });
    expect(files).toMatchObject({ ok: true, matches: [], more: true });
    expect(disk.calls.filter((call) => call.startsWith('open ')).length).toBe(10);
    disk.calls.length = 0;
    const bytes = await search(disk, 'needle', { limits: { bytes: 5_500 } });
    expect(bytes).toMatchObject({ ok: true, more: true });
    expect(disk.calls.filter((call) => call.startsWith('open ')).length).toBe(5);
  });

  // c-adv 075731 F5: what a file grew by after it was listed was read and not charged, so the bound of the whole was passed.
  it('charges what it reads: files that grow after they were listed end the search at the bound', async () => {
    const disk = new FakeDisk();
    for (let n = 0; n < 8; n += 1) disk.file(`${ROOT}\\f${n}.txt`, 'x');
    disk.before = (op, path) => {
      if (op === 'open') disk.grow(path, `needle${'x'.repeat(993)}`);
    };
    const result = await search(disk, 'needle', { limits: { bytes: 2_500 } });
    // The third would pass the bound: it is not looked in (nor told as unread), and no other file is opened.
    expect(result).toMatchObject({ ok: true, more: true, unread: 0 });
    expect(result.ok && result.matches.map((match) => match.path)).toEqual(['f0.txt', 'f1.txt']);
    expect(disk.calls.filter((call) => call.startsWith('open ')).length).toBe(3);
  });

  it('cuts a long line to what a model is shown, with the words in it', async () => {
    const disk = project();
    disk.file(`${ROOT}\\long.js`, `${'a'.repeat(1_000)}needle${'b'.repeat(1_000)}`);
    const result = await search(disk, 'needle');
    const text = result.ok ? (result.matches[0]?.text ?? '') : '';
    expect(text).toContain('needle');
    expect(text.length).toBeLessThanOrEqual(402);
  });

  // c-adv 075731 F4: each İ is two units in lower case, so the place found in the lower case is further on than in the line.
  it('keeps the found words in the part that is shown when the letters before them are longer in lower case', async () => {
    const disk = project();
    disk.file(`${ROOT}\\tr.js`, `${'\u0130'.repeat(400)}Needle${'x'.repeat(400)}`);
    const result = await search(disk, 'needle');
    expect(result.ok && result.matches[0]?.text).toContain('Needle');
  });

  it('stops when the task is stopped', async () => {
    const disk = project();
    const stop = new AbortController();
    disk.before = (op) => {
      if (op === 'open') stop.abort();
    };
    expect(await reader(disk).search(ROOT, [], 'hello', 40, stop.signal, plain)).toEqual({
      ok: false,
      reason: 'stopped',
    });
  });
});

describe('what is changed in the folder', () => {
  const OTHER = 'C:\\Users\\Ana\\other';
  const ALLOWED = { allowed: () => true };
  const MAIN = `${ROOT}\\src\\main.ts`;
  const staged = `${ROOT}\\src\\.bk-write-`;
  const create = (disk: FakeDisk, path: string[], stop = signal) =>
    reader(disk).create(ROOT, path, ['made'], stop, ALLOWED);
  const edit = (disk: FakeDisk, look = ALLOWED, stop = signal) =>
    reader(disk).edit(ROOT, ['src', 'main.ts'], ['hello();'], ['bye();'], stop, look);
  const namesIn = async (disk: FakeDisk, folder: string): Promise<string[]> => {
    const names: string[] = [];
    for await (const name of disk.entries(folder)) names.push(name);
    return names.sort();
  };
  const calls = (disk: FakeDisk, op: string): string[] =>
    disk.calls.filter((call) => call.startsWith(`${op} `));

  it('writes the new content to a file of its own beside it, and puts that in its place in one call', async () => {
    const disk = project();
    const before = await disk.facts(MAIN);

    expect(await edit(disk)).toEqual({ ok: true, path: 'src\\main.ts' });

    expect(disk.text(MAIN)).toBe("import { hello } from './hello';\n\nbye();\n");
    expect(calls(disk, 'write')).toEqual([expect.stringContaining(staged)]);
    expect(calls(disk, 'replace')).toEqual([`replace ${MAIN}`]);
    expect((await disk.facts(MAIN))?.id).not.toBe(before?.id);
    expect(await namesIn(disk, `${ROOT}\\src`)).toEqual(['hello.ts', 'main.ts']);
  });

  it('is no file under a name that holds secrets or that cannot be a name, however it is asked for', async () => {
    const disk = project();
    expect(await create(disk, ['.env'])).toEqual({ ok: false, reason: 'secret' });
    expect(await create(disk, ['a.txt:stream'])).toEqual({ ok: false, reason: 'not-a-file' });
    expect(calls(disk, 'create')).toEqual([]);
  });

  it('writes nothing to a file that Windows keeps from being written', async () => {
    const disk = project();
    disk.file(`${ROOT}\\locked.txt`, 'keep\n', { readonly: true });

    expect(
      await reader(disk).edit(ROOT, ['locked.txt'], ['keep'], ['gone'], signal, ALLOWED),
    ).toEqual({ ok: false, reason: 'unwritable' });
    expect(disk.text(`${ROOT}\\locked.txt`)).toBe('keep\n');
    expect(calls(disk, 'create')).toEqual([]);
  });

  it('writes nothing outside when the file is swapped for a link between the look at it and its opening', async () => {
    const disk = project();
    disk.file(`${OTHER}\\main.ts`, 'hello();\n');
    disk.before = (op, at) => {
      if (op === 'open' && at === MAIN) {
        disk.before = () => undefined;
        disk.remove(MAIN);
        disk.link(MAIN, `${OTHER}\\main.ts`);
      }
    };

    expect(await edit(disk)).toEqual({ ok: false, reason: 'changed' });
    expect(disk.text(`${OTHER}\\main.ts`)).toBe('hello();\n');
  });

  it('is not made where the way to it leads away as it is made and back after, and another file of the name stays', async () => {
    const disk = project();
    disk.mkdir(OTHER);
    const path = `${ROOT}\\src\\new.ts`;
    let away = false;
    disk.before = (op, at) => {
      if (op === 'create' && at.startsWith(staged)) {
        away = true;
        disk.remove(`${ROOT}\\src`);
        disk.link(`${ROOT}\\src`, OTHER);
      } else if (away && op === 'facts') {
        disk.before = () => undefined;
        disk.remove(`${ROOT}\\src`);
        disk.file(path, 'theirs');
      }
    };

    expect(await create(disk, ['src', 'new.ts'])).toEqual({ ok: false, reason: 'changed' });
    expect(disk.text(path)).toBe('theirs');
    expect(calls(disk, 'write')).toEqual([]);
  });

  it('takes away a file that was made through a link that came in its way, and writes nothing into it', async () => {
    const disk = project();
    disk.mkdir(OTHER);
    disk.before = (op) => {
      if (op === 'create') {
        disk.before = () => undefined;
        disk.remove(`${ROOT}\\src`);
        disk.link(`${ROOT}\\src`, OTHER);
      }
    };

    expect(await create(disk, ['src', 'new.ts'])).toEqual({ ok: false, reason: 'changed' });
    expect(calls(disk, 'write')).toEqual([]);
    expect(await namesIn(disk, OTHER)).toEqual([]);
  });

  // c-win 155019 F1: a file that could not be written whole was left half changed.
  it.each([
    [
      'the new content cannot be written',
      (disk: FakeDisk) => {
        disk.before = (op) => {
          if (op === 'write') throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' });
        };
      },
    ],
    [
      'it cannot be put in place',
      (disk: FakeDisk) => {
        disk.replace = () => Promise.resolve('failed');
      },
    ],
  ])('leaves the file as it was, and nothing beside it, when %s', async (_what, fail) => {
    const disk = project();
    fail(disk);

    expect(await edit(disk)).toEqual({ ok: false, reason: 'unwritable' });

    expect(disk.text(MAIN)).toBe("import { hello } from './hello';\n\nhello();\n");
    expect(await namesIn(disk, `${ROOT}\\src`)).toEqual(['hello.ts', 'main.ts']);
  });

  // c-cor 172946 F1: nothing of ours has the file open when Windows is asked to put the new text over it.
  it('has closed the file before it is put in its place', async () => {
    const disk = project();
    const open = disk.open.bind(disk);
    let held = 0;
    disk.open = async (path) => {
      const file = await open(path);
      if (path !== MAIN) return file;
      held += 1;
      let closed = false;
      return {
        ...file,
        close: async () => {
          if (!closed) held -= 1;
          closed = true;
          await file.close();
        },
      };
    };
    let atReplace = -1;
    disk.before = (op) => {
      if (op === 'replace') atReplace = held;
    };

    expect(await edit(disk)).toEqual({ ok: true, path: 'src\\main.ts' });
    expect(atReplace).toBe(0);
  });

  it('says that the file was left under another name when Windows could not move it back', async () => {
    const disk = project();
    disk.replace = () => Promise.resolve('stranded');

    expect(await edit(disk)).toEqual({ ok: false, reason: 'stranded' });
    expect(await namesIn(disk, `${ROOT}\\src`)).toEqual(['hello.ts', 'main.ts']);
  });

  // c-cor 172946 F3, c-sec 172820 F2: a backup that could not be removed holds what the file was, secrets that a change took out of it among that.
  it('does not list, search or read a file that Beekeeper keeps while it changes another', async () => {
    const disk = project();
    const backup = ['src', '.bk-old-0a1b.tmp'];
    disk.file(`${ROOT}\\${backup.join('\\')}`, 'hello();\n');
    const files = reader(disk);

    const listed = await files.list(ROOT, [], 4, signal);
    expect(listed.ok ? listed.entries.map((entry) => entry.path) : []).not.toContain(
      'src\\.bk-old-0a1b.tmp',
    );
    expect(await files.read(ROOT, backup, 1, 10, signal, plain)).toEqual({
      ok: false,
      reason: 'scratch',
    });
    const found = await files.search(ROOT, [], 'hello();', 10, signal, plain);
    expect(found.ok ? found.matches.map((match) => match.path) : []).toEqual(['src\\main.ts']);
  });

  // c-adv 181305 F1: the swap was not held to what the user was shown: a save, or a change of the new file, in the instant before the call was written over, and the file of before was removed.
  it('keeps a save that another program made in the last instant before the file is put in its place', async () => {
    const disk = project();
    let words = 0;
    const result = await reader(disk).edit(
      ROOT,
      ['src', 'main.ts'],
      ['hello();'],
      ['bye();'],
      signal,
      {
        allowed: () => true,
        // The third is asked right before the call of Windows.
        lastWord: () => {
          if ((words += 1) === 3) disk.file(MAIN, 'the editor saved this\n');
          return Promise.resolve(true);
        },
      },
    );

    expect(result).toEqual({ ok: false, reason: 'changed' });
    expect(disk.text(MAIN)).toBe('the editor saved this\n');
    expect(await namesIn(disk, `${ROOT}\\src`)).toEqual(['hello.ts', 'main.ts']);
  });

  it.each([
    ['changed', ['src', 'main.ts'], `${ROOT}\\src\\`],
    ['made', ['new.ts'], `${ROOT}\\`],
  ])(
    'does not leave a text in the place of a file that is %s that the user was not shown, and keeps it beside',
    async (what, at, folder) => {
      const disk = project();
      disk.before = (op, path) => {
        if (op === 'close' && path.startsWith(`${folder}.bk-write-`)) {
          disk.before = () => undefined;
          disk.file(path, 'not approved\n');
        }
      };

      expect(what === 'changed' ? await edit(disk) : await create(disk, at)).toEqual({
        ok: false,
        reason: 'conflict',
      });

      if (what === 'changed')
        expect(disk.text(MAIN)).toBe("import { hello } from './hello';\n\nhello();\n");
      else expect(await namesIn(disk, ROOT)).not.toContain('new.ts');
      const names = await namesIn(disk, folder.slice(0, -1));
      const kept = names.filter((name) => name.startsWith('.bk-'));
      expect(kept.map((name) => disk.text(`${folder}${name}`))).toEqual(['not approved\n']);
    },
  );

  // c-cor 192853 F1: a new file that could not be read back was said to be unchanged, and one that could not be moved aside was said to be kept beside.
  it.each([
    ['moved aside', false, 'conflict'],
    ['moved aside nowhere', true, 'unchecked'],
  ])(
    'does not say that nothing was changed when a new file cannot be read back and is %s',
    async (_what, stays, reason) => {
      const disk = project();
      const open = disk.open.bind(disk);
      disk.open = (path) =>
        path === `${ROOT}\\new.ts` ? Promise.reject(new Error('EBUSY')) : open(path);
      const move = disk.createOnly.bind(disk);
      disk.createOnly = (from, to, proceed) =>
        stays && from === `${ROOT}\\new.ts` ? Promise.resolve('failed') : move(from, to, proceed);

      expect(await create(disk, ['new.ts'])).toEqual({ ok: false, reason });
      expect((await namesIn(disk, ROOT)).includes('new.ts')).toBe(stays);
    },
  );

  // c-docs 183358 F1: a backup that could not be removed stays on the disk with the old text, which the user is told of, and which no task reads.
  it('says which file holds the text of before when it cannot be removed, and reads it no more', async () => {
    const disk = project();
    disk.removeSame = () => Promise.resolve('busy');

    const result = await edit(disk);

    const names = await namesIn(disk, `${ROOT}\\src`);
    const left = names.find((name) => name.startsWith('.bk-old-')) ?? '';
    expect(result).toEqual({ ok: true, path: 'src\\main.ts', left });
    expect(disk.text(`${ROOT}\\src\\${left}`)).toBe(
      "import { hello } from './hello';\n\nhello();\n",
    );
    expect(await reader(disk).read(ROOT, ['src', left], 1, 10, signal, plain)).toEqual({
      ok: false,
      reason: 'scratch',
    });
  });

  // c-win 195749 F1: a program that had the file open writes into the file of before, also after it was looked at, and that was removed with the save in it.
  it('keeps a save that another program makes into the file of before after it was looked at', async () => {
    const disk = project();
    disk.before = (op, path) => {
      if (op === 'removeSame' && path.includes('.bk-old-')) {
        disk.before = () => undefined;
        disk.grow(path, 'saved late\n');
      }
    };

    expect(await edit(disk)).toEqual({ ok: false, reason: 'changed' });
    expect(disk.text(MAIN)).toBe("import { hello } from './hello';\n\nhello();\nsaved late\n");
    expect(await namesIn(disk, `${ROOT}\\src`)).toEqual(['hello.ts', 'main.ts']);
  });

  // c-win 155019 F2: what was taken away after a failure was found by name, and an editor's file of that name could be taken with it.
  it('leaves a file that another program saves under the name while the new one is made', async () => {
    const disk = project();
    const path = `${ROOT}\\new.ts`;
    disk.before = (op) => {
      if (op === 'createOnly') {
        disk.before = () => undefined;
        disk.file(path, 'theirs');
      }
    };

    expect(await create(disk, ['new.ts'])).toEqual({ ok: false, reason: 'exists' });

    expect(disk.text(path)).toBe('theirs');
    expect(await namesIn(disk, ROOT)).toEqual(['.github', 'new.ts', 'package.json', 'src']);
    expect(calls(disk, 'unlink')).toEqual([expect.stringContaining(`${ROOT}\\.bk-write-`)]);
  });

  // c-win 155019 F4: a stop while Windows was still answering did not keep the file from being written.
  it.each([
    ['while the new file is looked at', 'realpath'],
    ['as it is put in place', 'replace'],
  ])('puts nothing in place when the task is stopped %s', async (_what, when) => {
    const disk = project();
    const stop = new AbortController();
    disk.before = (op, at) => {
      if (op === when && (when === 'replace' || at.startsWith(staged))) stop.abort();
    };

    expect(await edit(disk, ALLOWED, stop.signal)).toEqual({ ok: false, reason: 'stopped' });

    expect(disk.text(MAIN)).toBe("import { hello } from './hello';\n\nhello();\n");
    expect(await namesIn(disk, `${ROOT}\\src`)).toEqual(['hello.ts', 'main.ts']);
    // Stopped before the content was written, nothing is written at all.
    expect(calls(disk, 'write')).toHaveLength(when === 'replace' ? 1 : 0);
    expect(calls(disk, 'replace')).toHaveLength(when === 'replace' ? 1 : 0);
  });

  it('leaves a file that another program put under the name while the new one was written', async () => {
    const disk = project();
    let written = false;
    disk.before = (op, at) => {
      if (op === 'write') written = true;
      else if (written && op === 'facts' && at === MAIN) {
        disk.before = () => undefined;
        disk.remove(MAIN);
        disk.file(MAIN, "import { hello } from './hello';\n\nhello();\n");
      }
    };

    expect(await edit(disk)).toEqual({ ok: false, reason: 'changed' });
    expect(calls(disk, 'replace')).toEqual([]);
  });

  // c-win 155019 F3: read-only mode or the switch that came on while the files were read did not stop the write.
  it.each([
    ['the last word says no', false],
    ['it is switched off as it is put in place', true],
  ])('puts nothing in place when %s', async (_what, atTheCall) => {
    const disk = project();
    let allowed = true;
    disk.before = (op) => {
      if (atTheCall && op === 'replace') allowed = false;
    };
    const look = {
      allowed: () => allowed,
      lastWord: () => Promise.resolve(atTheCall),
    };

    expect(await edit(disk, look)).toEqual({ ok: false, reason: 'not-allowed' });

    expect(disk.text(MAIN)).toBe("import { hello } from './hello';\n\nhello();\n");
    expect(calls(disk, 'replace').length).toBe(atTheCall ? 1 : 0);
  });
});
