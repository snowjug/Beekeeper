/**
 * What Guardian holds on the real Windows: a window of a program that is never captured is found by the probe and blacked out where it is on the screen (GU-06), and a card number that a window holds is
 * hidden in what is read of it through UI Automation (GU-07). Electron, which makes the pictures, is a fake; the windows, the probe and the reader are real. Switched on by `npm run verify:windows`.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { GuardianSchema, isOffLimits } from '@shared/guardian/policy';
import { hideJoined } from '@main/guardian/mask';
import { describeWindow } from '@main/hive/ui/describe';
import { createWindowReader, UiReadError } from '@main/hive/ui/reader';
import { createSystemApi } from '@main/system';
import { programsOf } from '@main/system/appPrograms';
import { lazy } from './support/lazy';
import { createRealProbe, visibleWindows } from './support/probe';
import { psString, startThrowawayWindow } from './support/throwawayWindow';

const painted = vi.hoisted(() => [] as Buffer[]);
vi.mock('electron', () => ({
  nativeImage: {
    createFromBitmap: (bitmap: Buffer) => {
      painted.push(bitmap);
      return {};
    },
  },
}));

const { captureExcluding } = await import('@main/capture/exclude');

const enabled = process.platform === 'win32' && process.env['BEEKEEPER_WINDOWS_VERIFY'] === '1';

const BOX = 'card 4111 1111 1111 1111 paid';
const LABEL = 'Reference 5500 0000 0000 0004';

/** A form with a card number in a box and one in a label, which says where it is once it is shown. */
const cardWindow = (title: string): string =>
  [
    "$ErrorActionPreference = 'Stop'",
    'Add-Type -AssemblyName System.Windows.Forms',
    'Add-Type -AssemblyName System.Drawing',
    '$form = New-Object System.Windows.Forms.Form',
    `$form.Text = ${psString(title)}`,
    "$form.StartPosition = 'CenterScreen'",
    '$form.Size = New-Object System.Drawing.Size(520, 200)',
    '$box = New-Object System.Windows.Forms.TextBox',
    "$box.AccessibleName = 'Order note'",
    `$box.Text = ${psString(BOX)}`,
    '$box.Location = New-Object System.Drawing.Point(20, 20)',
    '$box.Width = 400',
    '$form.Controls.Add($box)',
    '$label = New-Object System.Windows.Forms.Label',
    `$label.Text = ${psString(LABEL)}`,
    '$label.AutoSize = $true',
    '$label.Location = New-Object System.Drawing.Point(20, 70)',
    '$form.Controls.Add($label)',
    '$form.Add_Shown({',
    `  [Console]::Out.WriteLine('{"pid":' + $PID + ',"handle":"' + $form.Handle.ToInt64() + '","firstVisible":0}')`,
    '  [Console]::Out.Flush()',
    '})',
    '$timer = New-Object System.Windows.Forms.Timer',
    '$timer.Interval = 900000',
    '$timer.Add_Tick({ $form.Close() })',
    '$timer.Start()',
    '[System.Windows.Forms.Application]::Run($form)',
    '',
  ].join('\n');

describe.skipIf(!enabled)('Guardian, on the real windows of Windows', () => {
  const form = lazy(() => startThrowawayWindow({ script: cardWindow }));
  const real = createRealProbe();
  const folders: string[] = [];

  afterAll(async () => {
    await (await form.made())?.stop();
    for (const folder of folders) {
      rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    }
  });

  const target = async () => {
    const shown = await form.get();
    const window = (await visibleWindows(real)).find((one) => one.id === shown.handle);
    if (window === undefined) throw new Error('The probe does not list the throw-away window.');
    return { shown, window };
  };

  it('[GU-06] blacks out the window of a program that is never captured, where it is on the screen', async () => {
    const { window } = await target();
    const guardian = GuardianSchema.parse({
      coverInCaptures: true,
      appRules: [{ app: 'powershell', access: 'never' }],
    });
    const { width, height } = window.bounds;
    const bitmap = Buffer.alloc(width * height * 4, 7);
    painted.length = 0;

    // The picture is of just the window, so that all of it must be black.
    await captureExcluding(
      {
        enabled: () => true,
        windows: () => visibleWindows(real),
        excluded: (one) =>
          isOffLimits(
            guardian,
            { app: one.app ?? undefined, title: one.title, titleCut: one.titleCut },
            programsOf,
          ),
      },
      () => window.bounds,
      () =>
        Promise.resolve({
          image: { toBitmap: () => bitmap } as unknown as Electron.NativeImage,
          width,
          height,
        }),
    );

    const middle = (Math.floor(height / 2) * width + Math.floor(width / 2)) * 4;
    expect(painted).toHaveLength(1);
    expect([...painted[0]!.subarray(middle, middle + 4)]).toEqual([0, 0, 0, 255]);
  });

  it('[GU-07] hides the card numbers that a window holds in what is read of it', async () => {
    const { shown, window } = await target();
    const work = mkdtempSync(join(tmpdir(), 'beekeeper-verify-'));
    folders.push(work);
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const system = createSystemApi({
      resourcesDir: join(process.cwd(), 'resources'),
      picturesDir: join(work, 'pictures'),
      capture: () => Promise.reject(new Error('These checks take no picture.')),
      logger,
      cacheDir: join(work, 'cache'),
    });
    const reader = createWindowReader({
      run: (args, signal) => system.readWindowTree({ ...args }, signal),
      logger,
      hide: hideJoined,
    });
    const read = () =>
      reader.read(
        { id: shown.handle, pid: shown.pid, bounds: window.bounds },
        AbortSignal.timeout(90_000),
      );
    // The first start on a PC compiles a helper, which may take longer than the app waits: once more.
    const ui = await read().catch((error: unknown) => {
      if (error instanceof UiReadError && error.code === 'timeout') return read();
      throw error;
    });

    // What a model is told: the description, names and words. The unmasked `identity` beside them is only for comparing.
    const told = [
      describeWindow(ui, 1, { text: true }).text,
      ...ui.controls.map((control) => control.name),
      ...ui.texts.map((block) => block.text),
    ].join('\n');
    expect(told).toContain('[card number hidden]');
    expect(told).not.toContain('4111 1111');
    expect(told).not.toContain('5500 0000');
  });
});
