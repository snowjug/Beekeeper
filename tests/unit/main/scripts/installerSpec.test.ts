/**
 * `tests/e2e/installer.spec.ts` runs only on a GitHub Windows runner. This runs its body with a made-up summary of
 * `installer-shots.ps1`, so that a wizard that could not be walked (and was installed silently instead) cannot pass.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted((): { body?: () => void; summary: Record<string, unknown> } => ({
  summary: {},
}));

vi.mock('node:child_process', () => ({ execFileSync: () => JSON.stringify(fake.summary) }));
vi.mock('../../../e2e/fixtures', async () => {
  const { expect } = await import('vitest');
  return {
    expect,
    projectRoot: '/nowhere',
    test: Object.assign(
      (_name: string, body: () => void) => {
        fake.body = body;
      },
      { skip: () => undefined, setTimeout: () => undefined, describe: { configure: () => {} } },
    ),
  };
});

const GOOD = {
  installed: true,
  walked: true,
  desktopShortcut: true,
  startShortcut: true,
  uninstallWalked: true,
  removed: true,
  pictures: [
    'installer-icons-before',
    'installer-page-1',
    'installer-page-2',
    'installer-icons-installed',
    'installer-desktop',
    'installer-uninstall-1',
  ],
  notes: [],
};

// Kept in a variable, so that the type check of the unit tests does not take in the Playwright files.
const spec: string = '../../../e2e/installer.spec';

beforeAll(async () => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  await import(/* @vite-ignore */ spec);
});

const verify = (summary: Record<string, unknown>): void => {
  fake.summary = summary;
  fake.body?.();
};

describe('the installer spec', () => {
  it('passes when both wizards were walked and the app was installed and removed', () => {
    expect(fake.body).toBeTypeOf('function');
    expect(() => verify(GOOD)).not.toThrow();
  });

  it('fails when a wizard was not walked, though the silent fallback installed or removed it', () => {
    expect(() => verify({ ...GOOD, walked: false })).toThrow();
    expect(() => verify({ ...GOOD, uninstallWalked: false })).toThrow();
  });

  it('fails when a picture is missing, and says what the script noted', () => {
    const pictures = GOOD.pictures.filter((name) => name !== 'installer-icons-installed');
    expect(() => verify({ ...GOOD, pictures, notes: ['no icons'] })).toThrow(/no icons/);
  });

  it('fails when the script had to close the installer itself', () => {
    expect(() => verify({ ...GOOD, notes: ['the installer was still open'] })).toThrow();
  });
});
