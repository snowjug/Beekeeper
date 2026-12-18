import { win32 } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  createFilePort,
  createMailPort,
  type DirEntry,
  type FileSystemPort,
} from '@main/hive/files/port';
import { buildMailDraftUrl } from '@shared/webLinks';

const HOME = 'C:\\Users\\me';
const DOCUMENTS = `${HOME}\\Documents`;
const DOWNLOADS = `${HOME}\\Downloads`;
const OWN_DATA = `${HOME}\\AppData\\Roaming\\Beekeeper`;

type Node =
  | { kind: 'directory' }
  | { kind: 'file'; sizeBytes: number; modifiedAt: number }
  | { kind: 'link'; target: string };

/** A small disk in memory: paths in the Windows way, case kept but never compared. */
class FakeDisk implements FileSystemPort {
  private readonly nodes = new Map<string, Node>();
  /** The names as they were written, since the keys are lower case. */
  private readonly names = new Map<string, string>();
  readonly unreadable = new Set<string>();
  readdirCalls: string[] = [];
  private held: {
    call: 'realpath' | 'stat';
    when: (path: string) => boolean;
    reached: () => void;
    released: Promise<void>;
  } | null = null;

  private key(path: string): string {
    return win32.normalize(path).toLowerCase();
  }

  /** Makes the next `realpath` or `stat` of a path that `when` accepts wait until it is released. */
  hold(
    call: 'realpath' | 'stat',
    when: (path: string) => boolean,
  ): { reached: Promise<void>; release: () => void } {
    let release: () => void = () => undefined;
    let reached: () => void = () => undefined;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const reachedPromise = new Promise<void>((resolve) => {
      reached = resolve;
    });
    this.held = { call, when, reached, released };
    return { reached: reachedPromise, release };
  }

  private async pause(call: 'realpath' | 'stat', path: string): Promise<void> {
    const held = this.held;
    if (held === null || held.call !== call || !held.when(path)) return;
    this.held = null;
    held.reached();
    await held.released;
  }

  add(path: string, node: Node): void {
    this.names.set(this.key(path), win32.basename(path));
    this.nodes.set(this.key(path), node);
  }

  readdir(path: string): Promise<readonly DirEntry[]> {
    this.readdirCalls.push(path);
    if (this.unreadable.has(this.key(path))) return Promise.reject(new Error('EACCES'));
    const prefix = `${this.key(path)}\\`;
    const entries: DirEntry[] = [];
    for (const [key, node] of this.nodes) {
      if (!key.startsWith(prefix) || key.slice(prefix.length).includes('\\')) continue;
      entries.push({
        name: this.names.get(key) ?? key.slice(prefix.length),
        kind: node.kind === 'link' ? 'other' : node.kind,
      });
    }
    return Promise.resolve(entries);
  }

  async stat(path: string) {
    await this.pause('stat', path);
    const node = this.nodes.get(this.key(path));
    if (node === undefined || node.kind === 'link') return null;
    return node.kind === 'file'
      ? { isFile: true, sizeBytes: node.sizeBytes, modifiedAt: node.modifiedAt }
      : { isFile: false, sizeBytes: 0, modifiedAt: 0 };
  }

  async realpath(path: string): Promise<string | null> {
    await this.pause('realpath', path);
    const node = this.nodes.get(this.key(path));
    if (node === undefined) return null;
    return node.kind === 'link' ? node.target : path;
  }
}

function disk(): FakeDisk {
  return new FakeDisk();
}

function put(fake: FakeDisk, path: string, node: Node): void {
  fake.add(path, node);
}

const dir: Node = { kind: 'directory' };
const doc = (modifiedAt: number, sizeBytes = 100): Node => ({
  kind: 'file',
  sizeBytes,
  modifiedAt,
});

function setup(
  fake: FakeDisk,
  options: {
    roots?: string[];
    protectedPaths?: string[];
    openPath?: (path: string) => boolean;
  } = {},
) {
  const openPath = vi.fn((path: string) => Promise.resolve(options.openPath?.(path) ?? true));
  const port = createFilePort({
    fs: fake,
    roots: () => options.roots ?? [DOCUMENTS, DOWNLOADS],
    protectedPaths: () => options.protectedPaths ?? [OWN_DATA],
    openPath,
  });
  return { port, openPath };
}

const never = new AbortController().signal;

describe('looking for files', () => {
  it('finds files whose name has every word, in any case, newest first, and says where each is', async () => {
    const fake = disk();
    put(fake, DOCUMENTS, dir);
    put(fake, `${DOCUMENTS}\\Work`, dir);
    put(fake, `${DOCUMENTS}\\Work\\Q3 Report.docx`, doc(300, 48_300));
    put(fake, `${DOCUMENTS}\\Work\\q3 report final.pdf`, doc(500));
    put(fake, `${DOCUMENTS}\\Q2 Report.docx`, doc(900));
    put(fake, `${DOCUMENTS}\\Q3 Budget.xlsx`, doc(800));
    put(fake, DOWNLOADS, dir);
    put(fake, `${DOWNLOADS}\\report q3 (1).docx`, doc(100));
    const { port } = setup(fake);

    const found = await port.find('Q3 report', 10, never);

    expect(found.map((file) => file.name)).toEqual([
      'q3 report final.pdf',
      'Q3 Report.docx',
      'report q3 (1).docx',
    ]);
    expect(found[1]).toEqual({
      path: `${DOCUMENTS}\\Work\\Q3 Report.docx`,
      name: 'Q3 Report.docx',
      folder: 'Documents\\Work',
      modifiedAt: 300,
      sizeBytes: 48_300,
    });
    expect(found[2]?.folder).toBe('Downloads');
  });

  it('gives no more than it was asked for, and nothing for a query without a word in it', async () => {
    const fake = disk();
    put(fake, DOCUMENTS, dir);
    for (let index = 0; index < 5; index += 1) {
      put(fake, `${DOCUMENTS}\\notes ${index}.txt`, doc(index));
    }
    const { port } = setup(fake);
    expect((await port.find('notes', 2, never)).map((file) => file.modifiedAt)).toEqual([4, 3]);
    expect(await port.find('  ?!  ', 5, never)).toEqual([]);
    expect(await port.find('', 5, never)).toEqual([]);
  });

  it('never lists folders, hidden files, the temp files of Office, or what is behind a link', async () => {
    const fake = disk();
    put(fake, DOCUMENTS, dir);
    put(fake, `${DOCUMENTS}\\report folder`, dir);
    put(fake, `${DOCUMENTS}\\.report-hidden.docx`, doc(1));
    put(fake, `${DOCUMENTS}\\~$report.docx`, doc(1));
    put(fake, `${DOCUMENTS}\\linked`, { kind: 'link', target: 'D:\\Elsewhere' });
    put(fake, `${DOCUMENTS}\\report-link.docx`, { kind: 'link', target: 'D:\\Secret\\x.docx' });
    put(fake, `${DOCUMENTS}\\report.docx`, doc(2));
    const { port } = setup(fake);
    const found = await port.find('report', 10, never);
    expect(found.map((file) => file.name)).toEqual(['report.docx']);
    expect(fake.readdirCalls).not.toContain(`${DOCUMENTS}\\linked`);
  });

  it('keeps out of the places Guardian protects, and of folders that only hold program files', async () => {
    const fake = disk();
    put(fake, DOCUMENTS, dir);
    put(fake, `${DOCUMENTS}\\AppData`, dir);
    put(fake, `${DOCUMENTS}\\AppData\\report.docx`, doc(1));
    put(fake, `${DOCUMENTS}\\node_modules`, dir);
    put(fake, `${DOCUMENTS}\\node_modules\\report.md`, doc(1));
    put(fake, `${DOCUMENTS}\\Beekeeper data`, dir);
    put(fake, `${DOCUMENTS}\\Beekeeper data\\report.docx`, doc(3));
    put(fake, `${DOCUMENTS}\\report.docx`, doc(2));
    const { port } = setup(fake, { protectedPaths: [`${DOCUMENTS}\\Beekeeper data`] });
    const found = await port.find('report', 10, never);
    expect(found.map((file) => file.path)).toEqual([`${DOCUMENTS}\\report.docx`]);
  });

  it('goes five folders deep and no further', async () => {
    const fake = disk();
    let path = DOCUMENTS;
    put(fake, path, dir);
    for (let depth = 1; depth <= 6; depth += 1) {
      path = `${path}\\d${depth}`;
      put(fake, path, dir);
      put(fake, `${path}\\deep${depth}.txt`, doc(depth));
    }
    const { port } = setup(fake, { roots: [DOCUMENTS] });
    const found = await port.find('deep', 10, never);
    expect(found.map((file) => file.name).sort()).toEqual([
      'deep1.txt',
      'deep2.txt',
      'deep3.txt',
      'deep4.txt',
      'deep5.txt',
    ]);
  });

  it('skips a folder it cannot read, and stops at once when the task is stopped', async () => {
    const fake = disk();
    put(fake, DOCUMENTS, dir);
    put(fake, `${DOCUMENTS}\\locked`, dir);
    put(fake, `${DOCUMENTS}\\locked\\report.docx`, doc(1));
    put(fake, `${DOCUMENTS}\\report.docx`, doc(2));
    fake.unreadable.add(`${DOCUMENTS}\\locked`.toLowerCase());
    const { port } = setup(fake, { roots: [DOCUMENTS] });
    expect((await port.find('report', 10, never)).map((file) => file.name)).toEqual([
      'report.docx',
    ]);

    const stopped = new AbortController();
    stopped.abort();
    fake.readdirCalls = [];
    expect(await port.find('report', 10, stopped.signal)).toEqual([]);
    expect(fake.readdirCalls).toEqual([]);
  });

  it('gives up after looking at a great many entries, and still returns what it found', async () => {
    const fake = disk();
    put(fake, DOCUMENTS, dir);
    put(fake, `${DOCUMENTS}\\a report.txt`, doc(1));
    for (let index = 0; index < 25_000; index += 1)
      put(fake, `${DOCUMENTS}\\f${index}.bin`, doc(1));
    put(fake, `${DOCUMENTS}\\z report.txt`, doc(2));
    const { port } = setup(fake, { roots: [DOCUMENTS] });
    const found = await port.find('report', 10, never);
    expect(found.length).toBeGreaterThan(0);
    expect(found.length).toBeLessThan(3);
  });

  it('lists only the folders that exist as full paths and are not protected', () => {
    const fake = disk();
    const { port } = setup(fake, {
      roots: [DOCUMENTS, 'relative\\folder', OWN_DATA, `${OWN_DATA}\\sub`],
    });
    expect(port.roots()).toEqual([DOCUMENTS]);
  });
});

describe('opening a file', () => {
  const REPORT = `${DOCUMENTS}\\Work\\Q3 Report.docx`;

  function withReport() {
    const fake = disk();
    put(fake, DOCUMENTS, dir);
    put(fake, `${DOCUMENTS}\\Work`, dir);
    put(fake, REPORT, doc(1));
    return fake;
  }

  it('opens a document inside one of the folders, by the path it really has', async () => {
    const fake = withReport();
    const { port, openPath } = setup(fake);
    expect(await port.open(REPORT, never)).toBe(true);
    expect(openPath).toHaveBeenCalledWith(REPORT);

    expect(await port.open(REPORT.toUpperCase().replace('.DOCX', '.docx'), never)).toBe(true);
  });

  it('opens what a link leads to only when that is inside a folder too', async () => {
    const fake = withReport();
    put(fake, `${DOCUMENTS}\\shortcut.docx`, { kind: 'link', target: REPORT });
    put(fake, `${DOCUMENTS}\\sneaky.docx`, { kind: 'link', target: 'D:\\Private\\plan.docx' });
    put(fake, 'D:\\Private\\plan.docx', doc(1));
    const { port, openPath } = setup(fake);
    expect(await port.open(`${DOCUMENTS}\\shortcut.docx`, never)).toBe(true);
    expect(openPath).toHaveBeenLastCalledWith(REPORT);
    openPath.mockClear();
    expect(await port.open(`${DOCUMENTS}\\sneaky.docx`, never)).toBe(false);
    expect(openPath).not.toHaveBeenCalled();
  });

  it.each([
    ['a file outside the folders', 'D:\\Private\\plan.docx'],
    ['a program', `${DOCUMENTS}\\setup.exe`],
    ['a script', `${DOCUMENTS}\\run.ps1`],
    ['a file that is not there', `${DOCUMENTS}\\ghost.docx`],
    ['a folder', `${DOCUMENTS}\\Work`],
    ['a path that is not a full path', 'Work\\Q3 Report.docx'],
    ['a path that climbs out', `${DOCUMENTS}\\Work\\..\\..\\Secret.docx`],
    ['a file in a protected place', `${OWN_DATA}\\settings.docx`],
  ])('does not open %s', async (_label, path) => {
    const fake = withReport();
    put(fake, 'D:\\Private\\plan.docx', doc(1));
    put(fake, `${DOCUMENTS}\\setup.exe`, doc(1));
    put(fake, `${DOCUMENTS}\\run.ps1`, doc(1));
    put(fake, OWN_DATA, dir);
    put(fake, `${OWN_DATA}\\settings.docx`, doc(1));
    const { port, openPath } = setup(fake, { roots: [DOCUMENTS, OWN_DATA] });
    expect(await port.open(path, never)).toBe(false);
    expect(openPath).not.toHaveBeenCalled();
  });

  it('says so when Windows could not open it', async () => {
    const { port } = setup(withReport(), { openPath: () => false });
    expect(await port.open(REPORT, never)).toBe(false);
  });

  interface Stage {
    name: string;
    call: 'realpath' | 'stat';
    when: (path: string) => boolean;
  }
  const STAGES: readonly Stage[] = [
    { name: 'the path is looked up', call: 'realpath', when: (path) => path === REPORT },
    { name: 'the folders are looked up', call: 'realpath', when: (path) => path === DOCUMENTS },
    { name: 'the file is looked at', call: 'stat', when: (path) => path === REPORT },
  ];

  it.each(STAGES)(
    'does not open a file once the task was stopped while $name',
    async ({ call, when }) => {
      const fake = withReport();
      const gate = fake.hold(call, when);
      const { port, openPath } = setup(fake);
      const stopped = new AbortController();
      const opening = port.open(REPORT, stopped.signal);
      await gate.reached;
      stopped.abort();
      gate.release();
      expect(await opening).toBe(false);
      expect(openPath).not.toHaveBeenCalled();
    },
  );

  it.each(STAGES)('opens the file when the task goes on after $name', async ({ call, when }) => {
    const fake = withReport();
    const gate = fake.hold(call, when);
    const { port, openPath } = setup(fake);
    const opening = port.open(REPORT, never);
    await gate.reached;
    gate.release();
    expect(await opening).toBe(true);
    expect(openPath).toHaveBeenCalledTimes(1);
  });
});

describe('writing a mail draft', () => {
  const DRAFT = { to: 'priya@example.com', subject: 'Q3 report', body: 'Hi Priya,\n\nHere it is.' };

  it('opens the draft in the mail app of the user, as the link that was built for it', async () => {
    const openExternal = vi.fn((_url: string) => Promise.resolve());
    const port = createMailPort({ openExternal });
    expect(await port.compose(DRAFT)).toBe(true);
    expect(openExternal).toHaveBeenCalledWith(buildMailDraftUrl(DRAFT));
    expect(openExternal.mock.calls[0]?.[0]).toMatch(/^mailto:priya@example\.com\?/);
  });

  it('opens nothing for a draft that cannot be a link, or an address that is not one', async () => {
    const openExternal = vi.fn((_url: string) => Promise.resolve());
    const port = createMailPort({ openExternal });
    expect(await port.compose({ ...DRAFT, body: 'x'.repeat(5000) })).toBe(false);
    expect(await port.compose({ ...DRAFT, to: 'not an address' })).toBe(false);
    expect(openExternal).not.toHaveBeenCalled();
  });

  it('says so when no mail app took it', async () => {
    const port = createMailPort({ openExternal: () => Promise.reject(new Error('no handler')) });
    expect(await port.compose(DRAFT)).toBe(false);
  });
});
