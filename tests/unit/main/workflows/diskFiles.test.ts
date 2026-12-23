import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDiskWorkflowFiles, pauseSync, type DiskDeps } from '@main/workflows/diskFiles';
import { WorkflowWriteError, type WorkflowFiles } from '@main/workflows/ports';
import { MovedButNotFlushed } from '@main/system/win32Move';
import { DIR, FakeFs, temp, type Op } from './fakeFs';
import { property } from '../../support/property';
import { asText, errno, flush, raised, rejection, utf8 } from './support';

const NOW = Date.UTC(2026, 11, 20, 15, 24, 27, 123);
const STAMP = '2026-12-20T15-24-27-123Z';
/** The time that the name of a copy holds: to the second. */
const SECOND = '2026-12-20T15-24-27Z';
/** The name that a file has when it was put aside at NOW, the n-th time at that time. */
const aside = (n: number, name = 'workflows.json'): string => `${name}.${STAMP}-${n}.old`;
/** The name that a copy of a file has when it was kept at NOW, the n-th time in that second. */
const copy = (n: number, name = 'workflows.json'): string => `${name}.${SECOND}-${n}.bak`;

/** What gives the move that is on the disk when it returns, made over the file system of a test. */
type Durable = (fs: FakeFs) => DiskDeps['durableMove'];

function make(platform: NodeJS.Platform = 'linux', options: { durableMove?: Durable } = {}) {
  const fs = new FakeFs();
  const sleeps: number[] = [];
  const clock = { at: NOW };
  let draws = 0;
  const files = createDiskWorkflowFiles(DIR, {
    fs,
    sleep: (ms) => {
      sleeps.push(ms);
      return Promise.resolve();
    },
    random: (bytes) => {
      draws += 1;
      return new Uint8Array(bytes).fill(draws);
    },
    now: () => clock.at,
    platform,
    ...(options.durableMove === undefined ? {} : { durableMove: options.durableMove(fs) }),
  });
  return { fs, files, sleeps, clock };
}

const attempts = (fs: FakeFs): number => fs.log.filter((line) => line.startsWith('rename ')).length;
const unlinks = (fs: FakeFs): string[] => fs.log.filter((line) => line.startsWith('unlink'));

describe('createDiskWorkflowFiles', () => {
  describe('read', () => {
    it('gives the bytes of the file that is asked for, and of no other', () => {
      const { fs, files } = make();
      fs.seed('workflows.json', 'the workflows');
      fs.seed('workflow-history.json', 'the history');
      expect(asText(files.read('workflows.json'))).toBe('the workflows');
      expect(asText(files.read('workflow-history.json'))).toBe('the history');
      expect(fs.log).toEqual(['readFileSync workflows.json', 'readFileSync workflow-history.json']);
    });

    it('gives null, and not an error, when there is no file or no folder', () => {
      const { fs, files } = make();
      expect(files.read('workflows.json')).toBeNull();
      fs.seed('workflow-history.json', 'x');
      expect(files.read('workflows.json')).toBeNull();
    });

    it.each(['EACCES', 'EPERM', 'EBUSY', 'EISDIR', 'ENOTDIR', 'EIO', 'EMFILE'])(
      'throws the error as it is when the read says %s, and does not say that there is nothing',
      (code) => {
        const { fs, files } = make();
        fs.seed('workflows.json', 'x');
        const failure = errno(code);
        fs.fail('readFileSync', failure);
        expect(raised(() => files.read('workflows.json'))).toBe(failure);
      },
    );

    it('reads the file of the folder that it was given, whatever the way that the folder is written', () => {
      const fs = new FakeFs();
      fs.seed('workflows.json', 'the workflows');
      const files = createDiskWorkflowFiles('workflows-folder/', { fs });
      expect(asText(files.read('workflows.json'))).toBe('the workflows');
    });
  });

  describe('write', () => {
    it('makes the folder, writes a temporary file in it, flushes and closes it, puts it in place over the file, and flushes the folder', async () => {
      const { fs, files } = make();
      await files.write('workflows.json', utf8('abc'));
      expect(fs.log).toEqual([
        'mkdir . 700',
        `open ${temp('workflows.json')} wx 600`,
        `writeFile ${temp('workflows.json')} 3`,
        `sync ${temp('workflows.json')}`,
        `close ${temp('workflows.json')}`,
        `rename ${temp('workflows.json')} -> workflows.json`,
        'syncFolder .',
      ]);
      expect(fs.names()).toEqual(['workflows.json']);
      expect(fs.content('workflows.json')).toBe('abc');
    });

    it('does not flush the folder on Windows, where a folder cannot be opened, and flushes the file that it put in place instead, after the rename and before it says that it wrote', async () => {
      const { fs, files } = make('win32');
      fs.fail('syncFolder', errno('EISDIR'));
      await files.write('workflows.json', utf8('abc'));
      expect(fs.log).toEqual([
        'mkdir . 700',
        `open ${temp('workflows.json')} wx 600`,
        `writeFile ${temp('workflows.json')} 3`,
        `sync ${temp('workflows.json')}`,
        `close ${temp('workflows.json')}`,
        `rename ${temp('workflows.json')} -> workflows.json`,
        'syncFile workflows.json',
      ]);
      expect(fs.content('workflows.json')).toBe('abc');
    });

    it('does not flush the file where the folder is flushed', async () => {
      const { fs, files } = make();
      await files.write('workflows.json', utf8('abc'));
      expect(fs.log.filter((line) => line.startsWith('syncFile'))).toEqual([]);
    });

    it('makes the folder, and the folders above it, private to the user', async () => {
      const { fs, files } = make();
      await files.write('workflows.json', utf8('abc'));
      expect(fs.made).toEqual([{ path: DIR, recursive: true, mode: 0o700 }]);
    });

    it('replaces the file that is there, and never deletes it first', async () => {
      const { fs, files } = make();
      fs.seed('workflows.json', 'the old');
      await files.write('workflows.json', utf8('the new'));
      expect(fs.content('workflows.json')).toBe('the new');
      expect(unlinks(fs)).toEqual([]);
      expect(fs.names()).toEqual(['workflows.json']);
    });

    it('writes each of the two files under its own name, and leaves the other as it is', async () => {
      const { fs, files } = make();
      await files.write('workflows.json', utf8('the workflows'));
      await files.write('workflow-history.json', utf8('the history'));
      expect(fs.content('workflows.json')).toBe('the workflows');
      expect(fs.content('workflow-history.json')).toBe('the history');
      expect(fs.names()).toEqual(['workflow-history.json', 'workflows.json']);
      expect(fs.log).toContain(
        `rename ${temp('workflow-history.json', 2)} -> workflow-history.json`,
      );
    });

    it('uses a new name for the temporary file at every write, of the form that the cleanup knows', async () => {
      const { fs, files } = make();
      await files.write('workflows.json', utf8('1'));
      await files.write('workflows.json', utf8('2'));
      const opened = fs.log.filter((line) => line.startsWith('open '));
      expect(opened).toHaveLength(2);
      expect(new Set(opened.map((line) => line.split(' ')[1])).size).toBe(2);
      expect(
        opened.every((line) => /^open workflows\.json\.[0-9a-f]{12}\.tmp wx 600$/.test(line)),
      ).toBe(true);
    });

    it('writes into the folder that it was given, whatever the way that the folder is written', async () => {
      const fs = new FakeFs();
      const files = createDiskWorkflowFiles('workflows-folder/', { fs, platform: 'win32' });
      await files.write('workflows.json', utf8('abc'));
      expect(fs.content('workflows.json')).toBe('abc');
    });

    describe('when it fails before the file is put in place', () => {
      const stages: Array<[string, Op, string[]]> = [
        ['the folder cannot be made', 'mkdir', ['mkdir . 700']],
        [
          'the temporary file cannot be created',
          'open',
          ['mkdir . 700', `open ${temp('workflows.json')} wx 600`],
        ],
        [
          'the bytes cannot be written',
          'writeFile',
          [
            'mkdir . 700',
            `open ${temp('workflows.json')} wx 600`,
            `writeFile ${temp('workflows.json')} 7`,
            `close ${temp('workflows.json')}`,
            `unlink ${temp('workflows.json')}`,
          ],
        ],
        [
          'the file cannot be flushed',
          'sync',
          [
            'mkdir . 700',
            `open ${temp('workflows.json')} wx 600`,
            `writeFile ${temp('workflows.json')} 7`,
            `sync ${temp('workflows.json')}`,
            `close ${temp('workflows.json')}`,
            `unlink ${temp('workflows.json')}`,
          ],
        ],
        [
          'the file cannot be closed',
          'close',
          [
            'mkdir . 700',
            `open ${temp('workflows.json')} wx 600`,
            `writeFile ${temp('workflows.json')} 7`,
            `sync ${temp('workflows.json')}`,
            `close ${temp('workflows.json')}`,
            `close ${temp('workflows.json')}`,
            `unlink ${temp('workflows.json')}`,
          ],
        ],
      ];

      it.each(stages)(
        'says that it could not, with the code and not the path, and leaves no file and the old file, when %s',
        async (_what, op, expected) => {
          const { fs, files } = make();
          fs.seed('workflows.json', 'the old');
          fs.fail(op, errno('ENOSPC'));
          const error = await rejection(files.write('workflows.json', utf8('the new')));
          expect(error).toBeInstanceOf(WorkflowWriteError);
          expect(error).toMatchObject({ kind: 'io' });
          expect((error as Error).message).toContain('workflows.json');
          expect((error as Error).message).toContain('ENOSPC');
          expect((error as Error).message).not.toMatch(/someone|Users/);
          expect(fs.log).toEqual(expected);
          expect(fs.names()).toEqual(['workflows.json']);
          expect(fs.content('workflows.json')).toBe('the old');
        },
      );

      it('does not delete a file that it did not make, when the name of the temporary file is taken', async () => {
        const { fs, files } = make();
        fs.seed(temp('workflows.json'), 'a file of someone else');
        const error = await rejection(files.write('workflows.json', utf8('x')));
        expect(error).toMatchObject({ kind: 'io' });
        expect((error as Error).message).toContain('EEXIST');
        expect(unlinks(fs)).toEqual([]);
        expect(fs.content(temp('workflows.json'))).toBe('a file of someone else');
      });

      it('says the first thing that went wrong, when removing the temporary file fails too', async () => {
        const { fs, files } = make();
        fs.fail('writeFile', errno('ENOSPC'));
        fs.fail('unlink', errno('EBUSY'));
        const error = await rejection(files.write('workflows.json', utf8('x')));
        expect(error).toMatchObject({ kind: 'io' });
        expect((error as Error).message).toContain('ENOSPC');
        expect((error as Error).message).not.toContain('EBUSY');
      });

      it('says that it could not, with no code, when the failure has none', async () => {
        const { fs, files } = make();
        fs.fail('mkdir', new Error('no code at all'));
        const error = await rejection(files.write('workflows.json', utf8('x')));
        expect(error).toMatchObject({ kind: 'io' });
        expect((error as Error).message).toContain('no code');
        expect((error as Error).message).not.toContain('no code at all');
      });

      it('does not try again when the folder cannot be made, even with a code that is also the one of a file in use', async () => {
        const { fs, files, sleeps } = make();
        fs.fail('mkdir', errno('EPERM'));
        await rejection(files.write('workflows.json', utf8('x')));
        expect(sleeps).toEqual([]);
        expect(fs.log).toEqual(['mkdir . 700']);
      });
    });

    describe('when Windows says that a program has the file open', () => {
      it.each(['EPERM', 'EBUSY', 'EACCES'])(
        'tries the rename again after %s, with waits that grow, and puts the file in place',
        async (code) => {
          const { fs, files, sleeps } = make();
          fs.seed('workflows.json', 'the old');
          fs.fail('rename', errno(code), { times: 2 });
          await files.write('workflows.json', utf8('the new'));
          expect(attempts(fs)).toBe(3);
          expect(sleeps).toEqual([20, 40]);
          expect(fs.content('workflows.json')).toBe('the new');
          expect(fs.names()).toEqual(['workflows.json']);
          expect(unlinks(fs)).toEqual([]);
        },
      );

      it('writes the temporary file once, and not again at every try', async () => {
        const { fs, files } = make();
        fs.fail('rename', errno('EBUSY'), { times: 3 });
        await files.write('workflows.json', utf8('x'));
        for (const op of ['mkdir', 'open', 'writeFile', 'sync', 'close']) {
          expect(
            fs.log.filter((line) => line.startsWith(`${op} `)),
            op,
          ).toHaveLength(1);
        }
      });

      it('puts the file in place at the last try that it makes', async () => {
        const { fs, files, sleeps } = make();
        fs.fail('rename', errno('EPERM'), { times: 7 });
        await files.write('workflows.json', utf8('the new'));
        expect(attempts(fs)).toBe(8);
        expect(sleeps).toEqual([20, 40, 80, 160, 320, 320, 320]);
        expect(fs.content('workflows.json')).toBe('the new');
      });

      it('gives up after eight tries, removes the temporary file, and leaves the old file as it was', async () => {
        const { fs, files, sleeps } = make();
        fs.seed('workflows.json', 'the old');
        fs.fail('rename', errno('EPERM'));
        const error = await rejection(files.write('workflows.json', utf8('the new')));
        expect(error).toBeInstanceOf(WorkflowWriteError);
        expect(error).toMatchObject({ kind: 'io' });
        expect((error as Error).message).toContain('EPERM');
        expect(attempts(fs)).toBe(8);
        expect(sleeps).toEqual([20, 40, 80, 160, 320, 320, 320]);
        expect(unlinks(fs)).toEqual([`unlink ${temp('workflows.json')}`]);
        expect(fs.names()).toEqual(['workflows.json']);
        expect(fs.content('workflows.json')).toBe('the old');
        expect(fs.log).not.toContain('syncFolder .');
      });

      it('gives up at once, and does not wait, when the failure is not of the kinds that pass', async () => {
        for (const code of ['ENOSPC', 'EIO', 'ENOENT', 'EXDEV', 'EISDIR', 'ENOTEMPTY', 'EROFS']) {
          const { fs, files, sleeps } = make();
          fs.fail('rename', errno(code));
          const error = await rejection(files.write('workflows.json', utf8('x')));
          expect(error, code).toMatchObject({ kind: 'io' });
          expect(attempts(fs), code).toBe(1);
          expect(sleeps, code).toEqual([]);
          expect(fs.names(), code).toEqual([]);
        }
      });

      it('gives up at once when the failure has no code', async () => {
        const { fs, files, sleeps } = make();
        fs.fail('rename', 'a text, and no error');
        expect(await rejection(files.write('workflows.json', utf8('x')))).toMatchObject({
          kind: 'io',
        });
        expect(attempts(fs)).toBe(1);
        expect(sleeps).toEqual([]);
      });

      it('says the last failure, when it ends with another than the one that it began with', async () => {
        const { fs, files } = make();
        fs.fail('rename', errno('EBUSY'), { times: 2 });
        fs.fail('rename', errno('ENOSPC'));
        const error = await rejection(files.write('workflows.json', utf8('x')));
        expect(error).toMatchObject({ kind: 'io' });
        expect((error as Error).message).toContain('ENOSPC');
        expect(attempts(fs)).toBe(3);
      });
    });

    // The one who changes the list is asked right before each try to put the file in place: a private session can begin during the waits (they come to 1.26 s), and nothing is
    // put in place after it.
    describe('when the one who writes says no before the file is put in place', () => {
      it('asks before the first try, puts nothing in place, removes the temporary file and leaves the old file as it was', async () => {
        const { fs, files, sleeps } = make();
        fs.seed('workflows.json', 'the old');
        const error = await rejection(files.write('workflows.json', utf8('the new'), () => false));
        expect(error).toBeInstanceOf(WorkflowWriteError);
        expect(error).toMatchObject({ kind: 'refused' });
        expect(attempts(fs)).toBe(0);
        expect(sleeps).toEqual([]);
        expect(unlinks(fs)).toEqual([`unlink ${temp('workflows.json')}`]);
        expect(fs.names()).toEqual(['workflows.json']);
        expect(fs.content('workflows.json')).toBe('the old');
        expect(fs.log).not.toContain('syncFolder .');
      });

      it('asks again before every try that follows a wait, and does not try again once it said no', async () => {
        const { fs, files, sleeps } = make();
        fs.seed('workflows.json', 'the old');
        fs.fail('rename', errno('EBUSY'), { times: 5 });
        let asked = 0;
        const error = await rejection(
          files.write('workflows.json', utf8('the new'), () => {
            asked += 1;
            return asked < 3;
          }),
        );
        expect(error).toMatchObject({ kind: 'refused' });
        expect(asked).toBe(3);
        expect(attempts(fs)).toBe(2);
        expect(sleeps).toEqual([20, 40]);
        expect(fs.names()).toEqual(['workflows.json']);
        expect(fs.content('workflows.json')).toBe('the old');
        expect(unlinks(fs)).toEqual([`unlink ${temp('workflows.json')}`]);
      });

      it('is asked once for every try, and puts the file in place when it keeps saying yes', async () => {
        const { fs, files } = make();
        fs.seed('workflows.json', 'the old');
        fs.fail('rename', errno('EBUSY'), { times: 2 });
        let asked = 0;
        await files.write('workflows.json', utf8('the new'), () => {
          asked += 1;
          return true;
        });
        expect(asked).toBe(3);
        expect(attempts(fs)).toBe(3);
        expect(fs.content('workflows.json')).toBe('the new');
        expect(fs.names()).toEqual(['workflows.json']);
      });

      it('is asked after the file was staged and not before: a write that has nothing to put in place asks nothing', async () => {
        const { fs, files } = make();
        fs.fail('open', errno('ENOSPC'));
        let asked = 0;
        await rejection(
          files.write('workflows.json', utf8('x'), () => {
            asked += 1;
            return true;
          }),
        );
        expect(asked).toBe(0);
      });
    });

    describe('when it fails after the file is put in place', () => {
      it('says that it is not known whether it is kept, when the folder cannot be flushed, and the file is in place', async () => {
        const { fs, files } = make();
        fs.seed('workflows.json', 'the old');
        fs.fail('syncFolder', errno('EIO'));
        const error = await rejection(files.write('workflows.json', utf8('the new')));
        expect(error).toBeInstanceOf(WorkflowWriteError);
        expect(error).toMatchObject({ kind: 'unknown-outcome' });
        expect((error as Error).message).toContain('EIO');
        expect((error as Error).message).not.toMatch(/someone|Users/);
        expect(fs.content('workflows.json')).toBe('the new');
        expect(fs.names()).toEqual(['workflows.json']);
      });

      it('does not say that it is not known, nor flush the folder, when the file could not be put in place', async () => {
        const { fs, files } = make();
        fs.fail('rename', errno('ENOSPC'));
        fs.fail('syncFolder', errno('EIO'));
        expect(await rejection(files.write('workflows.json', utf8('x')))).toMatchObject({
          kind: 'io',
        });
        expect(fs.log).not.toContain('syncFolder .');
      });

      it('says that it is not known whether it is kept, on Windows, when the file that was put in place cannot be flushed, and the file is in place', async () => {
        const { fs, files } = make('win32');
        fs.seed('workflows.json', 'the old');
        fs.fail('syncFile', errno('EIO'));
        const error = await rejection(files.write('workflows.json', utf8('the new')));
        expect(error).toBeInstanceOf(WorkflowWriteError);
        expect(error).toMatchObject({ kind: 'unknown-outcome' });
        expect((error as Error).message).toContain('EIO');
        expect(fs.content('workflows.json')).toBe('the new');
        expect(fs.names()).toEqual(['workflows.json']);
      });

      it('flushes the file again, on Windows, while a program has it open, with the waits that the rename has, and goes on when it is flushed', async () => {
        const { fs, files, sleeps } = make('win32');
        fs.fail('syncFile', errno('EBUSY'), { times: 2 });
        await files.write('workflows.json', utf8('abc'));
        expect(fs.log.filter((line) => line.startsWith('syncFile'))).toHaveLength(3);
        expect(sleeps).toEqual([20, 40]);
        expect(fs.content('workflows.json')).toBe('abc');
      });

      it('says that it is not known, on Windows, when the file stays open for the whole of the waits, and does not wait for any other failure', async () => {
        const busy = make('win32');
        busy.fs.fail('syncFile', errno('EBUSY'));
        expect(await rejection(busy.files.write('workflows.json', utf8('x')))).toMatchObject({
          kind: 'unknown-outcome',
        });
        expect(busy.fs.log.filter((line) => line.startsWith('syncFile'))).toHaveLength(8);
        expect(busy.sleeps).toEqual([20, 40, 80, 160, 320, 320, 320]);

        const other = make('win32');
        other.fs.fail('syncFile', errno('ENOSPC'));
        expect(await rejection(other.files.write('workflows.json', utf8('x')))).toMatchObject({
          kind: 'unknown-outcome',
        });
        expect(other.fs.log.filter((line) => line.startsWith('syncFile'))).toHaveLength(1);
        expect(other.sleeps).toEqual([]);
      });

      it('does not flush the file on Windows when it could not be put in place', async () => {
        const { fs, files } = make('win32');
        fs.fail('rename', errno('ENOSPC'));
        expect(await rejection(files.write('workflows.json', utf8('x')))).toMatchObject({
          kind: 'io',
        });
        expect(fs.log.filter((line) => line.startsWith('syncFile'))).toEqual([]);
      });
    });
  });

  // c-cor 083709 F2 (P1): the files of the workflows were put in place by a rename that a flush follows, which is no promise that the rename is on the disk (the flush of a file does not flush the entry of
  // the folder that records the rename). Where the platform has a move that is on the disk when it returns (`durableMove`: Windows binds MoveFileExW with write-through, see `createDurableMove`), the file
  // is put in place by it and not by the rename, with the tries and the question that the rename has, and nothing is flushed after it.
  describe('when the platform has a move that is on the disk when it returns', () => {
    const withMove: Durable = (fs) => () => Promise.resolve(fs.moveThrough);
    const moved = (fs: FakeFs): number => fs.moves.length;
    const flushes = (fs: FakeFs): string[] =>
      fs.log.filter((line) => line.startsWith('syncFile') || line.startsWith('syncFolder'));

    it('puts the file in place with the move and not with the rename, gives it the whole paths, and flushes nothing after it', async () => {
      const { fs, files } = make('win32', { durableMove: withMove });
      fs.seed('workflows.json', 'the old');
      await files.write('workflows.json', utf8('the new'));
      expect(fs.log).toEqual([
        'mkdir . 700',
        `open ${temp('workflows.json')} wx 600`,
        `writeFile ${temp('workflows.json')} 7`,
        `sync ${temp('workflows.json')}`,
        `close ${temp('workflows.json')}`,
        `moveThrough ${temp('workflows.json')} -> workflows.json`,
      ]);
      expect(fs.moves).toEqual([
        { from: join(DIR, temp('workflows.json')), to: join(DIR, 'workflows.json') },
      ]);
      expect(fs.content('workflows.json')).toBe('the new');
      expect(fs.names()).toEqual(['workflows.json']);
    });

    it.each(['win32', 'linux', 'darwin'] as const)(
      'flushes neither the folder nor the file after the move, on %s: the move is the flush',
      async (platform) => {
        const { fs, files } = make(platform, { durableMove: withMove });
        await files.write('workflow-history.json', utf8('x'));
        expect(moved(fs)).toBe(1);
        expect(flushes(fs)).toEqual([]);
      },
    );

    it.each(['EPERM', 'EBUSY', 'EACCES'])(
      'tries the move again after %s, with the waits that the rename has',
      async (code) => {
        const { fs, files, sleeps } = make('win32', { durableMove: withMove });
        fs.seed('workflows.json', 'the old');
        fs.fail('moveThrough', errno(code), { times: 2 });
        await files.write('workflows.json', utf8('the new'));
        expect(moved(fs)).toBe(3);
        expect(sleeps).toEqual([20, 40]);
        expect(fs.content('workflows.json')).toBe('the new');
        expect(fs.names()).toEqual(['workflows.json']);
        expect(unlinks(fs)).toEqual([]);
        expect(flushes(fs)).toEqual([]);
      },
    );

    it('gives up after eight tries, removes the temporary file, and leaves the old file as it was', async () => {
      const { fs, files, sleeps } = make('win32', { durableMove: withMove });
      fs.seed('workflows.json', 'the old');
      fs.fail('moveThrough', errno('EBUSY'));
      const error = await rejection(files.write('workflows.json', utf8('the new')));
      expect(error).toBeInstanceOf(WorkflowWriteError);
      expect(error).toMatchObject({ kind: 'io' });
      expect((error as Error).message).toContain('EBUSY');
      expect(moved(fs)).toBe(8);
      expect(sleeps).toEqual([20, 40, 80, 160, 320, 320, 320]);
      expect(unlinks(fs)).toEqual([`unlink ${temp('workflows.json')}`]);
      expect(fs.names()).toEqual(['workflows.json']);
      expect(fs.content('workflows.json')).toBe('the old');
    });

    it('ends the write as an I/O failure at once, and removes the temporary file, when the move fails with a code that nobody waits for', async () => {
      const { fs, files, sleeps } = make('win32', { durableMove: withMove });
      fs.seed('workflows.json', 'the old');
      fs.fail('moveThrough', errno('ENOSPC'));
      const error = await rejection(files.write('workflows.json', utf8('the new')));
      expect(error).toMatchObject({ kind: 'io' });
      expect((error as Error).message).toContain('ENOSPC');
      expect(moved(fs)).toBe(1);
      expect(sleeps).toEqual([]);
      expect(unlinks(fs)).toEqual([`unlink ${temp('workflows.json')}`]);
      expect(fs.content('workflows.json')).toBe('the old');
    });

    it('asks the one who writes before the first try, and moves nothing and removes the temporary file when it says no', async () => {
      const { fs, files } = make('win32', { durableMove: withMove });
      fs.seed('workflows.json', 'the old');
      const error = await rejection(files.write('workflows.json', utf8('the new'), () => false));
      expect(error).toMatchObject({ kind: 'refused' });
      expect(moved(fs)).toBe(0);
      expect(unlinks(fs)).toEqual([`unlink ${temp('workflows.json')}`]);
      expect(fs.content('workflows.json')).toBe('the old');
    });

    // c-win 144533 F2 [P1]: the flag of the move promises the disk only for a move that is made as a copy and a delete, so the folder is flushed after it, and what goes wrong there is not a failure of the move.
    it.each(['EBUSY', 'EPERM', 'EIO'])(
      'says that it is not known that the file is kept, at once and without making the move again, when the move was made and its folder could not be flushed (%s): the file is in place',
      async (code) => {
        const { fs, files, sleeps } = make('win32', {
          durableMove: (own) => () =>
            Promise.resolve((from: string, to: string) => {
              own.moveThrough(from, to);
              throw new MovedButNotFlushed(code, 'the folder could not be flushed');
            }),
        });
        fs.seed('workflows.json', 'the old');
        const error = await rejection(files.write('workflows.json', utf8('the new')));
        expect(error).toBeInstanceOf(WorkflowWriteError);
        expect(error).toMatchObject({ kind: 'unknown-outcome' });
        expect((error as Error).message).toContain(code);
        expect(moved(fs)).toBe(1);
        expect(sleeps).toEqual([]);
        expect(fs.content('workflows.json')).toBe('the new');
        expect(fs.names()).toEqual(['workflows.json']);
        expect(flushes(fs)).toEqual([]);
      },
    );

    it('asks again before every try that follows a wait, and does not try again once the one who writes says no meanwhile', async () => {
      const { fs, files, sleeps } = make('win32', { durableMove: withMove });
      fs.seed('workflows.json', 'the old');
      fs.fail('moveThrough', errno('EBUSY'), { times: 5 });
      let asked = 0;
      const error = await rejection(
        files.write('workflows.json', utf8('the new'), () => {
          asked += 1;
          return asked < 3;
        }),
      );
      expect(error).toMatchObject({ kind: 'refused' });
      expect(asked).toBe(3);
      expect(moved(fs)).toBe(2);
      expect(sleeps).toEqual([20, 40]);
      expect(fs.content('workflows.json')).toBe('the old');
    });

    it('is asked for the move when a file comes to be put in place, and not before: not by the making of the files, a read, a look through the folder, nor a write that fails first', async () => {
      let asked = 0;
      const { fs, files } = make('win32', {
        durableMove: (own) => () => {
          asked += 1;
          return Promise.resolve(own.moveThrough);
        },
      });
      expect(asked).toBe(0);
      files.read('workflows.json');
      files.removeStale();
      files.moveAside('workflows.json');
      expect(asked).toBe(0);
      fs.fail('mkdir', errno('ENOSPC'), { times: 1 });
      await rejection(files.write('workflows.json', utf8('x')));
      expect(asked).toBe(0);
      await files.write('workflows.json', utf8('x'));
      expect(asked).toBe(1);
    });

    it.each([
      ['win32', 'syncFile workflows.json'],
      ['linux', 'syncFolder .'],
    ] as const)(
      'renames the file and flushes it as it does without a move, on %s, when what gives the move gives none',
      async (platform, flush) => {
        const { fs, files } = make(platform, {
          durableMove: () => () => Promise.resolve(undefined),
        });
        await files.write('workflows.json', utf8('abc'));
        expect(fs.log.slice(-2)).toEqual([
          `rename ${temp('workflows.json')} -> workflows.json`,
          flush,
        ]);
        expect(moved(fs)).toBe(0);
      },
    );

    it.each([
      ['fails', () => Promise.reject(new Error('the native module cannot be loaded'))],
      [
        'throws',
        () => {
          throw new Error('the native module cannot be loaded');
        },
      ],
    ] as const)(
      'renames the file and flushes it, and the write does not fail, when what gives the move %s',
      async (_how, give) => {
        const { fs, files } = make('win32', { durableMove: () => give });
        await files.write('workflows.json', utf8('abc'));
        expect(fs.log).toContain(`rename ${temp('workflows.json')} -> workflows.json`);
        expect(fs.log).toContain('syncFile workflows.json');
        expect(moved(fs)).toBe(0);
        expect(fs.content('workflows.json')).toBe('abc');
      },
    );
  });

  describe('copyAside', () => {
    it('copies the file, byte for byte, to a name with the time to the second and the number 1, made with the exclusive flag and flushed, and then flushes the folder, and leaves the file as it is', async () => {
      const { fs, files } = make();
      fs.seed('workflows.json', 'the workflows');
      expect(await files.copyAside('workflows.json')).toBeUndefined();
      expect(fs.log).toEqual([
        'readFileSync workflows.json',
        `open ${copy(1)} wx 600`,
        `writeFile ${copy(1)} 13`,
        `sync ${copy(1)}`,
        `close ${copy(1)}`,
        'syncFolder .',
      ]);
      expect(fs.content(copy(1))).toBe('the workflows');
      expect(fs.content('workflows.json')).toBe('the workflows');
      expect(fs.names()).toEqual(['workflows.json', copy(1)].sort());
      expect(fs.replaced).toEqual([]);
    });

    it('copies the bytes as they are, and not as text: a file that is not text is kept whole', async () => {
      const { fs, files } = make();
      const bytes = new Uint8Array([0xff, 0xfe, 0x00, 0x80, 0x7f, 0xc3]);
      fs.folders.add(DIR);
      fs.files.set(join(DIR, 'workflows.json'), bytes);
      await files.copyAside('workflows.json');
      expect(fs.files.get(join(DIR, copy(1)))).toEqual(bytes);
      expect(fs.files.get(join(DIR, 'workflows.json'))).toEqual(bytes);
    });

    it('keeps a copy of the history under its own name, and of no other file', async () => {
      const { fs, files } = make();
      fs.seed('workflow-history.json', 'the history');
      fs.seed('workflows.json', 'the workflows');
      await files.copyAside('workflow-history.json');
      expect(fs.content(copy(1, 'workflow-history.json'))).toBe('the history');
      expect(fs.names()).toEqual(
        ['workflow-history.json', 'workflows.json', copy(1, 'workflow-history.json')].sort(),
      );
    });

    it('names the copy with the time in UTC, to the second and cut off, with dashes and no colon, which Windows does not allow in a name', async () => {
      const { fs, files, clock } = make();
      clock.at = Date.UTC(2027, 0, 2, 3, 4, 5, 999);
      fs.seed('workflows.json', 'x');
      await files.copyAside('workflows.json');
      expect(fs.names()).toEqual(['workflows.json', 'workflows.json.2027-01-02T03-04-05Z-1.bak']);
    });

    it('is not one of the temporary files that the cleanup removes, and is not read as one of the files of the workflows', async () => {
      const { fs, files } = make();
      fs.seed('workflows.json', 'x');
      await files.copyAside('workflows.json');
      files.removeStale();
      expect(fs.names()).toEqual(['workflows.json', copy(1)].sort());
    });

    describe('when a file has the name already', () => {
      it('takes the first number that is free, from 1, and never writes over a file: what was there is as it was', async () => {
        const { fs, files } = make();
        fs.seed(copy(1), 'a copy that was kept before');
        fs.seed(copy(2), 'a copy that was kept before, again');
        fs.seed('workflows.json', 'the workflows');
        await files.copyAside('workflows.json');
        expect(fs.content(copy(1))).toBe('a copy that was kept before');
        expect(fs.content(copy(2))).toBe('a copy that was kept before, again');
        expect(fs.content(copy(3))).toBe('the workflows');
        expect(fs.names()).toEqual(['workflows.json', copy(1), copy(2), copy(3)].sort());
        expect(fs.replaced).toEqual([]);
      });

      it('takes the first number that is free, and not the one after the last: a gap is filled', async () => {
        const { fs, files } = make();
        fs.seed(copy(2), 'a copy that was kept before');
        fs.seed('workflows.json', 'the workflows');
        await files.copyAside('workflows.json');
        expect(fs.content(copy(1))).toBe('the workflows');
        expect(fs.content(copy(2))).toBe('a copy that was kept before');
      });

      it('does not take for taken a name that has another second, or another file, or another end', async () => {
        const { fs, files } = make();
        fs.seed('workflows.json.2026-12-20T15-24-26Z-1.bak', 'a second before');
        fs.seed(copy(1, 'workflow-history.json'), 'a copy of the history');
        fs.seed(aside(1), 'a file that was put aside');
        fs.seed('workflows.json', 'the workflows');
        await files.copyAside('workflows.json');
        expect(fs.content(copy(1))).toBe('the workflows');
      });

      it('keeps two copies that are made in the same second, one after the other, and each is the file as it was then', async () => {
        const { fs, files } = make();
        fs.seed('workflows.json', 'the first');
        await files.copyAside('workflows.json');
        fs.seed('workflows.json', 'the second');
        await files.copyAside('workflows.json');
        expect(fs.content(copy(1))).toBe('the first');
        expect(fs.content(copy(2))).toBe('the second');
        expect(fs.replaced).toEqual([]);
      });

      it('begins at 1 again for another second', async () => {
        const { fs, files, clock } = make();
        fs.seed('workflows.json', 'the first');
        await files.copyAside('workflows.json');
        clock.at += 1000;
        await files.copyAside('workflows.json');
        expect(fs.names()).toEqual(
          ['workflows.json', copy(1), 'workflows.json.2026-12-20T15-24-28Z-1.bak'].sort(),
        );
      });

      it('takes the next number when a file of that name appears while the copy is being made: the copy is created with the exclusive flag, and never written over what was made then', async () => {
        const { fs, files } = make();
        fs.seed('workflows.json', 'the workflows');
        const opening = fs.hold('open', '-1.bak');
        const copying = files.copyAside('workflows.json');
        await opening.reached;
        fs.seed(copy(1), 'a file that someone made just now');
        opening.release();
        await copying;
        expect(fs.content(copy(1))).toBe('a file that someone made just now');
        expect(fs.content(copy(2))).toBe('the workflows');
        expect(fs.log.filter((line) => line.startsWith('open '))).toEqual([
          `open ${copy(1)} wx 600`,
          `open ${copy(2)} wx 600`,
        ]);
        expect(fs.replaced).toEqual([]);
      });

      it('tries 1000 numbers, the last of them too, and then throws, having made no copy and written over nothing', async () => {
        const free = make();
        for (let n = 1; n < 1000; n += 1) free.fs.seed(copy(n), `a copy, number ${n}`);
        free.fs.seed('workflows.json', 'the workflows');
        await free.files.copyAside('workflows.json');
        expect(free.fs.content(copy(1000))).toBe('the workflows');

        const full = make();
        for (let n = 1; n <= 1000; n += 1) full.fs.seed(copy(n), `a copy, number ${n}`);
        full.fs.seed('workflows.json', 'the workflows');
        expect(await rejection(full.files.copyAside('workflows.json'))).toBeInstanceOf(Error);
        expect(full.fs.names()).toHaveLength(1001);
        expect(full.fs.content(copy(1000))).toBe('a copy, number 1000');
        expect(full.fs.log.filter((line) => line.startsWith('open '))).toHaveLength(1000);
        expect(full.fs.replaced).toEqual([]);
      });
    });

    it('makes no copy, and does not fail, when there is no file', async () => {
      const { fs, files } = make();
      fs.folders.add(DIR);
      expect(await files.copyAside('workflows.json')).toBeUndefined();
      expect(fs.log).toEqual(['readFileSync workflows.json']);
      expect(fs.files.size).toBe(0);
    });

    describe('when it fails', () => {
      it('throws the error of the read as it is, and makes no copy', async () => {
        const { fs, files } = make();
        fs.seed('workflows.json', 'x');
        const failure = errno('EBUSY');
        fs.fail('readFileSync', failure);
        expect(await rejection(files.copyAside('workflows.json'))).toBe(failure);
        expect(fs.names()).toEqual(['workflows.json']);
      });

      it('throws the error as it is, and does not try another number, when the copy cannot be made for a reason that is not a name that is taken', async () => {
        const { fs, files } = make();
        fs.seed('workflows.json', 'x');
        const failure = errno('ENOSPC');
        fs.fail('open', failure);
        expect(await rejection(files.copyAside('workflows.json'))).toBe(failure);
        expect(fs.log.filter((line) => line.startsWith('open '))).toHaveLength(1);
        expect(fs.names()).toEqual(['workflows.json']);
      });

      it.each(['writeFile', 'sync', 'close'] as const)(
        'removes the copy that is not whole, and throws the error as it is, when the %s of it fails',
        async (op) => {
          const { fs, files } = make();
          fs.seed('workflows.json', 'x');
          const failure = errno('ENOSPC');
          fs.fail(op, failure, { on: '.bak' });
          expect(await rejection(files.copyAside('workflows.json'))).toBe(failure);
          expect(unlinks(fs)).toEqual([`unlink ${copy(1)}`]);
          expect(fs.names()).toEqual(['workflows.json']);
          expect(fs.content('workflows.json')).toBe('x');
        },
      );

      it('throws the error of the write, and not the one of the removal, when the copy that is not whole cannot be removed either', async () => {
        const { fs, files } = make();
        fs.seed('workflows.json', 'x');
        const failure = errno('ENOSPC');
        fs.fail('writeFile', failure, { on: '.bak' });
        fs.fail('unlink', errno('EBUSY'));
        expect(await rejection(files.copyAside('workflows.json'))).toBe(failure);
      });

      it('throws, and keeps the copy, which is whole, when the folder cannot be flushed: it is not known to be kept', async () => {
        const { fs, files } = make();
        fs.seed('workflows.json', 'the workflows');
        const failure = errno('EIO');
        fs.fail('syncFolder', failure);
        expect(await rejection(files.copyAside('workflows.json'))).toBe(failure);
        expect(fs.content(copy(1))).toBe('the workflows');
      });
    });

    describe('where a folder cannot be flushed (Windows)', () => {
      it('flushes the copy by its name instead, and not the folder', async () => {
        const { fs, files } = make('win32');
        fs.seed('workflows.json', 'the workflows');
        await files.copyAside('workflows.json');
        expect(fs.log.slice(-2)).toEqual([`close ${copy(1)}`, `syncFile ${copy(1)}`]);
        expect(fs.log).not.toContain('syncFolder .');
      });

      it('tries the flush again while a program has the copy open, with the waits of a write, and throws the error when it is still open at the end', async () => {
        const { fs, files, sleeps } = make('win32');
        fs.seed('workflows.json', 'x');
        fs.fail('syncFile', errno('EBUSY'), { times: 2 });
        await files.copyAside('workflows.json');
        expect(sleeps).toEqual([20, 40]);
        expect(fs.log.filter((line) => line.startsWith('syncFile'))).toHaveLength(3);

        const stuck = make('win32');
        stuck.fs.seed('workflows.json', 'x');
        const busy = errno('EBUSY');
        stuck.fs.fail('syncFile', busy);
        expect(await rejection(stuck.files.copyAside('workflows.json'))).toBe(busy);
        expect(stuck.sleeps).toEqual([20, 40, 80, 160, 320, 320, 320]);
      });
    });
  });

  describe('moveAside', () => {
    it('puts the file aside by moving it over a name that it took first with the exclusive flag, and removes nothing by the name of the file', async () => {
      const { fs, files } = make();
      await files.write('workflows.json', utf8('the workflows'));
      await files.write('workflow-history.json', utf8('the history'));
      fs.log.length = 0;
      files.moveAside('workflows.json');
      expect(fs.log).toEqual([
        'readFileSync workflows.json',
        `openSync ${aside(1)} wx 600`,
        `writeSync ${aside(1)} 0`,
        `fsyncSync ${aside(1)}`,
        `closeSync ${aside(1)}`,
        `renameSync workflows.json -> ${aside(1)}`,
      ]);
      expect(unlinks(fs)).toEqual([]);
      expect(fs.content(aside(1))).toBe('the workflows');
      expect(fs.content('workflow-history.json')).toBe('the history');
      expect(fs.names()).toEqual(['workflow-history.json', aside(1)].sort());
      expect(fs.replacedBackups()).toEqual([]);
    });

    it('puts the history aside under its own name, and leaves the workflows', async () => {
      const { fs, files } = make();
      await files.write('workflows.json', utf8('the workflows'));
      await files.write('workflow-history.json', utf8('the history'));
      files.moveAside('workflow-history.json');
      expect(fs.content('workflows.json')).toBe('the workflows');
      expect(fs.content(aside(1, 'workflow-history.json'))).toBe('the history');
    });

    it('copies nothing, and moves the bytes as they are: a file that is not text is put aside whole', () => {
      const { fs, files } = make();
      const bytes = new Uint8Array([0xff, 0xfe, 0x00, 0x80, 0x7f, 0xc3]);
      fs.folders.add(DIR);
      fs.files.set(join(DIR, 'workflows.json'), bytes);
      files.moveAside('workflows.json');
      expect(fs.files.get(join(DIR, aside(1)))).toEqual(bytes);
      expect(fs.files.has(join(DIR, 'workflows.json'))).toBe(false);
    });

    it('makes a name without a colon, which Windows does not allow in one, and that the cleanup of temporary files does not take for one of its own', () => {
      const { fs, files } = make();
      fs.seed('workflows.json', 'x');
      files.moveAside('workflows.json');
      const name = fs.names().find((one) => one !== 'workflows.json') ?? '';
      expect(name).toBe(aside(1));
      expect(name).not.toMatch(/[:]/);
      files.removeStale();
      expect(fs.names()).toEqual([name]);
    });

    it('flushes no folder, on any platform: the move is one step, and either name holds the whole file at every moment', () => {
      for (const platform of ['linux', 'win32'] as const) {
        const { fs, files } = make(platform);
        fs.seed('workflows.json', 'x');
        files.moveAside('workflows.json');
        expect(fs.log.filter((line) => line.startsWith('syncFolder'))).toEqual([]);
        expect(fs.names()).toEqual([aside(1)]);
      }
    });

    it('finds nothing at the next read, and the next write makes the file again', async () => {
      const { fs, files } = make();
      await files.write('workflows.json', utf8('x'));
      files.moveAside('workflows.json');
      expect(files.read('workflows.json')).toBeNull();
      await files.write('workflows.json', utf8('y'));
      expect(fs.content('workflows.json')).toBe('y');
    });

    it('does nothing, and does not fail, when there is no file', () => {
      const { fs, files } = make();
      fs.folders.add(DIR);
      expect(() => files.moveAside('workflows.json')).not.toThrow();
      expect(fs.log).toEqual(['readFileSync workflows.json']);
      expect(fs.files.size).toBe(0);
    });

    it('does nothing, and does not fail, when there is no folder either', () => {
      const { fs, files } = make();
      expect(() => files.moveAside('workflows.json')).not.toThrow();
      expect(fs.files.size).toBe(0);
    });

    describe('when it fails: the file is never removed by its name, and the name that was taken is removed', () => {
      it.each(['EPERM', 'EBUSY', 'EACCES', 'EIO'])(
        'throws the error of the read as it is, and makes nothing, when the file says %s',
        (code) => {
          const { fs, files } = make();
          fs.seed('workflows.json', 'the damaged file');
          const failure = errno(code);
          fs.fail('readFileSync', failure);
          expect(raised(() => files.moveAside('workflows.json'))).toBe(failure);
          expect(fs.log).toEqual(['readFileSync workflows.json']);
          expect(fs.content('workflows.json')).toBe('the damaged file');
        },
      );

      it('throws the error as it is, tries no other number, and removes nothing, when the name cannot be taken for another reason than a name that is taken', () => {
        const { fs, files } = make();
        fs.seed('workflows.json', 'the damaged file');
        const failure = errno('ENOSPC');
        fs.fail('openSync', failure);
        expect(raised(() => files.moveAside('workflows.json'))).toBe(failure);
        expect(fs.log.filter((line) => line.startsWith('openSync'))).toHaveLength(1);
        expect(fs.log.filter((line) => line.startsWith('unlinkSync'))).toEqual([]);
        expect(fs.names()).toEqual(['workflows.json']);
        expect(fs.content('workflows.json')).toBe('the damaged file');
      });

      it.each([
        ['writeSync', '.old'],
        ['fsyncSync', '.old'],
        ['closeSync', '.old'],
      ] as const)(
        'removes the name that was taken, keeps the file, closes what was opened, and throws the error as it is, when the %s fails',
        (op, on) => {
          const { fs, files } = make();
          fs.seed('workflows.json', 'the damaged file');
          const failure = errno('EIO');
          fs.fail(op, failure, { on });
          expect(raised(() => files.moveAside('workflows.json'))).toBe(failure);
          expect(fs.content('workflows.json')).toBe('the damaged file');
          expect(fs.names()).toEqual(['workflows.json']);
          expect(fs.log.filter((line) => line.startsWith('unlinkSync'))).toEqual([
            `unlinkSync ${aside(1)}`,
          ]);
          expect(fs.log.filter((line) => line === `closeSync ${aside(1)}`)).toHaveLength(
            op === 'closeSync' ? 2 : 1,
          );
          expect(fs.log.filter((line) => line.startsWith('renameSync'))).toEqual([]);
        },
      );

      it('throws the error of the failure, and not the one of the removal of the name that was taken, when that cannot be removed either', () => {
        const { fs, files } = make();
        fs.seed('workflows.json', 'the damaged file');
        const failure = errno('EIO');
        fs.fail('writeSync', failure, { on: '.old' });
        fs.fail('unlinkSync', errno('EBUSY'), { on: '.old' });
        expect(raised(() => files.moveAside('workflows.json'))).toBe(failure);
        expect(fs.content('workflows.json')).toBe('the damaged file');
      });

      it.each(['EPERM', 'EBUSY', 'EACCES', 'EIO'])(
        'throws the error as it is, removes the name that was taken, and keeps the file, when the move says %s',
        (code) => {
          const { fs, files } = make();
          fs.seed('workflows.json', 'the damaged file');
          const failure = errno(code);
          fs.fail('renameSync', failure, { times: 1 });
          expect(raised(() => files.moveAside('workflows.json'))).toBe(failure);
          expect(fs.content('workflows.json')).toBe('the damaged file');
          expect(fs.names()).toEqual(['workflows.json']);
          expect(unlinks(fs)).toEqual([`unlinkSync ${aside(1)}`]);
        },
      );

      it('throws the error of the move, and not the one of the removal of the name that was taken, when that cannot be removed either', () => {
        const { fs, files } = make();
        fs.seed('workflows.json', 'the damaged file');
        const failure = errno('EBUSY');
        fs.fail('renameSync', failure);
        fs.fail('unlinkSync', errno('EIO'), { on: '.old' });
        expect(raised(() => files.moveAside('workflows.json'))).toBe(failure);
        expect(fs.content('workflows.json')).toBe('the damaged file');
      });

      it('does not fail, and takes the name back, when the file is gone by the time that it is moved: there is nothing to put aside, and nothing is left of it', () => {
        const { fs, files } = make();
        fs.seed('workflows.json', 'the damaged file');
        fs.before('renameSync', 'workflows.json', () =>
          fs.files.delete(join(DIR, 'workflows.json')),
        );
        expect(() => files.moveAside('workflows.json')).not.toThrow();
        expect(fs.names()).toEqual([]);
      });

      it.each(['openSync', 'renameSync', 'linkSync'] as const)(
        'fails, and leaves the file as it is, when the file system that it is given cannot do %s without waiting: a file that cannot be given back is not moved',
        (op) => {
          const { fs, files } = make();
          fs.seed('workflows.json', 'the damaged file');
          Object.defineProperty(fs, op, { value: undefined });
          const error = raised(() => files.moveAside('workflows.json'));
          expect(error).toBeInstanceOf(Error);
          expect((error as Error).message).toMatch(/cannot be put aside/);
          expect(fs.content('workflows.json')).toBe('the damaged file');
          expect(fs.names()).toEqual(['workflows.json']);
          expect(fs.log.filter((line) => /^(?:rename|unlink|link|open)/.test(line))).toEqual([]);
        },
      );
    });

    describe('when a file is put in the place of the one that was looked at', () => {
      const damaged = 'the damaged file';
      const restored = 'a file that someone restored';
      const later = 'a file that someone made after';
      const isDamaged = (bytes: Uint8Array): boolean => asText(bytes) === damaged;

      it('does not remove a file that comes in the place of the one that was moved, whenever it comes: nothing is removed by the name of the file', () => {
        const { fs, files } = make();
        fs.seed('workflows.json', damaged);
        // Right after the move, when the file that was moved is looked at: a file takes its place.
        fs.before('readFileSync', '.old', () => fs.seed('workflows.json', restored));
        files.moveAside('workflows.json', isDamaged);
        expect(fs.content('workflows.json')).toBe(restored);
        expect(fs.content(aside(1))).toBe(damaged);
        expect(unlinks(fs)).toEqual([]);
      });

      it('gives a file that came in the place of the one that was meant its name back, and fails as refused: it is not put aside', () => {
        const { fs, files } = make();
        fs.seed('workflows.json', damaged);
        // After the file was looked at and before it is moved: someone puts a file in its place.
        fs.before('renameSync', 'workflows.json', () => fs.seed('workflows.json', restored));
        const error = raised(() => files.moveAside('workflows.json', isDamaged));
        expect(error).toBeInstanceOf(WorkflowWriteError);
        expect((error as WorkflowWriteError).kind).toBe('refused');
        expect(fs.content('workflows.json')).toBe(restored);
        expect(fs.names()).toEqual(['workflows.json']);
        // It is given back by a link, which writes over nothing, and the name that it was put aside under goes only after that.
        expect(fs.log.slice(fs.log.indexOf(`renameSync workflows.json -> ${aside(1)}`))).toEqual([
          `renameSync workflows.json -> ${aside(1)}`,
          `readFileSync ${aside(1)}`,
          `linkSync ${aside(1)} -> workflows.json`,
          `unlinkSync ${aside(1)}`,
        ]);
      });

      it('keeps both when another file has the name by the time that the file is to be given back: the one that was moved stays where it was put aside, whole', () => {
        const { fs, files } = make();
        fs.seed('workflows.json', damaged);
        fs.before('renameSync', 'workflows.json', () => fs.seed('workflows.json', restored));
        fs.before('linkSync', 'workflows.json', () => fs.seed('workflows.json', later));
        const error = raised(() => files.moveAside('workflows.json', isDamaged));
        expect((error as WorkflowWriteError).kind).toBe('refused');
        expect((error as Error).message).toMatch(/kept under another name/);
        expect(fs.content('workflows.json')).toBe(later);
        expect(fs.content(aside(1))).toBe(restored);
        expect(unlinks(fs)).toEqual([]);
      });

      it('leaves it where it was put aside, whole, and still fails as refused, when the file system cannot give it back (no links): nothing is lost', () => {
        const { fs, files } = make();
        fs.seed('workflows.json', damaged);
        fs.before('renameSync', 'workflows.json', () => fs.seed('workflows.json', restored));
        fs.fail('linkSync', errno('EPERM'));
        const error = raised(() => files.moveAside('workflows.json', isDamaged));
        expect((error as WorkflowWriteError).kind).toBe('refused');
        expect(fs.names()).toEqual([aside(1)]);
        expect(fs.content(aside(1))).toBe(restored);
      });

      it('gives the file back, and throws the error as it is, when the file that was moved cannot be read to be asked about', () => {
        const { fs, files } = make();
        fs.seed('workflows.json', damaged);
        const failure = errno('EBUSY');
        fs.fail('readFileSync', failure, { on: '.old' });
        expect(raised(() => files.moveAside('workflows.json', () => true))).toBe(failure);
        expect(fs.content('workflows.json')).toBe(damaged);
        expect(fs.names()).toEqual(['workflows.json']);
      });

      it('puts a file that came in the place of the one that was looked at aside whole when nothing is asked about it: no byte of either is lost', () => {
        const { fs, files } = make();
        fs.seed('workflows.json', damaged);
        fs.before('renameSync', 'workflows.json', () => fs.seed('workflows.json', restored));
        files.moveAside('workflows.json');
        expect(fs.names()).toEqual([aside(1)]);
        expect(fs.content(aside(1))).toBe(restored);
      });

      it('asks about the file that was moved once, and puts it aside, when it is the one that was meant', () => {
        const { fs, files } = make();
        fs.seed('workflows.json', damaged);
        const asked: string[] = [];
        files.moveAside('workflows.json', (bytes) => {
          asked.push(asText(bytes));
          return true;
        });
        expect(asked).toEqual([damaged]);
        expect(fs.names()).toEqual([aside(1)]);
        expect(fs.content(aside(1))).toBe(damaged);
      });

      property(
        'loses no byte that anyone wrote, whatever is put in the place of the file or taken from it between any two steps, whatever it is asked, and however a step fails',
        (random) => {
          const { fs, files } = make();
          const path = join(DIR, 'workflows.json');
          const written = new Set<string>([damaged]);
          // What someone else overwrote or removed by their own doing: it is theirs to lose.
          const lost = new Set<string>();
          let made = 0;
          fs.seed('workflows.json', damaged);
          const someone = (kind: 'puts' | 'takes') => (): void => {
            const there = fs.files.get(path);
            if (there !== undefined && there.length > 0) lost.add(asText(there));
            if (kind === 'takes') {
              fs.files.delete(path);
              return;
            }
            made += 1;
            const text = `written by someone, number ${made}`;
            written.add(text);
            fs.seed('workflows.json', text);
          };
          for (const at of random.list(0, 3, () => random.int(1, 12))) {
            fs.beforeCall(at, someone(random.pick(['puts', 'takes'] as const)));
          }
          if (random.chance(0.3)) {
            fs.fail(
              random.pick([
                'readFileSync',
                'openSync',
                'renameSync',
                'linkSync',
                'unlinkSync',
              ] as const),
              errno(random.pick(['EBUSY', 'EPERM', 'EIO'])),
              { times: random.int(1, 2) },
            );
          }
          const asked = {
            nothing: undefined,
            damaged: isDamaged,
            yes: () => true,
            no: () => false,
          }[random.pick(['nothing', 'damaged', 'yes', 'no'] as const)];
          try {
            files.moveAside('workflows.json', asked);
          } catch {
            // It may fail. What it may not do is lose a byte.
          }
          const kept = new Set(fs.names().map((name) => fs.content(name)));
          for (const text of written) {
            if (!lost.has(text)) expect(kept.has(text), `"${text}" was lost`).toBe(true);
          }
        },
        { runs: 400 },
      );
    });

    describe('when a file has the name already', () => {
      it('takes the first number that is free, from 1, and never writes over a file: what was there is as it was', () => {
        const { fs, files } = make();
        fs.seed(aside(1), 'put aside before');
        fs.seed(aside(2), 'put aside before, again');
        fs.seed('workflows.json', 'the damaged file');
        files.moveAside('workflows.json');
        expect(fs.content(aside(1))).toBe('put aside before');
        expect(fs.content(aside(2))).toBe('put aside before, again');
        expect(fs.content(aside(3))).toBe('the damaged file');
        expect(fs.names()).toEqual([aside(1), aside(2), aside(3)]);
        expect(fs.replacedBackups()).toEqual([]);
      });

      it('takes the first number that is free, and not the one after the last: a gap is filled', () => {
        const { fs, files } = make();
        fs.seed(aside(2), 'put aside before');
        fs.seed('workflows.json', 'the damaged file');
        files.moveAside('workflows.json');
        expect(fs.content(aside(1))).toBe('the damaged file');
        expect(fs.content(aside(2))).toBe('put aside before');
      });

      it('takes the next number when a file of that name appears just before the name is taken: it is taken with the exclusive flag, so that what was made then is never written over, and the file is moved only after the name that was taken', () => {
        const { fs, files } = make();
        fs.seed('workflows.json', 'the damaged file');
        fs.before('openSync', '-1.old', () =>
          fs.seed(aside(1), 'a file that someone made just now'),
        );
        files.moveAside('workflows.json');
        expect(fs.content(aside(1))).toBe('a file that someone made just now');
        expect(fs.content(aside(2))).toBe('the damaged file');
        expect(fs.names()).toEqual([aside(1), aside(2)]);
        expect(fs.log.filter((line) => line.startsWith('openSync'))).toEqual([
          `openSync ${aside(1)} wx 600`,
          `openSync ${aside(2)} wx 600`,
        ]);
        expect(fs.log.indexOf(`closeSync ${aside(2)}`)).toBeLessThan(
          fs.log.indexOf(`renameSync workflows.json -> ${aside(2)}`),
        );
        expect(fs.log.filter((line) => line.startsWith('renameSync'))).toEqual([
          `renameSync workflows.json -> ${aside(2)}`,
        ]);
        expect(fs.replaced).toEqual([]);
      });

      it('takes the next number each time that one is taken just before it is tried, and keeps what was made', () => {
        const { fs, files } = make();
        fs.seed('workflows.json', 'the damaged file');
        fs.before('openSync', '-1.old', () => fs.seed(aside(1), 'made just now'));
        fs.before('openSync', '-2.old', () => fs.seed(aside(2), 'made just after'));
        files.moveAside('workflows.json');
        expect(fs.content(aside(1))).toBe('made just now');
        expect(fs.content(aside(2))).toBe('made just after');
        expect(fs.content(aside(3))).toBe('the damaged file');
      });

      it('does not take for taken a name that has another time, or another file, or another end', () => {
        const { fs, files } = make();
        fs.seed('workflows.json.2026-12-20T15-24-27-122Z-1.old', 'a millisecond before');
        fs.seed(aside(1, 'workflow-history.json'), 'the history, put aside');
        fs.seed(copy(1), 'a copy');
        fs.seed('workflows.json', 'the damaged file');
        files.moveAside('workflows.json');
        expect(fs.content(aside(1))).toBe('the damaged file');
      });

      it('puts two files aside in the same millisecond, one after the other, and keeps both', async () => {
        const { fs, files } = make();
        await files.write('workflows.json', utf8('the first'));
        files.moveAside('workflows.json');
        await files.write('workflows.json', utf8('the second'));
        files.moveAside('workflows.json');
        expect(fs.content(aside(1))).toBe('the first');
        expect(fs.content(aside(2))).toBe('the second');
        expect(fs.replacedBackups()).toEqual([]);
      });

      it('begins at 1 again for another millisecond', () => {
        const { fs, files, clock } = make();
        fs.seed('workflows.json', 'the first');
        files.moveAside('workflows.json');
        clock.at += 1;
        fs.seed('workflows.json', 'the second');
        files.moveAside('workflows.json');
        expect(fs.names()).toEqual([aside(1), 'workflows.json.2026-12-20T15-24-27-124Z-1.old']);
      });

      it('tries 1000 numbers, the last of them too, and then throws, having made nothing, removed nothing and written over nothing', () => {
        const free = make();
        for (let n = 1; n < 1000; n += 1) free.fs.seed(aside(n), `put aside, number ${n}`);
        free.fs.seed('workflows.json', 'the damaged file');
        free.files.moveAside('workflows.json');
        expect(free.fs.content(aside(1000))).toBe('the damaged file');

        const full = make();
        for (let n = 1; n <= 1000; n += 1) full.fs.seed(aside(n), `put aside, number ${n}`);
        full.fs.seed('workflows.json', 'the damaged file');
        expect(raised(() => full.files.moveAside('workflows.json'))).toBeInstanceOf(Error);
        expect(full.fs.content('workflows.json')).toBe('the damaged file');
        expect(full.fs.names()).toHaveLength(1001);
        expect(full.fs.log.filter((line) => line.startsWith('openSync'))).toHaveLength(1000);
        expect(full.fs.log.filter((line) => /^(?:unlink|rename|writeSync)/.test(line))).toEqual([]);
        expect(full.fs.replacedBackups()).toEqual([]);
      });
    });
  });

  describe('removeStale', () => {
    it('removes the temporary files that it made, of both files, and nothing else', () => {
      const { fs, files } = make();
      for (const name of [
        temp('workflows.json', 3),
        temp('workflow-history.json', 200),
        'workflows.json',
        'workflow-history.json',
        'notes.tmp',
        'workflows.json.tmp',
        'workflows.json.0123456789a.tmp',
        'workflows.json.0123456789abc.tmp',
        'workflows.json.0123456789AB.tmp',
        'workflows.json.zzzzzzzzzzzz.tmp',
        'workflows.old.0123456789ab.tmp',
        'xworkflows.json.0123456789ab.tmp',
        'workflows.json.0123456789ab.tmp.bak',
        'memory.bin.0123456789ab.tmp',
        'workflow.json.0123456789ab.tmp',
        'workflows.json.2026-12-20T15-24-27-123Z.old',
      ]) {
        fs.seed(name, 'x');
      }
      files.removeStale();
      expect(fs.names()).toEqual(
        [
          'workflows.json',
          'workflow-history.json',
          'notes.tmp',
          'workflows.json.tmp',
          'workflows.json.0123456789a.tmp',
          'workflows.json.0123456789abc.tmp',
          'workflows.json.0123456789AB.tmp',
          'workflows.json.zzzzzzzzzzzz.tmp',
          'workflows.old.0123456789ab.tmp',
          'xworkflows.json.0123456789ab.tmp',
          'workflows.json.0123456789ab.tmp.bak',
          'memory.bin.0123456789ab.tmp',
          'workflow.json.0123456789ab.tmp',
          'workflows.json.2026-12-20T15-24-27-123Z.old',
        ].sort(),
      );
    });

    it('never removes a copy that was kept or a file that was put aside, of either file, whatever the rest of its name looks like: they belong to the user, and stay until the user removes them', async () => {
      const { fs, files } = make();
      fs.seed('workflows.json', 'the damaged file');
      fs.seed('workflow-history.json', 'the history');
      await files.copyAside('workflows.json');
      await files.copyAside('workflows.json');
      await files.copyAside('workflow-history.json');
      files.moveAside('workflows.json');
      fs.seed('workflows.json', 'another damaged file');
      files.moveAside('workflows.json');
      const kept = [
        copy(1),
        copy(2),
        copy(1, 'workflow-history.json'),
        aside(1),
        aside(2),
        'workflows.json.0123456789ab.bak',
        'workflows.json.0123456789ab.old',
        'workflow-history.json.0123456789ab.bak',
        'workflow-history.json.0123456789ab.old',
      ];
      for (const name of kept.slice(5)) fs.seed(name, 'a file of the user');
      fs.seed(temp('workflows.json', 9), 'left behind');
      files.removeStale();
      expect(fs.names()).toEqual(['workflow-history.json', ...kept].sort());
    });

    it('removes the temporary file that a write that was cut off left behind', async () => {
      const { fs, files } = make();
      fs.fail('rename', errno('ENOSPC'), { times: 1 });
      fs.fail('unlink', errno('EBUSY'), { times: 1 });
      await rejection(files.write('workflows.json', utf8('x')));
      expect(fs.names()).toEqual([temp('workflows.json')]);
      files.removeStale();
      expect(fs.names()).toEqual([]);
    });

    it('does nothing, and does not fail, when there is no folder', () => {
      const { fs, files } = make();
      expect(() => files.removeStale()).not.toThrow();
      expect(fs.log).toEqual(['readdirSync .']);
    });

    it.each(['EACCES', 'EPERM', 'ENOTDIR'])(
      'throws the error as it is when the folder cannot be listed: %s',
      (code) => {
        const { fs, files } = make();
        fs.seed(temp('workflows.json'), 'x');
        const failure = errno(code);
        fs.fail('readdirSync', failure);
        expect(raised(() => files.removeStale())).toBe(failure);
        expect(fs.names()).toEqual([temp('workflows.json')]);
      },
    );

    it('removes the rest, and then throws the first error, when one file cannot be removed', () => {
      const { fs, files } = make();
      for (const name of [
        temp('workflows.json', 1),
        temp('workflows.json', 2),
        temp('workflow-history.json', 3),
      ]) {
        fs.seed(name, 'x');
      }
      const first = errno('EBUSY');
      fs.fail('unlinkSync', first, { on: temp('workflows.json', 1) });
      fs.fail('unlinkSync', errno('EPERM'), { on: temp('workflow-history.json', 3) });
      expect(raised(() => files.removeStale())).toBe(first);
      expect(fs.names()).toEqual(
        [temp('workflow-history.json', 3), temp('workflows.json', 1)].sort(),
      );
    });

    it('does not fail when a file is gone by the time that it is removed', () => {
      const { fs, files } = make();
      fs.seed(temp('workflows.json'), 'x');
      fs.fail('unlinkSync', errno('ENOENT'));
      expect(() => files.removeStale()).not.toThrow();
    });

    // c-cor 042713 F2: a cleanup that a look runs, while a write waits (a program has the old file open and the rename is tried again), deleted the temporary file of that
    // write, and the write failed with ENOENT though what it had staged was valid. The temporary file of a write that is under way is never one that is removed.
    describe('while a write is under way', () => {
      /** Begins a write that waits at `op`, and gives it to the test with the others that were left by writes that were cut off earlier. */
      async function writeWaitingAt(op: Op, platform: NodeJS.Platform = 'linux') {
        const world = make(platform);
        const hold = world.fs.hold(op);
        world.fs.seed(temp('workflows.json', 90), 'left by a write that was cut off');
        world.fs.seed(temp('workflow-history.json', 91), 'left by another');
        const write = world.files.write('workflows.json', utf8('the new'));
        await hold.reached;
        return { ...world, write, release: hold.release };
      }

      it.each(['writeFile', 'sync', 'close', 'rename'] as const)(
        'does not remove its temporary file when it waits at %s, and removes the others that are left',
        async (op) => {
          const { fs, files, write, release } = await writeWaitingAt(op);
          files.removeStale();
          expect(fs.names()).toContain(temp('workflows.json', 1));
          expect(fs.names()).not.toContain(temp('workflows.json', 90));
          expect(fs.names()).not.toContain(temp('workflow-history.json', 91));
          release();
          await write;
          expect(fs.content('workflows.json')).toBe('the new');
          expect(fs.names()).toEqual(['workflows.json']);
        },
      );

      it('does not remove it either when the rename is tried again after a wait, and a look comes during every wait', async () => {
        const fs = new FakeFs();
        const sleeps: number[] = [];
        const files: WorkflowFiles = createDiskWorkflowFiles(DIR, {
          fs,
          sleep: (ms) => {
            sleeps.push(ms);
            files.removeStale();
            return flush();
          },
          random: () => new Uint8Array(6).fill(1),
          now: () => NOW,
          platform: 'linux',
        });
        fs.fail('rename', errno('EBUSY'), { times: 3 });
        await files.write('workflows.json', utf8('the new'));
        expect(sleeps).toEqual([20, 40, 80]);
        expect(fs.log.filter((line) => line.startsWith('readdirSync'))).toHaveLength(3);
        expect(fs.content('workflows.json')).toBe('the new');
        expect(fs.names()).toEqual(['workflows.json']);
      });

      it('does not remove the temporary files of two writes that are under way at once', async () => {
        const { fs, files } = make();
        const holdOne = fs.hold('rename', 'workflows.json.');
        const holdTwo = fs.hold('rename', 'workflow-history.json.');
        const first = files.write('workflows.json', utf8('one'));
        const second = files.write('workflow-history.json', utf8('two'));
        await Promise.all([holdOne.reached, holdTwo.reached]);
        files.removeStale();
        expect(fs.names()).toEqual(
          [temp('workflow-history.json', 2), temp('workflows.json', 1)].sort(),
        );
        holdOne.release();
        holdTwo.release();
        await Promise.all([first, second]);
        expect(fs.names()).toEqual(['workflow-history.json', 'workflows.json']);
        expect(fs.content('workflows.json')).toBe('one');
        expect(fs.content('workflow-history.json')).toBe('two');
      });

      it('still says that a leftover could not be removed, though the one that is under way is passed over', async () => {
        const { fs, files, write, release } = await writeWaitingAt('rename');
        const stuck = errno('EBUSY');
        fs.fail('unlinkSync', stuck, { on: temp('workflows.json', 90) });
        expect(raised(() => files.removeStale())).toBe(stuck);
        expect(fs.names()).toContain(temp('workflows.json', 1));
        expect(fs.names()).not.toContain(temp('workflow-history.json', 91));
        release();
        await write;
        expect(fs.content('workflows.json')).toBe('the new');
      });

      it('lets a later write have the name of a temporary file that an earlier write used, once that one is over', async () => {
        const { fs, files } = make();
        await files.write('workflows.json', utf8('one'));
        fs.seed(temp('workflows.json', 1), 'a file that has the name of the one that was used');
        files.removeStale();
        expect(fs.names()).toEqual(['workflows.json']);
      });
    });
  });

  describe('what it uses when it is not told what to use', () => {
    it('flushes what the platform that it runs on flushes', async () => {
      const fs = new FakeFs();
      const files = createDiskWorkflowFiles(DIR, { fs });
      await files.write('workflows.json', utf8('x'));
      expect(fs.log.at(-1)).toBe(
        process.platform === 'win32' ? 'syncFile workflows.json' : 'syncFolder .',
      );
    });

    it('names the temporary files with random bytes, so that two writes at once do not clash', async () => {
      const fs = new FakeFs();
      const files = createDiskWorkflowFiles(DIR, { fs });
      await Promise.all([
        files.write('workflows.json', utf8('one')),
        files.write('workflows.json', utf8('two')),
      ]);
      const names = fs.log
        .filter((line) => line.startsWith('open '))
        .map((line) => line.split(' ')[1]);
      expect(new Set(names).size).toBe(2);
      expect(fs.names()).toEqual(['workflows.json']);
    });

    it('puts the time of the day in the name of a file that is put aside, to the millisecond, and in the name of a copy, to the second', async () => {
      const fs = new FakeFs();
      fs.seed('workflows.json', 'x');
      const files = createDiskWorkflowFiles(DIR, { fs });
      await files.copyAside('workflows.json');
      files.moveAside('workflows.json');
      expect(fs.names()).toHaveLength(2);
      const names = fs.names();
      expect(names.find((name) => name.endsWith('.old'))).toMatch(
        /^workflows\.json\.20\d\d-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z-1\.old$/,
      );
      expect(names.find((name) => name.endsWith('.bak'))).toMatch(
        /^workflows\.json\.20\d\d-\d\d-\d\dT\d\d-\d\d-\d\dZ-1\.bak$/,
      );
    });

    it('waits for real between the tries of a rename that Windows refuses', async () => {
      const fs = new FakeFs();
      fs.fail('rename', errno('EBUSY'), { times: 2 });
      const files = createDiskWorkflowFiles(DIR, { fs, platform: 'linux' });
      const before = Date.now();
      await files.write('workflows.json', utf8('x'));
      expect(Date.now() - before).toBeGreaterThanOrEqual(55);
      expect(fs.content('workflows.json')).toBe('x');
    });
  });

  describe('pauseSync', () => {
    it('holds the process for the time that it is given, at least', () => {
      const before = Date.now();
      pauseSync(30);
      expect(Date.now() - before).toBeGreaterThanOrEqual(25);
    });
  });

  describe('on the real file system', () => {
    let scratch: string;

    beforeEach(() => {
      const root = join(process.cwd(), 'test-results');
      mkdirSync(root, { recursive: true });
      scratch = mkdtempSync(join(root, 'workflows-disk-'));
    });

    afterEach(() => {
      rmSync(scratch, { recursive: true, force: true });
    });

    it('writes, reads, replaces, removes what was left behind, and puts a file aside', async () => {
      const dir = join(scratch, 'user-data', 'workflows');
      const files = createDiskWorkflowFiles(dir);
      expect(files.read('workflows.json')).toBeNull();
      await files.write('workflows.json', utf8('one'));
      await files.write('workflow-history.json', utf8('the history'));
      expect(readdirSync(dir).sort()).toEqual(['workflow-history.json', 'workflows.json']);
      expect(asText(files.read('workflows.json'))).toBe('one');
      expect(asText(files.read('workflow-history.json'))).toBe('the history');
      if (process.platform !== 'win32') {
        expect(statSync(join(dir, 'workflows.json')).mode & 0o077).toBe(0);
        expect(statSync(dir).mode & 0o077).toBe(0);
      }

      await files.write('workflows.json', utf8('two'));
      expect(asText(files.read('workflows.json'))).toBe('two');
      expect(readdirSync(dir).sort()).toEqual(['workflow-history.json', 'workflows.json']);

      writeFileSync(join(dir, 'workflows.json.0123456789ab.tmp'), 'left behind');
      writeFileSync(join(dir, 'notes.tmp'), 'not of the workflows');
      files.removeStale();
      expect(readdirSync(dir).sort()).toEqual([
        'notes.tmp',
        'workflow-history.json',
        'workflows.json',
      ]);

      files.moveAside('workflows.json');
      const putAside = readdirSync(dir).filter((name) => /^workflows\.json\..+\.old$/.test(name));
      expect(putAside).toHaveLength(1);
      expect(readFileSync(join(dir, putAside[0] ?? ''), 'utf8')).toBe('two');
      expect(files.read('workflows.json')).toBeNull();
      expect(asText(files.read('workflow-history.json'))).toBe('the history');
      expect(() => files.moveAside('workflows.json')).not.toThrow();

      await files.write('workflows.json', utf8('three'));
      expect(asText(files.read('workflows.json'))).toBe('three');
    });

    it('keeps copies and puts files aside, with the real file system, and writes over no file that has the name: the exclusive flag is the real one', async () => {
      const dir = join(scratch, 'workflows');
      const files = createDiskWorkflowFiles(dir, { now: () => NOW });
      await files.write('workflows.json', utf8('the workflows'));
      writeFileSync(join(dir, copy(1)), 'a copy that was there');
      writeFileSync(join(dir, aside(1)), 'a file that was put aside before');
      await files.copyAside('workflows.json');
      await files.copyAside('workflows.json');
      files.moveAside('workflows.json');
      expect(readFileSync(join(dir, copy(1)), 'utf8')).toBe('a copy that was there');
      expect(readFileSync(join(dir, copy(2)), 'utf8')).toBe('the workflows');
      expect(readFileSync(join(dir, copy(3)), 'utf8')).toBe('the workflows');
      expect(readFileSync(join(dir, aside(1)), 'utf8')).toBe('a file that was put aside before');
      expect(readFileSync(join(dir, aside(2)), 'utf8')).toBe('the workflows');
      expect(readdirSync(dir).sort()).toEqual(
        [copy(1), copy(2), copy(3), aside(1), aside(2)].sort(),
      );
      if (process.platform !== 'win32') {
        expect(statSync(join(dir, copy(2))).mode & 0o077).toBe(0);
      }
    });

    it('asks about the file that it moved, with the real file system, and gives it back by a real link when it is not the one that was meant: the same bytes, in the same place, and no other name left', async () => {
      const dir = join(scratch, 'workflows');
      const files = createDiskWorkflowFiles(dir, { now: () => NOW });
      await files.write('workflows.json', utf8('a file that someone restored'));
      const isDamaged = (bytes: Uint8Array): boolean => asText(bytes) === 'the damaged file';
      expect(raised(() => files.moveAside('workflows.json', isDamaged))).toMatchObject({
        kind: 'refused',
      });
      expect(readdirSync(dir)).toEqual(['workflows.json']);
      expect(readFileSync(join(dir, 'workflows.json'), 'utf8')).toBe(
        'a file that someone restored',
      );

      writeFileSync(join(dir, 'workflows.json'), 'the damaged file');
      files.moveAside('workflows.json', isDamaged);
      expect(readdirSync(dir)).toEqual([aside(1)]);
      expect(readFileSync(join(dir, aside(1)), 'utf8')).toBe('the damaged file');
    });

    it('makes no copy, and does not fail, for a file that is not there, whether or not there is a folder', async () => {
      const dir = join(scratch, 'workflows');
      const files = createDiskWorkflowFiles(dir, { now: () => NOW });
      await files.copyAside('workflows.json');
      expect(() => files.moveAside('workflows.json')).not.toThrow();
      mkdirSync(dir, { recursive: true });
      await files.copyAside('workflows.json');
      expect(() => files.moveAside('workflows.json')).not.toThrow();
      expect(readdirSync(dir)).toEqual([]);
    });

    it('does not mistake a folder for a file: it is not absent, and it is not read', () => {
      const dir = join(scratch, 'workflows');
      mkdirSync(join(dir, 'workflows.json'), { recursive: true });
      expect(() => createDiskWorkflowFiles(dir).read('workflows.json')).toThrow();
    });

    it('removes its temporary file with the real file system when it cannot put the file in place: a folder has the name of the file', async () => {
      const dir = join(scratch, 'workflows');
      mkdirSync(join(dir, 'workflows.json'), { recursive: true });
      const files = createDiskWorkflowFiles(dir, { sleep: () => Promise.resolve() });
      expect(await rejection(files.write('workflows.json', utf8('x')))).toMatchObject({
        kind: 'io',
      });
      expect(readdirSync(dir)).toEqual(['workflows.json']);
    });

    it('flushes a file that it put in place, as it does on Windows, with the real file system: the file is opened to be flushed and closed, and holds what was written', async () => {
      const dir = join(scratch, 'workflows');
      const files = createDiskWorkflowFiles(dir, { platform: 'win32' });
      await files.write('workflows.json', utf8('one'));
      await files.write('workflows.json', utf8('two'));
      expect(asText(files.read('workflows.json'))).toBe('two');
      expect(readdirSync(dir)).toEqual(['workflows.json']);
    });

    it('keeps its temporary file from the cleanup that a look runs while it writes, with real files: every write goes through', async () => {
      const dir = join(scratch, 'workflows');
      const files = createDiskWorkflowFiles(dir);
      for (let at = 0; at < 12; at += 1) {
        let over = false;
        const cleaning = (async () => {
          while (!over) {
            files.removeStale();
            await new Promise((resolve) => setImmediate(resolve));
          }
        })();
        try {
          await files.write('workflows.json', utf8(`write ${at}`));
        } finally {
          over = true;
          await cleaning;
        }
        expect(asText(files.read('workflows.json'))).toBe(`write ${at}`);
      }
      expect(readdirSync(dir)).toEqual(['workflows.json']);
    });
  });
});
