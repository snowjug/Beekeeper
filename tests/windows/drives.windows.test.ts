/**
 * What kind of drive a letter is, as Windows says it (`createLazyDrivePort`: GetDriveTypeW and QueryDosDeviceW through koffi), on letters that SUBST makes for the check and takes away again. A SUBST
 * of a share looks like a fixed disk, and must be told as remote, or a link onto it would be followed to the server. Switched on by `npm run verify:windows`.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, parse } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLazyDrivePort } from '@main/system/drives';

const enabled = process.platform === 'win32' && process.env['BEEKEEPER_WINDOWS_VERIFY'] === '1';

describe.skipIf(!enabled)('the kind of a drive, on letters that SUBST makes', () => {
  const made: string[] = [];
  let folder = '';

  /** The root of a letter that is made to stand for `target`, or null when SUBST will not (no free letter, or a target that it cannot reach). */
  function subst(target: string): string | null {
    const letter = [...'ZYXWVUTSRQP'].find((one) => !existsSync(`${one}:\\`));
    if (letter === undefined) return null;
    try {
      execFileSync('subst', [`${letter}:`, target], { windowsHide: true });
    } catch {
      return null;
    }
    made.push(`${letter}:`);
    return `${letter}:\\`;
  }

  beforeAll(() => {
    folder = mkdtempSync(join(tmpdir(), 'beekeeper-verify-drives-'));
  });

  afterAll(() => {
    for (const drive of made) {
      try {
        execFileSync('subst', [drive, '/d'], { windowsHide: true });
      } catch {
        // The letter was taken away already.
      }
    }
    rmSync(folder, { recursive: true, force: true });
  });

  it('[DR-03] is local for the disk of this PC and for a letter that stands for a folder of it', async () => {
    const port = createLazyDrivePort();
    const drive = subst(folder);
    expect(drive).not.toBeNull();
    expect(await port.kindOf(parse(folder).root)).toBe('local');
    expect(await port.kindOf(drive as string)).toBe('local');
  });

  it('[DR-03] is remote for a letter that stands for a share: here the administrative share of this PC', async ({
    skip,
  }) => {
    const drive = subst(`\\\\localhost\\${parse(folder).root.slice(0, 1)}$`);
    if (drive === null)
      skip('SUBST would not make a letter for the administrative share of this PC');
    expect(await createLazyDrivePort().kindOf(drive as string)).toBe('remote');
  });
});
