/**
 * The search for files and folders (`createFilePort` over the disk of the app: `createDiskFileSystem` with the hidden attribute and the
 * types of the drives as Windows says them) on the real file system of Windows, which the unit tests can only make a fake say: what a
 * name with letters outside ASCII does, which files and folders Windows keeps out of sight (the attribute, set by `attrib`, and not a
 * dot in the name), and that a junction is neither entered nor listed. Every check works in a folder of its own in the temporary folder
 * of the PC, which it removes. Showing a file in File Explorer is Electron's `shell.showItemInFolder`: it is a manual check below, and
 * what the check here holds is that the port asks for it with the real path, and never for a path that it must not. Switched on by
 * `npm run verify:windows`.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDiskFileSystem } from '@main/hive/files/disk';
import { createFilePort } from '@main/hive/files/port';
import type { FileSearchPort } from '@main/hive/tools/ports';
import { createLazyAttributesPort } from '@main/system/attributes';
import { createLazyDrivePort } from '@main/system/drives';
import { parseFileQuery } from '@shared/hive/tools/fileQuery';
import { manualCheck } from '../support/manual';

const enabled = process.platform === 'win32' && process.env['BEEKEEPER_WINDOWS_VERIFY'] === '1';

describe.skipIf(!enabled)(
  'the search for files and folders, on the real file system of Windows',
  () => {
    const roots: string[] = [];

    /** A folder of its own in the temporary folder of the PC, removed after the check whatever came of it. */
    function scratch(): string {
      const root = mkdtempSync(join(tmpdir(), 'beekeeper-verify-files-'));
      roots.push(root);
      return root;
    }

    /** A file with these bytes, in folders that are made as needed. */
    function write(root: string, relative: string, text = 'text'): string {
      const path = join(root, relative);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
      return path;
    }

    /** What `attrib +h` does: Explorer keeps the file or folder out of sight, and Node does not tell. */
    function hide(path: string): void {
      execFileSync('attrib', ['+h', path], { windowsHide: true });
    }

    /** The port of the app over a folder, and the paths that it asked File Explorer to show. */
    function portOver(root: string): { port: FileSearchPort; shown: string[] } {
      const shown: string[] = [];
      const port = createFilePort({
        fs: createDiskFileSystem(
          createLazyAttributesPort(),
          undefined,
          undefined,
          createLazyDrivePort(),
        ),
        roots: () => [root],
        protectedPaths: () => [],
        openPath: () => Promise.resolve(true),
        revealPath: (path) => {
          shown.push(path);
        },
      });
      return { port, shown };
    }

    const look = (port: FileSearchPort, words: string) =>
      port.search(parseFileQuery(words, new Date()), 50, new AbortController().signal);

    /** The path as Windows names it in full (a short name of the temporary folder is spelled out): what the port hands on. */
    const real = (path: string): string => realpathSync.native(path);

    afterEach(() => {
      for (const root of roots.splice(0)) {
        rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
      }
    });

    it('[TO-02] lists the files and the folders whose names hold the words, with their size, and none that Windows keeps out of sight', async () => {
      const root = scratch();
      write(root, 'budget 2026.xlsx', 'twelve bytes');
      write(root, 'Budget folder\\budget deep.txt');
      write(root, 'budget notes.txt');
      write(root, '.budget dotted.txt');
      hide(write(root, 'budget hidden.txt'));
      write(root, 'Budget hidden folder\\budget inside.txt');
      hide(join(root, 'Budget hidden folder'));
      const { port } = portOver(root);
      const { found, truncated } = await look(port, 'budget');
      const top = basename(root);
      expect(truncated).toBe(false);
      expect(
        found.map((file) => `${file.kind ?? 'file'}: ${file.folder}\\${file.name}`).sort(),
      ).toEqual(
        [
          `file: ${top}\\budget 2026.xlsx`,
          `file: ${top}\\Budget folder\\budget deep.txt`,
          `file: ${top}\\budget notes.txt`,
          `folder: ${top}\\Budget folder`,
        ].sort(),
      );
      expect(found.find((file) => file.name === 'budget 2026.xlsx')?.sizeBytes).toBe(12);
    });

    it('[TO-02] finds a name with letters outside ASCII, whichever way its letters are cased and with or without the accent', async () => {
      const root = scratch();
      write(root, 'Caf\u00E9 menu \u65E5\u672C\u8A9E.txt');
      write(root, '\u00DCberblick');
      // A name that is written to the disk in pieces (the e, and the accent after it) is kept as it is written.
      write(root, 'Cafe\u0301 notes.txt');
      const { port } = portOver(root);
      const names = async (words: string): Promise<string[]> =>
        (await look(port, words)).found.map((file) => file.name).sort();
      expect(await names('caf\u00C9 menu')).toEqual(['Caf\u00E9 menu \u65E5\u672C\u8A9E.txt']);
      expect(await names('cafe')).toEqual([
        'Cafe\u0301 notes.txt',
        'Caf\u00E9 menu \u65E5\u672C\u8A9E.txt',
      ]);
      expect(await names('\u65E5\u672C\u8A9E')).toEqual(['Caf\u00E9 menu \u65E5\u672C\u8A9E.txt']);
      expect(await names('\u00FCberblick')).toEqual(['\u00DCberblick']);
    });

    it('[TO-02] enters no junction and lists none, so that a folder is found once and by the name that it has', async () => {
      const root = scratch();
      write(root, 'Tax archive\\tax return 2025.pdf');
      symlinkSync(join(root, 'Tax archive'), join(root, 'tax shortcut'), 'junction');
      const { port } = portOver(root);
      const { found } = await look(port, 'tax');
      const top = basename(root);
      expect(found.map((file) => `${file.folder}\\${file.name}`).sort()).toEqual(
        [`${top}\\Tax archive`, `${top}\\Tax archive\\tax return 2025.pdf`].sort(),
      );
    });

    it('[TO-02] asks File Explorer to show a file and a folder by the real path, and never one that Windows keeps out of sight or that is outside the folders', async () => {
      const root = scratch();
      const file = write(root, 'Plans\\roadmap.txt');
      const hidden = write(root, 'secret roadmap.txt');
      hide(hidden);
      const outside = write(scratch(), 'roadmap elsewhere.txt');
      const { port, shown } = portOver(root);
      const signal = new AbortController().signal;
      expect(await port.reveal(file, signal)).toBe(true);
      expect(await port.reveal(join(root, 'Plans'), signal)).toBe(true);
      expect(await port.reveal(hidden, signal), 'a file that Windows keeps out of sight').toBe(
        false,
      );
      expect(await port.reveal(outside, signal), 'a file outside the folders').toBe(false);
      expect(
        await port.reveal(join(root, 'Plans', 'gone.txt'), signal),
        'a file that is not there',
      ).toBe(false);
      expect(shown).toEqual([real(file), real(join(root, 'Plans'))]);
    });

    manualCheck('[TO-02] File Explorer shows what "show 1 in explorer" names, selected', {
      steps: [
        'Settings > Tools: switch on "Look for files and folders". In Documents put a file called `Plans for May.docx` and a folder called `Plans`.',
        'In the bar type `find files named plans for may`, and then `show 1 in explorer`.',
        'Type `find folders named plans`, and then `show 1 in explorer`.',
      ],
      expected:
        'File Explorer opens with the file selected in its folder, and then with the folder selected in the folder above it (a window that is already open is brought forward); no program is started for the file, and the bar says what it did.',
    });
  },
);
