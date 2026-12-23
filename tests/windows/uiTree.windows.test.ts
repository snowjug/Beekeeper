/**
 * The window reader of the app (`createWindowReader`, fed by the helper script `ui-tree.ps1` that `createSystemApi` runs with
 * Windows PowerShell 5.1) reading a window of our own, the throw-away form, through the real UI Automation of Windows. What it
 * must tell is checked, and what it must never tell is checked strictly. Switched on by `npm run verify:windows`.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { asRead } from '@shared/guardian/text';
import type { Logger } from '@shared/logger';
import { SECRET_NAME, type UiWindow } from '@shared/hive/ui';
import { UiReadError, createWindowReader } from '@main/hive/ui/reader';
import { createSystemApi } from '@main/system';
import { lazy } from './support/lazy';
import { observe } from './support/observe';
import { WINDOWS_POWERSHELL, WINDOWS_POWERSHELL_FLAGS } from './support/powershell';
import { createRealProbe, visibleWindows } from './support/probe';
import { problemsOfSecretBox } from './support/redaction';
import { FIXTURE, startThrowawayWindow, type ThrowawayWindow } from './support/throwawayWindow';

const enabled = process.platform === 'win32' && process.env['BEEKEEPER_WINDOWS_VERIFY'] === '1';

describe.skipIf(!enabled)('the providers of the classic controls of Windows', () => {
  // The statements of `ui-tree.ps1` by themselves, with its own C#, so that the run says what Windows answers when they cannot be done: the script reads on without them.
  const script = readFileSync(
    join(process.cwd(), 'resources', 'scripts', 'ui-tree.ps1'),
    'utf8',
  ).replace(/\r\n/g, '\n');
  const source = /\$proxySource = @'\n([\s\S]*?)\n'@\n/.exec(script)?.[1] ?? '';
  const registration = [
    "$ErrorActionPreference = 'Stop'",
    'try {',
    '  Add-Type -AssemblyName UIAutomationClient',
    '  Add-Type -AssemblyName UIAutomationTypes',
    '  Add-Type -AssemblyName UIAutomationClientsideProviders',
    "  $source = @'",
    source,
    "'@",
    '  Add-Type -TypeDefinition $source -ReferencedAssemblies @([System.Windows.Automation.AutomationElement].Assembly.Location, [System.Windows.Automation.ControlType].Assembly.Location, [UIAutomationClientsideProviders.UIAutomationClientSideProviders].Assembly.Location)',
    '  [Beekeeper.UiProxies]::Register()',
    '} catch {',
    '  $_.Exception.ToString()',
    '}',
  ].join('\n');

  it('[VI-10] can be registered, without which a classic box is read as a pane', () => {
    const run = spawnSync(
      WINDOWS_POWERSHELL,
      [
        ...WINDOWS_POWERSHELL_FLAGS,
        '-EncodedCommand',
        Buffer.from(registration, 'utf16le').toString('base64'),
      ],
      { encoding: 'utf8', timeout: 60_000 },
    );
    expect(run.stdout.trim(), `${run.stdout}\n${run.stderr}`).toBe('registered');
  });
});

function recordingLogger(): { logger: Logger; text: () => string } {
  const lines: string[] = [];
  const say =
    (level: string) =>
    (...args: unknown[]) => {
      const words = args.map((arg) =>
        arg instanceof Error
          ? `${arg.name}: ${arg.message}`
          : typeof arg === 'string'
            ? arg
            : JSON.stringify(arg),
      );
      lines.push(`${level}: ${words.join(' ')}`);
    };
  return {
    logger: { debug: say('debug'), info: say('info'), warn: say('warn'), error: say('error') },
    text: () => lines.join('\n'),
  };
}

const describeControls = (ui: UiWindow): string =>
  ui.controls.map((control) => `${control.name} (${control.kind})`).join(', ');

describe.skipIf(!enabled)('the window reader of the app, reading a throw-away window', () => {
  const form = lazy(() => startThrowawayWindow());
  const real = createRealProbe();
  const folders: string[] = [];

  interface Reading {
    shown: ThrowawayWindow;
    ui: UiWindow;
    /** The first read took longer than the limit that the app gives the helper, and the second did not. */
    slow: boolean;
  }

  /** The real chain, as the app wires it: the system api runs the helper, the reader checks and cleans what it says. */
  const reading = lazy<Reading>(async () => {
    const shown = await form.get();
    const windows = await visibleWindows(real);
    const target = windows.find((window) => window.id === shown.handle);
    if (target === undefined) {
      throw new Error(`The probe does not list the throw-away window ${shown.handle}.`);
    }
    const work = mkdtempSync(join(tmpdir(), 'beekeeper-verify-'));
    folders.push(work);
    const { logger, text } = recordingLogger();
    const system = createSystemApi({
      resourcesDir: join(process.cwd(), 'resources'),
      picturesDir: join(work, 'pictures'),
      capture: () => Promise.reject(new Error('These checks take no picture.')),
      logger,
      // A cache of its own: the helper is compiled on this PC as it is on the first start of the app.
      cacheDir: join(work, 'cache'),
    });
    const reader = createWindowReader({
      run: (args, signal) => system.readWindowTree({ ...args }, signal),
      logger,
    });
    const read = (): Promise<UiWindow> =>
      reader.read(
        { id: shown.handle, pid: shown.pid, bounds: target.bounds },
        AbortSignal.timeout(90_000),
      );
    const failed = (error: unknown): Error =>
      new Error(
        `The throw-away window could not be read: ${error instanceof Error ? error.message : String(error)}\nThe helper's log:\n${text()}`,
      );
    try {
      return { shown, ui: await read(), slow: false };
    } catch (first) {
      // The first start on a PC compiles a helper and loads UI Automation, which may take longer than the app waits: once more.
      if (!(first instanceof UiReadError) || first.code !== 'timeout') throw failed(first);
      try {
        return { shown, ui: await read(), slow: true };
      } catch (second) {
        throw failed(second);
      }
    }
  });

  afterAll(async () => {
    await (await form.made())?.stop();
    for (const folder of folders) {
      rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    }
  });

  it('[VI-09, VI-10] reads the window that it was asked for, with its title, and gets into it', async ({
    task,
  }) => {
    const { shown, ui, slow } = await reading.get();
    if (slow) {
      observe(
        task,
        'The first read of the window took longer than the 12 seconds that the app gives the helper, and the second did not: the first use after a start may say that the window took too long.',
      );
    }
    expect(ui.handle).toBe(shown.handle);
    expect(ui.pid).toBe(shown.pid);
    expect(ui.title).toBe(shown.title);
    expect(ui.unreadable, 'Windows did not let the helper read the window').toBe(false);
    // Windows names a process by its file without the extension.
    expect(ui.app?.toLowerCase()).toBe('powershell');
  });

  // A healthy node gives a value for each property that the walk checks for $null (an empty name is the empty text): when this
  // fails, a property that the helper takes for a failed read is one that Windows gives as nothing for a node that is fine.
  it('[VI-10] reads the window whole: no step of the walk failed and no limit was reached', async () => {
    const { ui } = await reading.get();
    expect(
      ui.failed,
      `A step of the walk failed. The controls that were read: ${describeControls(ui)}`,
    ).toBe(false);
    expect(
      ui.truncated,
      `A limit was reached. The controls that were read: ${describeControls(ui)}`,
    ).toBe(false);
  });

  it('[VI-10] lists the button Press me as a button, and the boxes by their names', async () => {
    const { ui } = await reading.get();
    const button = ui.controls.find((control) => control.name === FIXTURE.button.name);
    expect(button, `The controls that were read: ${describeControls(ui)}`).toBeDefined();
    expect(button?.kind).toBe('button');
    expect(button?.enabled).toBe(true);
    const plain = ui.controls.find((control) => control.name === FIXTURE.plainBox.name);
    expect(plain, `The controls that were read: ${describeControls(ui)}`).toBeDefined();
    // A text box of Windows is an edit control to UI Automation (a rich one may be called a document).
    expect(['edit box', 'document']).toContain(plain?.kind);
  });

  it('[VI-10] gives every control a place on the screen with a size above zero', async () => {
    const { ui } = await reading.get();
    expect(ui.controls.length).toBeGreaterThan(0);
    for (const control of ui.controls) {
      expect(control.rect.width, `The width of ${control.name} (${control.kind})`).toBeGreaterThan(
        0,
      );
      expect(
        control.rect.height,
        `The height of ${control.name} (${control.kind})`,
      ).toBeGreaterThan(0);
    }
  });

  it('[VI-09] gives the words of a plain box, or says that words were left out', async ({
    task,
  }) => {
    const { ui } = await reading.get();
    const words = ui.texts.find((text) => text.control === FIXTURE.plainBox.name);
    const given = ui.texts.map((text) => text.control).join(', ');
    if (words !== undefined) {
      expect(words.text).toContain(FIXTURE.plainBox.text);
      observe(
        task,
        `A text box of Windows gives the words that are in view (the boxes that gave words: ${given}). Words left out: ${String(ui.textCut)}.`,
      );
      return;
    }
    // A box that only gives its value does not say which part of it is in view, so none of it is read and the reader says so.
    observe(
      task,
      `A text box of Windows gave no words of what is in view, only its value, which the helper does not read (the boxes that gave words: ${given === '' ? 'none' : given}). Words left out: ${String(ui.textCut)}.`,
    );
    expect(ui.textCut, 'The words of the plain box were neither read nor said to be left out').toBe(
      true,
    );
  });

  it('[VI-10] never gives a word of a password box, and lists it by its kind and its place alone', async () => {
    const { ui } = await reading.get();
    // The box is listed, so that what is not told is not a box that was never seen: but without its name, as every box that holds a
    // secret is (it is the higher of the two boxes that give no name).
    expect(
      problemsOfSecretBox(ui, 'password'),
      `The controls that were read: ${describeControls(ui)}`,
    ).toEqual([]);
  });

  it('[VI-10] never gives a word of a box that is named PIN with a character that cannot be seen in the name, and lists it by its kind and its place alone', async () => {
    const { ui } = await reading.get();
    // The name is read as a person reads it: the hidden character is gone and the box is the one called PIN, so it holds a secret.
    expect(
      problemsOfSecretBox(ui, 'pin'),
      `The controls that were read: ${describeControls(ui)}`,
    ).toEqual([]);
    expect(ui.texts.filter((text) => SECRET_NAME.test(asRead(text.control)))).toEqual([]);
  });

  it('[VI-10] never gives the start of a one-line box that was scrolled past it', async ({
    skip,
  }) => {
    const { ui, shown } = await reading.get();
    // A box that is not scrolled shows its start, which is then in view and may be read: only a scrolled box tells anything.
    skip(
      shown.firstVisible < FIXTURE.longBox.start.length,
      `The long box of the throw-away window was not scrolled past its start (it shows from the character ${String(shown.firstVisible)} on), so its start is in view.`,
    );
    expect(ui.controls.some((control) => control.name === FIXTURE.longBox.name)).toBe(true);
    expect(JSON.stringify(ui)).not.toContain('CONFIDENTIAL-PREFIX');
  });
});
