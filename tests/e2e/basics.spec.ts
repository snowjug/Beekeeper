import { execFileSync, spawn } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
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

// Filtered, not named: PowerShell fails a command that names a process that is not running.
const BROWSERS =
  "Get-Process | Where-Object { 'msedge','chrome','firefox' -contains $_.ProcessName }";

/** The browsers that show a window. */
const browserWindows = (): number[] =>
  powershell(`${BROWSERS} | Where-Object { $_.MainWindowHandle -ne 0 } | ForEach-Object { $_.Id }`)
    .split(/\r?\n/)
    .map(Number)
    .filter((pid) => pid > 0);

const closeBrowsers = (): void => {
  powershell(`${BROWSERS} | Stop-Process -Force -ErrorAction SilentlyContinue; exit 0`);
};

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

/** The windows of Explorer: the handle of each, and the folder that it shows. */
const explorerWindows = (): Array<{ handle: string; folder: string }> =>
  powershell(
    `${EXPLORER_WINDOWS} | ForEach-Object { try { "$($_.HWND)|$($_.Document.Folder.Self.Path)" } catch {} }`,
  )
    .split(/\r?\n/)
    .map((line) => {
      const [handle = '', folder = ''] = line.trim().split('|');
      return { handle, folder: folder.toLowerCase() };
    })
    .filter((window) => window.handle !== '');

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

/** Whether the bar shows a status card that says this. */
const showsStatus = (page: Page, says: RegExp) => async (): Promise<boolean> =>
  (await page.locator('[data-card-kind="status"]', { hasText: says }).count()) > 0;

/** Asks (`request`) and waits for the browser: the address it was given, and a window of it. */
async function opensBrowserAt(
  launched: Launched,
  address: string,
  request: () => Promise<unknown>,
): Promise<void> {
  await launched.app.evaluate(({ shell }) => {
    const world = globalThis as unknown as { __opened: string[] };
    world.__opened = [];
    const real = shell.openExternal.bind(shell);
    shell.openExternal = (url, options) => {
      world.__opened.push(url);
      return real(url, options);
    };
  });
  await request();
  await effect(
    launched,
    async () => {
      const asked = await launched.app.evaluate(
        () => (globalThis as unknown as { __opened: string[] }).__opened,
      );
      return asked.some((url) => url.startsWith(address));
    },
    90_000,
  );
  await effect(launched, () => browserWindows().length > 0);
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

  test('opens Notepad on a first run, with nothing set up yet', async () => {
    // A folder of its own with no settings file: the first run, with onboarding open.
    const userData = mkdtempSync(join(tmpdir(), 'beekeeper-first-run-'));
    const before = pidsOf('notepad.exe');
    const opened = () => pidsOf('notepad.exe').filter((pid) => !before.includes(pid));
    const launched = await launchApp({ userData });
    try {
      await pageFor(launched.app, 'onboarding');
      await ask(launched, 'open notepad');
      await effect(launched, () => opened().length > 0);
    } finally {
      end(opened());
      await launched.close();
      rmSync(userData, { recursive: true, force: true });
    }
  });

  test('opens the Downloads folder', async ({ launched }) => {
    const folder = powershell(
      "(New-Object -ComObject Shell.Application).NameSpace('shell:Downloads').Self.Path",
    ).toLowerCase();
    const before = new Set(explorerWindows().map((window) => window.handle));
    const opened = () =>
      explorerWindows().filter((window) => !before.has(window.handle) && window.folder === folder);
    try {
      await ask(launched, 'open downloads');
      await effect(launched, () => opened().length > 0);
    } finally {
      // Only the windows that the command opened are closed.
      for (const { handle } of opened()) {
        powershell(
          `${EXPLORER_WINDOWS} | Where-Object { $_.HWND -eq ${Number(handle)} } | ForEach-Object { $_.Quit() }`,
        );
      }
    }
  });

  test('closes its own settings window that it opened', async ({ launched }) => {
    const open = () =>
      launched.app.evaluate(
        ({ BrowserWindow }) =>
          BrowserWindow.getAllWindows().filter((window) =>
            window.webContents.getURL().includes('/settings/index.html'),
          ).length,
      );
    await ask(launched, 'open settings');
    await effect(launched, async () => (await open()) === 1);
    await ask(launched, 'close settings');
    await effect(launched, async () => (await open()) === 0);
  });

  test('closes a minimized Windows Settings', async ({ launched }) => {
    // Its window is Windows' frame around the app, which a minimized app leaves.
    const user32 = `Add-Type -Namespace Test -Name User32 -MemberDefinition '[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern System.IntPtr FindWindow(string c, string n); [DllImport("user32.dll")] public static extern bool ShowWindow(System.IntPtr h, int command);'`;
    const frame = "[Test.User32]::FindWindow('ApplicationFrameWindow', 'Settings').ToInt64()";
    const shown = () => Number(powershell(`${user32}; ${frame}`)) !== 0;
    try {
      await ask(launched, 'open windows settings');
      await effect(launched, shown);
      // Minimized (6), and given the time to leave its frame.
      powershell(
        `${user32}; [Test.User32]::ShowWindow([System.IntPtr]${frame}, 6) | Out-Null; Start-Sleep -Seconds 3`,
      );
      await ask(launched, 'close windows settings');
      await effect(launched, () => !shown());
    } finally {
      powershell(
        'Get-Process | Where-Object ProcessName -eq SystemSettings | Stop-Process -Force -ErrorAction SilentlyContinue; exit 0',
      );
    }
  });

  test('sets, raises, mutes and unmutes the volume', async ({ launched }) => {
    const start = helper('audio', ['-Action', 'get']);
    if (!start.ok) {
      const page = await ask(launched, 'set volume to 30');
      await expect(
        page.locator('[data-card-kind="status"]', { hasText: /no audio output/i }),
      ).toBeVisible();
      test.skip(true, `No sound device on this machine: ${start.message ?? ''}`);
    }
    const level = () =>
      helper('audio', ['-Action', 'get']).data as { percent: number; muted: boolean };
    // From another level, so that only the command can bring it to thirty.
    helper('audio', ['-Action', 'set', '-Percent', '60']);
    try {
      await ask(launched, 'set volume to 30');
      await effect(launched, () => level().percent === 30);
      await ask(launched, 'volume up');
      await effect(launched, () => level().percent > 30);
      await ask(launched, 'mute');
      await effect(launched, () => level().muted);
      await ask(launched, 'unmute');
      await effect(launched, () => !level().muted);
    } finally {
      const { percent } = start.data as { percent: number };
      helper('audio', ['-Action', 'set', '-Percent', String(percent)]);
    }
  });

  test('sets the brightness', async ({ launched }) => {
    const start = helper('brightness', ['-Action', 'get']);
    const now = start.data as { supported: boolean; percent: number | null } | undefined;
    if (!start.ok || now?.supported !== true) {
      const page = await ask(launched, 'set brightness to 40');
      await expect(
        page.locator('[data-card-kind="status"]', { hasText: /can't be changed here/i }),
      ).toBeVisible();
      test.skip(true, 'This screen has no software brightness');
    }
    const level = () =>
      (helper('brightness', ['-Action', 'get']).data as { percent: number }).percent;
    try {
      // From another level, so that only the command can bring it to forty.
      helper('brightness', ['-Action', 'set', '-Percent', '70']);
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
      (await fired()).some((record) => record.type === 'reminder' && /stretch/i.test(record.label)),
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
    ['search the web for beekeeper smoke test', 'https://www.bing.com/search?q=beekeeper'],
    ['play lofi beats on youtube', 'https://www.youtube.com/results?search_query=lofi'],
  ] as const) {
    test(`opens the browser for "${request}"`, async () => {
      // The browsers are closed first, so that the window seen is one that Beekeeper opened.
      test.skip(!process.env['CI'], 'Closes the browsers: the test machine only');
      closeBrowsers();
      // The test hooks otherwise keep the browser shut: a misheard sentence must not open a developer's.
      const launched = await launchApp({ env: { BEEKEEPER_E2E_BROWSER: '1' } });
      try {
        await opensBrowserAt(launched, address, () => ask(launched, request));
      } finally {
        closeBrowsers();
        await launched.close();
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

  test('"open notepad" opens it', async () => {
    const before = pidsOf('notepad.exe');
    const opened = () => pidsOf('notepad.exe').filter((pid) => !before.includes(pid));
    const launched = await speak('open notepad');
    try {
      await openAssistant(launched.app, { listen: true });
      await effect(launched, () => opened().length > 0, 90_000);
    } finally {
      // The Notepad goes first: started by the app, it holds the app's pipes, and the app would not close while it runs.
      end(opened());
      await launched.close();
    }
  });

  test('"close notepad" closes it', async () => {
    spawn('notepad.exe', [], { detached: true, stdio: 'ignore' }).unref();
    await expect.poll(() => pidsOf('notepad.exe').length, { timeout: 20_000 }).toBeGreaterThan(0);
    const launched = await speak('close notepad');
    try {
      await openAssistant(launched.app, { listen: true });
      await effect(launched, () => pidsOf('notepad.exe').length === 0, 90_000);
    } finally {
      end(pidsOf('notepad.exe'));
      await launched.close();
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

  test('"remind me in ten seconds to stretch" reminds', async () => {
    const launched = await speak('remind me in ten seconds to stretch');
    try {
      const fired = await watchFires(launched);
      await openAssistant(launched.app, { listen: true });
      await effect(
        launched,
        async () => (await fired()).some((r) => r.type === 'reminder' && /stretch/i.test(r.label)),
        90_000,
      );
    } finally {
      await launched.close();
    }
  });

  test('"set an alarm in one minute" rings', async () => {
    const launched = await speak('set an alarm in one minute');
    try {
      const fired = await watchFires(launched);
      await openAssistant(launched.app, { listen: true });
      await effect(launched, async () => (await fired()).some((r) => r.type === 'alarm'), 150_000);
    } finally {
      await launched.close();
    }
  });

  test('"take a note water the plants" keeps it', async () => {
    const launched = await speak('take a note water the plants');
    try {
      await openAssistant(launched.app, { listen: true });
      const file = join(launched.userData, 'notes.json');
      await effect(
        launched,
        () => existsSync(file) && /water the plants/i.test(readFileSync(file, 'utf8')),
        90_000,
      );
    } finally {
      await launched.close();
    }
  });

  test('"what\'s the weather in London" says it', async () => {
    const launched = await speak("what's the weather in London");
    try {
      const page = await openAssistant(launched.app, { listen: true });
      await expect(page.locator('[data-card-kind="weather"]')).toContainText(/°/, {
        timeout: 90_000,
      });
    } finally {
      await launched.close();
    }
  });

  test('"battery status" says it as Windows has it', async () => {
    const battery = helper('battery').data as { hasBattery: boolean; percent?: number };
    const launched = await speak('battery status');
    try {
      const page = await openAssistant(launched.app, { listen: true });
      await expect(page.locator('[data-card-kind="battery"]')).toContainText(
        battery.hasBattery ? `${battery.percent ?? ''}%` : /no battery|doesn't have a battery/i,
        { timeout: 90_000 },
      );
    } finally {
      await launched.close();
    }
  });

  test('"set volume to thirty" sets it', async () => {
    const start = helper('audio', ['-Action', 'get']);
    const level = () => (helper('audio', ['-Action', 'get']).data as { percent: number }).percent;
    // From another level, so that only the words can bring it to thirty.
    if (start.ok) helper('audio', ['-Action', 'set', '-Percent', '60']);
    const launched = await speak('set volume to thirty');
    try {
      const page = await openAssistant(launched.app, { listen: true });
      if (!start.ok) {
        // The volume's own reply: the card that only repeats what was heard would name the volume too.
        await effect(launched, showsStatus(page, /no audio output/i), 90_000);
        test.skip(true, `No sound device on this machine: ${start.message ?? ''}`);
      }
      await effect(launched, () => level() === 30, 90_000);
    } finally {
      await launched.close();
      if (start.ok) {
        const { percent } = start.data as { percent: number };
        helper('audio', ['-Action', 'set', '-Percent', String(percent)]);
      }
    }
  });

  test('"set brightness to forty" sets it', async () => {
    const now = helper('brightness', ['-Action', 'get']).data as
      { supported: boolean; percent: number | null } | undefined;
    if (now?.supported === true) helper('brightness', ['-Action', 'set', '-Percent', '70']);
    const launched = await speak('set brightness to forty');
    try {
      const page = await openAssistant(launched.app, { listen: true });
      if (now?.supported !== true) {
        await effect(launched, showsStatus(page, /can't be changed here/i), 90_000);
        test.skip(true, 'This screen has no software brightness');
      }
      await effect(
        launched,
        () => (helper('brightness', ['-Action', 'get']).data as { percent: number }).percent === 40,
        90_000,
      );
    } finally {
      await launched.close();
      if (now?.supported === true) {
        helper('brightness', ['-Action', 'set', '-Percent', String(now.percent ?? 50)]);
      }
    }
  });

  test('"lock my computer" asks Windows to lock it', async () => {
    // The lock itself is proven typed, in zz-lock.spec.ts, which runs last: here the call to Windows is caught, so that the desktop stays for the other tests.
    const launched = await speak('lock my computer');
    try {
      await launched.app.evaluate(() => {
        const world = globalThis as unknown as {
          __beekeeper: { services: { system: { lockWorkstation: () => Promise<void> } } };
          __locked: number;
        };
        world.__locked = 0;
        world.__beekeeper.services.system.lockWorkstation = () => {
          world.__locked += 1;
          return Promise.resolve();
        };
      });
      await openAssistant(launched.app, { listen: true });
      await effect(
        launched,
        async () =>
          (await launched.app.evaluate(
            () => (globalThis as unknown as { __locked: number }).__locked,
          )) === 1,
        90_000,
      );
    } finally {
      await launched.close();
    }
  });

  for (const [words, address] of [
    ['search the web for cats', 'https://www.bing.com/search?q=cats'],
    ['play jazz music on youtube', 'https://www.youtube.com/results?search_query=jazz'],
  ] as const) {
    test(`"${words}" opens the browser`, async () => {
      test.skip(!process.env['CI'], 'Closes the browsers: the test machine only');
      closeBrowsers();
      const launched = await launchApp({
        model: true,
        fakeMic: speechWav(words, LEAD_MS),
        env: { BEEKEEPER_E2E_BROWSER: '1' },
      });
      try {
        await opensBrowserAt(launched, address, () =>
          openAssistant(launched.app, { listen: true }),
        );
      } finally {
        closeBrowsers();
        await launched.close();
      }
    });
  }
});
