import { describe, expect, it, vi } from 'vitest';
import {
  createLazyNoReplaceMove,
  noReplaceMoveOver,
  resultOfWin32Error,
} from '@main/system/noReplaceMove';
import type { KoffiLike } from '@main/system/win32';
import type { Win32Move } from '@main/system/win32Move';

interface Call {
  from: string;
  to: string;
  flags: number;
}

/** Windows as `MoveFileExW` and `GetLastError` answer: the move is refused with the number, or made. A refusal leaves its number as the last error. */
function windows(refusal: number | null) {
  const calls: Call[] = [];
  const order: string[] = [];
  let last = 0;
  const native: Win32Move = {
    moveFileExW: (from, to, flags) => {
      order.push('move');
      calls.push({ from, to, flags });
      if (refusal === null) return 1;
      last = refusal;
      return 0;
    },
    getLastError: () => {
      order.push('error');
      return last;
    },
  };
  return { native, calls, order };
}

describe('a move that replaces nothing and copies nothing', () => {
  it('is made without a flag: neither MOVEFILE_REPLACE_EXISTING nor MOVEFILE_COPY_ALLOWED', async () => {
    const raw = windows(null);
    expect(
      await noReplaceMoveOver(raw.native).move('C:\\Docs\\a.pdf', 'C:\\Docs\\Sorted\\a.pdf'),
    ).toBe('moved');
    expect(raw.calls).toEqual([
      { from: '\\\\?\\C:\\Docs\\a.pdf', to: '\\\\?\\C:\\Docs\\Sorted\\a.pdf', flags: 0 },
    ]);
    // The last error is not read for a move that was made.
    expect(raw.order).toEqual(['move']);
  });

  it.each([
    [80, 'exists'],
    [183, 'exists'],
    [2, 'not-found'],
    [3, 'not-found'],
    [32, 'busy'],
    [33, 'busy'],
    [5, 'failed'],
    [17, 'failed'],
    [1224, 'failed'],
  ] as const)('says what the error %i comes to: %s', async (error, result) => {
    const raw = windows(error);
    expect(await noReplaceMoveOver(raw.native).move('C:\\a.pdf', 'C:\\b\\a.pdf')).toBe(result);
    // The last error is read right after the call, before anything else is asked.
    expect(raw.order).toEqual(['move', 'error']);
    expect(resultOfWin32Error(error)).toBe(result);
  });

  it('does not move what has a zero in its name, and says that it did not work when the call fails', async () => {
    const raw = windows(null);
    expect(await noReplaceMoveOver(raw.native).move('C:\\a\0.pdf', 'C:\\b.pdf')).toBe('failed');
    expect(await noReplaceMoveOver(raw.native).move('C:\\a.pdf', 'C:\\b\0.pdf')).toBe('failed');
    expect(raw.calls).toEqual([]);
    const failing = noReplaceMoveOver({
      moveFileExW: () => {
        throw new Error('the call failed');
      },
      getLastError: () => 0,
    });
    expect(await failing.move('C:\\a.pdf', 'C:\\b.pdf')).toBe('failed');
  });

  it('is not made when the last word says no, and the last word is asked once, right before the call', async () => {
    const raw = windows(null);
    const port = noReplaceMoveOver(raw.native);
    expect(await port.move('C:\\a.pdf', 'C:\\b\\a.pdf', () => false)).toBe('held');
    expect(raw.calls).toEqual([]);
    let asked = 0;
    const yes = () => {
      asked += 1;
      return true;
    };
    expect(await port.move('C:\\a.pdf', 'C:\\b\\a.pdf', yes)).toBe('moved');
    expect(asked).toBe(1);
    expect(raw.calls).toHaveLength(1);
    // A last word that cannot be told is no word: nothing is moved.
    const unsure = () => {
      throw new Error('the settings cannot be read');
    };
    expect(await port.move('C:\\c.pdf', 'C:\\b\\c.pdf', unsure)).toBe('failed');
    expect(raw.calls).toHaveLength(1);
  });
});

describe('the move of this PC', () => {
  const koffi = (refusal: number | null): KoffiLike => {
    const raw = windows(refusal);
    return {
      load: () => ({
        func: (definition: string) =>
          definition.includes('MoveFileExW') ? raw.native.moveFileExW : raw.native.getLastError,
      }),
    };
  };

  it('loads the native module once, at the first move, and not at all off Windows', async () => {
    const load = vi.fn(() => Promise.resolve(koffi(null)));
    const off = createLazyNoReplaceMove({ platform: 'linux', load });
    expect(await off.move('C:\\a.pdf', 'C:\\b\\a.pdf')).toBe('failed');
    expect(load).not.toHaveBeenCalled();

    const on = createLazyNoReplaceMove({ platform: 'win32', load });
    expect(load).not.toHaveBeenCalled();
    expect(await on.move('C:\\a.pdf', 'C:\\b\\a.pdf')).toBe('moved');
    expect(await on.move('C:\\c.pdf', 'C:\\b\\c.pdf')).toBe('moved');
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('answers from Windows once the module is loaded: a place that is taken is not moved over', async () => {
    const port = createLazyNoReplaceMove({
      platform: 'win32',
      load: () => Promise.resolve(koffi(183)),
    });
    expect(await port.move('C:\\a.pdf', 'C:\\b\\a.pdf')).toBe('exists');
  });

  it('moves nothing, and keeps the app starting, when the native module cannot be loaded', async () => {
    const port = createLazyNoReplaceMove({
      platform: 'win32',
      load: () => Promise.reject(new Error('the module is missing')),
    });
    expect(await port.move('C:\\a.pdf', 'C:\\b\\a.pdf')).toBe('failed');
  });

  it('asks the last word after the native module is loaded, so that a stop that came while it loaded is heard', async () => {
    const raw = windows(null);
    let allowed = true;
    let release = () => {};
    const loaded = new Promise<KoffiLike>((resolve) => {
      release = () => {
        resolve({
          load: () => ({
            func: (definition: string) =>
              definition.includes('MoveFileExW') ? raw.native.moveFileExW : raw.native.getLastError,
          }),
        });
      };
    });
    const port = createLazyNoReplaceMove({ platform: 'win32', load: () => loaded });
    const moving = port.move('C:\\a.pdf', 'C:\\b\\a.pdf', () => allowed);
    allowed = false;
    release();
    expect(await moving).toBe('held');
    expect(raw.calls).toEqual([]);
    // The next move, with the module loaded, is made when the last word says yes.
    expect(await port.move('C:\\a.pdf', 'C:\\b\\a.pdf', () => true)).toBe('moved');
    expect(raw.calls).toHaveLength(1);
  });
});
