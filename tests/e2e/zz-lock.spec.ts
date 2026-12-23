import { execFileSync } from 'node:child_process';
import { expect, openAssistant, test } from './fixtures';

/** This file runs last of all: nothing that needs the desktop can run once it is locked. */

const running = (image: string): boolean =>
  execFileSync('tasklist.exe', ['/FI', `IMAGENAME eq ${image}`, '/FO', 'CSV', '/NH'], {
    encoding: 'utf8',
    windowsHide: true,
  }).includes(`"${image}"`);

test('locks the PC when asked', async ({ launched }) => {
  // Never on a PC that somebody uses.
  test.skip(!process.env['CI'], 'Locks the screen: the test machine only');
  test.skip(running('LogonUI.exe'), 'The desktop is locked already');
  const page = await openAssistant(launched.app);
  const input = page.getByRole('textbox', { name: 'Ask Beekeeper' });
  await input.fill('lock my pc');
  await input.press('Enter');
  await expect.poll(() => running('LogonUI.exe'), { timeout: 30_000 }).toBe(true);
});
