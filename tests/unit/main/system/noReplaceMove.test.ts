import { describe, expect, it, vi } from 'vitest';
import {
  createLazyNoReplaceMove,
  noReplaceMoveOver,
  resultOfWin32Error,
} from '@main/system/noReplaceMove';
import type { KoffiLike } from '@main/system/win32';
import type { Win32Move } from '@main/system/win32Move';
import { waitingPathOf } from '@shared/hive/tools/waitingName';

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

/**
 * A folder on a disk that answers as the review of the engine says that NTFS answers a call with no flag: a name that is there under the letters of another case is a name that is taken, though
 * it is the very file that is moved. `existsError` is what Windows says of that (183, or 5 for a path in its long form).
 */
function folder(
  initial: readonly string[],
  over: {
    existsError?: number;
    refuse?: (from: string, to: string) => number | null;
    throws?: (from: string, to: string) => boolean;
  } = {},
) {
  const names = new Map(initial.map((name) => [name.toLowerCase(), name]));
  const calls: string[] = [];
  const flags: number[] = [];
  let last = 0;
  const plain = (path: string): string => path.replace(/^\\\\\?\\/, '');
  const leaf = (path: string): string => path.split('\\').at(-1) ?? path;
  const native: Win32Move = {
    moveFileExW: (from, to, mode) => {
      const a = plain(from);
      const b = plain(to);
      calls.push(`${leaf(a)} > ${leaf(b)}`);
      flags.push(mode);
      if (over.throws?.(leaf(a), leaf(b)) === true) throw new Error('the call failed');
      const refused = over.refuse?.(leaf(a), leaf(b)) ?? null;
      if (refused !== null) {
        last = refused;
        return 0;
      }
      if (!names.has(a.toLowerCase())) {
        last = 2;
        return 0;
      }
      if (names.has(b.toLowerCase())) {
        last = over.existsError ?? 183;
        return 0;
      }
      names.delete(a.toLowerCase());
      names.set(b.toLowerCase(), b);
      return 1;
    },
    getLastError: () => last,
  };
  return { native, calls, flags, spelled: () => [...names.values()] };
}

describe('a file that is only given the letters of another case', () => {
  const FROM = 'C:\\Docs\\Photo.PNG';
  const TO = 'C:\\Docs\\photo.png';
  const WAITING = waitingPathOf(FROM).split('\\').at(-1) ?? '';
  const MOVE = 'Photo.PNG > photo.png';
  const AWAY = `Photo.PNG > ${WAITING}`;
  const PLACE = `${WAITING} > photo.png`;
  const BACK = `${WAITING} > Photo.PNG`;
  /** The port over the folder, with a wait that takes no time and keeps what it was asked to wait. */
  const over = (disk: ReturnType<typeof folder>, slept: number[] = []) =>
    noReplaceMoveOver(disk.native, {
      sleep: (milliseconds) => {
        slept.push(milliseconds);
        return Promise.resolve();
      },
    });

  it('is moved by the one call when Windows makes it, and by no other', async () => {
    const raw = windows(null);
    expect(await noReplaceMoveOver(raw.native).move(FROM, TO)).toBe('moved');
    expect(raw.calls).toHaveLength(1);
  });

  it.each([183, 80, 5])(
    'goes by the name that it waits under when Windows answers %i, and ends under the new letters',
    async (existsError) => {
      const disk = folder([FROM], { existsError });
      expect(await over(disk).move(FROM, TO)).toBe('moved');
      expect(disk.calls).toEqual([MOVE, AWAY, PLACE]);
      expect(disk.spelled()).toEqual([TO]);
      // No flag on any call: nothing is replaced, nothing is copied.
      expect(disk.flags).toEqual([0, 0, 0]);
    },
  );

  it('asks the last word before each of the three calls', async () => {
    const disk = folder([FROM]);
    let asked = 0;
    expect(
      await over(disk).move(FROM, TO, () => {
        asked += 1;
        return true;
      }),
    ).toBe('moved');
    expect(asked).toBe(3);
  });

  it('puts the file back under the name that it had when the second call is not made, and says why', async () => {
    const disk = folder([FROM], {
      refuse: (from, to) => (from === WAITING && to === 'photo.png' ? 32 : null),
    });
    expect(await over(disk).move(FROM, TO)).toBe('busy');
    expect(disk.calls).toEqual([MOVE, AWAY, PLACE, BACK]);
    expect(disk.spelled()).toEqual([FROM]);
  });

  it('puts the file back, and says that it was held, when the last word says no between the two calls', async () => {
    const disk = folder([FROM]);
    const answers = [true, true, false];
    expect(await over(disk).move(FROM, TO, () => answers.shift() ?? false)).toBe('held');
    // The way back is made whatever the last word says: a file is not left under the name of the wait.
    expect(disk.calls).toEqual([MOVE, AWAY, BACK]);
    expect(disk.spelled()).toEqual([FROM]);
  });

  it('is held with nothing changed when the last word says no before the call that takes the file away', async () => {
    const disk = folder([FROM]);
    const answers = [true, false];
    expect(await over(disk).move(FROM, TO, () => answers.shift() ?? false)).toBe('held');
    expect(disk.calls).toEqual([MOVE]);
    expect(disk.spelled()).toEqual([FROM]);
  });

  it('puts the file back, and says that it did not work, when a call throws after the file went', async () => {
    const disk = folder([FROM], { throws: (from, to) => from === WAITING && to === 'photo.png' });
    expect(await over(disk).move(FROM, TO)).toBe('failed');
    expect(disk.calls).toEqual([MOVE, AWAY, PLACE, BACK]);
    expect(disk.spelled()).toEqual([FROM]);
  });

  it('is left as it is, and said not to have worked, when the name that it would wait under is taken', async () => {
    const left = waitingPathOf(FROM);
    const disk = folder([FROM, left]);
    expect(await over(disk).move(FROM, TO)).toBe('failed');
    expect(disk.calls).toEqual([MOVE, AWAY]);
    expect(disk.spelled().sort()).toEqual([FROM, left].sort());
  });

  it('tries the way back again, after a moment each time, when a program has the file for a moment', async () => {
    let refusals = 2;
    const disk = folder([FROM], {
      refuse: (from, to) => {
        if (from === WAITING && to === 'photo.png') return 32;
        if (from !== WAITING || refusals === 0) return null;
        refusals -= 1;
        return 32;
      },
    });
    const slept: number[] = [];
    expect(await over(disk, slept).move(FROM, TO)).toBe('busy');
    expect(disk.calls).toEqual([MOVE, AWAY, PLACE, BACK, BACK, BACK]);
    expect(slept).toEqual([50, 150]);
    expect(disk.spelled()).toEqual([FROM]);
  });

  it.each([32, 5, 17])(
    'says that the file is stranded under the name that it waits under when the way back is refused with %i every time',
    async (error) => {
      const disk = folder([FROM], { refuse: (from) => (from === WAITING ? error : null) });
      const slept: number[] = [];
      expect(await over(disk, slept).move(FROM, TO)).toBe('stranded');
      expect(disk.calls).toEqual([MOVE, AWAY, PLACE, BACK, BACK, BACK, BACK]);
      expect(slept).toEqual([50, 150, 450]);
      expect(disk.spelled()).toEqual([waitingPathOf(FROM)]);
    },
  );

  it('gives up at once when the old name is taken again: waiting does not free a name', async () => {
    const disk = folder([FROM], {
      refuse: (from, to) => (from !== WAITING ? null : to === 'Photo.PNG' ? 183 : 32),
    });
    const slept: number[] = [];
    expect(await over(disk, slept).move(FROM, TO)).toBe('stranded');
    expect(disk.calls).toEqual([MOVE, AWAY, PLACE, BACK]);
    expect(slept).toEqual([]);
  });

  it('says that nothing is there when the file that waits is gone when the way back is made, whatever the second call was refused with', async () => {
    const disk = folder([FROM], {
      refuse: (from, to) => (from !== WAITING ? null : to === 'photo.png' ? 32 : 2),
    });
    expect(await over(disk).move(FROM, TO)).toBe('not-found');
    expect(disk.calls).toEqual([MOVE, AWAY, PLACE, BACK]);
  });

  it('does not wait between its tries when a stop has come: it tries, and says what came of it', async () => {
    const disk = folder([FROM], { refuse: (from) => (from === WAITING ? 32 : null) });
    const slept: number[] = [];
    const answers = [true, true, false];
    expect(await over(disk, slept).move(FROM, TO, () => answers.shift() ?? false)).toBe('stranded');
    expect(slept).toEqual([]);
    expect(disk.calls).toEqual([MOVE, AWAY, BACK, BACK, BACK, BACK]);
  });

  it('tries the way back again when the call itself throws', async () => {
    let throwing = 1;
    const disk = folder([FROM], {
      refuse: (from, to) => (from === WAITING && to === 'photo.png' ? 32 : null),
      throws: (from, to) => {
        if (from !== WAITING || to !== 'Photo.PNG' || throwing === 0) return false;
        throwing -= 1;
        return true;
      },
    });
    expect(await over(disk).move(FROM, TO)).toBe('busy');
    expect(disk.spelled()).toEqual([FROM]);
  });

  it('waits with a timer between the tries when it is not given a way to wait', async () => {
    vi.useFakeTimers();
    try {
      let refusals = 1;
      const disk = folder([FROM], {
        refuse: (from, to) => {
          if (from === WAITING && to === 'photo.png') return 32;
          if (from !== WAITING || refusals === 0) return null;
          refusals -= 1;
          return 32;
        },
      });
      const moving = noReplaceMoveOver(disk.native).move(FROM, TO);
      await vi.advanceTimersByTimeAsync(49);
      expect(disk.calls).toHaveLength(4);
      await vi.advanceTimersByTimeAsync(1);
      expect(await moving).toBe('busy');
      expect(disk.calls).toEqual([MOVE, AWAY, PLACE, BACK, BACK]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not go by a name of its own when the new name is another name that is taken', async () => {
    const disk = folder(['C:\\Docs\\a.pdf', 'C:\\Docs\\b.pdf']);
    expect(await over(disk).move('C:\\Docs\\a.pdf', 'C:\\Docs\\B.pdf')).toBe('exists');
    expect(disk.calls).toEqual(['a.pdf > B.pdf']);
  });

  it('does not go by a name of its own for a move to the very same place', async () => {
    const disk = folder([FROM]);
    expect(await over(disk).move(FROM, FROM)).toBe('exists');
    expect(disk.calls).toEqual(['Photo.PNG > Photo.PNG']);
  });

  it('does not go by a name of its own for a name in another folder, whatever the letters', async () => {
    const disk = folder([FROM, 'C:\\Other\\photo.png']);
    expect(await over(disk).move(FROM, 'C:\\Other\\photo.png')).toBe('exists');
    expect(disk.calls).toHaveLength(1);
  });

  it('does not go by a name of its own when a program has the file, or for any other answer of Windows', async () => {
    for (const [error, result] of [
      [32, 'busy'],
      [2, 'not-found'],
      [17, 'failed'],
    ] as const) {
      const disk = folder([FROM], {
        refuse: (from, to) => (from === 'Photo.PNG' && to === 'photo.png' ? error : null),
      });
      expect(await over(disk).move(FROM, TO)).toBe(result);
      expect(disk.calls).toEqual([MOVE]);
    }
  });
});
