import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ElectronApplication, Page } from '@playwright/test';
import {
  expect,
  lassoAround,
  launchApp,
  openCircleWithScreen,
  pageFor,
  projectRoot,
  renderScreen,
  test,
} from './fixtures';

// Every settings page and every first-run screen, photographed into ci-out/shots/ for a person to look at, with the
// text on them kept short: the owner tried Beekeeper and found a wall of English.

const shots = join(projectRoot, 'ci-out', 'shots');
/** One line of help, about as wide as a settings row; names and paths shown as data are not paragraphs. */
const LONGEST_LINE = 90;

async function openSettings(app: ElectronApplication): Promise<Page> {
  await app.evaluate(() => {
    const hooks = (
      globalThis as unknown as {
        __beekeeper: { ctx: { openers: { openSettings: (section?: string) => void } } };
      }
    ).__beekeeper;
    hooks.ctx.openers.openSettings('general');
  });
  return pageFor(app, 'settings');
}

/** The paragraphs that are visible, as one string each. A path or another value shown as data is not one. */
async function paragraphs(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll('p, li')]
      .filter((element) => (element as HTMLElement).checkVisibility())
      .filter(
        (element) => !element.querySelector('p, li, button, input, select, [data-selectable]'),
      )
      .map((element) => (element as HTMLElement).innerText.replace(/\s+/g, ' ').trim()),
  );
}

// The tester keeps at most 60 pictures of a run, of every spec and the Rust app: on Windows only the screens that he
// meets first, the picture windows and the pages that grow most with every feature on are saved.
const saved = (name: string): boolean =>
  process.platform !== 'win32' ||
  name.startsWith('first-run-') ||
  [
    'settings-general',
    'settings-voice',
    'settings-ai-on',
    'settings-memory-on',
    'settings-tools-on',
    'studio',
    'circle',
  ].includes(name);

async function capture(page: Page, name: string): Promise<string[]> {
  // Animated entrances finish, then the text is read and the picture taken.
  await page.waitForTimeout(1500);
  if (saved(name)) await page.screenshot({ path: join(shots, `${name}.png`) });
  const long = (await paragraphs(page)).filter((text) => text.length > LONGEST_LINE);
  writeFileSync(join(shots, `${name}.long.json`), JSON.stringify(long, null, 1));
  return long;
}

/** Every switch of a feature on, so that what only shows then is read as well. */
const EVERYTHING = {
  ai: {
    agentEnabled: true,
    agentTeamEnabled: true,
    agentReadPages: true,
    agentPlugins: true,
    agentDeveloper: true,
    agentDeveloperEdits: true,
    agentActiveContext: true,
    driveEnabled: true,
    llmProviders: [
      {
        id: 'ollama',
        label: 'Ollama',
        baseUrl: 'http://127.0.0.1:11434/v1',
        model: 'llama3.2',
        tier: 'fast',
        tools: true,
        vision: false,
        price: null,
        enabled: true,
      },
    ],
  },
  tools: {
    files: true,
    fileChanges: true,
    duplicates: true,
    summaries: true,
    searchFiles: true,
    searchNotes: true,
    searchReminders: true,
    searchHistory: true,
    searchApps: true,
    searchWorkspaces: true,
    searchClipboard: true,
    palette: true,
    paletteFiles: true,
    clipboardHistory: true,
    clipboardKeepOnDisk: true,
    clipboardAi: true,
    transfer: true,
    windows: true,
    workspaces: true,
    focus: true,
    routines: true,
  },
  memory: { enabled: true, useWithCloud: true, learn: true, suggestions: true },
  workflows: { enabled: true, history: true, offers: true },
  doctor: { enabled: true, history: true, remember: true },
  voice: { pushToTalk: true, bargeIn: true },
  privacy: { keepConversation: true },
};

/** Walks every tab, photographing each page, and gives the long lines of the pages that have any. */
async function longPerTab(page: Page, suffix = ''): Promise<Record<string, string[]>> {
  await page.setViewportSize({ width: 1000, height: 2200 });
  const long: Record<string, string[]> = {};
  const tabs = await page.getByRole('tab').allInnerTexts();
  expect(tabs.length).toBeGreaterThan(10);
  for (const tab of tabs) {
    await page.getByRole('tab', { name: tab, exact: true }).click();
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    const name = `settings-${tab.toLowerCase().replace(/[^a-z]+/g, '-')}${suffix && `-${suffix}`}`;
    const found = await capture(page, name);
    if (found.length > 0) long[tab] = found;
  }
  return long;
}

test('the settings pages are short and photographed', async () => {
  test.setTimeout(240_000);
  mkdirSync(shots, { recursive: true });
  const launched = await launchApp();
  try {
    const page = await openSettings(launched.app);
    expect(await longPerTab(page)).toEqual({});
  } finally {
    await launched.close();
  }
});

test('the settings pages stay short with every feature switched on', async () => {
  test.setTimeout(240_000);
  mkdirSync(shots, { recursive: true });
  const launched = await launchApp({ settings: EVERYTHING });
  try {
    const page = await openSettings(launched.app);
    expect(await longPerTab(page, 'on')).toEqual({});
  } finally {
    await launched.close();
  }
});

test('the picture windows are short and photographed', async () => {
  test.setTimeout(240_000);
  mkdirSync(shots, { recursive: true });
  const launched = await launchApp();
  try {
    const picture = await renderScreen(launched.app, [
      { id: 'title', text: 'A picture to work on', x: 120, baseline: 240, size: 64, bold: true },
    ]);
    const png = Buffer.from(picture.png, 'base64');
    await launched.app.evaluate(
      async (_electron, args) => {
        const hooks = (
          globalThis as unknown as {
            __beekeeper: {
              features: {
                studio: {
                  openImage: (
                    png: Buffer,
                    size: { width: number; height: number },
                    source: string,
                  ) => Promise<void>;
                };
              };
            };
          }
        ).__beekeeper;
        const data = Buffer.from(args.png, 'base64');
        await hooks.features.studio.openImage(data, args.size, 'ui');
      },
      { png: picture.png, size: { width: png.readUInt32BE(16), height: png.readUInt32BE(20) } },
    );
    const studio = await pageFor(launched.app, 'studio');
    await expect(studio.getByRole('button', { name: /Copy/ }).first()).toBeVisible();
    expect(await capture(studio, 'studio')).toEqual([]);

    const circle = await openCircleWithScreen(launched.app, picture);
    const title = picture.boxes['title'];
    if (!title) throw new Error('missing title box');
    await lassoAround(circle, title);
    await expect(circle.getByTestId('circle-selection')).toBeVisible({ timeout: 30_000 });
    expect(await capture(circle, 'circle')).toEqual([]);
    for (const name of ['studio', 'circle']) {
      expect(existsSync(join(shots, `${name}.png`))).toBe(true);
    }
  } finally {
    await launched.close();
  }
});

test('the first-run screens are short and photographed', async () => {
  test.setTimeout(180_000);
  mkdirSync(shots, { recursive: true });
  const launched = await launchApp({ settings: { onboarding: { completed: false } } });
  try {
    const page = await pageFor(launched.app, 'onboarding');
    const heading = page.getByRole('heading', { level: 1 });
    await expect(heading).toBeVisible();
    const long: Record<string, string[]> = {};
    const step = async (name: string, button?: string): Promise<void> => {
      const found = await capture(page, `first-run-${name}`);
      if (found.length > 0) long[name] = found;
      if (button === undefined) return;
      const before = await heading.innerText();
      // The wizard ignores a repeated activation for 450 ms.
      await page.waitForTimeout(500);
      await page.getByRole('button', { name: button }).click();
      await expect(heading).not.toHaveText(before);
    };
    await step('1-welcome', 'Get started');
    await step('2-language', 'Skip for now');
    await step('3-microphone', 'Skip for now');
    await step('4-hotkeys', 'Continue');
    await step('5-done');
    expect(long).toEqual({});
  } finally {
    await launched.close();
  }
});
