/**
 * Pasting what was copied or selected into another app (TO-18), for real: two small apps of our own are compiled (`boxApp.ts`), one that copies or selects a text and one that writes down what is pasted
 * into it, and the transfer is run over the windows, the clipboard and the keys of Windows, put together as `app.ts` puts it together. Switched on by `npm run verify:windows`.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, afterEach, beforeAll, describe, expect, it, type TestContext } from 'vitest';
import { DEFAULT_SETTINGS } from '@shared/settings';
import type { WindowProbe } from '@main/hive/drive/windows';
import { pasteRules } from '@main/hive/tools/clipboard/pasteRules';
import {
  createClipboardTransfer,
  type ClipboardTransfer,
  type TransferNote,
  type TransferRefused,
} from '@main/hive/tools/clipboard/transfer';
import { createLazyClipboardProbe } from '@main/system/clipboardProbe';
import { createLazyPasteTarget } from '@main/system/pasteTarget';
import { loadKoffi } from '@main/system/win32';
import { createLazyWindowProbe } from '@main/system/windowProbe';
import { WINDOWS_POWERSHELL, WINDOWS_POWERSHELL_FLAGS } from '../support/powershell';
import { buildBoxApps, type BoxApps } from './boxApp';

const enabled = process.platform === 'win32' && process.env['BEEKEEPER_WINDOWS_VERIFY'] === '1';
const FROM = 'bkverifyfrom';
const TO = 'bkverifyto';

function runShell(script: string): string {
  const result = spawnSync(
    WINDOWS_POWERSHELL,
    ['-STA', ...WINDOWS_POWERSHELL_FLAGS, '-Command', script],
    { windowsHide: true, encoding: 'utf8', timeout: 30_000 },
  );
  if (result.status !== 0) throw new Error(result.stderr || `The shell did not run: ${script}`);
  return result.stdout;
}

const readClipboard = (): string => runShell('Get-Clipboard -Raw').replace(/\r?\n$/u, '');

/** What the paste app has written down; nothing until something is pasted into it. */
const pasted = (file: string): string => (existsSync(file) ? readFileSync(file, 'utf8') : '');

async function until(
  what: string | (() => string),
  holds: () => boolean | Promise<boolean>,
): Promise<void> {
  for (let tries = 0; tries < 100; tries += 1) {
    if (await holds()) return;
    await sleep(200);
  }
  throw new Error(`Still waiting for ${typeof what === 'string' ? what : what()}.`);
}

async function shown(probe: WindowProbe, ...titles: string[]): Promise<void> {
  await until(`the windows ${titles.join(' and ')}`, async () => {
    const windows = await probe.visible(new AbortController().signal);
    return titles.every((title) => windows?.some((window) => window.title === title) === true);
  });
}

/**
 * The app asks for a window from its bar, which has the keys, so Windows lets it. A test does not have them: when Windows refuses, it asks again with Alt held down, which is what an automation tool does
 * to be let. A key of no meaning goes before Alt is let go, as AutoHotkey sends one: a lone release of Alt would move the keys to the menu of the window. Everything else is the engine of the app, with its
 * adapters.
 */
async function transferOverWindows(
  notes: TransferNote[],
  heard: string[],
): Promise<ClipboardTransfer> {
  const windows = createLazyWindowProbe({ selfPid: process.pid, ownImages: () => [] });
  const paste = createLazyPasteTarget();
  const koffi = await loadKoffi();
  const keybdEvent = koffi
    .load('user32.dll')
    .func(
      'void __stdcall keybd_event(uint8_t bVk, uint8_t bScan, uint32_t dwFlags, uintptr_t dwExtraInfo)',
    ) as (key: number, scan: number, flags: number, extra: number) => void;
  const press = (key: number, up: boolean): void => keybdEvent(key, 0, up ? 0x2 : 0, 0);
  return createClipboardTransfer({
    probe: createLazyClipboardProbe(),
    text: {
      read: () => Promise.resolve(readClipboard()),
      write: () => Promise.reject(new Error('No item of a history is pasted here.')),
    },
    selfPid: process.pid,
    windows: {
      visible: async (signal) => {
        await paste.ready();
        return windows.visible(signal);
      },
      notShown: async (signal, wanted) => (await windows.notShown?.(signal, wanted)) ?? null,
      activate: async (window, signal) => {
        if (await windows.activate(window, signal)) return true;
        heard.push('asked again with Alt');
        press(0x12, false);
        try {
          return await windows.activate(window, signal);
        } finally {
          press(0xe8, false);
          press(0xe8, true);
          press(0x12, true);
        }
      },
      foregroundNow: () => windows.foregroundNow?.() ?? null,
      classOf: (window) => paste.classOf(window),
      blocksInput: (window) => paste.blocksInput(window),
    },
    pasteKeys: (guard) => paste.pasteKeys(guard),
    copyKeys: (guard) => paste.copyKeys(guard),
    programsOfName: () => [],
    mayPaste: pasteRules({ guardian: () => DEFAULT_SETTINGS.guardian }),
    enabled: () => true,
    isPrivate: () => false,
    audit: (note) => {
      notes.push(note);
      return true;
    },
  });
}

/** What is known when nothing arrived: what the window that was to be pasted into holds and noted, and how it was brought forward. */
const story = (
  apps: BoxApps,
  output: string,
  probe: WindowProbe,
  heard: readonly string[],
): string =>
  [
    `it holds ${JSON.stringify(pasted(output))}`,
    `in front: ${probe.foregroundNow?.()?.title ?? 'a window that cannot be told'}`,
    ...heard,
    apps.said(output),
  ].join('\n');

/** Both windows are up and have run what they run once they are shown. */
const bothShown = (...files: string[]): Promise<void> =>
  until('the windows of the two apps', () => files.every((file) => existsSync(`${file}.shown`)));

/** Windows may keep the keys where they are from a process that does not have them: nothing is proved then, and it is said. */
function skipWhenNotBroughtToFront(context: TestContext, answer: TransferRefused): void {
  if (answer.reason === 'not-activated') context.skip('Windows did not bring the window forward.');
}

describe.skipIf(!enabled)(
  'pasting into another app, over the windows, the clipboard and the keys of Windows',
  () => {
    let apps: BoxApps;
    beforeAll(() => {
      apps = buildBoxApps([FROM, TO]);
    });
    afterEach(async () => {
      await apps.stopAll();
    });
    afterAll(async () => {
      await apps.dispose();
    });

    it('[TO-18] pastes into the app that is named what another app copied', async (context) => {
      const words = 'beekeeper verify first line\r\nsecond line';
      const input = apps.file('copy-from.txt');
      const output = apps.file('copy-to.txt');
      writeFileSync(input, words, 'utf8');
      apps.start(TO, 'beekeeper verify box one to', 'paste', output);
      const source = apps.start(FROM, 'beekeeper verify box one from', 'copy', input);
      const probe = createLazyWindowProbe({ selfPid: process.pid, ownImages: () => [] });
      await shown(probe, 'beekeeper verify box one to', 'beekeeper verify box one from');
      await bothShown(output, input);
      const clipboard = createLazyClipboardProbe();
      await clipboard.ready?.();
      await until('the copy of the box app', () => clipboard.owner()?.pid === source.pid);
      const notes: TransferNote[] = [];
      const heard: string[] = [];
      const transfer = await transferOverWindows(notes, heard);
      const signal = new AbortController().signal;

      const ready = await transfer.prepare(TO, { kind: 'current' }, signal);
      expect(ready).toMatchObject({ ok: true, prepared: { original: words } });
      if (!ready.ok) return;
      const done = await transfer.run(ready.prepared, signal);
      if (!done.ok) skipWhenNotBroughtToFront(context, done);
      expect(done).toMatchObject({ ok: true, app: TO, chars: words.length });
      await until(
        () => `the pasted text:\n${story(apps, output, probe, heard)}`,
        () => pasted(output) === words,
      );
      expect(notes.map((note) => [note.phase, note.app, note.ok])).toEqual([
        ['begin', TO, undefined],
        ['end', TO, true],
      ]);
    });

    it('[TO-18] copies what is selected in one app with Ctrl+C and pastes it into another', async (context) => {
      const words = 'beekeeper verify selected words\r\nand a second line';
      const input = apps.file('select-from.txt');
      const output = apps.file('select-to.txt');
      writeFileSync(input, words, 'utf8');
      // Something else is on the clipboard, so that what arrives can only be what Ctrl+C took.
      runShell("Set-Clipboard -Value 'beekeeper verify something else'");
      apps.start(TO, 'beekeeper verify box two to', 'paste', output);
      apps.start(FROM, 'beekeeper verify box two from', 'select', input);
      const probe = createLazyWindowProbe({ selfPid: process.pid, ownImages: () => [] });
      await shown(probe, 'beekeeper verify box two to', 'beekeeper verify box two from');
      await bothShown(output, input);
      const heard: string[] = [];
      const transfer = await transferOverWindows([], heard);
      const signal = new AbortController().signal;

      const ready = await transfer.prepare(TO, { kind: 'selection', from: FROM }, signal);
      if (!ready.ok) skipWhenNotBroughtToFront(context, ready);
      expect(ready).toMatchObject({ ok: true, prepared: { original: words, from: FROM } });
      if (!ready.ok) return;
      const done = await transfer.run(ready.prepared, signal);
      if (!done.ok) skipWhenNotBroughtToFront(context, done);
      expect(done).toMatchObject({ ok: true, app: TO, from: FROM });
      await until(
        () => `the pasted selection:\n${story(apps, output, probe, heard)}`,
        () => pasted(output) === words,
      );
      expect(readClipboard()).toBe(words);
    });
  },
);
