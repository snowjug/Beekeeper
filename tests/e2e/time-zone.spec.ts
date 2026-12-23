import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { expect, pageFor, test } from './fixtures';

// LE-07: a workflow is offered at its time by the clock of the zone that the PC is in. The scheduler asks Intl for the
// zone in the main process each time it looks, and only Windows and Chromium can show that a change reaches it while the
// app runs. This changes the time zone of the PC for a moment, so it runs on a throwaway runner of GitHub only.
test.skip(
  process.platform !== 'win32' || process.env['RUNNER_ENVIRONMENT'] !== 'github-hosted',
  'Changes the time zone of the PC: only on a GitHub-hosted Windows runner',
);

const setZone = (id: string): void => {
  execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      join(__dirname, 'set-zone.ps1'),
      '-Id',
      id,
    ],
    { windowsHide: true, timeout: 60_000 },
  );
};

test('the app sees a change of the time zone of Windows while it runs', async ({ launched }) => {
  // The window of the bar is made at start, and with it Chromium begins to watch for a change of the zone.
  await pageFor(launched.app, 'assistant');
  const zone = () => launched.app.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  const before = execFileSync('tzutil', ['/g'], { encoding: 'utf8' }).trim();
  const [other, expected] =
    before === 'Tokyo Standard Time'
      ? ['Pacific Standard Time', 'America/Los_Angeles']
      : ['Tokyo Standard Time', 'Asia/Tokyo'];
  try {
    setZone(other);
    await expect.poll(zone, { timeout: 30_000 }).toBe(expected);
  } finally {
    setZone(before);
  }
});
