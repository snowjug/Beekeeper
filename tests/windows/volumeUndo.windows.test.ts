/**
 * Putting the volume back (GU-18) on real Windows: `audio.ps1`, which Windows PowerShell 5.1 compiles and runs and the unit tests can only fake. It reads the playback device, puts other
 * values in place with the one call of an undo, reads them back, and restores what was there. A PC with no playback device still compiles the helper, and then skips what needs one.
 * Switched on by `npm run verify:windows`.
 */
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { silentLogger } from '@shared/logger';
import { createAudioApi } from '@main/system/audio';
import { defaultExecFile } from '@main/system/exec';
import { createPowerShellRunner } from '@main/system/powershell';
import { SystemError, type VolumeState } from '@main/system/types';
import { WINDOWS_POWERSHELL } from './support/powershell';

const enabled = process.platform === 'win32' && process.env['BEEKEEPER_WINDOWS_VERIFY'] === '1';

describe.skipIf(!enabled)('putting the volume back on the real PC', () => {
  const audio = createAudioApi(
    createPowerShellRunner({
      exec: defaultExecFile,
      powershellPath: WINDOWS_POWERSHELL,
      scriptsDir: join(process.cwd(), 'resources', 'scripts'),
      platform: 'win32',
      logger: silentLogger,
    }),
  );
  let found: VolumeState | null = null;
  // What went wrong while looking: told by the first check, as the report says nothing of a hook that failed.
  let broken = '';

  beforeAll(async () => {
    try {
      found = await audio.getVolume();
    } catch (error) {
      if (!(error instanceof SystemError) || error.code !== 'unsupported') broken = String(error);
    }
  }, 120_000);

  afterAll(async () => {
    if (found !== null) await audio.restoreVolume(found);
  }, 60_000);

  const NONE = 'This PC has no playback device.';

  it('[GU-18] compiles the helper and reads the volume, or says that there is no playback device', () => {
    expect(broken).toBe('');
  });

  it('[GU-18] names the playback device that the volume was read from', ({ skip }) => {
    skip(found === null, NONE);
    expect(found?.device).toMatch(/^\{[0-9.]+\}\.\{[0-9a-f-]+\}$/i);
  });

  it('[GU-18] puts a muted level back muted, and an unmuted one back unmuted, as one call', async ({
    skip,
  }) => {
    skip(found === null, NONE);
    const device = found?.device;
    expect(await audio.restoreVolume({ percent: 30, muted: true, device })).toEqual({
      percent: 30,
      muted: true,
      device,
    });
    expect(await audio.getVolume()).toEqual({ percent: 30, muted: true, device });
    expect(await audio.restoreVolume({ percent: 20, muted: false, device })).toEqual({
      percent: 20,
      muted: false,
      device,
    });
  }, 60_000);

  it('[GU-18] changes nothing when the volume to put back is of another device', async ({
    skip,
  }) => {
    skip(found === null, NONE);
    const before = await audio.getVolume();
    await expect(
      audio.restoreVolume({
        percent: before.percent === 77 ? 76 : 77,
        muted: !before.muted,
        device: '{0.0.0.00000000}.{00000000-0000-0000-0000-000000000000}',
      }),
    ).rejects.toBeInstanceOf(SystemError);
    expect(await audio.getVolume()).toEqual(before);
  }, 60_000);
});
