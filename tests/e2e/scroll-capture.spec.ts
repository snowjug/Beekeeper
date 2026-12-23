/**
 * Capture Studio's scroll capture on real windows of this PC: Edge with a sticky header and a fixed footer, and Notepad.
 * The long pictures go to ci-out/shots/ to be looked at; what they read (OCR) holds every numbered row once, in order.
 */
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import type { ElectronApplication } from '@playwright/test';
import { expect, launchApp, pageFor, projectRoot, test } from './fixtures';

const run = promisify(execFile);
const SHOTS = join(projectRoot, 'ci-out', 'shots');
const WORDS = [
  'amber',
  'bright',
  'cedar',
  'delta',
  'ember',
  'falcon',
  'granite',
  'harbor',
  'island',
  'juniper',
  'kettle',
  'lantern',
  'meadow',
];

const row = (at: number, of: number): string =>
  `Row ${String(at).padStart(3, '0')} of ${of}: ${WORDS[at % WORDS.length]} ${WORDS[(at * 7) % WORDS.length]} ${(at * 7919) % 1000}`;

interface Hooks {
  __beekeeper: {
    features: { studio: { capture: (source: string) => Promise<void> } };
    captureStats: () => Promise<unknown>;
    captureRegion: (path: string) => Promise<void>;
    ocr: { recognize: (image: Buffer) => Promise<{ text: string }> };
  };
}

async function screenCanBeCaptured(app: ElectronApplication): Promise<boolean> {
  return app.evaluate(async () => {
    try {
      await (globalThis as unknown as Hooks).__beekeeper.captureStats();
      return true;
    } catch {
      return false;
    }
  });
}

/** A query of the processes of an image whose window's title matches `title`; it does not fail where there is none. */
const processes = (image: string, title: string): string =>
  `Get-Process | Where-Object { $_.ProcessName -eq '${image}' -and $_.MainWindowTitle -like '${title}' }`;

/** How many processes of this image show a window whose title holds `title`. */
async function windowsOf(image: string, title: string): Promise<number> {
  const script = `(${processes(image, `*${title}*`)} | Measure-Object).Count`;
  return Number((await run('powershell.exe', ['-NoProfile', '-Command', script])).stdout.trim());
}

/** Waits until a process of this image shows a window whose title holds `title`. */
async function windowShown(image: string, title: string): Promise<void> {
  await expect
    .poll(() => windowsOf(image, title), { timeout: 45_000, intervals: [1000] })
    .toBeGreaterThan(0);
  // Its content is drawn a moment after the window is there.
  await new Promise((done) => setTimeout(done, 2500));
}

/** Notepad with a file, started by a command line of the test's own, which ends it and no other Notepad. */
function openNotepad(file: string, how: '/max' | '/min'): ChildProcess {
  // Nothing of the test's pipes is handed on: a Notepad that keeps one would keep the test waiting.
  return spawn('cmd.exe', ['/d', '/c', 'start', '', '/wait', how, 'notepad.exe', file], {
    stdio: 'ignore',
  });
}

/** The processes of Notepad that show a window whose title matches `title`, by their numbers. */
async function notepads(title = '*'): Promise<string[]> {
  const script = `${processes('notepad', title)} | ForEach-Object { $_.Id }`;
  const { stdout } = await run('powershell.exe', ['-NoProfile', '-Command', script]);
  return stdout.split(/\s+/).filter(Boolean);
}

/**
 * Closes the Notepad windows whose title holds `title`, as their close button does, never by force: the Notepad of the
 * store starts outside the test's command lines and may hold the user's tabs too, which a close keeps.
 */
async function closeNotepads(title: string): Promise<void> {
  const script = `${processes('notepad', `*${title}*`)} | ForEach-Object { [void]$_.CloseMainWindow() }`;
  await run('powershell.exe', ['-NoProfile', '-Command', script]).catch(() => undefined);
}

/** Sets the size of Notepad's writing, in tenths of a point; gives back how to put back what the user had. */
async function notepadFontSize(size: number): Promise<() => Promise<unknown>> {
  const value = ['HKCU\\Software\\Microsoft\\Notepad', '/v', 'iPointSize'];
  const set = (to: string) => run('reg', ['add', ...value, '/t', 'REG_DWORD', '/d', to, '/f']);
  const had = await run('reg', ['query', ...value])
    .then(({ stdout }) => /REG_DWORD\s+(0x[0-9a-f]+)/i.exec(stdout)?.[1])
    .catch(() => undefined);
  await set(String(size));
  return () => (had ? set(had) : run('reg', ['delete', ...value, '/f']));
}

/** Takes a screenshot, presses "Scroll capture" in the Studio and gives the long picture that was saved. */
async function scrollCapture(
  app: ElectronApplication,
  folder: string,
  name: string,
): Promise<Buffer> {
  mkdirSync(SHOTS, { recursive: true });
  await app.evaluate(async () => {
    await (globalThis as unknown as Hooks).__beekeeper.features.studio.capture('hotkey');
  });
  const studio = await pageFor(app, 'studio');
  await expect(studio.getByRole('dialog', { name: 'Capture Studio' })).toBeVisible();
  await expect.poll(() => readdirSync(folder).length).toBe(1);
  const [screenshot] = readdirSync(folder);
  await studio.getByRole('button', { name: 'Scroll capture' }).click();
  // The long picture is saved as a second file once the window was scrolled to its end.
  await expect
    .poll(() => readdirSync(folder).length, { timeout: 150_000, intervals: [1000] })
    .toBe(2);
  const long = readdirSync(folder).find((file) => file !== screenshot)!;
  await expect.poll(() => statSync(join(folder, long)).size).toBeGreaterThan(0);
  copyFileSync(join(folder, long), join(SHOTS, `scroll-${name}.png`));
  await expect(studio.getByTestId('studio-tall')).toBeVisible();
  return readFileSync(join(folder, long));
}

/**
 * Runs `check`; where it fails, keeps in ci-out/shots what was taken and what the screen shows, so that the next run's
 * pictures say why. A picture that passes leaves only the long one there.
 */
async function withPicturesOfFailure(
  app: ElectronApplication,
  folder: string,
  name: string,
  check: () => Promise<void>,
): Promise<void> {
  try {
    await check();
  } catch (error) {
    const to = (what: string) =>
      join(SHOTS, `scroll-${name}-failed-${test.info().retry}-${what}.png`);
    mkdirSync(SHOTS, { recursive: true });
    if (existsSync(folder)) {
      readdirSync(folder).forEach((file, at) =>
        copyFileSync(join(folder, file), to(`taken-${at}`)),
      );
    }
    await app
      .evaluate(
        (_electron, path) => (globalThis as unknown as Hooks).__beekeeper.captureRegion(path),
        to('screen'),
      )
      .catch(() => undefined);
    throw error;
  }
}

/** The row numbers that the picture reads, top to bottom. */
async function rowsRead(
  app: ElectronApplication,
  png: Buffer,
): Promise<{ numbers: number[]; text: string }> {
  const text = await app.evaluate(
    async (_electron, image) =>
      (
        await (globalThis as unknown as Hooks).__beekeeper.ocr.recognize(
          Buffer.from(image, 'base64'),
        )
      ).text,
    png.toString('base64'),
  );
  return {
    numbers: [...text.matchAll(/R[o0]w\s*(\d{3})\b/g)].map((match) => Number(match[1])),
    text,
  };
}

/** The longest strictly increasing run of numbers that can be picked out, in order. */
function increasing(numbers: readonly number[]): number {
  const tails: number[] = [];
  for (const value of numbers) {
    let at = tails.findIndex((tail) => tail >= value);
    if (at < 0) at = tails.length;
    tails[at] = value;
  }
  return tails.length;
}

/** Every row once, in order: a row or two may be misread by OCR, but no part is read twice or left out. */
function expectEveryRow(numbers: readonly number[], count: number): void {
  expect(increasing(numbers), numbers.join(' ')).toBeGreaterThanOrEqual(count - 3);
  expect(numbers.length - increasing(numbers), numbers.join(' ')).toBeLessThanOrEqual(2);
  expect(numbers.length).toBeLessThanOrEqual(count);
}

/** Ends a program that this test started, with what it started; never another one of the same name. */
function kill(child: ChildProcess): Promise<unknown> {
  // One that has ended may have left its number to another program.
  if (child.pid === undefined || child.exitCode !== null) return Promise.resolve();
  return run('taskkill', ['/PID', String(child.pid), '/T', '/F']).catch(() => undefined);
}

test.describe('Capture Studio: scroll capture', () => {
  test.skip(process.platform !== 'win32', 'Scrolls real windows of Windows');
  test.setTimeout(300_000);

  test('takes the whole of a web page with a sticky header and a fixed footer', async () => {
    const edge = [process.env['ProgramFiles(x86)'], process.env['ProgramFiles']]
      .filter((root): root is string => root !== undefined)
      .map((root) => join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'))
      .find((path) => existsSync(path));
    test.skip(!edge, 'Microsoft Edge is not installed');
    const work = mkdtempSync(join(tmpdir(), 'beekeeper-scroll-'));
    const rows = 120;
    const page = join(work, 'page.html');
    writeFileSync(
      page,
      `<!doctype html><title>Beekeeper scroll test</title><style>
        body { margin: 0; font: 20px/34px Segoe UI, sans-serif; background: #fff; color: #111 }
        header { position: sticky; top: 0; background: #1f2937; color: #fff; padding: 14px 24px; font-size: 24px }
        footer { position: fixed; bottom: 0; left: 0; right: 0; background: #374151; color: #fff; padding: 8px 24px }
        main { padding: 12px 24px 60px }
      </style><header>Quarterly report</header><main>${Array.from({ length: rows }, (_, at) => `<div>${row(at + 1, rows)}</div>`).join('')}<p>The end of the report</p></main><footer>Cookie notice</footer>`,
    );
    const launched = await launchApp({
      settings: {
        capture: {
          saveFolder: join(work, 'shots'),
          autoSave: true,
          autoCopy: false,
          shutterSound: false,
        },
      },
    });
    let browser: ChildProcess | undefined;
    try {
      const { app } = launched;
      await pageFor(app, 'assistant');
      test.skip(!(await screenCanBeCaptured(app)), 'This session cannot capture the screen');
      mkdirSync(join(work, 'shots'), { recursive: true });
      browser = spawn(
        edge!,
        [
          `--app=${pathToFileURL(page).href}`,
          `--user-data-dir=${join(work, 'profile')}`,
          '--no-first-run',
          '--no-default-browser-check',
          '--start-maximized',
        ],
        { stdio: 'ignore' },
      );
      await withPicturesOfFailure(app, join(work, 'shots'), 'edge', async () => {
        await windowShown('msedge', 'Beekeeper scroll test');
        const png = await scrollCapture(app, join(work, 'shots'), 'edge');
        const { numbers, text } = await rowsRead(app, png);
        expectEveryRow(numbers, rows);
        // Header 62, 12 above the rows, 34 a row, the last words with their margins 74, 60 below; and the title bar.
        const document = 62 + 12 + rows * 34 + 74 + 60;
        const height = png.readUInt32BE(20);
        expect(height).toBeGreaterThanOrEqual(document);
        expect(height).toBeLessThanOrEqual(document + 60);
        // The header once (a second one would show as extra height too).
        expect(text.match(/Quarterly report/g)?.length ?? 0).toBeLessThanOrEqual(1);
        expect(text).toContain('The end of the report');
      });
    } finally {
      if (browser) await kill(browser);
      await launched.close();
      rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
    }
  });

  test('takes the whole of a text file in Notepad', async () => {
    const work = mkdtempSync(join(tmpdir(), 'beekeeper-scroll-'));
    const rows = 150;
    // A name that no file of the user's has: only what shows it is closed at the end.
    const notes = `beekeeper-scroll-notes-${randomBytes(4).toString('hex')}`;
    const file = join(work, `${notes}.txt`);
    writeFileSync(file, Array.from({ length: rows }, (_, at) => row(at + 1, rows)).join('\r\n'));
    // Notes of the user, open already, under a name that looks like the test's.
    const other = join(work, 'beekeeper-work-notes.txt');
    writeFileSync(other, 'Notes of the user, open already.');
    // Writing that OCR reads well (the classic Notepad takes its font from here).
    const putFontBack = await notepadFontSize(180);
    try {
      const launched = await launchApp({
        settings: {
          capture: {
            saveFolder: join(work, 'shots'),
            autoSave: true,
            autoCopy: false,
            shutterSound: false,
          },
        },
      });
      let bystander: ChildProcess | undefined;
      let editor: ChildProcess | undefined;
      /** Ends what the test opened to be scrolled: its own command line and the windows that show its file. */
      const closeOurs = async (): Promise<void> => {
        if (editor) await kill(editor);
        editor = undefined;
        await closeNotepads(notes);
      };
      try {
        const { app } = launched;
        await pageFor(app, 'assistant');
        test.skip(!(await screenCanBeCaptured(app)), 'This session cannot capture the screen');
        mkdirSync(join(work, 'shots'), { recursive: true });
        await withPicturesOfFailure(app, join(work, 'shots'), 'notepad', async () => {
          bystander = openNotepad(other, '/min');
          await windowShown('notepad', 'beekeeper-work-notes');
          // The process that shows the user's notes: it must outlive the test's cleanup.
          const [theirs] = await notepads('*beekeeper-work-notes*');
          editor = openNotepad(file, '/max');
          await windowShown('notepad', notes);
          const png = await scrollCapture(app, join(work, 'shots'), 'notepad');
          const { numbers } = await rowsRead(app, png);
          expectEveryRow(numbers, rows);
          await closeOurs();
          expect(await notepads()).toContain(theirs);
        });
      } finally {
        await closeOurs();
        if (bystander) await kill(bystander);
        await launched.close();
      }
    } finally {
      // The user's font again, also when the application did not start or did not close.
      await putFontBack();
      rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
    }
  });
});
