import { describe, expect, it } from 'vitest';
import type { FileKindName } from '@shared/hive/tools/fileKinds';
import { leftAlone } from '@main/hive/tools/files/duplicates/present';
import { scanForCopies, type ScanEnv } from '@main/hive/tools/files/duplicates/scan';
import { DAY, DOWNLOADS, KB, NOW, OWN_DATA } from '../../support/changesHarness';
import { FakeOps } from '../../support/fakeOps';
import { Relinked } from '../../support/relinkedOps';

const signal = new AbortController().signal;
const OLD = NOW - DAY;

const env = (ops: FakeOps, over: Partial<ScanEnv> = {}): ScanEnv => ({
  ops,
  places: { roots: () => [DOWNLOADS], protectedPaths: () => [OWN_DATA] },
  now: NOW,
  ...over,
});

async function scan(ops: FakeOps, over: Partial<ScanEnv> = {}, kinds: FileKindName[] = []) {
  const found = await scanForCopies(env(ops, over), DOWNLOADS, DOWNLOADS, kinds, signal);
  if (found === 'stopped' || found === 'unreadable') throw new Error(found);
  return { ...found, names: found.files.map((file) => file.path.slice(DOWNLOADS.length + 1)) };
}

/** A disk with a file of each path, each old and of one kilobyte. */
function disk(...paths: string[]): FakeOps {
  const ops = new FakeOps();
  ops.folder(DOWNLOADS);
  for (const path of paths) ops.file(`${DOWNLOADS}\\${path}`, KB, OLD);
  return ops;
}

const STUFF = 'D:\\Stuff';

/** A Downloads folder that was moved to `STUFF`, which is a folder, only in the cloud, or a link itself. */
class RedirectedRoot extends Relinked {
  target: 'folder' | 'cloud' | 'link' = 'folder';

  constructor() {
    super();
    this.file(`${DOWNLOADS}\\Sub\\a.pdf`, KB, OLD);
    this.file(`${DOWNLOADS}\\z.pdf`, KB, OLD);
    this.junction(DOWNLOADS, STUFF).rebase(DOWNLOADS, STUFF);
  }

  override async facts(path: string) {
    if (this.key(path) !== this.key(STUFF)) return super.facts(path);
    this.onCall?.('facts', path);
    return {
      kind: this.target === 'link' ? ('other' as const) : ('folder' as const),
      id: 'vol1:1',
      sizeBytes: 0,
      modifiedAt: 0,
      links: 1,
      hidden: false,
      placeholder: this.target === 'cloud',
    };
  }
}

describe('the files that a search for copies looks at', () => {
  it('are those of the folder and of its folders, level by level', async () => {
    const found = await scan(disk('a.pdf', 'Sub\\b.pdf', 'Sub\\Deeper\\c.pdf', 'z.pdf'));
    expect(found.names).toEqual(['a.pdf', 'z.pdf', 'Sub\\b.pdf', 'Sub\\Deeper\\c.pdf']);
    expect(found).toMatchObject({ complete: true, left: {} });
    expect(found.files[0]?.was).toMatchObject({ sizeBytes: KB, modifiedAt: OLD });
  });

  it('leave out what is out of sight, not on this PC, half downloaded, changed a moment ago, a second name, a shortcut, a system file or empty', async () => {
    const ops = disk('a.pdf');
    ops.file(`${DOWNLOADS}\\hidden.pdf`, KB, OLD, { hidden: true });
    ops.file(`${DOWNLOADS}\\.env`, KB, OLD);
    ops.file(`${DOWNLOADS}\\cloud.pdf`, KB, OLD, { placeholder: true });
    ops.file(`${DOWNLOADS}\\film.mp4.crdownload`, KB, OLD);
    ops.file(`${DOWNLOADS}\\new.pdf`, KB, NOW - 1000);
    ops.file(`${DOWNLOADS}\\twice.pdf`, KB, OLD, { links: 2 });
    ops.file(`${DOWNLOADS}\\App.lnk`, KB, OLD);
    ops.file(`${DOWNLOADS}\\Site.url`, KB, OLD);
    ops.file(`${DOWNLOADS}\\desktop.ini`, KB, OLD);
    ops.file(`${DOWNLOADS}\\Thumbs.db`, KB, OLD);
    ops.file(`${DOWNLOADS}\\empty.txt`, 0, OLD);
    ops.link(`${DOWNLOADS}\\elsewhere.pdf`, 'C:\\other\\x.pdf');
    const found = await scan(ops);
    expect(found.names).toEqual(['a.pdf']);
    expect(found.left).toEqual({
      hidden: 2,
      placeholder: 1,
      downloading: 1,
      recent: 1,
      linked: 1,
      shortcut: 4,
      empty: 1,
      link: 1,
    });
  });

  it('never follow a link to another folder, and leave a hidden folder and one whose name begins with a dot', async () => {
    const ops = disk('a.pdf', 'Secret\\s.pdf', '.cache\\c.pdf');
    ops.file('C:\\Users\\me\\Documents\\only.pdf', KB, OLD);
    ops.link(`${DOWNLOADS}\\Docs`, 'C:\\Users\\me\\Documents');
    ops.hiddenFolders.add(ops.key(`${DOWNLOADS}\\Secret`));
    const found = await scan(ops);
    expect(found.names).toEqual(['a.pdf']);
    expect(found.left).toEqual({ link: 1, hidden: 2 });
  });

  it('leave a folder whose name the shell would read as another, with all that is in it', async () => {
    const found = await scan(disk('Backup\\a.pdf', 'Backup.\\a.pdf', 'Old \\b.pdf'));
    expect(found.names).toEqual(['Backup\\a.pdf']);
    expect(found.left).toEqual({ name: 2 });
  });

  it('leave a program, a project, a game and a saved web page where they are, but not the folder that was asked for', async () => {
    const found = await scan(
      disk(
        'package.json',
        'top.pdf',
        'app\\package.json',
        'app\\logo.png',
        'tool\\tool.dll',
        'tool\\icon.png',
        'repo\\.git\\config',
        'repo\\readme.txt',
        'node_modules\\x\\readme.txt',
        'My Games\\save.dat',
        'WindowsPowerShell\\script.ps1',
        'news.htm',
        'news_files\\style.css',
        'holiday_files\\photo.jpg',
      ),
    );
    expect(found.names).toEqual([
      'news.htm',
      'package.json',
      'top.pdf',
      'holiday_files\\photo.jpg',
    ]);
    expect(found.left).toEqual({ program: 7 });
  });

  it('leave a program that needs no library, but not installers or the folders that sorting makes', async () => {
    const found = await scan(
      disk(
        'PortableApp\\App.exe',
        'PortableApp\\config.ini',
        'PortableApp\\copy of config.ini',
        'Setups\\a.exe',
        'Setups\\a (1).exe',
        'Installers\\b.exe',
        'Installers\\readme.txt',
        'Installers\\2026-11\\c.exe',
        'Downloads by month\\2026-10\\d.exe',
        'Downloads by month\\2026-10\\d.pdf',
      ),
    );
    expect(found.names).toEqual([
      'Installers\\b.exe',
      'Installers\\readme.txt',
      'Setups\\a (1).exe',
      'Setups\\a.exe',
      'Downloads by month\\2026-10\\d.exe',
      'Downloads by month\\2026-10\\d.pdf',
      'Installers\\2026-11\\c.exe',
    ]);
    expect(found.left).toEqual({ program: 1 });
  });

  it('never list a folder that is only in the cloud', async () => {
    const ops = disk('a.pdf', 'Cloud\\b.pdf');
    ops.cloudFolders.add(ops.key(`${DOWNLOADS}\\Cloud`));
    const listed: string[] = [];
    ops.onCall = (call, path) => {
      if (call === 'names') listed.push(path);
    };
    const found = await scan(ops);
    expect(found).toMatchObject({ names: ['a.pdf'], left: { placeholder: 1 } });
    expect(listed).toEqual([DOWNLOADS]);
  });

  it('list the folder that was asked for though it is marked hidden, and still leave what is hidden in it', async () => {
    const ops = disk('a.pdf', 'Sub\\b.pdf', 'Secret\\s.pdf');
    ops.hiddenFolders.add(ops.key(DOWNLOADS));
    ops.hiddenFolders.add(ops.key(`${DOWNLOADS}\\Secret`));
    ops.file(`${DOWNLOADS}\\c.pdf`, KB, OLD, { hidden: true });
    expect(await scan(ops)).toMatchObject({ names: ['a.pdf', 'Sub\\b.pdf'], left: { hidden: 2 } });
  });

  it('look again right before a folder is listed whether it is only in the cloud or hidden since it was found', async () => {
    const changed = async (flag: 'cloudFolders' | 'hiddenFolders') => {
      const ops = disk('Sub\\a.pdf', 'z.pdf');
      const listed: string[] = [];
      ops.onCall = (call, path) => {
        if (call === 'names') listed.push(path);
        // Changed after it was found, while it waits to be looked through.
        if (call === 'facts' && path === `${DOWNLOADS}\\z.pdf`) {
          ops[flag].add(ops.key(`${DOWNLOADS}\\Sub`));
        }
      };
      const found = await scan(ops);
      expect(listed).toEqual([DOWNLOADS]);
      return found;
    };
    expect(await changed('cloudFolders')).toMatchObject({
      names: ['z.pdf'],
      left: { placeholder: 1 },
    });
    expect(await changed('hiddenFolders')).toMatchObject({
      names: ['z.pdf'],
      left: { hidden: 1 },
    });
    // The folder that was asked for is not fetched either.
    const ops = disk('a.pdf');
    ops.cloudFolders.add(ops.key(DOWNLOADS));
    const listed: string[] = [];
    ops.onCall = (call, path) => {
      if (call === 'names') listed.push(path);
    };
    expect(await scan(ops)).toMatchObject({ names: [], left: { placeholder: 1 } });
    expect(listed).toEqual([]);
  });

  it('take a lone library or installer in a folder that sorting makes for a download, and a project or a program there for what it is', async () => {
    const found = await scan(
      disk(
        '2026-11\\helper.dll',
        '2026-11\\a.pdf',
        'Installers\\setup.exe',
        'Installers\\b.pdf',
        '2026-12\\package.json',
        '2026-12\\a.pdf',
        '2026-09\\App.csproj',
        '2026-09\\a.pdf',
        '2026-08\\tool.exe',
        '2026-08\\tool.dll',
        '2026-10\\.git\\config',
        '2026-10\\b.pdf',
      ),
    );
    expect(found.names).toEqual([
      '2026-11\\a.pdf',
      '2026-11\\helper.dll',
      'Installers\\b.pdf',
      'Installers\\setup.exe',
    ]);
    expect(found.left).toEqual({ program: 4 });
  });

  it('are of the kinds that were asked for, when some were', async () => {
    const found = await scan(disk('a.jpg', 'b.pdf', 'c.png', 'd'), {}, ['image']);
    expect(found.names).toEqual(['a.jpg', 'c.png']);
  });

  it('do not call a folder that was not opened a file', () => {
    expect(leftAlone({ placeholder: 1 })).toBe('1 file or folder that is not on this PC');
    expect(leftAlone({ placeholder: 3 })).toBe('3 files or folders that are not on this PC');
  });

  it('leave a protected folder', async () => {
    const ops = disk('a.pdf');
    ops.file('C:\\Users\\me\\Downloads\\Kept\\secret.pdf', KB, OLD);
    const found = await scan(ops, {
      places: {
        roots: () => [DOWNLOADS],
        protectedPaths: () => [`${DOWNLOADS}\\Kept`],
      },
    });
    expect(found.names).toEqual(['a.pdf']);
    expect(found.left).toEqual({ protected: 1 });
  });

  it('stop at a depth and at a number of names and at the end of the time, and say that not everything was looked at', async () => {
    const deep = await scan(disk('a.pdf', 'b\\c\\d.pdf'), { maxDepth: 1 });
    expect(deep.names).toEqual(['a.pdf']);
    expect(deep).toMatchObject({ complete: false, left: { deep: 1 } });
    const many = await scan(disk('a.pdf', 'b.pdf', 'c.pdf'), { maxLooked: 2 });
    expect(many.names).toEqual(['a.pdf', 'b.pdf']);
    expect(many.complete).toBe(false);
    const late = await scan(disk('a.pdf', 'Sub\\b.pdf'), { expired: () => true });
    expect(late).toMatchObject({ names: [], complete: false });
  });

  it('say that the folder cannot be read, and go on past a folder of it that cannot', async () => {
    const ops = disk('a.pdf', 'Sub\\b.pdf');
    ops.unreadable.add(ops.key(`${DOWNLOADS}\\Sub`));
    expect((await scan(ops)).left).toEqual({ unreadable: 1 });
    ops.unreadable.add(ops.key(DOWNLOADS));
    expect(await scanForCopies(env(ops), DOWNLOADS, DOWNLOADS, [], signal)).toBe('unreadable');
  });

  it('list no folder that was replaced by a link after it was found, and look at nothing in one replaced while it was looked through', async () => {
    const calls: string[] = [];
    const relinked = (swapAt: string): Relinked => {
      const ops = new Relinked();
      for (const path of ['Sub\\a.pdf', 'Sub\\b.pdf', 'z.pdf']) {
        ops.file(`${DOWNLOADS}\\${path}`, KB, OLD);
      }
      ops.onCall = (call, path) => {
        if (call === 'facts' && path === `${DOWNLOADS}\\${swapAt}`) {
          ops.junction(`${DOWNLOADS}\\Sub`, `${OWN_DATA}\\Sub`);
        }
        calls.push(`${call} ${path.slice(DOWNLOADS.length + 1)}`);
      };
      return ops;
    };
    const before = await scan(relinked('z.pdf'));
    expect(before).toMatchObject({ names: ['z.pdf'], complete: false, left: { link: 1 } });
    expect(calls.filter((call) => call.startsWith('names Sub'))).toEqual([]);
    expect(calls.filter((call) => call.startsWith('facts Sub\\'))).toEqual([]);
    calls.length = 0;
    const during = await scan(relinked('Sub\\a.pdf'));
    expect(during).toMatchObject({ complete: false, left: { link: 1 } });
    expect(calls).not.toContain('facts Sub\\b.pdf');
  });

  it('list no queued folder that turned out to be a link right before it is listed', async () => {
    const ops = new Relinked();
    ops.file(`${DOWNLOADS}\\Sub\\a.pdf`, KB, OLD);
    const sub = `${DOWNLOADS}\\Sub`;
    const listed: string[] = [];
    let resolved = false;
    ops.onCall = (call, path) => {
      // The link is put there after the folder was checked: at the look that comes right before it would be listed.
      if (path === sub && call === 'realpath') resolved = true;
      else if (path === sub && call === 'facts' && resolved) {
        ops.junction(sub, `${OWN_DATA}\\Sub`);
      }
      if (call === 'names') listed.push(path);
    };
    expect(await scan(ops)).toMatchObject({ names: [], complete: false, left: { link: 1 } });
    expect(listed).toEqual([DOWNLOADS]);
  });

  it('list nothing of the folder that was asked for once it leads elsewhere, and the folder that it was checked to lead to when it is a link', async () => {
    const swapped = new Relinked();
    swapped.file(`${DOWNLOADS}\\a.pdf`, KB, OLD);
    swapped.onCall = (call, path) => {
      if (call === 'facts' && path === DOWNLOADS) swapped.junction(DOWNLOADS, OWN_DATA);
    };
    expect(await scanForCopies(env(swapped), DOWNLOADS, DOWNLOADS, [], signal)).toBe('unreadable');
    expect(swapped.listed).toEqual([]);

    const moved = new Relinked();
    moved.file(`${DOWNLOADS}\\a.pdf`, KB, OLD);
    moved.junction(DOWNLOADS, 'D:\\Stuff');
    const found = await scanForCopies(env(moved), DOWNLOADS, 'D:\\Stuff', [], signal);
    expect(found).toMatchObject({ files: [{ path: `${DOWNLOADS}\\a.pdf` }] });
    expect(moved.listed).toEqual(['D:\\Stuff']);
  });

  // c-adv 141432 F6: the cloud-only exclusion holds for the folder that is listed, also when the folder that was asked for leads there.
  it('list nothing where the folder that was asked for leads when that is only in the cloud, though it is listed when it is hidden', async () => {
    for (const flag of ['cloudFolders', 'hiddenFolders'] as const) {
      const ops = new FakeOps();
      const real = 'D:\\UserDownloads';
      ops.file(`${real}\\a.pdf`, KB, OLD);
      ops.link(DOWNLOADS, real);
      ops[flag].add(ops.key(real));
      const listed: string[] = [];
      ops.onCall = (call, path) => {
        if (call === 'names') listed.push(path);
      };
      const found = await scanForCopies(env(ops), DOWNLOADS, real, [], signal);
      expect(listed).toEqual(flag === 'cloudFolders' ? [] : [real]);
      if (flag === 'cloudFolders') {
        expect(found).toMatchObject({ files: [], left: { placeholder: 1 } });
      }
    }
  });

  it('list no queued folder once the folder that was asked for is only in the cloud, where it really is', async () => {
    const plain = disk('Sub\\a.pdf', 'z.pdf');
    const listed: string[] = [];
    plain.onCall = (call, path) => {
      if (call === 'names') listed.push(path);
      if (call === 'facts' && path === `${DOWNLOADS}\\z.pdf`) {
        plain.cloudFolders.add(plain.key(DOWNLOADS));
      }
    };
    expect(await scan(plain)).toMatchObject({ names: ['z.pdf'], left: { placeholder: 1 } });
    expect(listed).toEqual([DOWNLOADS]);

    const redirected = new RedirectedRoot();
    redirected.onCall = (call, path) => {
      if (call === 'facts' && path === `${DOWNLOADS}\\z.pdf`) redirected.target = 'cloud';
    };
    const found = await scanForCopies(env(redirected), DOWNLOADS, STUFF, [], signal);
    expect(found).toMatchObject({
      files: [{ path: `${DOWNLOADS}\\z.pdf` }],
      left: { placeholder: 1 },
    });
    expect(redirected.listed).toEqual([STUFF]);
  });

  it('list nothing where the folder that was asked for leads once that is a link itself', async () => {
    const ops = new RedirectedRoot();
    ops.onCall = (call, path) => {
      if (call === 'realpath' && path === DOWNLOADS) ops.target = 'link';
    };
    expect(await scanForCopies(env(ops), DOWNLOADS, STUFF, [], signal)).toBe('unreadable');
    expect(ops.listed).toEqual([]);
  });

  it('list no queued folder under one that was hidden or given up to the cloud meanwhile', async () => {
    for (const flag of ['hiddenFolders', 'cloudFolders'] as const) {
      const ops = disk('Sub\\Deeper\\a.pdf', 'Sub\\z.pdf');
      const listed: string[] = [];
      ops.onCall = (call, path) => {
        if (call === 'names') listed.push(path);
        if (call === 'facts' && path === `${DOWNLOADS}\\Sub\\z.pdf`) {
          ops[flag].add(ops.key(`${DOWNLOADS}\\Sub`));
        }
      };
      await scan(ops);
      expect(listed).not.toContain(`${DOWNLOADS}\\Sub\\Deeper`);
    }
  });

  // c-adv 141432 F2 (P0): a link that the last look above a queued folder sees is not listed through.
  it('list no queued folder under one that turned into a link right before it is listed', async () => {
    const ops = new Relinked();
    ops.file(`${DOWNLOADS}\\Sub\\Deeper\\a.pdf`, KB, OLD);
    const sub = `${DOWNLOADS}\\Sub`;
    const deeper = `${sub}\\Deeper`;
    const listed: string[] = [];
    let resolved = false;
    let checked = false;
    ops.onCall = (call, path) => {
      if (call === 'realpath' && path === deeper) resolved = true;
      else if (call === 'facts' && path === deeper && resolved) checked = true;
      // The last look at the folders above, after the folder itself was looked at.
      else if (call === 'facts' && path === sub && checked) {
        ops.junction(sub, `${OWN_DATA}\\Sub`);
      }
      if (call === 'names') listed.push(path);
    };
    expect(await scan(ops)).toMatchObject({ names: [], complete: false, left: { link: 1 } });
    expect(listed).not.toContain(deeper);
  });

  it('stop at the end of the time in the middle of a folder', async () => {
    let asked = 0;
    const found = await scan(disk('a.pdf', 'b.pdf', 'c.pdf'), {
      expired: () => (asked += 1) > 2,
    });
    expect(found).toMatchObject({ names: ['a.pdf'], complete: false });
  });

  it('end at a stop', async () => {
    const stop = new AbortController();
    const ops = disk('a.pdf', 'b.pdf');
    ops.onCall = (call) => {
      if (call === 'facts') stop.abort();
    };
    expect(await scanForCopies(env(ops), DOWNLOADS, DOWNLOADS, [], stop.signal)).toBe('stopped');
  });
});
