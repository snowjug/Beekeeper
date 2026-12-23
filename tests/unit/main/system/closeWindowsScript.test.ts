import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * What `close-windows.ps1` does with a program whose windows will not take the message that closes them (a program that is
 * elevated cannot be posted to by one that is not: Windows refuses the post). It cannot be run here, so the order of its
 * steps is held to what the caller relies on; the same is tried on Windows in docs/WINDOWS-VERIFICATION.md (GU-05, step 12).
 */
const SCRIPT = readFileSync(
  join(process.cwd(), 'resources', 'scripts', 'close-windows.ps1'),
  'utf8',
).replace(/\r\n/g, '\n');

describe('close-windows.ps1', () => {
  it('waits for every program that it checked, whether or not Windows took the message to close its windows', () => {
    // The result of posting the message does not decide which programs are waited for: one that was refused keeps its
    // windows, and must be told as a program that is still open, and not as one that closed.
    expect(SCRIPT).not.toMatch(/if\s*\(\s*\[Beekeeper\.Windows\]::Close\(/);
    expect(SCRIPT).toMatch(
      /\[Beekeeper\.Windows\]::Close\(\$processId\)\n\s*\$verified\.Add\(\$processId\)/,
    );
  });

  it('only waits for programs that are the ones that were listed: a pid that another program has taken since is skipped', () => {
    const skipped = SCRIPT.indexOf('if (-not $sameProcess) { continue }');
    const asked = SCRIPT.indexOf('[Beekeeper.Windows]::Close($processId)');
    expect(skipped).toBeGreaterThan(0);
    expect(asked).toBeGreaterThan(skipped);
  });

  it('says which programs still show windows after the wait, whether or not any message was taken', () => {
    expect(SCRIPT).toContain('[Beekeeper.Windows]::HasWindows($processId)');
    expect(SCRIPT).toContain(
      "Write-Result ('{\"remaining\":[' + [string]::Join(',', $remaining) + ']}')",
    );
  });
});
