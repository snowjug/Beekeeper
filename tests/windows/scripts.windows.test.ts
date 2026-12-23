/**
 * The helper scripts of the app (`resources/scripts`), which Windows PowerShell 5.1 has to read: a script that does not parse
 * there does nothing at all. Switched on by `npm run verify:windows`.
 */
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { lazy } from './support/lazy';
import {
  WINDOWS_POWERSHELL,
  WINDOWS_POWERSHELL_FLAGS,
  parseScripts,
  type ParsedScript,
} from './support/powershell';

const enabled = process.platform === 'win32' && process.env['BEEKEEPER_WINDOWS_VERIFY'] === '1';

const SCRIPTS = join(process.cwd(), 'resources', 'scripts');
const FILES = existsSync(SCRIPTS)
  ? readdirSync(SCRIPTS)
      .filter((name) => name.endsWith('.ps1'))
      .sort()
  : [];

describe.skipIf(!enabled)('the helper scripts, parsed by Windows PowerShell 5.1', () => {
  // One run of the shell for all the scripts: starting it is the slow part.
  const parsed = lazy<ParsedScript[]>(() =>
    parseScripts({
      executable: WINDOWS_POWERSHELL,
      flags: WINDOWS_POWERSHELL_FLAGS,
      folder: SCRIPTS,
    }),
  );

  it('[WIN-HELPERS] has the helper scripts to parse, and the shell parsed every one of them', async () => {
    expect(FILES.length, `No .ps1 file in ${SCRIPTS}`).toBeGreaterThan(0);
    expect((await parsed.get()).map((script) => script.file)).toEqual(FILES);
  });

  it.each(FILES)('[WIN-HELPERS] %s parses without an error', async (file) => {
    const script = (await parsed.get()).find((candidate) => candidate.file === file);
    expect(script, `The shell said nothing of ${file}`).toBeDefined();
    expect(
      script?.errors,
      `Windows PowerShell 5.1 found errors in ${file} (line:column message):\n${(script?.errors ?? []).join('\n')}`,
    ).toEqual([]);
  });
});
