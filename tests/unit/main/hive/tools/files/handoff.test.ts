import { describe, expect, it, vi } from 'vitest';
import { parseFileQuery } from '@shared/hive/tools/fileQuery';
import { SettingsSchema, type Settings } from '@shared/settings';
import { createFilePort } from '@main/hive/files/port';
import { createHiveTools } from '@main/hive/tools/compose';
import { FakeDisk } from '../support/fakeDisk';

const NOW = new Date(2026, 10, 10, 15, 42, 0);

// The real file port over a disk in memory, put together as the app puts it together: what is looked at while the port waits for the disk is where the user can
// turn read-only mode on, turn the switch off or take the permission away, and none of that may be too late to hold back the handoff to Windows.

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
  let patch: Record<string, unknown> = { tools: { files: true } };
  const settings = (): Settings => SettingsSchema.parse(patch);
  const hive = createHiveTools({ files: port, settings });
  const files = hive.services.files;
  return {
    disk,
    handed,
    files,
    /** Changes the settings when the port asks the disk about the file: in the middle of its look. */
    whenLooked(change: Change) {
      disk.onCall = (call) => {
        if (call === 'stat') patch = change(patch);
      };
    },
    set(next: Record<string, unknown>) {
      patch = next;
    },
  };
}

const signal = new AbortController().signal;

describe('handing a file that was found to Windows', () => {
  it('opens a file and shows it and a folder when nothing holds it back', async () => {
    const { files, handed } = world();
    expect(await files.open(DOCUMENT, signal)).toEqual({ ok: true, value: true });
    expect(await files.reveal(DOCUMENT, signal)).toEqual({ ok: true, value: true });
    expect(await files.reveal(FOLDER, signal)).toEqual({ ok: true, value: true });
    expect(handed.opened).toEqual([DOCUMENT]);
    expect(handed.shown).toEqual([DOCUMENT, FOLDER]);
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
    'hands nothing to Windows, to open or to show, when %s while the port looks at the file',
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
      }
    },
  );

  it('refuses at once, and looks at nothing, when read-only mode is already on', async () => {
    const w = world();
    w.set({ tools: { files: true }, guardian: { readOnly: true } });
    const touched = vi.fn();
    w.disk.onCall = touched;
    expect(await w.files.open(DOCUMENT, signal)).toEqual({ ok: false, reason: 'read-only' });
    expect(await w.files.reveal(DOCUMENT, signal)).toEqual({ ok: false, reason: 'read-only' });
    expect(touched).not.toHaveBeenCalled();
    expect(w.handed).toEqual({ opened: [], shown: [] });
    // A search is read only, and goes on.
    expect((await w.files.search(parseFileQuery('files named report', NOW), 5, signal)).ok).toBe(
      true,
    );
  });
});
