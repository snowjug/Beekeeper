/**
 * The launcher of the built-in programs (`cmd /s /c "start ..."`, see `createAppsApi`), run on a real Windows: the program that `start` opens is given the current folder that the launcher was started in, which is what
 * lets a shell of a workspace (TO-11) start in the folder of the user and not in that of Beekeeper. Nothing is left open: the program that is started writes its current folder into a file and ends. Switched on by
 * `npm run verify:windows`.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultSpawnDetached, resolveSystemPaths, userFolder } from '@main/system/exec';

const enabled = process.platform === 'win32' && process.env['BEEKEEPER_WINDOWS_VERIFY'] === '1';

describe.skipIf(!enabled)('the launcher of the built-in programs', () => {
  it('[TO-11] gives a program that it starts the folder of the user as its current folder', async () => {
    const home = userFolder(process.env);
    if (home === undefined) throw new Error('Windows did not say where the folder of the user is.');
    const work = mkdtempSync(join(tmpdir(), 'beekeeper-verify-start-'));
    try {
      const script = join(work, 'where.cjs');
      const said = join(work, 'where.txt');
      writeFileSync(
        script,
        "require('node:fs').writeFileSync(process.argv[2], process.cwd(), 'utf8');",
      );
      // `/b /wait` only keeps the program in the console of cmd and makes cmd wait for it: where it starts is the same.
      await defaultSpawnDetached(
        resolveSystemPaths(process.env).cmd,
        ['/d', '/s', '/c', `"start "" /b /wait "${process.execPath}" "${script}" "${said}""`],
        { hidden: true, verbatimArguments: true, launcherWaitMs: 60_000, cwd: home },
      );
      expect(readFileSync(said, 'utf8').toLowerCase()).toBe(home.toLowerCase());
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});
