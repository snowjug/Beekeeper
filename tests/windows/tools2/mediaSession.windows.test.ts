/**
 * media-session.ps1 on real Windows: the Windows Runtime calls of the media session work in Windows PowerShell 5.1. Nothing
 * plays on a runner, so pause says that nothing took it. Switched on by `npm run verify:windows`.
 */
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { WINDOWS_POWERSHELL, WINDOWS_POWERSHELL_FLAGS } from '../support/powershell';

const enabled = process.platform === 'win32' && process.env['BEEKEEPER_WINDOWS_VERIFY'] === '1';

const SCRIPT = join(process.cwd(), 'resources', 'scripts', 'media-session.ps1');

describe.skipIf(!enabled)('pausing what plays, by the media session of Windows', () => {
  it('[WIN-HELPERS] media-session.ps1 asks the session manager of Windows and replies what happened', async () => {
    const { stdout } = await promisify(execFile)(
      WINDOWS_POWERSHELL,
      [...WINDOWS_POWERSHELL_FLAGS, '-File', SCRIPT, '-Action', 'pause'],
      { windowsHide: true },
    );
    expect(JSON.parse(stdout.trim())).toMatchObject({
      ok: true,
      data: { done: false, reason: 'none' },
    });
  }, 30_000);
});
