/**
 * The project folder of the Developer Bee (AG-07) on the real file system of Windows, which the unit tests can only make a fake say: a junction and a symbolic link are links and are not followed, a
 * hidden file is out of sight, a file with two names is seen as such, a file is told from another by its index, and what is read is read through what was opened. Every check works in a
 * folder of its own in the profile of the user, which it removes. A file that is only in the cloud cannot be made by a program, so it is a manual check. Switched on by `npm run verify:windows`.
 */
import { execFileSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createNodeProjectDisk } from '@main/hive/developer/disk';
import { createProjectReader } from '@main/hive/developer/project';
import { createLazyDrivePort } from '@main/system/drives';
import { createLazyFileFlagsPort } from '@main/system/fileFlags';
import { createLazyPlaceFile } from '@main/system/placeFile';
import { manualCheck } from './support/manual';

const enabled = process.platform === 'win32' && process.env['BEEKEEPER_WINDOWS_VERIFY'] === '1';

describe.skipIf(!enabled)(
  'the project folder of agents, on the real file system of Windows',
  () => {
    const disk = createNodeProjectDisk(createLazyFileFlagsPort(), undefined, createLazyPlaceFile());
    const reader = createProjectReader({
      disk,
      drives: createLazyDrivePort(),
      // The places that the app keeps agents out of are not what is checked here.
      protectedRoots: () => [],
      profile: () => undefined,
    });
    const signal = new AbortController().signal;
    const ALLOWED = { allowed: () => true };
    let root = '';
    let outside = '';

    beforeAll(() => {
      // In the profile, as a project is: the temporary folder is in AppData, which Windows hides, so a project in it is refused. The long form, as a short name (`RUNNER~1`) is not taken for a
      // project folder.
      const scratch = realpathSync.native(
        mkdtempSync(join(homedir(), 'beekeeper-verify-project-')),
      );
      root = join(scratch, 'shop');
      outside = join(scratch, 'outside');
      mkdirSync(join(root, 'src'), { recursive: true });
      mkdirSync(outside);
      writeFileSync(join(root, 'src', 'price.ts'), 'export const price = 1;\n');
      writeFileSync(join(outside, 'other.txt'), 'not of the project\n');
      writeFileSync(join(root, 'hidden.txt'), 'out of sight\n');
      execFileSync('attrib', ['+h', join(root, 'hidden.txt')]);
      linkSync(join(outside, 'other.txt'), join(root, 'twin.txt'));
      symlinkSync(outside, join(root, 'linked'), 'junction');
    });

    afterAll(() => {
      if (root !== '') {
        rmSync(join(root, '..'), { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
      }
    });

    it('[AG-07] lists what may be read, and leaves out a junction, a hidden file and a file with two names', async () => {
      const result = await reader.list(root, [], 3, signal);

      expect(result).toMatchObject({ ok: true, left: 3 });
      expect(result.ok && result.entries.map((entry) => entry.path)).toEqual([
        'src',
        'src\\price.ts',
      ]);
    });

    it('[AG-07] reads a file of the folder, and refuses what is reached through a junction, is hidden or has two names', async () => {
      const read = (at: string[]) => reader.read(root, at, 1, 400, signal, (text) => text);

      expect(await read(['src', 'price.ts'])).toMatchObject({
        ok: true,
        lines: ['export const price = 1;'],
      });
      // Not a name that says it holds a secret: that is refused by the name alone, before the disk is asked.
      expect(await read(['linked', 'other.txt'])).toEqual({ ok: false, reason: 'link' });
      expect(await read(['hidden.txt'])).toEqual({ ok: false, reason: 'hidden' });
      expect(await read(['twin.txt'])).toEqual({ ok: false, reason: 'hard-link' });
    });

    it('[AG-07] tells a junction from a folder, and a file from another, by what Windows says of them', async () => {
      const junction = await disk.facts(join(root, 'linked'));
      const file = await disk.facts(join(root, 'src', 'price.ts'));
      const other = await disk.facts(join(outside, 'other.txt'));

      expect(junction?.kind).toBe('link');
      expect(file).toMatchObject({ kind: 'file', links: 1, hidden: false, placeholder: false });
      expect(file?.id).not.toBe('');
      expect(other?.links).toBe(2);
      expect(other?.id).not.toBe(file?.id);
    });

    it('[AG-07] refuses a folder that is reached through a junction', async () => {
      expect(await reader.check(join(root, 'linked'), signal)).toEqual({
        ok: false,
        reason: 'link',
      });
      expect(await reader.check(root, signal)).toEqual({ ok: true });
    });

    it('[AG-07] refuses a folder that is in a folder that Windows hides', async () => {
      const kept = join(root, '..', 'kept');
      mkdirSync(join(kept, 'app'), { recursive: true });
      execFileSync('attrib', ['+h', kept]);
      expect(await reader.check(join(kept, 'app'), signal)).toEqual({
        ok: false,
        reason: 'hidden',
      });
    });

    // c-win 215708 F1: the last look before a command runs holds the folder, as it was chosen, to where Windows says it is now.
    it('[AG-07] finds a folder where it was chosen to be, as the last look before a command runs does', () => {
      const chosen = mkdtempSync(join(homedir(), 'beekeeper-verify-place-'));
      try {
        expect(reader.inPlace(chosen)).toBe(true);
        expect(reader.inPlace(chosen.toUpperCase())).toBe(true);
        expect(reader.inPlace(join(root, 'linked'))).toBe(false);
      } finally {
        rmSync(chosen, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
      }
    });

    it('[AG-07] changes whole lines of a file with its line breaks kept, and makes a new file, but writes over none', async () => {
      writeFileSync(join(root, 'src', 'win.txt'), 'one\r\ntwo\r\nthree\r\n');

      expect(
        await reader.edit(root, ['src', 'win.txt'], ['two'], ['2', '2b'], signal, ALLOWED),
      ).toEqual({ ok: true, path: 'src\\win.txt' });
      expect(readFileSync(join(root, 'src', 'win.txt'), 'utf8')).toBe(
        'one\r\n2\r\n2b\r\nthree\r\n',
      );
      expect(await reader.create(root, ['src', 'new.txt'], ['made'], signal, ALLOWED)).toEqual({
        ok: true,
        path: 'src\\new.txt',
      });
      expect(readFileSync(join(root, 'src', 'new.txt'), 'utf8')).toBe('made\n');
      expect(await reader.create(root, ['src', 'new.txt'], ['again'], signal, ALLOWED)).toEqual({
        ok: false,
        reason: 'exists',
      });
      expect(readFileSync(join(root, 'src', 'new.txt'), 'utf8')).toBe('made\n');
    });

    it('[AG-07] keeps the other streams of a file that it changes, such as the mark of the web, and leaves nothing beside it', async () => {
      const file = join(root, 'src', 'marked.txt');
      writeFileSync(file, 'old\n');
      writeFileSync(`${file}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3\r\n');

      expect(
        await reader.edit(root, ['src', 'marked.txt'], ['old'], ['new'], signal, ALLOWED),
      ).toEqual({ ok: true, path: 'src\\marked.txt' });

      expect(readFileSync(file, 'utf8')).toBe('new\n');
      expect(readFileSync(`${file}:Zone.Identifier`, 'utf8')).toContain('ZoneId=3');
      expect(readdirSync(join(root, 'src')).filter((name) => name.startsWith('.bk-'))).toEqual([]);
    });

    // c-win 195749 F1: what a program that had the file open saves after the change goes into the file of before, which is kept while it can be written.
    it('[AG-07] keeps the file of before while a program has it open to write, and loses nothing that it saves', async () => {
      const file = join(root, 'src', 'held.txt');
      writeFileSync(file, 'old\n');
      const handle = openSync(file, 'r+');
      try {
        const result = await reader.edit(
          root,
          ['src', 'held.txt'],
          ['old'],
          ['new'],
          signal,
          ALLOWED,
        );
        expect(result).toMatchObject({ ok: true });
        const left = result.ok ? (result.left ?? '') : '';
        expect(left).toMatch(/^\.bk-old-/);
        writeSync(handle, 'saved late\n', 0);
        expect(readFileSync(file, 'utf8')).toBe('new\n');
        expect(readFileSync(join(root, 'src', left), 'utf8')).toBe('saved late\n');
      } finally {
        closeSync(handle);
      }
    });

    it('[AG-07] writes nothing to a file that is read-only, has two names, or is reached through a junction', async () => {
      const locked = join(root, 'src', 'locked.txt');
      writeFileSync(locked, 'keep\n');
      execFileSync('attrib', ['+r', locked]);
      try {
        expect(
          await reader.edit(root, ['src', 'locked.txt'], ['keep'], ['gone'], signal, ALLOWED),
        ).toEqual({ ok: false, reason: 'unwritable' });
        expect(readFileSync(locked, 'utf8')).toBe('keep\n');
      } finally {
        execFileSync('attrib', ['-r', locked]);
      }
      expect(
        await reader.edit(root, ['twin.txt'], ['not of the project'], ['x'], signal, ALLOWED),
      ).toEqual({ ok: false, reason: 'hard-link' });
      expect(await reader.create(root, ['linked', 'x.txt'], ['x'], signal, ALLOWED)).toEqual({
        ok: false,
        reason: 'link',
      });
      expect(readFileSync(join(outside, 'other.txt'), 'utf8')).toBe('not of the project\n');
      expect(existsSync(join(outside, 'x.txt'))).toBe(false);
    });

    // c-cor 063801 F1: a substituted drive is no link to lstat or readlink; only resolving the path (the native call) shows that it stands for another folder.
    it('[AG-07] refuses a folder on a substituted drive', async () => {
      const letter = [...'PQRSTUVWXY'].find((at) => !existsSync(`${at}:\\`));
      expect(letter).toBeDefined();
      const drive = `${letter}:`;
      execFileSync('subst', [drive, join(root, '..')]);
      try {
        expect(await reader.check(`${drive}\\shop`, signal)).toEqual({
          ok: false,
          reason: 'link',
        });
      } finally {
        execFileSync('subst', [drive, '/d']);
      }
    });

    // c-adv 132639 F2: a protected place that is named on a substituted drive stands for its folder on the real drive.
    it('[AG-07] keeps agents out of the real folder of a protected place that is named on a substituted drive', async () => {
      const letter = [...'PQRSTUVWXY'].find((at) => !existsSync(`${at}:\\`));
      expect(letter).toBeDefined();
      const drive = `${letter}:`;
      execFileSync('subst', [drive, join(root, '..')]);
      try {
        const kept = createProjectReader({
          disk,
          drives: createLazyDrivePort(),
          protectedRoots: () => [`${drive}\\shop\\src`],
          profile: () => undefined,
        });
        expect(await kept.check(root, signal)).toEqual({ ok: false, reason: 'protected' });
      } finally {
        execFileSync('subst', [drive, '/d']);
      }
    });

    it('[AG-07] reads where a junction leads without opening it, and keeps agents out of where a protected junction leads', async () => {
      const keys = join(root, '..', 'keys');
      symlinkSync(join(root, 'src'), keys, 'junction');

      expect((await disk.linkTarget(keys))?.toLowerCase()).toContain('\\shop\\src');
      expect(await disk.linkTarget(join(root, 'src', 'price.ts'))).toBeNull();
      expect(await disk.linkTarget(join(root, 'nothing'))).toBeUndefined();
      const kept = createProjectReader({
        disk,
        drives: createLazyDrivePort(),
        protectedRoots: () => [keys],
        profile: () => undefined,
      });
      expect(await kept.check(root, signal)).toEqual({ ok: false, reason: 'protected' });
    });

    manualCheck('[AG-07] a file that is only in the cloud is not fetched by a search', {
      steps: [
        'In a project folder that OneDrive keeps (Settings > AI > Let tasks read a project folder), right-click a text file and choose "Free up space", so that it has the cloud icon.',
        'Ask: "search my project for" followed by a word of that file.',
      ],
      expected:
        'The file is not listed or found, it keeps the cloud icon, and OneDrive downloads nothing.',
    });
  },
);
