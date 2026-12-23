/**
 * Finding and removing copies (`createDuplicates` over the disk of the app and its hashes, with the attributes of a file as Windows says them and the check of the drive) on the real file
 * system of Windows, which the unit tests can only make a fake say: copies are found by their bytes, the folders of a program, a hidden folder, a junction and a file with a second name
 * are left, and a file that changed after the preview stays. The Recycle Bin is a stand-in that moves what it is handed aside, since `shell.trashItem` runs only in the app: what the real
 * one does with it is a manual check. Every check works in a folder of its own in the temporary folder of the PC, which it removes. Switched on by `npm run verify:windows`.
 */
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDiskFileSystem } from '@main/hive/files/disk';
import { createDiskFileOps } from '@main/hive/tools/files/changes/disk';
import { createDuplicates } from '@main/hive/tools/files/duplicates/engine';
import { createDiskHashes } from '@main/hive/tools/files/duplicates/hashDisk';
import { createOneAtATime } from '@main/hive/tools/files/oneAtATime';
import { createLazyAttributesPort } from '@main/system/attributes';
import { createLazyDrivePort, createLazyFixedDrives } from '@main/system/drives';
import { createLazyFileFlagsPort } from '@main/system/fileFlags';
import { createLazyNoReplaceMove } from '@main/system/noReplaceMove';
import { manualCheck } from '../support/manual';

const enabled = process.platform === 'win32' && process.env['BEEKEEPER_WINDOWS_VERIFY'] === '1';

describe.skipIf(!enabled)('finding copies, on the real file system of Windows', () => {
  const tops: string[] = [];
  const signal = new AbortController().signal;

  /** A folder of its own in the temporary folder of the PC, with a Downloads in it that is searched and a bin beside it. Removed after the check whatever came of it. */
  function scratch(): { root: string; bin: string } {
    const top = realpathSync.native(mkdtempSync(join(tmpdir(), 'beekeeper-verify-copies-')));
    tops.push(top);
    const root = join(top, 'Downloads');
    const bin = join(top, 'Bin');
    mkdirSync(root);
    mkdirSync(bin);
    return { root, bin };
  }

  /** A file with these bytes that was finished three days ago: what changed in the last minute is left alone, since it may still be written. */
  function write(path: string, text: string): string {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    const past = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
    utimesSync(path, past, past);
    return path;
  }

  /** The engine as the app puts it together over this folder, with a bin that keeps what it is handed. */
  function copiesOver(root: string, bin: string) {
    const binned: string[] = [];
    const drives = createLazyDrivePort();
    let count = 0;
    const duplicates = createDuplicates({
      ops: createDiskFileOps({
        fs: createDiskFileSystem(createLazyAttributesPort(), undefined, undefined, drives),
        flags: createLazyFileFlagsPort(),
        move: createLazyNoReplaceMove(),
        drives,
      }),
      hashes: createDiskHashes(),
      trash: {
        trash: (path) => {
          binned.push(path);
          renameSync(path, join(bin, `${String(binned.length)} ${basename(path)}`));
          return Promise.resolve(true);
        },
      },
      isFixed: createLazyFixedDrives(),
      roots: () => [root],
      protectedPaths: () => [],
      now: () => Date.now(),
      newId: () => `verify-${String((count += 1))}`,
      hold: () => null,
      isPrivate: () => false,
      audit: () => true,
      oneAtATime: createOneAtATime(),
    });
    const find = async () => {
      const found = await duplicates.find(
        { folder: 'Downloads', kinds: [], keep: 'original', scope: 'copies' },
        'user',
        signal,
      );
      if (!found.ok) throw new Error(found.reason);
      return found.plan;
    };
    return { duplicates, find, binned };
  }

  afterEach(() => {
    for (const top of tops.splice(0)) {
      rmSync(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    }
  });

  it('[TO-08] finds copies by their bytes, leaves what is in use, hidden or behind a link, and puts only the copies in the bin', async () => {
    const { root, bin } = scratch();
    const report = write(join(root, 'report.pdf'), 'the report');
    const first = write(join(root, 'report - Copy.pdf'), 'the report');
    const second = write(join(root, 'report - Copy (2).pdf'), 'the report');
    write(join(root, 'app', 'package.json'), '{}');
    write(join(root, 'app', 'a.txt'), 'same');
    write(join(root, 'app', 'a - Copy.txt'), 'same');
    write(join(root, 'Secret', 'b.txt'), 'hidden');
    write(join(root, 'Secret', 'b - Copy.txt'), 'hidden');
    execFileSync('attrib', ['+h', join(root, 'Secret')], { windowsHide: true });
    write(join(root, 'Real', 'c.txt'), 'junction');
    write(join(root, 'Real', 'c - Copy.txt'), 'junction');
    symlinkSync(join(root, 'Real'), join(root, 'Shortcut'), 'junction');
    linkSync(write(join(root, 'd.bin'), 'linked'), join(root, 'd - Copy.bin'));
    const { duplicates, find, binned } = copiesOver(root, bin);

    const plan = await find();
    expect(plan.sets.map((set) => set.keeper.path).sort()).toEqual(
      [join(root, 'Real', 'c.txt'), report].sort(),
    );
    expect(plan.sets.flatMap((set) => set.remove.map((file) => file.path)).sort()).toEqual(
      [join(root, 'Real', 'c - Copy.txt'), first, second].sort(),
    );
    expect(plan.left).toMatchObject({ program: 1, hidden: 1, link: 1, linked: 2 });

    const done = await duplicates.apply(plan.id, 'user', signal);
    expect(done).toMatchObject({ ok: true, removed: 3, changed: 0, failed: 0 });
    expect(binned).toHaveLength(3);
    expect(existsSync(report)).toBe(true);
    expect(existsSync(join(root, 'Real', 'c.txt'))).toBe(true);
    expect(existsSync(first)).toBe(false);
  });

  it('[TO-08] keeps a copy that changed after the preview, and every copy of a file that is gone', async () => {
    const { root, bin } = scratch();
    write(join(root, 'notes.txt'), 'the notes');
    const copy = write(join(root, 'notes - Copy.txt'), 'the notes');
    const photo = write(join(root, 'photo.jpg'), 'a photo');
    const photoCopy = write(join(root, 'photo - Copy.jpg'), 'a photo');
    const { duplicates, find, binned } = copiesOver(root, bin);
    const plan = await find();
    expect(plan.removals).toBe(2);

    write(copy, 'THE NOTES');
    rmSync(photo);
    const done = await duplicates.apply(plan.id, 'user', signal);
    expect(done).toMatchObject({ ok: true, removed: 0, changed: 2 });
    expect(binned).toEqual([]);
    expect(existsSync(photoCopy)).toBe(true);
  });

  manualCheck(
    '[TO-08] the Recycle Bin of Windows takes the copies, and never deletes them for good',
    {
      steps: [
        'Settings > Tools: switch on "Find duplicate files". In Downloads copy a file twice beside itself, wait a minute.',
        'Type `find duplicate files in downloads`, press "Move to Recycle Bin", and look in the Recycle Bin.',
        'In the properties of the Recycle Bin choose to delete files immediately, and do it again.',
      ],
      expected:
        'The copies are in the Recycle Bin and Restore puts them back; with the bin off, the card says that Windows could not put them there and every file is still in Downloads.',
    },
  );
});
