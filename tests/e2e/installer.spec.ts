import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, projectRoot, test } from './fixtures';

// The installer's pages and Beekeeper's icons in Windows are part of the product, and only Windows can draw them. This
// installs the packaged app, takes pictures into ci-out/shots/ and uninstalls it again, so it runs on a throwaway runner
// of GitHub only, after `npm run dist`.
const release = join(projectRoot, 'release');
const setup = existsSync(release)
  ? readdirSync(release).find((name) => /^Beekeeper-Setup-.*\.exe$/.test(name))
  : undefined;

test.skip(
  process.platform !== 'win32' ||
    process.env['RUNNER_ENVIRONMENT'] !== 'github-hosted' ||
    setup === undefined,
  'Installs the app: only on a GitHub-hosted Windows runner, after npm run dist',
);
// Installing takes minutes, and a second try would find the first one's install.
test.describe.configure({ retries: 0 });

test('the installer installs Beekeeper with its shortcuts and the uninstaller removes it', () => {
  test.setTimeout(12 * 60_000);
  const printed = execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      join(__dirname, 'installer-shots.ps1'),
      '-Installer',
      join(release, setup ?? ''),
      '-Unpacked',
      join(release, 'win-unpacked', 'Beekeeper.exe'),
      '-Out',
      join(projectRoot, 'ci-out', 'shots'),
    ],
    { encoding: 'utf8', timeout: 11 * 60_000 },
  );
  console.log(printed);
  const line = printed.trim().split('\n').at(-1) ?? '';
  const summary: unknown = JSON.parse(line);
  // The line is the message, so that the script's notes reach the report of the run. The silent install and removal of
  // the script only clean the runner up: a wizard that could not be walked, a picture that is missing, or anything
  // that the script had to note, still fails.
  expect(summary, line).toMatchObject({
    installed: true,
    walked: true,
    desktopShortcut: true,
    startShortcut: true,
    uninstallWalked: true,
    removed: true,
    notes: [],
    pictures: expect.arrayContaining([
      'installer-icons-before',
      'installer-page-1',
      'installer-icons-installed',
      'installer-uninstall-1',
    ]),
  });
});
