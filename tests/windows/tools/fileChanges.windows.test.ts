/**
 * The engine that changes the files of the user (`createFileChanges` over `createDiskFileOps`, with the attributes of a file as Windows says them and the move that never replaces) on the
 * real file system of Windows, which the unit tests can only make a fake say: that a file is put in a folder and taken back, that a move never puts a file over another (two names
 * that differ in the case are one name), that a file that Windows keeps out of sight is left alone, that a file that a program has open is left and counted as left, and that a junction
 * in the place of a folder takes none of the files (when sorting, and when putting back: a folder that was sorted into and was then replaced by a junction is no place to take files from). Every check works in a folder of its own in the temporary folder of the PC, which it removes. What needs a person (a file that is
 * in the cloud only, and the words in the bar) is a manual check below. Switched on by `npm run verify:windows`.
 */
import { execFileSync, spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { DownloadRule } from '@shared/hive/tools/downloadRules';
import { createDiskFileSystem } from '@main/hive/files/disk';
import { createDiskFileOps } from '@main/hive/tools/files/changes/disk';
import { createFileChanges, USER, type FileChanges } from '@main/hive/tools/files/changes/engine';
import {
  createUndoJournal,
  emptyJournal,
  type JournalStorage,
} from '@main/hive/tools/files/changes/journal';
import type { Strategy } from '@main/hive/tools/files/changes/organize';
import type { FileOpsPort } from '@main/hive/tools/files/changes/ports';
import { createPlanStore } from '@main/hive/tools/files/changes/store';
import type { FilePlan } from '@main/hive/tools/files/changes/types';
import { createLazyAttributesPort } from '@main/system/attributes';
import { createLazyDrivePort } from '@main/system/drives';
import { createLazyFileFlagsPort } from '@main/system/fileFlags';
import { createLazyNoReplaceMove } from '@main/system/noReplaceMove';
import { manualCheck } from '../support/manual';

const enabled = process.platform === 'win32' && process.env['BEEKEEPER_WINDOWS_VERIFY'] === '1';

describe.skipIf(!enabled)(
  'the engine that changes files, on the real file system of Windows',
  () => {
    const tops: string[] = [];
    const programs: Program[] = [];
    const signal = new AbortController().signal;

    /** A folder of its own in the temporary folder of the PC, with a folder in it called Downloads: the one that is sorted. Removed after the check whatever came of it. */
    function scratch(): { top: string; root: string } {
      const top = realpathSync.native(mkdtempSync(join(tmpdir(), 'beekeeper-verify-changes-')));
      tops.push(top);
      const root = join(top, 'Downloads');
      mkdirSync(root);
      return { top, root };
    }

    /** A file with these bytes that was finished three days ago: the engine leaves alone what changed in the last minute, which may be a file that is still being written. */
    function write(path: string, text = 'text'): string {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
      const past = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
      utimesSync(path, past, past);
      return path;
    }

    /** What `attrib` does: sets an attribute of a file that Node does not tell. */
    function mark(flag: '+h' | '+s', path: string): void {
      execFileSync('attrib', [flag, path], { windowsHide: true });
    }

    /** What is in the folder at any depth, as the names under it (a folder has a backslash after it), in order. */
    function tree(root: string, under = ''): string[] {
      const found: string[] = [];
      for (const entry of readdirSync(join(root, under), { withFileTypes: true })) {
        const name = under === '' ? entry.name : `${under}\\${entry.name}`;
        if (entry.isDirectory()) found.push(`${name}\\`, ...tree(root, name));
        else found.push(name);
      }
      return found.sort();
    }

    /** The disk as the app gives it to the engine. */
    function diskOps(): FileOpsPort {
      const drives = createLazyDrivePort();
      return createDiskFileOps({
        fs: createDiskFileSystem(createLazyAttributesPort(), undefined, undefined, drives),
        flags: createLazyFileFlagsPort(),
        move: createLazyNoReplaceMove(),
        drives,
      });
    }

    /** The engine over the folder, with a record that lives as long as it does. */
    function engineOver(
      root: string,
      protectedPaths: readonly string[] = [],
      rules: readonly DownloadRule[] = [],
    ): FileChanges {
      let document = emptyJournal();
      const storage: JournalStorage = {
        get: () => document,
        update: (mutate) => {
          const next = mutate(document);
          if (next !== undefined) document = next;
          return document;
        },
        flush: () => Promise.resolve(true),
      };
      let count = 0;
      return createFileChanges({
        ops: diskOps(),
        roots: () => [root],
        protectedPaths: () => protectedPaths,
        plans: createPlanStore({ now: () => Date.now() }),
        journal: createUndoJournal({ storage, isPrivate: () => false, now: () => Date.now() }),
        now: () => Date.now(),
        newId: () => {
          count += 1;
          return `verify-${String(count)}`;
        },
        hold: () => null,
        rules: () => rules,
      });
    }

    async function planFor(changes: FileChanges, strategy: Strategy): Promise<FilePlan> {
      const outcome = await changes.plan({ folder: 'Downloads', strategy }, USER, signal);
      if (!outcome.ok) throw new Error(`The plan was refused: ${outcome.reason}`);
      return outcome.plan;
    }

    /** Takes back the last change, the one that a question would be asked about. */
    function undoLast(changes: FileChanges) {
      return changes.undo(changes.lastChange()?.id ?? 'no change', signal);
    }

    /** A second program that has the file open and lets nothing else touch it (no sharing at all) until it is let go, which a check does as soon as it has what it needs and the end of every check does for it. */
    interface Program {
      release(): Promise<void>;
    }

    function holdOpen(path: string): Promise<Program> {
      return new Promise((resolve, reject) => {
        const script =
          "$held = [System.IO.File]::Open($env:BEEKEEPER_HELD_FILE, 'Open', 'Read', 'None'); [Console]::Out.WriteLine('held'); [Console]::Out.Flush(); Start-Sleep -Seconds 120";
        const child = spawn(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-Command', script],
          {
            env: { ...process.env, BEEKEEPER_HELD_FILE: path },
            stdio: ['ignore', 'pipe', 'ignore'],
            windowsHide: true,
          },
        );
        const ended = new Promise<void>((done) => child.once('exit', () => done()));
        const program: Program = {
          release: async () => {
            child.kill();
            await ended;
          },
        };
        programs.push(program);
        const timer = setTimeout(() => {
          reject(new Error('PowerShell did not open the file in time.'));
        }, 60_000);
        let said = '';
        child.stdout.on('data', (chunk: Buffer) => {
          said += chunk.toString();
          if (said.includes('held')) {
            clearTimeout(timer);
            resolve(program);
          }
        });
        child.on('error', (error) => {
          clearTimeout(timer);
          reject(error);
        });
        child.on('exit', () => {
          clearTimeout(timer);
          reject(new Error('PowerShell ended before it had the file open.'));
        });
      });
    }

    afterEach(async () => {
      for (const program of programs.splice(0)) await program.release();
      for (const top of tops.splice(0)) {
        rmSync(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
      }
    });

    it('[TO-06] sorts a folder by kind into folders that it makes, then puts every file back and takes the folders away again', async () => {
      const { root } = scratch();
      write(join(root, 'Report 2026.pdf'), 'pdf bytes');
      write(join(root, 'photo caf\u00E9.JPG'), 'jpg bytes');
      write(join(root, 'budget.xlsx'), 'xlsx bytes');
      write(join(root, 'notes'), 'no extension');
      const changes = engineOver(root);
      const plan = await planFor(changes, 'kind');
      expect(plan.moves).toHaveLength(4);
      expect(tree(root), 'planning changes nothing').toEqual(
        ['Report 2026.pdf', 'photo caf\u00E9.JPG', 'budget.xlsx', 'notes'].sort(),
      );

      const applied = await changes.apply(plan.id, USER, signal);
      expect(applied).toMatchObject({ ok: true, moved: 4, failed: 0, stoppedBy: null });
      expect(tree(root)).toEqual(
        [
          'Documents\\',
          'Documents\\Report 2026.pdf',
          'Images\\',
          'Images\\photo caf\u00E9.JPG',
          'Other\\',
          'Other\\notes',
          'Spreadsheets\\',
          'Spreadsheets\\budget.xlsx',
        ].sort(),
      );
      expect(readFileSync(join(root, 'Documents', 'Report 2026.pdf'), 'utf8')).toBe('pdf bytes');
      expect(changes.lastChange()).toMatchObject({ files: 4 });

      const undone = await undoLast(changes);
      expect(undone).toMatchObject({ ok: true, restored: 4, left: 0, stoppedBy: null });
      expect(
        tree(root),
        'the files are back, and the folders that the change made are gone',
      ).toEqual(['Report 2026.pdf', 'photo caf\u00E9.JPG', 'budget.xlsx', 'notes'].sort());
      expect(readFileSync(join(root, 'photo caf\u00E9.JPG'), 'utf8')).toBe('jpg bytes');
    });

    it('[TO-06] never puts a file over another: the move says that the place is taken, whichever way the names are cased, and both files are as they were', async () => {
      const { root } = scratch();
      const mine = write(join(root, 'Documents', 'Report.pdf'), 'the one that was there');
      const theirs = write(join(root, 'report.PDF'), 'the one that is moved');
      const ops = diskOps();
      expect(await ops.move(theirs, mine)).toBe('exists');
      expect(await ops.move(theirs, join(root, 'documents', 'REPORT.pdf'))).toBe('exists');
      expect(readFileSync(mine, 'utf8')).toBe('the one that was there');
      expect(readFileSync(theirs, 'utf8')).toBe('the one that is moved');
      expect(await ops.move(join(root, 'gone.pdf'), join(root, 'Documents', 'gone.pdf'))).toBe(
        'missing',
      );
    });

    it('[TO-06] gives a file a name that is free when the folder has one of that name in other letters, and leaves what was there as it was; a file that turns up after the plan is not put over', async () => {
      const { root } = scratch();
      write(join(root, 'Documents', 'Report.pdf'), 'the one that was there');
      write(join(root, 'report.PDF'), 'the one that is moved');
      write(join(root, 'Plan.docx'), 'a plan');
      const changes = engineOver(root);
      const plan = await planFor(changes, 'kind');
      expect(
        plan.moves.map((move) => move.to.slice(root.length + 1)).sort(),
        'the second Report is not put over the first',
      ).toEqual(['Documents\\Plan.docx', 'Documents\\report (2).PDF']);

      // After the plan, and before the answer: something else is put where the plan would put the file.
      write(join(root, 'Documents', 'Plan.docx'), 'put there by another program');
      const applied = await changes.apply(plan.id, USER, signal);
      expect(applied).toMatchObject({ ok: true, moved: 1, failed: 0 });
      expect(readFileSync(join(root, 'Documents', 'Plan.docx'), 'utf8')).toBe(
        'put there by another program',
      );
      expect(readFileSync(join(root, 'Plan.docx'), 'utf8')).toBe('a plan');
      expect(readFileSync(join(root, 'Documents', 'report (2).PDF'), 'utf8')).toBe(
        'the one that is moved',
      );
      expect(readFileSync(join(root, 'Documents', 'Report.pdf'), 'utf8')).toBe(
        'the one that was there',
      );

      expect(await undoLast(changes)).toMatchObject({ ok: true, restored: 1, left: 0 });
      expect(tree(root)).toEqual(
        [
          'Documents\\',
          'Documents\\Plan.docx',
          'Documents\\Report.pdf',
          'Plan.docx',
          'report.PDF',
        ].sort(),
      );
    });

    it('[TO-06] leaves alone a file that Windows keeps out of sight (the hidden attribute, the system attribute, a dot, the lock of Office) and says so', async () => {
      const { root } = scratch();
      write(join(root, 'visible.pdf'));
      mark('+h', write(join(root, 'hidden.pdf')));
      mark('+s', write(join(root, 'system.pdf')));
      write(join(root, '.dotted.pdf'));
      write(join(root, '~$lock.docx'));
      const changes = engineOver(root);
      const plan = await planFor(changes, 'kind');
      expect(plan.moves.map((move) => move.from.slice(root.length + 1))).toEqual(['visible.pdf']);
      expect(plan.skippedCount).toEqual({ hidden: 4 });
      expect(await changes.apply(plan.id, USER, signal)).toMatchObject({ ok: true, moved: 1 });
      expect(tree(root)).toEqual(
        [
          '.dotted.pdf',
          'Documents\\',
          'Documents\\visible.pdf',
          'hidden.pdf',
          'system.pdf',
          '~$lock.docx',
        ].sort(),
      );
    });

    it('[TO-06] counts a file that a program has open as left and moves the rest, and moves it when the program lets go', async () => {
      const { root } = scratch();
      write(join(root, 'free.pdf'), 'free');
      const open = write(join(root, 'open.pdf'), 'open');
      const program = await holdOpen(open);
      const changes = engineOver(root);
      const plan = await planFor(changes, 'kind');
      expect(plan.moves).toHaveLength(2);
      const applied = await changes.apply(plan.id, USER, signal);
      expect(applied).toMatchObject({ ok: true, moved: 1, failed: 1, stoppedBy: null });
      expect(readFileSync(join(root, 'Documents', 'free.pdf'), 'utf8')).toBe('free');
      expect(tree(root)).toEqual(['Documents\\', 'Documents\\free.pdf', 'open.pdf'].sort());

      await program.release();
      const again = await planFor(changes, 'kind');
      expect(await changes.apply(again.id, USER, signal)).toMatchObject({ ok: true, moved: 1 });
      expect(readFileSync(join(root, 'Documents', 'open.pdf'), 'utf8')).toBe('open');
    }, 120_000);

    it('[TO-06] puts nothing in a folder that is a junction to somewhere else, and leaves the files that were to go there', async () => {
      const { top, root } = scratch();
      const elsewhere = join(top, 'Elsewhere');
      mkdirSync(elsewhere);
      symlinkSync(elsewhere, join(root, 'Documents'), 'junction');
      write(join(root, 'report.pdf'));
      write(join(root, 'photo.jpg'));
      const changes = engineOver(root);
      const plan = await planFor(changes, 'kind');
      expect(plan.moves.map((move) => move.from.slice(root.length + 1))).toEqual(['photo.jpg']);
      expect(plan.skipped).toContainEqual({ name: 'report.pdf', why: 'place' });
      expect(await changes.apply(plan.id, USER, signal)).toMatchObject({ ok: true, moved: 1 });
      expect(readdirSync(elsewhere), 'nothing is put through the junction').toEqual([]);
      expect(tree(root)).toEqual(
        ['Documents', 'Images\\', 'Images\\photo.jpg', 'report.pdf'].sort(),
      );

      // A junction put in the place of the folder after the plan was made.
      write(join(root, 'second.jpg'));
      const next = await planFor(changes, 'kind');
      rmSync(join(root, 'Images'), { recursive: true, force: true });
      symlinkSync(elsewhere, join(root, 'Images'), 'junction');
      const applied = await changes.apply(next.id, USER, signal);
      expect(applied).toMatchObject({ ok: true, moved: 0 });
      expect(readdirSync(elsewhere), 'nothing is put through the junction').toEqual([]);
      expect(readFileSync(join(root, 'second.jpg'), 'utf8')).toBe('text');
    });

    it('[TO-06] puts back nothing through a junction that took the place of a folder that was sorted into, whether it leads to a place that is protected or not', async () => {
      const { top, root } = scratch();
      const protectedDir = join(top, 'Protected');
      const elsewhere = join(top, 'Elsewhere');
      mkdirSync(protectedDir);
      mkdirSync(elsewhere);
      write(join(root, 'report.pdf'), 'pdf bytes');
      write(join(root, 'photo.jpg'), 'jpg bytes');
      write(join(root, 'song.mp3'), 'mp3 bytes');
      const changes = engineOver(root, [protectedDir]);
      const plan = await planFor(changes, 'kind');
      expect(await changes.apply(plan.id, USER, signal)).toMatchObject({ ok: true, moved: 3 });

      // After the sorting the folder of the pdf is moved into a place that is protected, and the old place is made a junction to it; the folder of the photo is moved elsewhere, and
      // the old place is a junction to that.
      renameSync(join(root, 'Documents'), join(protectedDir, 'Documents'));
      symlinkSync(join(protectedDir, 'Documents'), join(root, 'Documents'), 'junction');
      renameSync(join(root, 'Images'), join(elsewhere, 'Images'));
      symlinkSync(join(elsewhere, 'Images'), join(root, 'Images'), 'junction');

      expect(await undoLast(changes)).toMatchObject({ ok: true, restored: 1, left: 2 });
      expect(readFileSync(join(protectedDir, 'Documents', 'report.pdf'), 'utf8')).toBe('pdf bytes');
      expect(readFileSync(join(elsewhere, 'Images', 'photo.jpg'), 'utf8')).toBe('jpg bytes');
      expect(existsSync(join(root, 'report.pdf'))).toBe(false);
      expect(existsSync(join(root, 'photo.jpg'))).toBe(false);
      // What is in a folder that is what it was is put back.
      expect(readFileSync(join(root, 'song.mp3'), 'utf8')).toBe('mp3 bytes');
    });

    it('[TO-09] sorts by the rules of the user: a file goes to the folder of the first rule that it fits, into the folder that is there when the rule spells it in other letters, and the undo leaves that folder', async () => {
      const { root } = scratch();
      write(join(root, 'Invoices', 'old.pdf'), 'the one that was there');
      write(join(root, 'Invoice March.pdf'), 'invoice bytes');
      write(join(root, 'deck.pptx'), 'deck bytes');
      write(join(root, 'photo.png'), 'png bytes');
      const changes = engineOver(
        root,
        [],
        [
          { folder: 'invoices', extensions: ['pdf'], nameContains: ['invoice'] },
          { folder: 'Slides', extensions: ['pptx'], nameContains: [] },
        ],
      );
      const plan = await planFor(changes, 'rules');
      expect(plan.folders).toContainEqual({ name: 'invoices', exists: true, count: 1 });
      expect(await changes.apply(plan.id, USER, signal)).toMatchObject({
        ok: true,
        moved: 3,
        failed: 0,
      });
      expect(tree(root), 'one folder for the invoices, in the letters that it had').toEqual(
        [
          'Images\\',
          'Images\\photo.png',
          'Invoices\\',
          'Invoices\\Invoice March.pdf',
          'Invoices\\old.pdf',
          'Slides\\',
          'Slides\\deck.pptx',
        ].sort(),
      );
      expect(readFileSync(join(root, 'Invoices', 'Invoice March.pdf'), 'utf8')).toBe(
        'invoice bytes',
      );

      expect(await undoLast(changes)).toMatchObject({ ok: true, restored: 3, left: 0 });
      expect(tree(root), 'the folder that was there stays, with what was in it').toEqual(
        ['Invoice March.pdf', 'Invoices\\', 'Invoices\\old.pdf', 'deck.pptx', 'photo.png'].sort(),
      );
    });

    manualCheck('[TO-09] the rules that are written in Settings sort Downloads, in their order', {
      steps: [
        'Settings > Tools: switch on "Organize files and folders". Under "Rules for Downloads" add `Invoices` with kinds `pdf` and the words `invoice, receipt`, then `Slides` with the kinds `pptx, key`; move the second above the first with its arrow and back.',
        'Put in Downloads `Invoice March.pdf`, `holiday.pdf`, `deck.pptx`, `photo.png`, all older than a minute.',
        'In the bar type `organize my downloads`, and read the cards. Press Yes.',
        'Type `organize my downloads by type` after putting the files back (`undo the sorting`), and read the first card.',
      ],
      expected:
        'The first sorting is by the rules: `Invoice March.pdf` goes to Invoices, `deck.pptx` to Slides, and `holiday.pdf` and `photo.png` by their kind (Documents, Images); the first card says "by your rules, then by kind of file". Undo puts them all back. By type uses no rule: `Invoice March.pdf` goes to Documents.',
    });

    manualCheck(
      '[TO-06] the bar sorts Downloads after a preview, says what it left, and takes it back',
      {
        steps: [
          'Settings > Tools: switch on "Organize files and folders". Put in Downloads a PDF, a photo, a spreadsheet, a file with no extension, a file called `notes.crdownload`, and a file you saved a few seconds ago.',
          'In File Explorer set one of the files to hidden (Properties > Hidden).',
          'In the bar type `organize my downloads by type`.',
          'Read the card: what goes where, how many files, what is left and why. Do not press Yes yet: look in Downloads, and find that nothing has moved.',
          'Press Yes. Open Downloads in File Explorer.',
          'Press Undo on the result card (or type `undo that`), and open Downloads again.',
        ],
        expected:
          'The card names each folder with its count and lists what it leaves (the hidden file, the `.crdownload` file, the file saved a moment ago) without any file name in the title. Nothing moves before Yes. After Yes the files are in Documents, Images, Spreadsheets and Other and the result card has an Undo button. After Undo every file is back where it was and the folders that the change made are gone. No file was replaced, copied or deleted (the Recycle Bin has nothing new).',
      },
    );

    manualCheck(
      '[TO-06] a file that is only in the cloud (OneDrive "online-only") is left where it is',
      {
        steps: [
          'In a OneDrive folder that is one of Documents, Desktop or Pictures, right-click a file and choose "Free up space", so that it is online-only (a cloud icon).',
          'In the bar type `organize my documents`, and read the card.',
          'Press Yes, and look at the file.',
        ],
        expected:
          'The card lists the online-only file as left ("in the cloud only", never downloaded to be sorted); it stays where it is, still online-only (no download was started); the other files are sorted.',
      },
    );

    manualCheck('[TO-06] a file that Word has open is left, and nothing breaks', {
      steps: [
        'Put `Report.docx` in Downloads and open it in Word; leave it open.',
        'In the bar type `organize my downloads`, press Yes.',
      ],
      expected:
        "The other files are sorted. `Report.docx` (and Word's `~$port.docx` lock file) stays in Downloads, the result card says that a file could not be moved because a program has it open, and Word still saves the document normally.",
    });
  },
);
