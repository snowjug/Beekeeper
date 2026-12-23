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
  /** The paths that Windows keeps out of sight (the hidden or the system attribute), whatever their names look like. */
  private readonly hiddenPaths = new Set<string>();
  /** Every path that was asked about, to see that the attributes are not asked for what could not be listed anyway. */
  readonly hiddenAsked: string[] = [];
  readdirCalls: string[] = [];
  /** Every path that the disk was asked about, by any of its calls: a path that is not a place to look at is not here. */
  readonly touched: string[] = [];
  /** Called as each call begins, with its name and its path: where a test stops the task in the middle of one. */
  onCall: ((call: 'readdir' | 'stat' | 'realpath' | 'isHidden', path: string) => void) | null =
    null;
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

  /** Where a path really leads: the first link on the way is replaced by its target, again and again. */
  private resolve(path: string): string | null {
    let current = win32.normalize(path);
    for (let hops = 0; hops < 8; hops += 1) {
      const here = this.key(current);
      let found: { length: number; target: string } | null = null;
      for (const [key, node] of this.nodes) {
        if (node.kind !== 'link') continue;
        if (here !== key && !here.startsWith(`${key}\\`)) continue;
        if (found === null || key.length > found.length) {
          found = { length: key.length, target: node.target };
        }
      }
      if (found === null) return this.nodes.has(here) ? current : null;
      current = win32.join(found.target, current.slice(found.length));
    }
    return null;
  }

  readdir(path: string): Promise<readonly DirEntry[]> {
    this.readdirCalls.push(path);
    this.touched.push(path);
    this.onCall?.('readdir', path);
    if (this.unreadable.has(this.key(path))) return Promise.reject(new Error('EACCES'));
    const prefix = `${this.key(this.resolve(path) ?? path)}\\`;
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
    this.touched.push(path);
    this.onCall?.('stat', path);
    await this.pause('stat', path);
    const real = this.resolve(path);
    const node = real === null ? undefined : this.nodes.get(this.key(real));
    if (node === undefined || node.kind === 'link') return null;
    return node.kind === 'file'
      ? { isFile: true, sizeBytes: node.sizeBytes, modifiedAt: node.modifiedAt }
      : { isFile: false, sizeBytes: 0, modifiedAt: 0 };
  }

  async realpath(path: string): Promise<string | null> {
    this.touched.push(path);
    this.onCall?.('realpath', path);
    await this.pause('realpath', path);
    return this.resolve(path);
  }

  hide(path: string): void {
    this.hiddenPaths.add(this.key(path));
  }

  isHidden(path: string): Promise<boolean> {
    this.touched.push(path);
    this.hiddenAsked.push(path);
    this.onCall?.('isHidden', path);
    return Promise.resolve(this.hiddenPaths.has(this.key(path)));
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

  it('never lists a file that Windows keeps hidden, whatever its name looks like: a name that starts with a dot is only a habit of other systems', async () => {
    const fake = disk();
    put(fake, DOCUMENTS, dir);
    put(fake, `${DOCUMENTS}\\report private.docx`, doc(3));
    put(fake, `${DOCUMENTS}\\report system.docx`, doc(4));
    put(fake, `${DOCUMENTS}\\report.docx`, doc(2));
    fake.hide(`${DOCUMENTS}\\report private.docx`);
    fake.hide(`${DOCUMENTS}\\report system.docx`);
    const { port } = setup(fake);
    const found = await port.find('report', 10, never);
    expect(found.map((file) => file.name)).toEqual(['report.docx']);
  });

  it('never enters a folder that Windows keeps hidden, nor gives a name from it', async () => {
    const fake = disk();
    put(fake, DOCUMENTS, dir);
    put(fake, `${DOCUMENTS}\\Archive`, dir);
    put(fake, `${DOCUMENTS}\\Archive\\report old.docx`, doc(1));
    put(fake, `${DOCUMENTS}\\Archive\\Deeper`, dir);
    put(fake, `${DOCUMENTS}\\Archive\\Deeper\\report older.docx`, doc(1));
    put(fake, `${DOCUMENTS}\\Work`, dir);
    put(fake, `${DOCUMENTS}\\Work\\report new.docx`, doc(2));
    fake.hide(`${DOCUMENTS}\\Archive`);
    const { port } = setup(fake);
    const found = await port.find('report', 10, never);
    expect(found.map((file) => file.name)).toEqual(['report new.docx']);
    expect(fake.readdirCalls).toContain(`${DOCUMENTS}\\Work`);
    expect(fake.readdirCalls).not.toContain(`${DOCUMENTS}\\Archive`);
    expect(fake.readdirCalls).not.toContain(`${DOCUMENTS}\\Archive\\Deeper`);
  });

  it('asks Windows about the attributes only of what could be listed or entered, so that a big folder is not a big wait', async () => {
    const fake = disk();
    put(fake, DOCUMENTS, dir);
    put(fake, `${DOCUMENTS}\\Work`, dir);
    put(fake, `${DOCUMENTS}\\report.docx`, doc(2));
    put(fake, `${DOCUMENTS}\\budget.xlsx`, doc(2));
    put(fake, `${DOCUMENTS}\\notes.txt`, doc(2));
    put(fake, `${DOCUMENTS}\\node_modules`, dir);
    put(fake, `${DOCUMENTS}\\.git`, dir);
    const { port } = setup(fake);
    await port.find('report', 10, never);
    expect([...fake.hiddenAsked].sort()).toEqual(
      [DOCUMENTS, `${DOCUMENTS}\\Work`, `${DOCUMENTS}\\report.docx`].sort(),
    );
  });

  it('does not search a folder of documents that Windows keeps hidden, nor give a name from it, and goes on with the others', async () => {
    const fake = disk();
    put(fake, DOCUMENTS, dir);
    put(fake, `${DOCUMENTS}\\private report.docx`, doc(1));
    put(fake, DOWNLOADS, dir);
    put(fake, `${DOWNLOADS}\\report.docx`, doc(2));
    fake.hide(DOCUMENTS);
    const { port } = setup(fake);
    const found = await port.find('report', 10, never);
    expect(found.map((file) => file.name)).toEqual(['report.docx']);
    expect(fake.readdirCalls).not.toContain(DOCUMENTS);
    expect(fake.readdirCalls).toContain(DOWNLOADS);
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

  describe('when the task is stopped while it looks', () => {
    /** Three hundred files that all match: the search would ask Windows about every one of them. */
    const crowded = (): FakeDisk => {
      const fake = disk();
      put(fake, DOCUMENTS, dir);
      for (let index = 0; index < 300; index += 1) {
        put(fake, `${DOCUMENTS}\\report-${index}.txt`, doc(index));
      }
      return fake;
    };
    /** Stops the task as the first call that `when` accepts begins, and lets that call go on. */
    const stopAt = (
      fake: FakeDisk,
      when: (call: 'readdir' | 'stat' | 'realpath' | 'isHidden', path: string) => boolean,
    ): AbortSignal => {
      const stopped = new AbortController();
      fake.onCall = (call, path) => {
        if (when(call, path)) stopped.abort();
      };
      return stopped.signal;
    };

    it('asks about no file after the one that was being asked about when the stop came, and gives nothing it found after it', async () => {
      const fake = crowded();
      const signal = stopAt(fake, (call) => call === 'stat');
      const { port } = setup(fake, { roots: [DOCUMENTS] });
      expect(await port.find('report', 5, signal)).toEqual([]);
      expect(fake.touched.filter((path) => path.endsWith('.txt'))).toHaveLength(2);
    });

    it('asks nothing more once the stop came while it asked whether a file is hidden', async () => {
      const fake = crowded();
      const signal = stopAt(fake, (call, path) => call === 'isHidden' && path.endsWith('.txt'));
      const { port } = setup(fake, { roots: [DOCUMENTS] });
      expect(await port.find('report', 5, signal)).toEqual([]);
      expect(fake.touched.filter((path) => path.endsWith('.txt'))).toHaveLength(1);
    });

    it('lists no entry of a folder that was being read when the stop came', async () => {
      const fake = crowded();
      const signal = stopAt(fake, (call) => call === 'readdir');
      const { port } = setup(fake, { roots: [DOCUMENTS] });
      expect(await port.find('report', 5, signal)).toEqual([]);
      expect(fake.touched.filter((path) => path.endsWith('.txt'))).toEqual([]);
    });

    it('does not go on to the next folder of documents after the stop that came while it asked about the first', async () => {
      const fake = crowded();
      put(fake, DOWNLOADS, dir);
      put(fake, `${DOWNLOADS}\\report.txt`, doc(1));
      const signal = stopAt(fake, (call, path) => call === 'isHidden' && path === DOCUMENTS);
      const { port } = setup(fake);
      expect(await port.find('report', 5, signal)).toEqual([]);
      expect(fake.hiddenAsked).toEqual([DOCUMENTS]);
    });

    it('does not look at the folders of documents when the stop came while the protected places were looked at', async () => {
      const fake = crowded();
      const { port } = setup(fake, { roots: [DOCUMENTS] });
      const stopped = new AbortController();
      const held = fake.hold('realpath', (path) => path === OWN_DATA);
      const finding = port.find('report', 5, stopped.signal);
      await held.reached;
      stopped.abort();
      held.release();
      expect(await finding).toEqual([]);
      expect(fake.touched).not.toContain(DOCUMENTS);
    });

    it('asks the disk nothing when the stop came before the search began', async () => {
      const fake = crowded();
      const stopped = new AbortController();
      stopped.abort();
      const { port } = setup(fake);
      expect(await port.find('report', 5, stopped.signal)).toEqual([]);
      expect(fake.touched).toEqual([]);
    });
  });

  it.each([7, 12, 40])(
    'needs every word of a query of %i words, and does not leave the last ones out',
    async (count) => {
      const words = Array.from({ length: count }, (_, index) => `w${index}`);
      const fake = disk();
      put(fake, DOCUMENTS, dir);
      // The newest file lacks the last word: a search that stops short of it would give that file.
      put(fake, `${DOCUMENTS}\\${words.slice(0, -1).join(' ')}.pdf`, doc(9));
      put(fake, `${DOCUMENTS}\\${words.join(' ')}.pdf`, doc(1));
      const { port } = setup(fake, { roots: [DOCUMENTS] });
      const found = await port.find(words.join(' '), 1, never);
      expect(found.map((file) => file.name)).toEqual([`${words.join(' ')}.pdf`]);
    },
  );

  it('asks about no more than 300 files, though one folder holds more of them that match', async () => {
    const fake = disk();
    put(fake, DOCUMENTS, dir);
    for (let index = 0; index < 1000; index += 1) {
      put(fake, `${DOCUMENTS}\\notes-${index}.txt`, doc(index));
    }
    let asked = 0;
    fake.onCall = (call) => {
      if (call === 'stat') asked += 1;
    };
    const { port } = setup(fake, { roots: [DOCUMENTS] });
    const found = await port.find('notes', 10, never);
    expect(asked).toBe(300);
    expect(found).toHaveLength(10);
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

  it('asks the disk about a path as Windows reads it, whichever way it was written: a link on the way is read the same', async () => {
    for (const written of [
      'C:/Users/me/Documents/Work/Q3 Report.docx',
      'C:\\Users/me\\Documents//Work/./Q3 Report.docx',
    ]) {
      const fake = withReport();
      const { port, openPath } = setup(fake);
      expect(await port.open(written, never), written).toBe(true);
      // The first thing that the disk is asked is the path with the separators of Windows, and nothing is asked of it
      // with the separators that the caller chose.
      expect(fake.touched[0]).toBe(REPORT);
      expect(
        fake.touched.filter((path) => path.includes('/')),
        written,
      ).toEqual([]);
      expect(openPath).toHaveBeenCalledWith(REPORT);
    }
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

  it('does not open a link that leads to another kind of file than its name says: what the user is asked about is that kind', async () => {
    const fake = withReport();
    put(fake, `${DOCUMENTS}\\Work\\Notes.pdf`, doc(1));
    put(fake, `${DOCUMENTS}\\alias.txt`, { kind: 'link', target: `${DOCUMENTS}\\Work\\Notes.pdf` });
    const { port, openPath } = setup(fake);
    expect(await port.open(`${DOCUMENTS}\\alias.txt`, never)).toBe(false);
    expect(openPath).not.toHaveBeenCalled();
    // The file itself, by its own name, is opened as ever.
    expect(await port.open(`${DOCUMENTS}\\Work\\Notes.pdf`, never)).toBe(true);
    expect(openPath).toHaveBeenCalledWith(`${DOCUMENTS}\\Work\\Notes.pdf`);
  });

  it('looks at where a link leads again when it opens it: one pointed at another kind of file meanwhile is not opened', async () => {
    const fake = withReport();
    put(fake, `${DOCUMENTS}\\Work\\Notes.txt`, doc(1));
    put(fake, `${DOCUMENTS}\\Work\\Notes.pdf`, doc(1));
    put(fake, `${DOCUMENTS}\\alias.txt`, { kind: 'link', target: `${DOCUMENTS}\\Work\\Notes.txt` });
    const { port, openPath } = setup(fake);
    expect(await port.open(`${DOCUMENTS}\\alias.txt`, never)).toBe(true);
    expect(openPath).toHaveBeenLastCalledWith(`${DOCUMENTS}\\Work\\Notes.txt`);
    // Pointed at a file of another kind while a question was open.
    put(fake, `${DOCUMENTS}\\alias.txt`, { kind: 'link', target: `${DOCUMENTS}\\Work\\Notes.pdf` });
    openPath.mockClear();
    expect(await port.open(`${DOCUMENTS}\\alias.txt`, never)).toBe(false);
    expect(openPath).not.toHaveBeenCalled();
  });

  it.each([
    ['a program', `${DOCUMENTS}\\setup.exe`],
    ['a script', `${DOCUMENTS}\\run.ps1`],
    ['a file that is not there', `${DOCUMENTS}\\ghost.docx`],
    ['a folder', `${DOCUMENTS}\\Work`],
    ['a path that is not a full path', 'Work\\Q3 Report.docx'],
    ['a path that climbs out', `${DOCUMENTS}\\Work\\..\\..\\Secret.docx`],
    ['a file in a protected place', `${OWN_DATA}\\settings.docx`],
    ['a file outside the folders', 'D:\\Private\\plan.docx'],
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

  it('asks the caller for the last word after the file was looked at, and opens nothing when the answer is no', async () => {
    const fake = withReport();
    const { port, openPath } = setup(fake);
    const looked: string[] = [];
    const statOf = fake.stat.bind(fake);
    fake.stat = async (path: string) => {
      looked.push(`stat ${path}`);
      return statOf(path);
    };
    const asked = vi.fn(() => {
      looked.push('asked');
      return Promise.resolve(false);
    });
    expect(await port.open(REPORT, never, asked)).toBe(false);
    expect(openPath).not.toHaveBeenCalled();
    // The answer comes after everything that the port awaits itself: it is the last thing before the file is handed over.
    expect(looked.at(-1)).toBe('asked');

    const yes = vi.fn(() => Promise.resolve(true));
    expect(await port.open(REPORT, never, yes)).toBe(true);
    expect(yes).toHaveBeenCalledTimes(1);
    expect(openPath).toHaveBeenCalledWith(REPORT);
  });

  it('does not ask for a file that would not be opened anyway, and opens nothing when the stop comes while it is asked', async () => {
    const fake = withReport();
    put(fake, 'D:\\Private\\plan.docx', doc(1));
    const { port, openPath } = setup(fake);
    const asked = vi.fn(() => Promise.resolve(true));
    expect(await port.open('D:\\Private\\plan.docx', never, asked)).toBe(false);
    expect(asked).not.toHaveBeenCalled();

    const stop = new AbortController();
    const stopping = (): Promise<boolean> => {
      stop.abort(new Error('stopped'));
      return Promise.resolve(true);
    };
    expect(await port.open(REPORT, stop.signal, stopping)).toBe(false);
    expect(openPath).not.toHaveBeenCalled();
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

describe('a place Guardian protects, reached by another name', () => {
  // A program or the user moved the data of Beekeeper among the documents and left a junction where it was, or made
  // a folder of documents a junction into the protected place: the name is not what counts, the place is.
  function moved() {
    const fake = disk();
    put(fake, DOCUMENTS, dir);
    put(fake, `${DOCUMENTS}\\Beekeeper`, dir);
    put(fake, `${DOCUMENTS}\\Beekeeper\\private-report.docx`, doc(1));
    put(fake, `${DOCUMENTS}\\public-report.docx`, doc(2));
    put(fake, OWN_DATA, { kind: 'link', target: `${DOCUMENTS}\\Beekeeper` });
    return fake;
  }

  it('is not opened by the name it really has, nor by the protected one', async () => {
    const { port, openPath } = setup(moved(), { roots: [DOCUMENTS] });
    expect(await port.open(`${DOCUMENTS}\\Beekeeper\\private-report.docx`, never)).toBe(false);
    expect(await port.open(`${OWN_DATA}\\private-report.docx`, never)).toBe(false);
    expect(openPath).not.toHaveBeenCalled();
    expect(await port.open(`${DOCUMENTS}\\public-report.docx`, never)).toBe(true);
    expect(openPath).toHaveBeenCalledTimes(1);
  });

  it('is not listed by a search of the folder it really is in', async () => {
    const { port } = setup(moved(), { roots: [DOCUMENTS] });
    const found = await port.find('report', 10, never);
    expect(found.map((file) => file.path)).toEqual([`${DOCUMENTS}\\public-report.docx`]);
  });

  it('keeps a folder of documents that is really a link into it out of the search and out of opening', async () => {
    const fake = disk();
    put(fake, OWN_DATA, dir);
    put(fake, `${OWN_DATA}\\notes-report.docx`, doc(1));
    put(fake, DOCUMENTS, { kind: 'link', target: OWN_DATA });
    const { port, openPath } = setup(fake, { roots: [DOCUMENTS] });
    expect(await port.find('report', 10, never)).toEqual([]);
    expect(fake.readdirCalls).toEqual([]);
    expect(await port.open(`${DOCUMENTS}\\notes-report.docx`, never)).toBe(false);
    expect(openPath).not.toHaveBeenCalled();
  });

  it('still finds and opens documents in a folder that is a link to an allowed place, by the name the user knows', async () => {
    const fake = disk();
    put(fake, 'D:\\Docs', dir);
    put(fake, 'D:\\Docs\\Work', dir);
    put(fake, 'D:\\Docs\\Work\\report.docx', doc(1));
    put(fake, DOCUMENTS, { kind: 'link', target: 'D:\\Docs' });
    const { port, openPath } = setup(fake, { roots: [DOCUMENTS] });
    const [found] = await port.find('report', 10, never);
    expect(found?.path).toBe(`${DOCUMENTS}\\Work\\report.docx`);
    expect(await port.open(found?.path ?? '', never)).toBe(true);
    expect(openPath).toHaveBeenCalledWith('D:\\Docs\\Work\\report.docx');
  });

  it('keeps a protected folder out when the folder of documents that holds it is reached through a link', async () => {
    const fake = disk();
    put(fake, 'D:\\Docs', dir);
    put(fake, 'D:\\Docs\\Secret', dir);
    put(fake, 'D:\\Docs\\Secret\\report.docx', doc(1));
    put(fake, 'D:\\Docs\\report.docx', doc(2));
    put(fake, DOCUMENTS, { kind: 'link', target: 'D:\\Docs' });
    const { port, openPath } = setup(fake, {
      roots: [DOCUMENTS],
      protectedPaths: ['D:\\Docs\\Secret'],
    });
    const found = await port.find('report', 10, never);
    expect(found.map((file) => file.path)).toEqual([`${DOCUMENTS}\\report.docx`]);
    expect(await port.open(`${DOCUMENTS}\\Secret\\report.docx`, never)).toBe(false);
    expect(openPath).not.toHaveBeenCalled();
  });
});

describe('a folder of documents that Windows redirected to a share', () => {
  const SHARE_DOCUMENTS = '\\\\fileserver\\home$\\me\\Documents';
  const REPORT = `${SHARE_DOCUMENTS}\\Q3\\report.docx`;

  function redirected() {
    const fake = disk();
    put(fake, SHARE_DOCUMENTS, dir);
    put(fake, `${SHARE_DOCUMENTS}\\Q3`, dir);
    put(fake, REPORT, doc(5));
    put(fake, `${SHARE_DOCUMENTS}\\Q3\\tool.exe`, doc(6));
    return { fake, ...setup(fake, { roots: [SHARE_DOCUMENTS] }) };
  }

  it('finds a document there and opens what it found, which the check of the path used to refuse', async () => {
    const { port, openPath } = redirected();
    const found = await port.find('report', 10, never);
    expect(found.map((file) => file.path)).toEqual([REPORT]);
    expect(await port.open(REPORT, never)).toBe(true);
    expect(openPath).toHaveBeenCalledWith(REPORT);
  });

  it('opens a document of the share written with forward slashes, and asks the disk for it with the separators of Windows', async () => {
    const { fake, port, openPath } = redirected();
    expect(await port.open('//fileserver/home$/me/Documents/Q3/report.docx', never)).toBe(true);
    expect(fake.touched[0]).toBe(REPORT);
    expect(openPath).toHaveBeenCalledWith(REPORT);
  });

  it('opens a document of a folder that is named with a drive letter and leads to the share', async () => {
    const fake = disk();
    put(fake, SHARE_DOCUMENTS, dir);
    put(fake, `${SHARE_DOCUMENTS}\\Q3`, dir);
    put(fake, REPORT, doc(5));
    put(fake, DOCUMENTS, { kind: 'link', target: SHARE_DOCUMENTS });
    const { port, openPath } = setup(fake, { roots: [DOCUMENTS] });
    const [found] = await port.find('report', 10, never);
    expect(found?.path).toBe(`${DOCUMENTS}\\Q3\\report.docx`);
    expect(await port.open(`${DOCUMENTS}\\Q3\\report.docx`, never)).toBe(true);
    expect(openPath).toHaveBeenCalledWith(REPORT);
  });

  it('still never opens a program, a file of a protected place or one outside the folders, on the share as anywhere', async () => {
    const { fake, port, openPath } = redirected();
    expect(await port.open(`${SHARE_DOCUMENTS}\\Q3\\tool.exe`, never)).toBe(false);
    put(fake, '\\\\fileserver\\home$\\me\\Other\\secret.docx', doc(7));
    expect(await port.open('\\\\fileserver\\home$\\me\\Other\\secret.docx', never)).toBe(false);
    expect(openPath).not.toHaveBeenCalled();

    const guarded = setup(fake, {
      roots: [SHARE_DOCUMENTS],
      protectedPaths: [`${SHARE_DOCUMENTS}\\Q3`],
    });
    expect(await guarded.port.open(REPORT, never)).toBe(false);
    expect(guarded.openPath).not.toHaveBeenCalled();
  });

  it('does not ask the disk about a share that is none of the folders: looking at it would make Windows contact that server', async () => {
    const { fake, port, openPath } = redirected();
    for (const path of [
      '\\\\evil\\share\\payroll.docx',
      // The same server and a share of another name, and the same share outside the folder.
      '\\\\fileserver\\other$\\me\\Documents\\payroll.docx',
      '\\\\fileserver\\home$\\me\\Other\\payroll.docx',
      // Another folder of the PC.
      'C:\\Users\\me\\Pictures\\holiday.jpg',
    ]) {
      expect(await port.open(path, never), path).toBe(false);
    }
    expect(fake.touched).toEqual([]);
    expect(openPath).not.toHaveBeenCalled();
  });
});

describe('writing a mail draft', () => {
  const DRAFT = { to: 'priya@example.com', subject: 'Q3 report', body: 'Hi Priya,\n\nHere it is.' };

  it('opens the draft in the mail app of the user, as the link that was built for it', async () => {
    const openExternal = vi.fn((_url: string) => Promise.resolve());
    const port = createMailPort({ openExternal });
    expect(await port.compose(DRAFT, never)).toBe(true);
    expect(openExternal).toHaveBeenCalledWith(buildMailDraftUrl(DRAFT));
    expect(openExternal.mock.calls[0]?.[0]).toMatch(/^mailto:priya@example\.com\?/);
  });

  it('opens nothing for a draft that cannot be a link, or an address that is not one', async () => {
    const openExternal = vi.fn((_url: string) => Promise.resolve());
    const port = createMailPort({ openExternal });
    expect(await port.compose({ ...DRAFT, body: 'x'.repeat(5000) }, never)).toBe(false);
    expect(await port.compose({ ...DRAFT, to: 'not an address' }, never)).toBe(false);
    expect(openExternal).not.toHaveBeenCalled();
  });

  it('says so when no mail app took it', async () => {
    const port = createMailPort({ openExternal: () => Promise.reject(new Error('no handler')) });
    expect(await port.compose(DRAFT, never)).toBe(false);
  });

  it('asks the caller for the last word before the draft is handed over, and opens nothing when the answer is no', async () => {
    const openExternal = vi.fn((_url: string) => Promise.resolve());
    const port = createMailPort({ openExternal });
    expect(await port.compose(DRAFT, never, () => Promise.resolve(false))).toBe(false);
    expect(openExternal).not.toHaveBeenCalled();
    expect(await port.compose(DRAFT, never, () => Promise.resolve(true))).toBe(true);
    expect(openExternal).toHaveBeenCalledTimes(1);
    // A draft that cannot be a link is not asked about.
    const asked = vi.fn(() => Promise.resolve(true));
    expect(await port.compose({ ...DRAFT, to: 'not an address' }, never, asked)).toBe(false);
    expect(asked).not.toHaveBeenCalled();
  });

  it('hands nothing over once the stop came: not before the last word is asked, and not when it comes while that is asked', async () => {
    const openExternal = vi.fn((_url: string) => Promise.resolve());
    const port = createMailPort({ openExternal });

    const stopped = new AbortController();
    stopped.abort(new Error('Stopped (esc).'));
    const asked = vi.fn(() => Promise.resolve(true));
    expect(await port.compose(DRAFT, stopped.signal, asked)).toBe(false);
    expect(asked).not.toHaveBeenCalled();
    expect(openExternal).not.toHaveBeenCalled();

    // The caller's last word takes time, the stop comes inside it, and the answer is still yes.
    const during = new AbortController();
    const lastWord = (): Promise<boolean> => {
      during.abort(new Error('Stopped (esc).'));
      return Promise.resolve(true);
    };
    expect(await port.compose(DRAFT, during.signal, lastWord)).toBe(false);
    expect(openExternal).not.toHaveBeenCalled();

    // Nothing stopped it: the same draft is opened.
    expect(await port.compose(DRAFT, never, lastWord)).toBe(true);
    expect(openExternal).toHaveBeenCalledTimes(1);
  });
});
