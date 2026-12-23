/**
 * The files of the workflows (`createDiskWorkflowFiles`, and the file that an export writes) on the real file system of Windows, for
 * what the unit tests can only make a fake say: that a damaged file is put aside by being moved over a name that was taken first (a
 * rename over an empty file that the call made), that a file that is not the one that was meant is given back by a hard link, which
 * writes over nothing, what Windows does when another program has the file open while it is put aside (the call is refused, and the
 * file is as it was), and that an export replaces a read-only file, waits for a program that holds the file for a moment, and writes a
 * name of the longest length. Every check works in a folder of its own in the temporary folder of the PC, which it removes. Switched on
 * by `npm run verify:windows`.
 */
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDiskWorkflowFiles } from '@main/workflows/diskFiles';
import { createNodeTransferFs } from '@main/workflows/electronFiles';
import { holdFile, type FileHolder } from './support/fileHolder';

// The windows of the export are not opened here, and the package of Electron is not asked for a binary.
vi.mock('electron', () => ({ dialog: {} }));

const enabled = process.platform === 'win32' && process.env['BEEKEEPER_WINDOWS_VERIFY'] === '1';

const HOLD_MS = 1_500;
/** Shorter than the waits of the tries of a move (they come to 1.26 s), so that the move succeeds once the file is let go. */
const SHORT_HOLD_MS = 500;
const ASIDE = /^workflows\.json\..+\.old$/;

const encoded = (text: string): Uint8Array => new TextEncoder().encode(text);

/** What a call that may fail did: nothing was thrown (`null`), or this. */
function failureOf(call: () => unknown): unknown {
  try {
    call();
    return null;
  } catch (error) {
    return error;
  }
}

/** The code that Node gives an error of the file system, or what it says when it has none. */
function codeOf(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const { code } = error;
    if (typeof code === 'string') return code;
  }
  return error instanceof Error ? error.message : String(error);
}

describe.skipIf(!enabled)('the files of the workflows, on the real file system of Windows', () => {
  const roots: string[] = [];
  const holders: FileHolder[] = [];

  function folder(): string {
    const root = mkdtempSync(join(tmpdir(), 'beekeeper-verify-workflows-'));
    roots.push(root);
    return join(root, 'workflows');
  }

  afterEach(async () => {
    // The programs that hold a file go first: a file that is held cannot be removed.
    for (const holder of holders.splice(0)) await holder.stop();
    for (const root of roots.splice(0)) {
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    }
  });

  /** A file of the given name in a folder of its own, as one that the user agrees to replace with an export. */
  function exportOver(name: string): { dir: string; path: string } {
    const dir = folder();
    mkdirSync(dir, { recursive: true });
    const path = join(dir, name);
    writeFileSync(path, 'the file that was there');
    return { dir, path };
  }

  it('[LE-12] writes an export over a file that has the read-only attribute, since the save window has asked before, and leaves nothing else beside it', async () => {
    const { dir, path } = exportOver('start.workflow.json');
    chmodSync(path, 0o444);
    await createNodeTransferFs().write(path, 'the export');
    expect(readFileSync(path, 'utf8')).toBe('the export');
    expect(readdirSync(dir)).toEqual(['start.workflow.json']);
  });

  it('[LE-12] writes an export under a name of the longest length that a file may have, and leaves nothing else beside it', async () => {
    const name = `${'a'.repeat(250)}.json`;
    const { dir, path } = exportOver(name);
    await createNodeTransferFs().write(path, 'the export');
    expect(readFileSync(path, 'utf8')).toBe('the export');
    expect(readdirSync(dir)).toEqual([name]);
  });

  it('[LE-12] writes an export over a file that another program holds for a moment, once it is let go', async () => {
    const { dir, path } = exportOver('held.workflow.json');
    holders.push(await holdFile(path, SHORT_HOLD_MS));
    await createNodeTransferFs().write(path, 'the export');
    expect(readFileSync(path, 'utf8')).toBe('the export');
    expect(readdirSync(dir)).toEqual(['held.workflow.json']);
  });

  it('[LE-12] writes an export to a share and reads it back from there, as an export and an import on a network share do: here the administrative share of this PC', async ({
    skip,
  }) => {
    const { dir, path } = exportOver('share.workflow.json');
    const share = path.replace(/^([A-Za-z]):/, '\\\\localhost\\$1$');
    if (!existsSync(share)) skip('the administrative share of this PC cannot be reached');
    const files = createNodeTransferFs();
    await files.write(share, 'the export');
    expect(await files.isFile(share)).toBe(true);
    expect(new TextDecoder().decode((await files.readUpTo(share, 100)).bytes)).toBe('the export');
    expect(readFileSync(path, 'utf8')).toBe('the export');
    expect(readdirSync(dir)).toEqual(['share.workflow.json']);
  });

  it('[UX-13] puts a file aside by moving it over a name that it took first: the bytes are the same, no other file is left, and the next write makes the file again', async () => {
    const dir = folder();
    const files = createDiskWorkflowFiles(dir);
    await files.write('workflows.json', encoded('{"damaged"'));
    files.moveAside('workflows.json');
    const names = readdirSync(dir);
    expect(names, 'what is in the folder after the file was put aside').toHaveLength(1);
    expect(names[0], 'the name that the file was put aside under').toMatch(ASIDE);
    expect(readFileSync(join(dir, names[0] ?? ''), 'utf8')).toBe('{"damaged"');
    expect(files.read('workflows.json'), 'nothing is found where the file was').toBeNull();
    await files.write('workflows.json', encoded('{"version":1,"records":[]}'));
    expect(readdirSync(dir)).toHaveLength(2);
  });

  it('[UX-13] gives a file that is not the one that was meant its name back by a hard link: it is in its place with the bytes that it had, and no other name is left', async () => {
    const dir = folder();
    const files = createDiskWorkflowFiles(dir);
    await files.write('workflows.json', encoded('a file that someone restored'));
    const refusal = failureOf(() => {
      files.moveAside('workflows.json', () => false);
    });
    expect(refusal, 'the call said that it was refused, and not another failure').toMatchObject({
      kind: 'refused',
    });
    expect(readdirSync(dir), 'what is in the folder after the file was given back').toEqual([
      'workflows.json',
    ]);
    expect(readFileSync(join(dir, 'workflows.json'), 'utf8')).toBe('a file that someone restored');
  });

  it('[UX-13] does not write over a file that has the name when a file is given back: a hard link fails with EEXIST and the file that is there is as it was', () => {
    const dir = folder();
    mkdirSync(dir, { recursive: true });
    const there = join(dir, 'there.json');
    const given = join(dir, 'given.json');
    writeFileSync(there, 'the file that has the name');
    writeFileSync(given, 'the file that is given back');
    expect(codeOf(failureOf(() => linkSync(given, there)))).toBe('EEXIST');
    expect(readFileSync(there, 'utf8')).toBe('the file that has the name');
    expect(readFileSync(given, 'utf8')).toBe('the file that is given back');
  });

  it('[UX-13] refuses to put aside a file that another program has open, and leaves it as it was with no name taken left behind: the same call puts it aside when the other program lets go', async () => {
    const dir = folder();
    const files = createDiskWorkflowFiles(dir);
    await files.write('workflows.json', encoded('the workflows'));
    const holder = await holdFile(join(dir, 'workflows.json'), HOLD_MS);
    holders.push(holder);
    const refusal = failureOf(() => {
      files.moveAside('workflows.json');
    });
    expect(refusal, 'the file was put aside while another program had it open').not.toBeNull();
    expect(readdirSync(dir), 'what is in the folder after the refusal').toEqual(['workflows.json']);
    await holder.released;
    files.moveAside('workflows.json');
    const names = readdirSync(dir);
    expect(names).toHaveLength(1);
    expect(names[0]).toMatch(ASIDE);
    expect(readFileSync(join(dir, names[0] ?? ''), 'utf8')).toBe('the workflows');
  });
});
