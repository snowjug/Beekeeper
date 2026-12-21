/**
 * The files of the clipboard history (`createDiskSealedFiles`) on the real file system of Windows, which the unit tests can only make a fake say: that a program which holds a file
 * open (an antivirus, the indexer, a backup: `FileShare.None`, held by a throw-away Windows PowerShell 5.1) keeps the file from being removed or replaced for as long as it holds it, that the
 * adapter says so and does not pretend, and that it puts the new file in place once the program lets go. Every check works in a folder of its own in the temporary folder of the PC, which
 * it removes. Switched on by `npm run verify:windows`.
 */
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDiskSealedFiles } from '@main/system/clipboardFiles';
import { holdFile, type FileHolder } from '../support/fileHolder';
import { manualCheck } from '../support/manual';

const enabled = process.platform === 'win32' && process.env['BEEKEEPER_WINDOWS_VERIFY'] === '1';

describe.skipIf(!enabled)(
  'the files of the clipboard history, on the real file system of Windows',
  () => {
    const roots: string[] = [];
    const holders: FileHolder[] = [];

    /** A folder of its own in the temporary folder of the PC, removed after the check whatever came of it. */
    function scratch(): string {
      const root = mkdtempSync(join(tmpdir(), 'beekeeper-verify-clipboard-'));
      roots.push(root);
      return join(root, 'clipboard');
    }

    afterEach(async () => {
      for (const holder of holders.splice(0)) await holder.stop();
      for (const root of roots.splice(0)) {
        rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
      }
    });

    it('[TO-04] writes the files, reads them back, and removes them with nothing left behind', async () => {
      const folder = scratch();
      const files = createDiskSealedFiles({ folder });
      await files.write('clipboard.key', Buffer.from('a sealed key'));
      await files.write('clipboard.bin', Buffer.from('first'));
      await files.write('clipboard.bin', Buffer.from('second'));
      expect(readFileSync(join(folder, 'clipboard.bin'), 'utf8')).toBe('second');
      expect(readdirSync(folder).sort()).toEqual(['clipboard.bin', 'clipboard.key']);
      expect(await files.remove('clipboard.bin')).toBe(true);
      expect(await files.remove('clipboard.key')).toBe(true);
      expect(await files.removeLeftovers()).toBe(true);
      expect(readdirSync(folder)).toEqual([]);
    });

    it('[TO-04] says that a file is still there while another program holds it, and removes it when that program lets go', async () => {
      const folder = scratch();
      const files = createDiskSealedFiles({ folder });
      await files.write('clipboard.bin', Buffer.from('what was copied'));
      const holder = await holdFile(join(folder, 'clipboard.bin'), 6000);
      holders.push(holder);
      expect(await files.remove('clipboard.bin'), 'a file that another program holds open').toBe(
        false,
      );
      expect(readdirSync(folder)).toContain('clipboard.bin');
      await holder.released;
      expect(await files.remove('clipboard.bin')).toBe(true);
      expect(readdirSync(folder)).toEqual([]);
    });

    it('[TO-04] puts a new file in place over one that another program holds for a moment, by trying again', async () => {
      const folder = scratch();
      const files = createDiskSealedFiles({ folder });
      await files.write('clipboard.bin', Buffer.from('old'));
      const holder = await holdFile(join(folder, 'clipboard.bin'), 500);
      holders.push(holder);
      await files.write('clipboard.bin', Buffer.from('new'));
      await holder.released;
      expect(readFileSync(join(folder, 'clipboard.bin'), 'utf8')).toBe('new');
      expect(readdirSync(folder), 'no temporary file is left').toEqual(['clipboard.bin']);
    });

    manualCheck(
      '[TO-04] what the history keeps over a restart is sealed, and is gone when it is switched off',
      {
        steps: [
          'Settings > Tools: switch on "Remember what I copy" and "Keep it when Beekeeper closes". Copy a sentence that holds the word `zebrafish`.',
          'Open `%APPDATA%\\Beekeeper\\clipboard` in File Explorer: it holds `clipboard.key` and `clipboard.bin`. Open `clipboard.bin` in Notepad and search it for `zebrafish`.',
          'Quit Beekeeper from the tray icon, start it again, and type `show my clipboard history`.',
          'Switch "Keep it when Beekeeper closes" off and look at the folder again; switch it on, copy something, then switch "Remember what I copy" off and look again.',
        ],
        expected:
          'The two files are there and the word is not in `clipboard.bin` (it is bytes that mean nothing); after the restart the list shows the sentence; with either switch off the folder holds no `clipboard.bin` and no `clipboard.key`.',
      },
    );

    manualCheck('[TO-04] the sealed file cannot be opened by another user of Windows', {
      steps: [
        'With "Keep it when Beekeeper closes" on and a copy kept, copy the folder `%APPDATA%\\Beekeeper\\clipboard` somewhere that a second user of this PC can read.',
        'Sign in as the other user, put the copy in the same place of their own `%APPDATA%\\Beekeeper` folder, and start Beekeeper there with the same two switches on.',
        'Type `show my clipboard history`.',
      ],
      expected:
        "The second user sees an empty history: the files could not be opened (the key is sealed for the first user of Windows), and they are removed; nothing of the first user's copies is shown.",
    });
  },
);
