/**
 * Brightness on real Windows: `brightness.ps1`, which the unit tests can only fake. A PC with no software brightness (a desktop monitor, the test machine) must say so as "unsupported", which the
 * app says plainly, not as a failure; a laptop reads its level. Nothing is changed. Switched on by `npm run verify:windows`.
 */
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { silentLogger } from '@shared/logger';
import { createDisplayApi } from '@main/system/display';
import { defaultExecFile } from '@main/system/exec';
import { createPowerShellRunner } from '@main/system/powershell';
import { WINDOWS_POWERSHELL } from './support/powershell';

const enabled = process.platform === 'win32' && process.env['BEEKEEPER_WINDOWS_VERIFY'] === '1';

describe.skipIf(!enabled)('brightness on the real PC', () => {
  const display = createDisplayApi(
    createPowerShellRunner({
      exec: defaultExecFile,
      powershellPath: WINDOWS_POWERSHELL,
      scriptsDir: join(process.cwd(), 'resources', 'scripts'),
      platform: 'win32',
      logger: silentLogger,
    }),
  );

  it('[WIN-HELPERS] reads the level, or says that a screen has no software brightness', async ({
    skip,
  }) => {
    const level = await display.getBrightness();
    if (level !== null) skip('This screen has software brightness.');
    await expect(display.setBrightness(40)).rejects.toMatchObject({ code: 'unsupported' });
  }, 120_000);
});
