import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';

const spawnMock = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  spawn: spawnMock,
}));

import { defaultSpawnDetached } from '@main/system/exec';

/** A program that has started, as far as a caller can tell. */
function startedChild() {
  const child = Object.assign(new EventEmitter(), { unref: vi.fn(), kill: vi.fn() });
  spawnMock.mockReturnValueOnce(child);
  return child;
}

describe('defaultSpawnDetached, with a command line that is written out whole', () => {
  const command = ['/d', '/s', '/c', '"start "" "C:\\Users\\A&B\\notepad.exe""'];

  it('leaves the arguments as they are written when it is asked to, since the quoting of arguments would leave an ampersand outside the quotes', async () => {
    const child = startedChild();
    const started = defaultSpawnDetached('cmd.exe', command, { verbatimArguments: true });
    child.emit('spawn');
    await started;
    expect(spawnMock).toHaveBeenLastCalledWith('cmd.exe', command, {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
      windowsVerbatimArguments: true,
    });
  });

  it('quotes the arguments as usual when it is not asked to', async () => {
    const child = startedChild();
    const started = defaultSpawnDetached('explorer.exe', ['C:\\a b\\x.lnk'], { hidden: true });
    child.emit('spawn');
    await started;
    expect(spawnMock).toHaveBeenLastCalledWith('explorer.exe', ['C:\\a b\\x.lnk'], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      windowsVerbatimArguments: false,
    });
  });
});
