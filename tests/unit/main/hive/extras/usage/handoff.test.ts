import { describe, expect, it, vi } from 'vitest';
import { SettingsSchema, type Settings } from '@shared/settings';
import { createFilePort } from '@main/hive/files/port';
import { kindThrough, withFolderCounting } from '@main/hive/extras/usage/files';
import { createHiveTools } from '@main/hive/tools/compose';
import { FakeDisk } from '../../tools/support/fakeDisk';

// The real file port over a disk in memory, with the folder counting over it and the files tools service over that, as the app puts them together (c-win F1, P0). What the port asks the disk
// while it looks at a file is where the user can turn read-only mode on, turn the switch off or take the permission away, and none of that may be too late to hold back the handoff to Windows
// just because what counts the folders stands between the service and the port. The counting is installed whether learning is on or not.

const HOME = 'C:\\Users\\me';
const DOCUMENT = `${HOME}\\Documents\\Work\\Q3 Report.docx`;
const FOLDER = `${HOME}\\Documents\\Work`;
const OWN_DATA = `${HOME}\\AppData\\Roaming\\Beekeeper`;

type Change = (current: Record<string, unknown>) => Record<string, unknown>;

function world() {
  const disk = new FakeDisk().file(DOCUMENT, 48 * 1024, 1_000).file(`${OWN_DATA}\\audit.log`, 1, 1);
  const handed = { opened: [] as string[], shown: [] as string[] };
  const port = createFilePort({
    fs: disk,
    roots: () => [`${HOME}\\Documents`],
    protectedPaths: () => [OWN_DATA],
    openPath: (path) => {
      handed.opened.push(path);
      return Promise.resolve(true);
    },
    revealPath: (path) => {
      handed.shown.push(path);
    },
  });
  const counted: string[] = [];
  const counting = withFolderCounting(
    port,
    { begin: () => 1, folderUsed: (_ticket, folder) => void counted.push(folder) },
    kindThrough(disk),
  );
  let patch: Record<string, unknown> = { tools: { files: true } };
  const settings = (): Settings => SettingsSchema.parse(patch);
  const files = createHiveTools({ files: counting, settings }).services.files;
  return {
    disk,
    handed,
    counted,
    files,
    /** Changes the settings when the port asks the disk about the file: in the middle of its look. */
    whenLooked(change: Change) {
      disk.onCall = (call) => {
        if (call === 'stat') patch = change(patch);
      };
    },
  };
}

const signal = new AbortController().signal;

describe('the folder counting between the files service and the file port', () => {
  it('hands a file and a folder to Windows and counts their folders when nothing holds it back', async () => {
    const { files, handed, counted } = world();
    expect(await files.open(DOCUMENT, signal)).toEqual({ ok: true, value: true });
    expect(await files.reveal(DOCUMENT, signal)).toEqual({ ok: true, value: true });
    expect(await files.reveal(FOLDER, signal)).toEqual({ ok: true, value: true });
    expect(handed).toEqual({ opened: [DOCUMENT], shown: [DOCUMENT, FOLDER] });
    // The folder of the file, twice, and the folder that was shown, which the disk says is one.
    expect(counted).toEqual([FOLDER, FOLDER, FOLDER]);
  });

  it.each([
    [
      'read-only mode is turned on',
      (current: Record<string, unknown>) => ({ ...current, guardian: { readOnly: true } }),
    ],
    [
      'the switch of Settings > Tools is turned off',
      (current: Record<string, unknown>) => ({ ...current, tools: { files: false } }),
    ],
    [
      'the permission to read files is taken away',
      (current: Record<string, unknown>) => ({ ...current, guardian: { fileAccess: 'deny' } }),
    ],
  ])(
    'hands nothing to Windows, to open or to show, and counts nothing, when %s while the port looks at the file',
    async (_what, change) => {
      for (const action of ['open', 'reveal'] as const) {
        const w = world();
        w.whenLooked(change);
        const attempt =
          action === 'open'
            ? await w.files.open(DOCUMENT, signal)
            : await w.files.reveal(DOCUMENT, signal);
        expect(attempt, action).toEqual({ ok: true, value: false });
        expect(w.handed, action).toEqual({ opened: [], shown: [] });
        expect(w.counted, action).toEqual([]);
      }
    },
  );

  it('counts the folder that holds what is shown, and never the name of a file, when what was a folder is a file when it is shown (c-adv F3)', async () => {
    const w = world();
    const REPORT = `${FOLDER}\\Quarterly report`;
    w.disk.folder(REPORT);
    expect(await w.files.reveal(REPORT, signal)).toEqual({ ok: true, value: true });
    // The folder is replaced by a file of the same name between the search and the next time that it is shown.
    w.disk.file(REPORT, 42, 1_000);
    expect(await w.files.reveal(REPORT, signal)).toEqual({ ok: true, value: true });
    expect(w.counted).toEqual([REPORT, FOLDER]);
  });

  it('hands on to the port everything that it is given, whatever the port takes after the signal', async () => {
    const gate = (): Promise<boolean> => Promise.resolve(true);
    const open = vi.fn((_path: string, _signal: AbortSignal, _last?: () => Promise<boolean>) =>
      Promise.resolve(true),
    );
    const reveal = vi.fn((_path: string, _signal: AbortSignal, _last?: () => Promise<boolean>) =>
      Promise.resolve(true),
    );
    const counting = withFolderCounting(
      {
        roots: () => [],
        find: () => Promise.resolve([]),
        search: () => Promise.resolve({ found: [], truncated: false, searched: [] }),
        open,
        reveal,
      },
      { begin: () => 1, folderUsed: () => undefined },
      () => Promise.resolve('file'),
    );
    await counting.open(DOCUMENT, signal, gate);
    await counting.reveal(DOCUMENT, signal, gate);
    expect(open).toHaveBeenCalledWith(DOCUMENT, signal, gate);
    expect(reveal).toHaveBeenCalledWith(DOCUMENT, signal, gate);
  });
});
