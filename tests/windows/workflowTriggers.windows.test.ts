/**
 * The triggers of the workflows (LE-08) on a real Windows: what the app's watch of them says, on its real folder ports and window probe, of a new file in a folder of the temporary folder and of a window that a
 * program opens (a throw-away form of Windows PowerShell). Switched on by `npm run verify:windows`.
 */
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTriggerPorts } from '@main/system/triggerPorts';
import { FOLDER_CHECK_MS, TriggerWatch } from '@main/workflows/triggerWatch';
import { silentLogger } from '@shared/logger';
import { createRealProbe } from './support/probe';
import { startThrowawayWindow, type ThrowawayWindow } from './support/throwawayWindow';

const enabled = process.platform === 'win32' && process.env['BEEKEEPER_WINDOWS_VERIFY'] === '1';

describe.skipIf(!enabled)('the triggers of the workflows, on real Windows', () => {
  const roots: string[] = [];
  const watches: TriggerWatch[] = [];
  const windows: ThrowawayWindow[] = [];

  afterEach(async () => {
    for (const watch of watches.splice(0)) watch.dispose();
    for (const window of windows.splice(0)) await window.stop();
    for (const root of roots.splice(0)) {
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    }
  });

  function watching(checkMs = FOLDER_CHECK_MS) {
    const ports = createTriggerPorts(createRealProbe().probe);
    const told: string[] = [];
    let looks = 0;
    const watch = new TriggerWatch({
      monotonic: () => performance.now(),
      setTimer: (run, ms) => setTimeout(run, ms === FOLDER_CHECK_MS ? checkMs : ms),
      clearTimer: (handle) => clearTimeout(handle as NodeJS.Timeout),
      ...ports,
      windows: async (programs) => {
        const seen = await ports.windows(programs);
        if (seen !== null) looks += 1;
        return seen;
      },
      happened: (id) => told.push(id),
      logger: silentLogger,
    });
    watches.push(watch);
    return { watch, told, looks: () => looks };
  }

  it('[LE-08] tells a new file in the folder of a trigger, and not one that was there', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'beekeeper-verify-trigger-'));
    roots.push(folder);
    writeFileSync(join(folder, 'there.txt'), 'was there');
    const { watch, told } = watching();
    watch.set([['wf-folder', { kind: 'folder', folder }]], true);
    // What is there is listed first.
    await sleep(1_000);
    writeFileSync(join(folder, 'there.txt'), 'changed');
    await sleep(3_000);
    expect(told).toEqual([]);
    writeFileSync(join(folder, 'report.pdf'), 'new');
    await vi.waitFor(() => expect(told).toEqual(['wf-folder']), { timeout: 20_000 });
    expect([...watch.unwatched()]).toEqual([]);
  });

  it('[LE-08] watches the folder at the path once the watched one was renamed and another made in its place', async () => {
    const root = mkdtempSync(join(tmpdir(), 'beekeeper-verify-trigger-'));
    roots.push(root);
    const folder = join(root, 'in');
    mkdirSync(folder);
    const { watch, told } = watching(1_000);
    watch.set([['wf-folder', { kind: 'folder', folder }]], true);
    await sleep(1_000);
    renameSync(folder, join(root, 'moved'));
    mkdirSync(folder);
    // The folder at the path is asked about, and the new one is watched.
    await sleep(3_000);
    writeFileSync(join(folder, 'report.pdf'), 'new');
    await vi.waitFor(() => expect(told).toEqual(['wf-folder']), { timeout: 20_000 });
    expect([...watch.unwatched()]).toEqual([]);
  });

  it('[LE-08] tells a window that a program opens after the watch of the trigger began', async () => {
    const { watch, told, looks } = watching();
    watch.set([['wf-program', { kind: 'program', program: 'powershell.exe' }]], true);
    await vi.waitFor(() => expect(looks()).toBeGreaterThan(0), { timeout: 20_000 });
    expect(told).toEqual([]);
    windows.push(await startThrowawayWindow());
    await vi.waitFor(() => expect(told).toEqual(['wf-program']), { timeout: 30_000 });
  });
});
