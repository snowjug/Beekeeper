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
    ['a protected place', 'C:\\Users\\Ana\\.ssh', 'protected'],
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

  it('cuts a long line to what a model is shown, with the words in it', async () => {
    const disk = project();
    disk.file(`${ROOT}\\long.js`, `${'a'.repeat(1_000)}needle${'b'.repeat(1_000)}`);
    const result = await search(disk, 'needle');
    const text = result.ok ? (result.matches[0]?.text ?? '') : '';
    expect(text).toContain('needle');
    expect(text.length).toBeLessThanOrEqual(402);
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
