import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProbedWindow } from '@main/hive/drive/windows';
import { createTriggerPorts } from '@main/system/triggerPorts';

// LE-08: what watches for the triggers on this PC, over a real folder and a fake window probe.

const window = (id: string, app: string | null, own = false): ProbedWindow =>
  ({ id, app, own }) as ProbedWindow;

const folders: string[] = [];
afterEach(async () => {
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});

const tempFolder = async (): Promise<string> => {
  const folder = await mkdtemp(join(tmpdir(), 'bk-trigger-'));
  folders.push(folder);
  return folder;
};

describe('the folder of a trigger', () => {
  const ports = createTriggerPorts({ visible: () => Promise.resolve([]) });

  it('says when something happens in it, until the watch is ended, and lists its files and not its folders', async () => {
    const folder = await tempFolder();
    await mkdir(join(folder, 'sub'));
    const happened = vi.fn();
    const close = ports.watchFolder(folder, happened, () => undefined);
    try {
      await writeFile(join(folder, 'report.pdf'), 'x');
      await vi.waitFor(() => expect(happened).toHaveBeenCalled(), { timeout: 10_000 });
      await expect(ports.filesIn(folder)).resolves.toEqual(['report.pdf']);
    } finally {
      close();
    }
    happened.mockClear();
    await writeFile(join(folder, 'later.txt'), 'x');
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(happened).not.toHaveBeenCalled();
  });

  it('cannot be watched or listed when it is not there', async () => {
    const folder = join(await tempFolder(), 'gone');
    expect(() =>
      ports.watchFolder(
        folder,
        () => undefined,
        () => undefined,
      ),
    ).toThrow();
    await expect(ports.filesIn(folder)).rejects.toThrow();
  });
});

describe('the windows of a trigger', () => {
  it('are those on the screen, without Beekeeper’s own, and those of the programs asked for that are out of sight', async () => {
    const notShown = vi.fn((_signal: AbortSignal, wanted: (app: string) => boolean) =>
      Promise.resolve(wanted('winword.exe') ? [window('9', 'winword.exe')] : []),
    );
    const ports = createTriggerPorts({
      visible: () =>
        Promise.resolve([window('1', 'explorer.exe'), window('2', 'beekeeper.exe', true)]),
      notShown,
    });
    await expect(ports.windows(new Set(['winword.exe']))).resolves.toEqual([
      { id: '1', app: 'explorer.exe' },
      { id: '9', app: 'winword.exe' },
    ]);
    await expect(ports.windows(new Set())).resolves.toEqual([{ id: '1', app: 'explorer.exe' }]);
    expect(notShown).toHaveBeenCalledTimes(1);
  });

  it('are not told when the list of those on the screen cannot be', async () => {
    const ports = createTriggerPorts({ visible: () => Promise.resolve(null) });
    await expect(ports.windows(new Set())).resolves.toBeNull();
  });
});
