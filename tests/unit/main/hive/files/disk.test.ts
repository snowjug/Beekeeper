import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, basename, win32 } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDiskFileSystem, type DiskDrives, type DiskDriveKind } from '@main/hive/files/disk';

let root = '';

/** The drives as Windows says them, when a test does not look at them: every drive is one of this PC. */
const LOCAL_DRIVES: DiskDrives = { kindOf: () => Promise.resolve('local') };

/** The disk without the attributes of Windows (nothing is hidden): they have a test of their own below. */
const diskFileSystem = createDiskFileSystem(
  { isHidden: () => Promise.resolve(false) },
  undefined,
  undefined,
  LOCAL_DRIVES,
);

/**
 * Whether this account may make a symbolic link to a file. Windows asks for a privilege or Developer Mode for that and
 * answers EPERM otherwise, which an ordinary account does not have. A junction to a folder asks for nothing (and is an
 * ordinary link where there are no junctions), so the links to folders in these tests are junctions, and the tests of a
 * link to a file run only where this says they can.
 */
function canLinkFiles(): boolean {
  const probe = mkdtempSync(join(tmpdir(), 'beekeeper-link-'));
  try {
    writeFileSync(join(probe, 'target'), '');
    symlinkSync(join(probe, 'target'), join(probe, 'link'));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EPERM') return false;
    throw error;
  } finally {
    rmSync(probe, { recursive: true, force: true });
  }
}
const linksToFiles = canLinkFiles();

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'beekeeper-disk-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('the disk as the file port sees it', () => {
  it('lists files and folders, and shows a link to a folder as something else so that it is never followed', async () => {
    mkdirSync(join(root, 'Work'));
    writeFileSync(join(root, 'report.docx'), 'hello');
    mkdirSync(join(root, 'real'));
    symlinkSync(join(root, 'real'), join(root, 'linked'), 'junction');

    const entries = await diskFileSystem.readdir(root);
    const kinds = Object.fromEntries(entries.map((entry) => [entry.name, entry.kind]));
    expect(kinds).toEqual({
      Work: 'directory',
      real: 'directory',
      'report.docx': 'file',
      linked: 'other',
    });
  });

  it.skipIf(!linksToFiles)(
    'shows a symbolic link to a file as something else too, so that it is never followed',
    async () => {
      writeFileSync(join(root, 'report.docx'), 'hello');
      symlinkSync(join(root, 'report.docx'), join(root, 'report-link.docx'));

      const entries = await diskFileSystem.readdir(root);
      const kinds = Object.fromEntries(entries.map((entry) => [entry.name, entry.kind]));
      expect(kinds).toEqual({ 'report.docx': 'file', 'report-link.docx': 'other' });
    },
  );

  it('throws for a folder that is not there, so that the search can skip it', async () => {
    await expect(diskFileSystem.readdir(join(root, 'missing'))).rejects.toThrow();
  });

  describe('a folder that Node tells as a folder but that leads elsewhere (a junction, which Windows follows)', () => {
    const notALink = (): Error =>
      Object.assign(new Error('EINVAL: invalid argument'), { code: 'EINVAL' });

    /** The disk with a `readlink` that says which of the names are links, as Windows does for a junction. */
    function withLinks(
      links: Readonly<Record<string, string>>,
      unreadable: readonly string[] = [],
    ) {
      return createDiskFileSystem({ isHidden: () => Promise.resolve(false) }, (path) => {
        const name = basename(path);
        if (unreadable.includes(name)) {
          return Promise.reject(Object.assign(new Error('EACCES'), { code: 'EACCES' }));
        }
        return name in links ? Promise.resolve(links[name]) : Promise.reject(notALink());
      });
    }

    it('is shown as something else, so that it is never entered, while a folder that is none stays a folder', async () => {
      mkdirSync(join(root, 'Work'));
      mkdirSync(join(root, 'My Music'));
      mkdirSync(join(root, 'My Videos'));
      writeFileSync(join(root, 'report.docx'), 'hello');
      const fs = withLinks({
        'My Music': 'C:\\Users\\me\\Music',
        'My Videos': 'C:\\Users\\me\\Videos',
      });

      const entries = await fs.readdir(root);
      const kinds = Object.fromEntries(entries.map((entry) => [entry.name, entry.kind]));
      expect(kinds).toEqual({
        Work: 'directory',
        'My Music': 'other',
        'My Videos': 'other',
        'report.docx': 'file',
      });
    });

    it('is shown as something else when it cannot be told whether it is one: what is not known to be a plain folder is not entered', async () => {
      mkdirSync(join(root, 'Work'));
      mkdirSync(join(root, 'Locked'));
      const fs = withLinks({}, ['Locked']);
      const kinds = Object.fromEntries(
        (await fs.readdir(root)).map((entry) => [entry.name, entry.kind]),
      );
      expect(kinds).toEqual({ Work: 'directory', Locked: 'other' });
    });
  });

  it('says how big a file is and when it changed, and whether it is a file at all', async () => {
    const file = join(root, 'report.docx');
    writeFileSync(file, 'hello world');
    utimesSync(file, new Date(2026, 10, 3), new Date(2026, 10, 3));
    expect(await diskFileSystem.stat(file)).toEqual({
      isFile: true,
      sizeBytes: 11,
      modifiedAt: new Date(2026, 10, 3).getTime(),
    });
    expect(await diskFileSystem.stat(root)).toMatchObject({ isFile: false });
    expect(await diskFileSystem.stat(join(root, 'missing'))).toBeNull();
  });

  it('resolves a link to where it really leads, and says nothing for what is not there', async () => {
    mkdirSync(join(root, 'real'));
    writeFileSync(join(root, 'real', 'report.docx'), 'x');
    symlinkSync(join(root, 'real'), join(root, 'shortcut'), 'junction');
    expect(await diskFileSystem.realpath(join(root, 'shortcut'))).toBe(
      await diskFileSystem.realpath(join(root, 'real')),
    );
    expect(await diskFileSystem.realpath(join(root, 'shortcut', 'report.docx'))).toBe(
      await diskFileSystem.realpath(join(root, 'real', 'report.docx')),
    );
    expect(await diskFileSystem.realpath(join(root, 'missing.docx'))).toBeNull();
  });

  it.skipIf(!linksToFiles)(
    'resolves a symbolic link to a file to where it really leads',
    async () => {
      const file = join(root, 'report.docx');
      writeFileSync(file, 'x');
      symlinkSync(file, join(root, 'shortcut.docx'));
      expect(await diskFileSystem.realpath(join(root, 'shortcut.docx'))).toBe(
        await diskFileSystem.realpath(file),
      );
    },
  );

  describe('a path that goes through a link that leads to another PC', () => {
    const notALink = (): Error =>
      Object.assign(new Error('EINVAL: invalid argument'), { code: 'EINVAL' });

    /** The disk with a `readlink` that says which of the names are links and where they lead, as Windows does. */
    function linkedTo(links: Readonly<Record<string, string>>, unreadable: readonly string[] = []) {
      return createDiskFileSystem(
        { isHidden: () => Promise.resolve(false) },
        (path) => {
          // The path is read the way Windows writes it, whatever this PC writes: the name is what follows the last `\`.
          const name = win32.basename(path);
          if (unreadable.includes(name)) {
            return Promise.reject(Object.assign(new Error('EACCES'), { code: 'EACCES' }));
          }
          return name in links ? Promise.resolve(links[name]) : Promise.reject(notALink());
        },
        undefined,
        LOCAL_DRIVES,
      );
    }

    /** A document that is there for the disk, so that only a refusal can say nothing of its path. */
    function reportFile(): string {
      mkdirSync(join(root, 'evil'));
      const file = join(root, 'evil', 'report.docx');
      writeFileSync(file, 'x');
      return file;
    }

    it.each([
      ['a share', '\\\\attacker\\share\\docs'],
      ['a share, written in the long form', '\\\\?\\UNC\\attacker\\share\\docs'],
      ['a share, written as the system names it', '\\??\\UNC\\attacker\\share\\docs'],
    ])(
      'is not resolved: a link to %s would make Windows sign in to that server',
      async (_what, target) => {
        const file = reportFile();
        expect(await diskFileSystem.realpath(file)).not.toBeNull();
        expect(await linkedTo({ evil: target }).realpath(file)).toBeNull();
      },
    );

    it('is not resolved either when the link leads there by way of another link on this PC', async () => {
      const file = reportFile();
      mkdirSync(join(root, 'hop'));
      const fs = linkedTo({ evil: join(root, 'hop'), hop: '\\\\attacker\\share' });
      expect(await fs.realpath(file)).toBeNull();
    });

    it.each([
      ['a folder on this PC', (here: string) => join(here, 'real')],
      ['a folder that is named from the folder of the link', () => join('..', 'real')],
      ['a drive of this PC, in the long form', () => '\\\\?\\C:\\Users\\me\\Documents'],
      ['a drive of this PC, as the system names it', () => '\\??\\C:\\Users\\me\\Documents'],
    ])('is resolved when a link on the way leads to %s', async (_what, target) => {
      const file = reportFile();
      mkdirSync(join(root, 'real'));
      const fs = linkedTo({ evil: target(root) });
      expect(await fs.realpath(file)).toBe(await diskFileSystem.realpath(file));
    });

    it('is not resolved when a link on the way cannot be read, or when links go round: what is not known to stay here is not followed', async () => {
      const file = reportFile();
      expect(await linkedTo({}, ['evil']).realpath(file)).toBeNull();
      expect(await linkedTo({ evil: join(root, 'evil') }).realpath(file)).toBeNull();
    });
  });

  // c-win 210804 F1 and F2: a link that leads to a drive is followed only to a drive that Windows says is of this PC (`GetDriveTypeW`, which reads nothing
  // from the drive: a mapped drive looks like any other to a path, and reading it makes Windows contact the server), and a link that the system writes with
  // the prefix of its own namespace (`\??\C:\docs`) is read as the path on the drive that it is.
  describe('a path that goes through a link that leads to a drive', () => {
    const notALink = (): Error =>
      Object.assign(new Error('EINVAL: invalid argument'), { code: 'EINVAL' });
    const SHARE = '\\\\attacker\\share';
    const FILE = 'C:\\docs\\evil\\file.txt';

    /**
     * A disk where the links are named by their whole path (case apart) and the drives say what they are (one that is not named is not known), that notes
     * what it read, what it resolved and which drives it was asked about.
     */
    function diskOn(
      links: Readonly<Record<string, string>>,
      kinds: Readonly<Record<string, DiskDriveKind>> = {},
    ) {
      const read: string[] = [];
      const resolved: string[] = [];
      const roots: string[] = [];
      const fs = createDiskFileSystem(
        { isHidden: () => Promise.resolve(false) },
        (path) => {
          const where = win32.normalize(path).toLowerCase();
          read.push(where);
          const target = links[where];
          return target === undefined ? Promise.reject(notALink()) : Promise.resolve(target);
        },
        (path) => {
          resolved.push(path);
          return Promise.resolve(win32.normalize(path));
        },
        {
          kindOf: (drive) => {
            roots.push(drive);
            return Promise.resolve(kinds[drive.toUpperCase()] ?? 'unknown');
          },
        },
      );
      return { fs, read, resolved, roots };
    }

    /** The ways that a link to a folder on a drive is written. */
    const ON_DRIVE = (letter: string): ReadonlyArray<readonly [string, string]> => [
      ['as a path on the drive', `${letter}:\\docs`],
      ['with forward slashes', `${letter}:/docs`],
      ['in the long form', `\\\\?\\${letter}:\\docs`],
      ['in the form of a device', `\\\\.\\${letter}:\\docs`],
      ['as the system names it', `\\??\\${letter}:\\docs`],
      ['as the system names it, with forward slashes', `/??/${letter}:/docs`],
    ];

    describe.each(['remote', 'unknown'] as const)('a drive that is %s', (kind) => {
      it.each(ON_DRIVE('Z'))(
        'is not followed to, and nothing on it is read: a link to it, written %s, is not resolved',
        async (_how, target) => {
          const { fs, read, resolved, roots } = diskOn(
            { 'c:\\docs\\evil': target },
            { 'Z:\\': kind },
          );
          expect(await fs.realpath(FILE)).toBeNull();
          expect(resolved).toEqual([]);
          expect(roots).toEqual(['Z:\\']);
          // Reading a link on a mapped drive makes Windows contact its server, as resolving does.
          expect(read.filter((one) => one.includes('z:'))).toEqual([]);
        },
      );
    });

    it.each(ON_DRIVE('d'))(
      'is followed when a link leads to a drive of this PC, written %s: the drive is asked about by its root, in either case of its letter',
      async (_how, target) => {
        const { fs, resolved, roots } = diskOn({ 'c:\\docs\\evil': target }, { 'D:\\': 'local' });
        expect(await fs.realpath(FILE)).toBe(FILE);
        expect(resolved).toEqual([FILE]);
        expect(roots).toEqual(['d:\\']);
      },
    );

    it('asks about each drive that a chain of links reaches: a link on a drive of this PC that leads on to a mapped drive is not followed', async () => {
      const { fs, resolved, roots } = diskOn(
        { 'c:\\docs\\evil': 'D:\\data', 'd:\\data\\file.txt': 'Z:\\docs\\file.txt' },
        { 'D:\\': 'local', 'Z:\\': 'remote' },
      );
      expect(await fs.realpath(FILE)).toBeNull();
      expect(resolved).toEqual([]);
      expect(roots).toEqual(['D:\\', 'Z:\\']);
    });

    it('asks about no drive for a link that leads to a place named from its own folder, or for the drive where the path starts: that one may be a mapped drive of the user', async () => {
      const relative = diskOn({ 'c:\\docs\\evil': '..\\other' });
      expect(await relative.fs.realpath(FILE)).toBe(FILE);
      expect(relative.roots).toEqual([]);
      const start = diskOn({});
      expect(await start.fs.realpath('Z:\\docs\\file.txt')).toBe('Z:\\docs\\file.txt');
      expect(start.roots).toEqual([]);
    });

    it('does not follow a link to a drive when the disk was given nothing that says what a drive is: what is not known is not followed', async () => {
      const resolved: string[] = [];
      const fs = createDiskFileSystem(
        { isHidden: () => Promise.resolve(false) },
        (path) =>
          win32.normalize(path).toLowerCase() === 'c:\\docs\\evil'
            ? Promise.resolve('D:\\docs')
            : Promise.reject(notALink()),
        (path) => {
          resolved.push(path);
          return Promise.resolve(path);
        },
      );
      expect(await fs.realpath(FILE)).toBeNull();
      expect(resolved).toEqual([]);
    });

    it.each([
      ['as the system names it', '\\??\\C:\\data\\hop'],
      ['as the system names it, with forward slashes', '/??/C:/data/hop'],
    ])(
      'reads where a link leads as a path on its drive, written %s: the link that it leads to is read, and a share that it leads on to is not resolved',
      async (_how, target) => {
        const { fs, read, resolved } = diskOn(
          { 'c:\\docs\\evil': target, 'c:\\data\\hop': SHARE },
          { 'C:\\': 'local' },
        );
        expect(await fs.realpath(FILE)).toBeNull();
        expect(read).toContain('c:\\data\\hop');
        expect(resolved).toEqual([]);
      },
    );

    it('reads where a link leads, written as the system names it, with the `..` in it as it reads any target: the path is read both ways', async () => {
      // Part by part, the target goes through D:\data\sub and up to D:\data, where nothing is a link. With the `..` applied first it is
      // C:\folder\share-link, which leads to a share.
      const { fs, resolved } = diskOn(
        {
          'c:\\docs\\evil': '\\??\\C:\\folder\\junction\\..\\share-link',
          'c:\\folder\\junction': 'D:\\data\\sub',
          'c:\\folder\\share-link': SHARE,
        },
        { 'C:\\': 'local', 'D:\\': 'local' },
      );
      expect(await fs.realpath(FILE)).toBeNull();
      expect(resolved).toEqual([]);
    });

    it.each([
      ['a volume by its identifier', '\\??\\Volume{01234567-89ab-cdef-0123-456789abcdef}\\docs'],
      ['a device', '\\??\\GLOBALROOT\\Device\\HarddiskVolume1\\docs'],
      ['the volume of a drive, and not a folder on it', '\\??\\C:'],
      ['a folder of the drive that the process is on', '\\??\\C:docs'],
    ])(
      'is not followed when a link leads to %s, written as the system names it: where that is, is not known',
      async (_what, target) => {
        const { fs, resolved } = diskOn({ 'c:\\docs\\evil': target }, { 'C:\\': 'local' });
        expect(await fs.realpath(FILE)).toBeNull();
        expect(resolved).toEqual([]);
      },
    );
  });

  describe('a path as Windows reads it, whichever way it is written', () => {
    const notALink = (): Error =>
      Object.assign(new Error('EINVAL: invalid argument'), { code: 'EINVAL' });
    const SHARE = '\\\\attacker\\share';

    /** A disk where only the folders named in `links` are links, that notes what it was asked and what it resolved. */
    function diskWith(links: Readonly<Record<string, string>>) {
      const asked: string[] = [];
      const resolved: string[] = [];
      const fs = createDiskFileSystem(
        { isHidden: () => Promise.resolve(false) },
        (path) => {
          asked.push(path);
          const name = win32.basename(path);
          return name in links ? Promise.resolve(links[name]) : Promise.reject(notALink());
        },
        (path) => {
          resolved.push(path);
          return Promise.resolve(win32.normalize(path));
        },
        LOCAL_DRIVES,
      );
      return { fs, asked, resolved };
    }

    const WRITTEN: ReadonlyArray<readonly [string, string]> = [
      ['with forward slashes', 'C:/docs/evil/file.txt'],
      ['with both kinds of separator', 'C:\\docs/evil\\file.txt'],
      ['with a separator after the last name', 'C:/docs/evil/'],
      ['with double separators and dots', 'C:/docs//./other/../evil/file.txt'],
      ['as a share, with forward slashes', '//server/share/docs/evil/file.txt'],
    ];

    it.each(WRITTEN)(
      'is not resolved when a folder on the way leads to a share, written %s',
      async (_how, path) => {
        const { fs, asked, resolved } = diskWith({ evil: SHARE });
        expect(await fs.realpath(path)).toBeNull();
        expect(resolved).toEqual([]);
        // The folder was asked about as a folder of its own, the way Windows reads the path.
        expect(asked.some((one) => /^(C:|\\\\server\\share)\\docs\\evil$/.test(one))).toBe(true);
      },
    );

    it.each(WRITTEN)(
      'is resolved when no folder on the way is a link, written %s',
      async (_how, path) => {
        const { fs, resolved } = diskWith({});
        expect(await fs.realpath(path)).not.toBeNull();
        expect(resolved).toHaveLength(1);
      },
    );

    it('asks about the same folders, in the same order, whichever way the path is written', async () => {
      const seen = new Set<string>();
      for (const path of [
        'C:\\docs\\evil\\file.txt',
        'C:/docs/evil/file.txt',
        'C:\\docs/evil\\file.txt',
        'C://docs//evil//file.txt',
      ]) {
        const { fs, asked } = diskWith({});
        await fs.realpath(path);
        seen.add(JSON.stringify(asked));
      }
      expect([...seen]).toEqual([
        JSON.stringify(['C:\\docs', 'C:\\docs\\evil', 'C:\\docs\\evil\\file.txt']),
      ]);
    });

    it('does not ask about the place where a path starts, whichever way a share is written: it may be the share of the user', async () => {
      const { fs, asked } = diskWith({});
      await fs.realpath('//server/share/docs/file.txt');
      expect(asked).toEqual(['\\\\server\\share\\docs', '\\\\server\\share\\docs\\file.txt']);
    });

    it.each([
      ['a drive and no folder', 'C:docs/evil/file.txt'],
      ['no drive and no root', 'docs\\evil\\file.txt'],
      ['only a name', 'file.txt'],
    ])(
      'is not resolved when it names %s: it is where the process is, which is not known',
      async (_what, path) => {
        const { fs, asked, resolved } = diskWith({});
        expect(await fs.realpath(path)).toBeNull();
        expect(asked).toEqual([]);
        expect(resolved).toEqual([]);
      },
    );

    it('reads where a link leads the same way: a target written with forward slashes is walked part by part', async () => {
      // `x` leads to C:/a/b, and `a` is a link to a share.
      const { fs, resolved } = diskWith({ x: 'C:/a/b', a: SHARE });
      expect(await fs.realpath('C:/docs/x/file.txt')).toBeNull();
      expect(resolved).toEqual([]);
    });

    it('does not follow a link that leads to a drive and not to a folder on it: where that is, is not known', async () => {
      const { fs, resolved } = diskWith({ evil: 'D:docs' });
      expect(await fs.realpath('C:/docs/evil/file.txt')).toBeNull();
      expect(resolved).toEqual([]);
    });

    // Where a link leads may hold `..`, and a part of it that comes before one is a folder that Windows may go through: it is asked
    // about before the `..` is applied, and not dropped with it.
    describe('where a link leads, with `..` in it', () => {
      /** A disk where the links are named by their whole path (case apart), that notes what it was asked and what it resolved. */
      function diskAt(links: Readonly<Record<string, string>>) {
        const asked: string[] = [];
        const resolved: string[] = [];
        const fs = createDiskFileSystem(
          { isHidden: () => Promise.resolve(false) },
          (path) => {
            const where = win32.normalize(path).toLowerCase();
            asked.push(where);
            const target = links[where];
            return target === undefined ? Promise.reject(notALink()) : Promise.resolve(target);
          },
          (path) => {
            resolved.push(path);
            return Promise.resolve(win32.normalize(path));
          },
          LOCAL_DRIVES,
        );
        return { fs, asked, resolved };
      }

      it.each([
        [
          'a target that is a whole path',
          'C:\\folder\\junction\\..\\file.txt',
          'c:\\folder\\junction',
        ],
        [
          'a target that is named from the folder of the link',
          '..\\folder\\junction\\..\\file.txt',
          'c:\\folder\\junction',
        ],
        [
          'a target written with forward slashes',
          'C:/folder/junction/../file.txt',
          'c:\\folder\\junction',
        ],
        [
          'a target that goes up past a folder that was asked about',
          '..\\folder\\sub\\..\\..\\folder\\junction\\..\\file.txt',
          'c:\\folder\\junction',
        ],
      ])(
        'asks about the folder that comes before the `..`, which may lead to a share: %s',
        async (_what, target, folder) => {
          const { fs, asked, resolved } = diskAt({
            'c:\\docs\\x': target,
            [folder]: SHARE,
          });
          expect(await fs.realpath('C:\\docs\\x')).toBeNull();
          expect(asked).toContain(folder);
          expect(resolved).toEqual([]);
        },
      );

      it('asks about the folders of the path as it reads when the `..` is applied first, too: Windows may read it either way', async () => {
        // Read part by part, the target goes through D:\data\sub and up to D:\data, where nothing is a link. Read with the `..` applied
        // first, it is C:\folder\share-link, which leads to a share.
        const { fs, resolved } = diskAt({
          'c:\\docs\\x': 'C:\\folder\\junction\\..\\share-link',
          'c:\\folder\\junction': 'D:\\data\\sub',
          'c:\\folder\\share-link': SHARE,
        });
        expect(await fs.realpath('C:\\docs\\x')).toBeNull();
        expect(resolved).toEqual([]);
      });

      it.each([
        ['part by part', 'd:\\data\\y'],
        ['with the `..` applied first', 'c:\\folder\\y'],
      ])(
        'goes on with what follows the link, read %s: the part after the target is asked about too',
        async (_how, share) => {
          // C:\docs\x leads to C:\folder\junction\.., and the path goes on with y. Part by part, C:\folder\junction is the folder D:\data\sub
          // and the `..` takes it to D:\data, so the path goes on to D:\data\y. With the `..` applied first it is C:\folder\y.
          const { fs, resolved } = diskAt({
            'c:\\docs\\x': 'C:\\folder\\junction\\..',
            'c:\\folder\\junction': 'D:\\data\\sub',
            [share]: SHARE,
          });
          expect(await fs.realpath('C:\\docs\\x\\y')).toBeNull();
          expect(resolved).toEqual([]);
        },
      );

      it('is resolved when what the target goes through is no link: a harmless `..` does not keep a file from being opened', async () => {
        const { fs, resolved } = diskAt({ 'c:\\docs\\x': '..\\other\\sub\\..\\file.txt' });
        expect(await fs.realpath('C:\\docs\\x')).toBe('C:\\docs\\x');
        expect(resolved).toEqual(['C:\\docs\\x']);
      });

      it('asks about each folder of a chain of links once when no target holds a `..`: the path is read in one way only', async () => {
        const { fs, asked, resolved } = diskAt({
          'c:\\docs\\x': 'C:\\data\\y',
          'c:\\data\\y': 'other\\z',
        });
        expect(await fs.realpath('C:\\docs\\x\\file.txt')).toBe('C:\\docs\\x\\file.txt');
        expect(resolved).toHaveLength(1);
        expect(asked).toEqual([
          'c:\\docs',
          'c:\\docs\\x',
          'c:\\data',
          'c:\\data\\y',
          'c:\\data\\other',
          'c:\\data\\other\\z',
          'c:\\data\\other\\z\\file.txt',
        ]);
      });

      // CR#11 of the code review at 8e1e8cb: a target with a `..` is walked two ways, and each way met the next link of the chain with the same
      // path, so the work doubled with every link and a chain of six local links ran out of the bound and was taken to lead away.
      it('is resolved when it is a chain of eight local links that each have a `..` in the target: the two readings do not double the work at each link', async () => {
        const length = 8;
        const links: Record<string, string> = { 'c:\\a\\l1': '..\\b1' };
        for (let at = 2; at <= length; at += 1) links[`c:\\b${at - 1}\\l${at}`] = `..\\b${at}`;
        const names = Array.from({ length }, (_, at) => `l${at + 1}`).join('\\');
        const { fs, asked, resolved } = diskAt(links);
        expect(await fs.realpath(`C:\\a\\${names}\\file.txt`)).toBe(`C:\\a\\${names}\\file.txt`);
        expect(resolved).toHaveLength(1);
        expect(asked.length).toBeLessThan(150);
      });

      it('is not resolved when links with `..` in their targets go round, and the work that it takes is bounded', async () => {
        const { fs, asked, resolved } = diskAt({
          'c:\\a': 'C:\\w\\..\\b',
          'c:\\b': '..\\c\\..\\a',
          'c:\\c': 'C:\\w\\..\\a',
        });
        expect(await fs.realpath('C:\\a\\file.txt')).toBeNull();
        expect(resolved).toEqual([]);
        expect(asked.length).toBeLessThan(2_000);
      });
    });
  });

  it('asks the port of the attributes of Windows, with the path as it was given, whether something is kept out of sight', async () => {
    const asked: string[] = [];
    const fs = createDiskFileSystem({
      isHidden: (path) => {
        asked.push(path);
        return Promise.resolve(path.endsWith('secret.docx'));
      },
    });
    expect(await fs.isHidden(join(root, 'secret.docx'))).toBe(true);
    expect(await fs.isHidden(join(root, 'report.docx'))).toBe(false);
    expect(asked).toEqual([join(root, 'secret.docx'), join(root, 'report.docx')]);
  });
});
