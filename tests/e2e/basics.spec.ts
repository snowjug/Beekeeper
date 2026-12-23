import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import {
  expect,
  launchApp,
  openAssistant,
  pageFor,
  projectRoot,
  speechWav,
  test,
  type Launched,
} from './fixtures';

/**
 * The everyday commands, typed and spoken, each checked by what it did to Windows (a process, the volume, the brightness, a file, a browser), never by what the app says.
 * The test machine may have no sound device, no screen that dims and no battery: such a check goes as far as the machine lets it, and says why it stops.
 */

/** Silence before the words of a spoken command, for a busy machine (see voice.spec.ts). */
const LEAD_MS = 2000;

const POWERSHELL = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass'];

interface Reply {
  ok: boolean;
  data?: unknown;
  message?: string;
}

/** Runs one of the app's own helper scripts from the test, as an outside reader of the machine. */
function helper(script: string, args: readonly string[] = []): Reply {
  const out = execFileSync(
    'powershell.exe',
    [...POWERSHELL, '-File', join(projectRoot, 'resources', 'scripts', `${script}.ps1`), ...args],
    { encoding: 'utf8', windowsHide: true, timeout: 60_000 },
  );
  const line = out
    .split(/\r?\n/)
    .filter((part) => part.startsWith('{'))
    .at(-1);
  return JSON.parse(line ?? '{"ok":false,"message":"no reply"}') as Reply;
}

function pidsOf(image: string): number[] {
  const out = execFileSync('tasklist.exe', ['/FI', `IMAGENAME eq ${image}`, '/FO', 'CSV', '/NH'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  return out
    .split(/\r?\n/)
    .map((line) => Number(line.split('","')[1]))
    .filter((pid) => Number.isInteger(pid) && pid > 0);
}

/** The processes whose command line holds `part`: a browser that was given an address has it there. */
function pidsWith(part: string): number[] {
  const out = execFileSync(
    'powershell.exe',
    [
      ...POWERSHELL,
      '-Command',
      `Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -like '*${part}*' } | ForEach-Object { $_.ProcessId }`,
    ],
    { encoding: 'utf8', windowsHide: true, timeout: 60_000 },
  );
  return out
    .split(/\r?\n/)
    .map(Number)
    .filter((pid) => pid > 0);
}

function end(pids: readonly number[]): void {
  for (const pid of pids) {
    try {
      execFileSync('taskkill.exe', ['/F', '/T', '/PID', String(pid)], { windowsHide: true });
    } catch {
      // Ended by itself meanwhile.
    }
  }
}

function powershell(command: string): string {
  return execFileSync('powershell.exe', [...POWERSHELL, '-Command', command], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 60_000,
  }).trim();
}

const EXPLORER_WINDOWS = '(New-Object -ComObject Shell.Application).Windows()';

/** The folders that the windows of Explorer show. */
const shownFolders = (): string[] =>
  powershell(
    `${EXPLORER_WINDOWS} | ForEach-Object { try { $_.Document.Folder.Self.Path } catch {} }`,
  )
    .split(/\r?\n/)
    .map((path) => path.trim().toLowerCase());

async function ask(launched: Launched, text: string): Promise<Page> {
  const page = await openAssistant(launched.app);
  const input = page.getByRole('textbox', { name: 'Ask Beekeeper' });
  await input.fill(text);
  await input.press('Enter');
  return page;
}

/** Waits for the effect, and says what the bar showed when it does not come. */
async function effect(
  launched: Launched,
  came: () => boolean | Promise<boolean>,
  timeout = 45_000,
): Promise<void> {
  try {
    await expect.poll(came, { timeout }).toBe(true);
  } catch {
    const page = await pageFor(launched.app, 'assistant');
    const shown = await page.locator('body').innerText();
    throw new Error(`The effect did not come. The bar showed: ${shown.replace(/\s+/g, ' ')}`);
  }
}

interface Fired {
  type: string;
  label: string;
}

async function watchFires(launched: Launched): Promise<() => Promise<Fired[]>> {
  await launched.app.evaluate(() => {
    const world = globalThis as unknown as {
      __beekeeper: { ctx: { timers: { onFire: (listener: (record: Fired) => void) => void } } };
      __fired: Fired[];
    };
    world.__fired = [];
    world.__beekeeper.ctx.timers.onFire((record) => world.__fired.push(record));
  });
  return () => launched.app.evaluate(() => (globalThis as unknown as { __fired: Fired[] }).__fired);
}

/** The next minute that is far enough off for the request to be asked first, as one would say it ("14:05"). */
function soon(): string {
  const at = new Date(Date.now() + (new Date().getSeconds() > 40 ? 2 : 1) * 60_000);
  return `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
}

async function screenshotFiles(launched: Launched): Promise<() => string[]> {
  const pictures = await launched.app.evaluate(({ app }) => app.getPath('pictures'));
  const folder = join(pictures, 'Beekeeper');
  return () =>
    existsSync(folder)
      ? readdirSync(folder)
          .filter((name) => name.endsWith('.png'))
          .map((name) => join(folder, name))
      : [];
}

async function newScreenshot(
  launched: Launched,
  list: () => string[],
  before: ReadonlySet<string>,
  keepAs: string,
): Promise<void> {
  const fresh = () => list().filter((file) => !before.has(file));
  await effect(launched, () => fresh().length === 1 && statSync(fresh()[0] ?? '').size > 10_000);
  const [file = ''] = fresh();
  const png = readFileSync(file);
  const screen = await launched.app.evaluate(({ screen }) => {
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    return { width: Math.round(display.size.width * display.scaleFactor) };
  });
  expect(png.readUInt32BE(16)).toBe(screen.width);
  mkdirSync(join(projectRoot, 'ci-out', 'shots'), { recursive: true });
  copyFileSync(file, join(projectRoot, 'ci-out', 'shots', keepAs));
}

test.describe('everyday commands, typed', () => {
  test.setTimeout(240_000);

  test('opens Notepad and closes it again', async ({ launched }) => {
    const before = pidsOf('notepad.exe');
    try {
      await ask(launched, 'open notepad');
      await effect(launched, () => pidsOf('notepad.exe').length > before.length);
      await ask(launched, 'close notepad');
      await effect(launched, () => pidsOf('notepad.exe').length === 0);
    } finally {
      end(pidsOf('notepad.exe').filter((pid) => !before.includes(pid)));
    }
  });

  test('opens the Downloads folder', async ({ launched }) => {
    const folder = powershell(
      "(New-Object -ComObject Shell.Application).NameSpace('shell:Downloads').Self.Path",
    ).toLowerCase();
    const closeIt = () =>
      powershell(
        `${EXPLORER_WINDOWS} | Where-Object { try { $_.Document.Folder.Self.Path -eq '${folder.replace(/'/g, "''")}' } catch { $false } } | ForEach-Object { $_.Quit() }`,
      );
    closeIt();
    await expect.poll(() => shownFolders().includes(folder), { timeout: 20_000 }).toBe(false);
    try {
      await ask(launched, 'open downloads');
      await effect(launched, () => shownFolders().includes(folder));
    } finally {
      closeIt();
    }
  });

  test('sets, raises, mutes and unmutes the volume', async ({ launched }) => {
    const start = helper('audio', ['-Action', 'get']);
    if (!start.ok) {
      const page = await ask(launched, 'set volume to 30');
      await expect(page.locator('[data-card-kind="status"]', { hasText: /audio/i })).toBeVisible();
      test.skip(true, `No sound device on this machine: ${start.message ?? ''}`);
    }
    const level = () =>
      helper('audio', ['-Action', 'get']).data as { percent: number; muted: boolean };
    await ask(launched, 'set volume to 30');
    await effect(launched, () => level().percent === 30);
    await ask(launched, 'volume up');
    await effect(launched, () => level().percent > 30);
    await ask(launched, 'mute');
    await effect(launched, () => level().muted);
    await ask(launched, 'unmute');
    await effect(launched, () => !level().muted);
  });

  test('sets the brightness', async ({ launched }) => {
    const start = helper('brightness', ['-Action', 'get']);
    const now = start.data as { supported: boolean; percent: number | null } | undefined;
    if (!start.ok || now?.supported !== true) {
      const page = await ask(launched, 'set brightness to 40');
      await expect(
        page.locator('[data-card-kind="status"]', { hasText: /brightness/i }),
      ).toBeVisible();
      test.skip(true, 'This screen has no software brightness');
    }
    const level = () =>
      (helper('brightness', ['-Action', 'get']).data as { percent: number }).percent;
    try {
      await ask(launched, 'set brightness to 40');
      await effect(launched, () => level() === 40);
    } finally {
      helper('brightness', ['-Action', 'set', '-Percent', String(now?.percent ?? 50)]);
    }
  });

  test('takes a screenshot of the whole screen into Pictures', async ({ launched }) => {
    const list = await screenshotFiles(launched);
    const before = new Set(list());
    await ask(launched, 'take a screenshot');
    await newScreenshot(launched, list, before, 'basics-screenshot.png');
  });

  test('fires a reminder and an alarm', async ({ launched }) => {
    const fired = await watchFires(launched);
    await ask(launched, 'remind me in 3 seconds to stretch');
    await effect(launched, async () =>
      (await fired()).some((record) => record.type === 'reminder' && /stretch/.test(record.label)),
    );
    await ask(launched, `set an alarm for ${soon()}`);
    await effect(
      launched,
      async () => (await fired()).some((record) => record.type === 'alarm'),
      180_000,
    );
  });

  test('keeps a note and shows it', async ({ launched }) => {
    await ask(launched, 'take a note buy oat milk');
    const file = join(launched.userData, 'notes.json');
    await effect(
      launched,
      () => existsSync(file) && readFileSync(file, 'utf8').includes('buy oat milk'),
    );
    const page = await ask(launched, 'show my notes');
    await expect(page.locator('[data-card-kind="notes"]')).toContainText('buy oat milk');
  });

  test('says the weather of a place', async ({ launched }) => {
    const page = await ask(launched, "what's the weather in London");
    await expect(page.locator('[data-card-kind="weather"]')).toContainText(/°/, {
      timeout: 45_000,
    });
  });

  test('says how the battery is, as Windows has it', async ({ launched }) => {
    const battery = helper('battery').data as { hasBattery: boolean; percent?: number };
    const page = await ask(launched, 'battery status');
    const card = page.locator('[data-card-kind="battery"]');
    await expect(card).toContainText(
      battery.hasBattery ? `${battery.percent ?? ''}%` : /no battery|doesn't have a battery/i,
    );
  });

  for (const [request, address] of [
    ['search the web for beekeeper smoke test', 'q=beekeeper'],
    ['play lofi beats on youtube', 'youtube.com/results?search_query=lofi'],
  ] as const) {
    test(`opens the browser for "${request}"`, async ({ launched }) => {
      const before = pidsWith(address);
      try {
        await ask(launched, request);
        await effect(launched, () => pidsWith(address).some((pid) => !before.includes(pid)));
      } finally {
        // The browser was started for this address: its process tree goes with it.
        end(pidsWith(address).filter((pid) => !before.includes(pid)));
      }
    });
  }
});

test.describe('everyday commands, spoken', () => {
  test.setTimeout(240_000);
  test.describe.configure({ retries: 1 });

  async function speak(words: string): Promise<Launched> {
    return launchApp({ model: true, fakeMic: speechWav(words, LEAD_MS) });
  }

  test('"open notepad" opens it, "close notepad" closes it', async () => {
    const before = pidsOf('notepad.exe');
    const opening = await speak('open notepad');
    try {
      await openAssistant(opening.app, { listen: true });
      await effect(opening, () => pidsOf('notepad.exe').length > before.length, 90_000);
    } finally {
      await opening.close();
    }
    const closing = await speak('close notepad');
    try {
      await openAssistant(closing.app, { listen: true });
      await effect(closing, () => pidsOf('notepad.exe').length === 0, 90_000);
    } finally {
      await closing.close();
      end(pidsOf('notepad.exe').filter((pid) => !before.includes(pid)));
    }
  });

  test('"set a timer for five seconds" rings', async () => {
    const launched = await speak('set a timer for five seconds');
    try {
      const fired = await watchFires(launched);
      await openAssistant(launched.app, { listen: true });
      await effect(launched, async () => (await fired()).some((r) => r.type === 'timer'), 90_000);
    } finally {
      await launched.close();
    }
  });

  test('with no voice model yet, listening offers the download', async () => {
    const launched = await launchApp({ fakeMic: speechWav('what time is it', LEAD_MS) });
    try {
      const page = await openAssistant(launched.app, { listen: true });
      await expect(page.getByRole('button', { name: 'Download' })).toBeVisible({ timeout: 30_000 });
    } finally {
      await launched.close();
    }
  });

  test('"take a screenshot" saves one', async () => {
    const launched = await speak('take a screenshot');
    try {
      const list = await screenshotFiles(launched);
      const before = new Set(list());
      await openAssistant(launched.app, { listen: true });
      await newScreenshot(launched, list, before, 'basics-spoken-screenshot.png');
    } finally {
      await launched.close();
    }
  });
});
