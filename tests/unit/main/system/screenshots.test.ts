import { describe, expect, it, vi } from 'vitest';
import { CaptureNotChecked, NOT_CHECKED_MESSAGE } from '@main/capture/notChecked';
import { createScreenshotApi, screenshotFileName } from '@main/system/screenshots';
import { fingerprintOf } from '@main/system/systemFs';
import { ScreenshotLeftBehind, SystemError } from '@main/system/types';
import { createMemoryFs } from './support';

const PICTURES = 'C:\\Users\\me\\Pictures\\Beekeeper';
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
// 16:20:53 local time, whatever the time zone of the machine running the tests
const TAKEN_AT = new Date(2026, 10, 10, 16, 20, 53).getTime();

describe('screenshotFileName', () => {
  it.each([
    [new Date(2026, 10, 10, 16, 20, 53), 1, 'Screenshot 2026-11-10 16-20-53.png'],
    [new Date(2026, 0, 2, 3, 4, 5), 1, 'Screenshot 2026-01-02 03-04-05.png'],
    [new Date(2026, 11, 31, 23, 59, 59), 2, 'Screenshot 2026-12-31 23-59-59 (2).png'],
    [new Date(2026, 5, 5, 0, 0, 0), 12, 'Screenshot 2026-06-05 00-00-00 (12).png'],
  ])('names %s attempt %d as %s', (date, attempt, expected) => {
    expect(screenshotFileName(date, attempt)).toBe(expected);
  });
});

function setup(
  options: {
    files?: string[];
    capture?: () => Promise<{ png: Buffer; width: number; height: number }>;
  } = {},
) {
  const fs = createMemoryFs(options.files);
  const capture = vi.fn(
    options.capture ?? (() => Promise.resolve({ png: PNG, width: 1920, height: 1080 })),
  );
  const api = createScreenshotApi({ capture, picturesDir: PICTURES, fs, now: () => TAKEN_AT });
  return { api, fs, capture };
}

describe('takeScreenshot', () => {
  it('saves the capture into the Pictures folder and creates it on demand', async () => {
    const { api, fs, capture } = setup();
    expect(fs.dirs.has(PICTURES.toLowerCase())).toBe(false);

    const result = await api.takeScreenshot();

    expect(capture).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      path: `${PICTURES}\\Screenshot 2026-11-10 16-20-53.png`,
      width: 1920,
      height: 1080,
    });
    expect(fs.dirs.has(PICTURES.toLowerCase())).toBe(true);
    expect(fs.files.get(result.path.toLowerCase())).toBe(PNG);
  });

  it('never overwrites a screenshot taken in the same second', async () => {
    const taken = `${PICTURES}\\Screenshot 2026-11-10 16-20-53.png`;
    const { api, fs } = setup({
      files: [taken, `${PICTURES}\\Screenshot 2026-11-10 16-20-53 (2).png`],
    });
    const result = await api.takeScreenshot();
    expect(result.path).toBe(`${PICTURES}\\Screenshot 2026-11-10 16-20-53 (3).png`);
    expect(fs.files.size).toBe(3);
  });

  it('reports a capture that fails or comes back empty', async () => {
    const failing = setup({ capture: () => Promise.reject(new Error('no display')) });
    await expect(failing.api.takeScreenshot()).rejects.toMatchObject({
      code: 'failed',
      message: 'Could not capture the screen.',
    });

    const unchecked = setup({ capture: () => Promise.reject(new CaptureNotChecked()) });
    await expect(unchecked.api.takeScreenshot()).rejects.toMatchObject({
      code: 'failed',
      message: NOT_CHECKED_MESSAGE,
    });

    for (const capture of [
      () => Promise.resolve({ png: Buffer.alloc(0), width: 1920, height: 1080 }),
      () => Promise.resolve({ png: PNG, width: 0.5, height: 1080 }),
      () => Promise.resolve({ png: PNG, width: 1920, height: Number.NaN }),
    ]) {
      const { api, fs } = setup({ capture });
      await expect(api.takeScreenshot()).rejects.toMatchObject({
        code: 'failed',
        message: 'The screen capture was empty.',
      });
      expect(fs.files.size).toBe(0);
    }
  });

  it('reports a folder or file that cannot be written', async () => {
    const noFolder = setup();
    noFolder.fs.mkdir = () => Promise.reject(new Error('EACCES'));
    await expect(noFolder.api.takeScreenshot()).rejects.toMatchObject({
      message: 'Could not create the Pictures\\Beekeeper folder.',
    });

    const noFile = setup();
    noFile.fs.writeNewFile = () =>
      Promise.reject(Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }));
    const error = await noFile.api.takeScreenshot().catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(SystemError);
    expect(error).toMatchObject({ code: 'failed', message: 'Could not save the screenshot.' });
  });

  it('gives up when every candidate name is taken', async () => {
    const { api, fs } = setup();
    fs.writeNewFile = () => Promise.reject(Object.assign(new Error('EEXIST'), { code: 'EEXIST' }));
    await expect(api.takeScreenshot()).rejects.toMatchObject({
      message: 'Could not find a free file name for the screenshot.',
    });
  });

  it('saves nothing when the stop comes while the screen is being captured, and saves as usual when it does not', async () => {
    const stop = new AbortController();
    const reason = new Error('stopped');
    let finish: (screen: { png: Buffer; width: number; height: number }) => void = () => undefined;
    const { api, fs } = setup({
      capture: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    });
    const taking = api.takeScreenshot(stop.signal);
    const outcome = expect(taking).rejects.toBe(reason);
    await vi.waitFor(() => expect(typeof finish).toBe('function'));
    stop.abort(reason);
    finish({ png: PNG, width: 1920, height: 1080 });
    await outcome;
    expect(fs.files.size).toBe(0);

    const kept = setup();
    await kept.api.takeScreenshot(new AbortController().signal);
    expect(kept.fs.files.size).toBe(1);
  });

  it('keeps nothing when the stop comes while the file is being written: what was written for the request is taken away again', async () => {
    const stop = new AbortController();
    const reason = new Error('stopped');
    const { api, fs } = setup();
    const write = fs.writeNewFile.bind(fs);
    // The write itself takes time (Pictures is often synchronised to the cloud), and the stop comes inside it.
    fs.writeNewFile = async (path, data) => {
      await write(path, data);
      stop.abort(reason);
    };
    await expect(api.takeScreenshot(stop.signal)).rejects.toBe(reason);
    expect(fs.files.size).toBe(0);
  });

  it('keeps the file when the stop comes after it was written and handed back: the request has what it asked for', async () => {
    const stop = new AbortController();
    const { api, fs } = setup();
    const result = await api.takeScreenshot(stop.signal);
    stop.abort(new Error('stopped'));
    expect(fs.files.has(result.path.toLowerCase())).toBe(true);
  });

  it('takes its own picture away after a stop only while the file holds what it wrote: what somebody put in its place meanwhile is left, and the request still ends as the stop', async () => {
    const stop = new AbortController();
    const reason = new Error('Stopped (esc).');
    const { api, fs } = setup();
    const write = fs.writeNewFile.bind(fs);
    const theirs = Buffer.from('theirs');
    fs.writeNewFile = async (path, data) => {
      await write(path, data);
      stop.abort(reason);
      // By the time it is taken away, a file of somebody else is in the place of it.
      fs.files.set(path.toLowerCase(), theirs);
    };
    const asked: Array<[string, string]> = [];
    const removeWhileHolding = fs.removeWhileHolding.bind(fs);
    fs.removeWhileHolding = (path, held) => {
      asked.push([path, held]);
      return removeWhileHolding(path, held);
    };
    await expect(api.takeScreenshot(stop.signal)).rejects.toBe(reason);
    expect(asked).toEqual([
      [`${PICTURES}\\Screenshot 2026-11-10 16-20-53.png`, fingerprintOf(PNG)],
    ]);
    expect([...fs.files.values()]).toEqual([theirs]);
  });

  it.each([
    ['a partial write', 'ENOSPC', 4],
    ['the closing of a file that was written whole', 'EIO', PNG.length],
  ] as const)(
    'keeps nothing when the stop comes while the file is being written and it then fails (%s): the request ends as the stop',
    async (_what, code, written) => {
      const stop = new AbortController();
      const reason = new Error('Stopped (esc).');
      const { api, fs } = setup();
      const write = fs.writeNewFile.bind(fs);
      fs.writeNewFile = async (path, data) => {
        await write(path, data.subarray(0, written));
        stop.abort(reason);
        throw Object.assign(new Error(`Failed with ${code}`), { code });
      };
      await expect(api.takeScreenshot(stop.signal)).rejects.toBe(reason);
      expect(fs.files.size).toBe(0);
    },
  );

  it('leaves a file that is in the place of the half when the failure is cleaned up: it is not what this request wrote, and the request still ends as a write that failed', async () => {
    const { api, fs } = setup();
    const path = `${PICTURES}\\Screenshot 2026-11-10 16-20-53.png`;
    const theirs = Buffer.from('somebody else wrote this');
    fs.writeNewFile = () => {
      // The write fails, what it made was taken away, and then somebody put a file of theirs in its place.
      fs.files.set(path.toLowerCase(), theirs);
      return Promise.reject(Object.assign(new Error('the disk is full'), { code: 'ENOSPC' }));
    };
    await expect(api.takeScreenshot()).rejects.toMatchObject({
      code: 'failed',
      message: 'Could not save the screenshot.',
    });
    expect(fs.files.get(path.toLowerCase())).toBe(theirs);
  });

  it('leaves what it cannot look at when the write failed, and says where it is: it cannot tell that it is the half of its own picture', async () => {
    const { api, fs } = setup();
    const path = `${PICTURES}\\Screenshot 2026-11-10 16-20-53.png`;
    const write = fs.writeNewFile.bind(fs);
    fs.writeNewFile = async (at, data) => {
      await write(at, data.subarray(0, 2));
      throw Object.assign(new Error('the disk is full'), { code: 'ENOSPC' });
    };
    fs.fingerprintPartOf = () =>
      Promise.reject(Object.assign(new Error('EBUSY'), { code: 'EBUSY' }));
    const remove = vi.spyOn(fs, 'remove');
    const error = await api.takeScreenshot().catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(ScreenshotLeftBehind);
    expect(error).toMatchObject({ path });
    expect(remove).not.toHaveBeenCalled();
    expect(fs.files.has(path.toLowerCase())).toBe(true);
  });

  it('keeps nothing either when the write fails and nothing stopped it: a picture that is not whole is no screenshot', async () => {
    const { api, fs } = setup();
    const write = fs.writeNewFile.bind(fs);
    fs.writeNewFile = async (path, data) => {
      await write(path, data.subarray(0, 2));
      throw Object.assign(new Error('the disk is full'), { code: 'ENOSPC' });
    };
    await expect(api.takeScreenshot()).rejects.toMatchObject({
      code: 'failed',
      message: 'Could not save the screenshot.',
    });
    expect(fs.files.size).toBe(0);
  });

  it.each([
    ['still the half that the write left', false],
    ['something else by then', true],
  ])(
    'takes a half picture that a failed write left and that could not be taken away at once away at the next screenshot only while it is %s',
    async (_what, changed) => {
      const { api, fs } = setup();
      const write = fs.writeNewFile.bind(fs);
      fs.writeNewFile = async (path, data) => {
        await write(path, data.subarray(0, 2));
        throw Object.assign(new Error('the disk is full'), { code: 'ENOSPC' });
      };
      const remove = fs.remove.bind(fs);
      fs.remove = () => Promise.reject(Object.assign(new Error('EBUSY'), { code: 'EBUSY' }));
      const half = `${PICTURES}\\Screenshot 2026-11-10 16-20-53.png`;
      await expect(api.takeScreenshot()).rejects.toBeInstanceOf(ScreenshotLeftBehind);
      expect(fs.files.has(half.toLowerCase())).toBe(true);

      const theirs = Buffer.from('somebody else wrote this');
      if (changed) fs.files.set(half.toLowerCase(), theirs);
      fs.writeNewFile = write;
      fs.remove = remove;
      const shot = await api.takeScreenshot();
      expect(fs.files.has(shot.path.toLowerCase())).toBe(true);
      if (changed) expect(fs.files.get(half.toLowerCase())).toBe(theirs);
      else expect(fs.files.has(half.toLowerCase())).toBe(false);
    },
  );

  it.each(['a stopped request', 'a failed write'] as const)(
    'says where the picture still is when it cannot be taken away again after %s: it is not kept quiet',
    async (what) => {
      const stop = new AbortController();
      const { api, fs } = setup();
      const write = fs.writeNewFile.bind(fs);
      fs.writeNewFile = async (path, data) => {
        await write(path, data);
        if (what === 'a stopped request') {
          stop.abort(new Error('Stopped (esc).'));
          return;
        }
        throw Object.assign(new Error('the disk is full'), { code: 'ENOSPC' });
      };
      // The file is locked (an antivirus scanner, a synchronisation client): it cannot be taken away.
      fs.remove = () => Promise.reject(Object.assign(new Error('EBUSY'), { code: 'EBUSY' }));
      const path = `${PICTURES}\\Screenshot 2026-11-10 16-20-53.png`;
      const error = await api.takeScreenshot(stop.signal).catch((reason: unknown) => reason);
      expect(error).toBeInstanceOf(ScreenshotLeftBehind);
      expect(error).toMatchObject({ path });
      expect((error as Error).message).toContain(path);
      expect(fs.files.has(path.toLowerCase())).toBe(true);
    },
  );

  it('tells which display the picture was taken of', async () => {
    const api = createScreenshotApi({
      capture: () => Promise.resolve({ png: PNG, width: 1920, height: 1080, display: 2 }),
      picturesDir: PICTURES,
      fs: createMemoryFs(),
      now: () => TAKEN_AT,
    });
    await expect(api.takeScreenshot()).resolves.toMatchObject({ display: 2 });
  });

  it('keeps hold of a picture that could not be taken away, and takes it away at the next screenshot, when the file is free', async () => {
    const stop = new AbortController();
    const fs = createMemoryFs();
    let clock = TAKEN_AT;
    const api = createScreenshotApi({
      capture: () => Promise.resolve({ png: PNG, width: 1920, height: 1080 }),
      picturesDir: PICTURES,
      fs,
      now: () => clock,
    });
    const write = fs.writeNewFile.bind(fs);
    fs.writeNewFile = async (path, data) => {
      await write(path, data);
      stop.abort(new Error('Stopped (esc).'));
    };
    const remove = fs.remove.bind(fs);
    // The file is held by a scanner when the stop comes, and is free later.
    let held = true;
    fs.remove = (path) =>
      held ? Promise.reject(Object.assign(new Error('EBUSY'), { code: 'EBUSY' })) : remove(path);
    const left = `${PICTURES}\\Screenshot 2026-11-10 16-20-53.png`;
    await expect(api.takeScreenshot(stop.signal)).rejects.toBeInstanceOf(ScreenshotLeftBehind);
    expect([...fs.files.keys()]).toEqual([left.toLowerCase()]);

    // The next screenshot tries again, and it is still held: nothing is lost, and nothing is said again.
    fs.writeNewFile = write;
    clock += 1000;
    const second = await api.takeScreenshot();
    expect(fs.files.has(left.toLowerCase())).toBe(true);

    // Free now: it goes, and the picture that was asked for stays.
    held = false;
    clock += 1000;
    const third = await api.takeScreenshot();
    expect(fs.files.has(left.toLowerCase())).toBe(false);
    expect([...fs.files.keys()].sort()).toEqual(
      [second.path, third.path].map((path) => path.toLowerCase()).sort(),
    );
  });

  it('takes its own picture away too when the stop comes while a picture that was kept is taken away after it: a stopped request leaves nothing', async () => {
    const first = new AbortController();
    const fs = createMemoryFs();
    const capture = vi.fn(() => Promise.resolve({ png: PNG, width: 1920, height: 1080 }));
    const api = createScreenshotApi({ capture, picturesDir: PICTURES, fs, now: () => TAKEN_AT });
    const write = fs.writeNewFile.bind(fs);
    fs.writeNewFile = async (path, data) => {
      await write(path, data);
      first.abort(new Error('first stop'));
    };
    const remove = fs.remove.bind(fs);
    fs.remove = () => Promise.reject(new Error('locked'));
    await expect(api.takeScreenshot(first.signal)).rejects.toBeInstanceOf(ScreenshotLeftBehind);
    expect(capture).toHaveBeenCalledTimes(1);

    // The next request is stopped while the kept picture is taken away, which comes after its own picture was written
    // (and succeeds, as the scanner let go): its own picture goes too, and it ends as the stop.
    fs.writeNewFile = write;
    const second = new AbortController();
    fs.remove = async (path) => {
      await remove(path);
      second.abort(new Error('second stop'));
    };
    await expect(api.takeScreenshot(second.signal)).rejects.toThrow('second stop');
    expect(fs.files.size).toBe(0);
  });

  it('leaves a file that was there alone, also when the next name cannot be written either: only what it made itself goes', async () => {
    const taken = `${PICTURES}\\Screenshot 2026-11-10 16-20-53.png`;
    const { api, fs } = setup({ files: [taken] });
    const write = fs.writeNewFile.bind(fs);
    // The first name is taken, and the write says so; the second is made, and then the write fails.
    fs.writeNewFile = async (path, data) => {
      await write(path, data);
      throw Object.assign(new Error('EIO'), { code: 'EIO' });
    };
    await expect(api.takeScreenshot()).rejects.toMatchObject({ code: 'failed' });
    expect([...fs.files.keys()]).toEqual([taken.toLowerCase()]);
  });
});

describe('takeScreenshot, held to a last look before it writes', () => {
  const no = (): never => {
    throw new Error('Read-only mode is on.');
  };

  it('asks the last look after the screen was captured, and writes as usual when it lets it through', async () => {
    const order: string[] = [];
    const { api, fs } = setup({
      capture: () => {
        order.push('capture');
        return Promise.resolve({ png: PNG, width: 1920, height: 1080 });
      },
    });
    const result = await api.takeScreenshot(undefined, () => {
      order.push('last look');
    });
    expect(order.slice(0, 2)).toEqual(['capture', 'last look']);
    expect(fs.files.has(result.path.toLowerCase())).toBe(true);
  });

  it('writes nothing and makes no folder when the last look says no after the capture, and the request fails as the last look says', async () => {
    const { api, fs, capture } = setup();
    await expect(api.takeScreenshot(undefined, no)).rejects.toThrow('Read-only mode is on.');
    expect(capture).toHaveBeenCalledTimes(1);
    expect(fs.files.size).toBe(0);
    expect(fs.dirs.has(PICTURES.toLowerCase())).toBe(false);
  });

  it('asks again right before the file is written, since making the folder takes a moment: nothing is written when it says no then', async () => {
    const { api, fs } = setup();
    let looks = 0;
    await expect(
      api.takeScreenshot(undefined, () => {
        looks += 1;
        if (looks >= 2) no();
      }),
    ).rejects.toThrow('Read-only mode is on.');
    expect(looks).toBe(2);
    expect(fs.files.size).toBe(0);
  });

  it('puts a stop before the last look: a request that was stopped ends as the stop, and the last look is not asked', async () => {
    const stop = new AbortController();
    const { api } = setup({
      capture: () => {
        stop.abort(new Error('Stopped (esc).'));
        return Promise.resolve({ png: PNG, width: 1920, height: 1080 });
      },
    });
    const look = vi.fn();
    await expect(api.takeScreenshot(stop.signal, look)).rejects.toThrow('Stopped (esc).');
    expect(look).not.toHaveBeenCalled();
  });
});

describe('takeScreenshot, with a picture that was kept because it could not be taken away', () => {
  const LEFT = `${PICTURES}\\Screenshot 2026-11-10 16-20-53.png`;
  const no = (): never => {
    throw new Error('Read-only mode is on.');
  };

  /**
   * A first request that was stopped as its file was written and could not be taken away, so that LEFT stays. The next
   * request is `laterBy` milliseconds after it: 0 is the same second, and so the same file name.
   */
  async function withKeptPicture(laterBy = 1000) {
    const stop = new AbortController();
    const fs = createMemoryFs();
    let clock = TAKEN_AT;
    const capture = vi.fn(() => Promise.resolve({ png: PNG, width: 1920, height: 1080 }));
    const api = createScreenshotApi({ capture, picturesDir: PICTURES, fs, now: () => clock });
    const write = fs.writeNewFile.bind(fs);
    fs.writeNewFile = async (path, data) => {
      await write(path, data);
      stop.abort(new Error('Stopped (esc).'));
    };
    const remove = fs.remove.bind(fs);
    fs.remove = () => Promise.reject(Object.assign(new Error('EBUSY'), { code: 'EBUSY' }));
    await expect(api.takeScreenshot(stop.signal)).rejects.toBeInstanceOf(ScreenshotLeftBehind);
    fs.writeNewFile = write;
    fs.remove = remove;
    clock += laterBy;
    return { api, fs, capture };
  }

  it('takes nothing away for a request whose last look says no: a refused request changes nothing, the kept picture included', async () => {
    const { api, fs } = await withKeptPicture();
    await expect(api.takeScreenshot(undefined, no)).rejects.toThrow('Read-only mode is on.');
    expect([...fs.files.keys()]).toEqual([LEFT.toLowerCase()]);
  });

  it('takes it away only after its own picture is written, and asks its last look first as a request that has changed something already', async () => {
    const { api, fs } = await withKeptPicture();
    const told: boolean[] = [];
    const looked: string[] = [];
    const remove = fs.remove.bind(fs);
    fs.remove = (path) => {
      looked.push(`remove ${told.length}`);
      return remove(path);
    };
    const shot = await api.takeScreenshot(undefined, (changedAlready) => {
      told.push(changedAlready);
    });
    expect(told).toEqual([false, false, true]);
    // The look before taking the picture away came after the two before the write, and before the removal itself.
    expect(looked).toEqual(['remove 3']);
    expect([...fs.files.keys()]).toEqual([shot.path.toLowerCase()]);
  });

  it('keeps it, and ends well with the picture that was written, when the last look says no to taking it away: that is only housekeeping', async () => {
    const { api, fs } = await withKeptPicture();
    let looks = 0;
    const shot = await api.takeScreenshot(undefined, () => {
      looks += 1;
      if (looks === 3) no();
    });
    expect(looks).toBe(3);
    expect([...fs.files.keys()].sort()).toEqual(
      [LEFT.toLowerCase(), shot.path.toLowerCase()].sort(),
    );
  });

  it('does not take it away for a request that failed to write its own picture', async () => {
    const { api, fs } = await withKeptPicture();
    const write = fs.writeNewFile.bind(fs);
    fs.writeNewFile = async (path, data) => {
      await write(path, data);
      throw Object.assign(new Error('EIO'), { code: 'EIO' });
    };
    await expect(api.takeScreenshot()).rejects.toMatchObject({ code: 'failed' });
    expect([...fs.files.keys()]).toEqual([LEFT.toLowerCase()]);
  });

  describe('whose name is no longer the name of what it was', () => {
    it('asks for it to be taken away only while it holds the very picture that was written: the deletion looks again by itself when it has to wait', async () => {
      const { api, fs } = await withKeptPicture();
      const asked: Array<[string, string]> = [];
      const removeWhileHolding = fs.removeWhileHolding.bind(fs);
      fs.removeWhileHolding = (path, held) => {
        asked.push([path, held]);
        return removeWhileHolding(path, held);
      };
      await api.takeScreenshot();
      expect(asked).toEqual([[LEFT, fingerprintOf(PNG)]]);
      expect(fs.files.has(LEFT.toLowerCase())).toBe(false);
    });

    const theirs = Buffer.from('a picture that somebody else made');

    it('does not take away the picture that was just written, when the kept one was gone and the new picture has its name', async () => {
      const { api, fs } = await withKeptPicture(0);
      // Whatever held the kept picture let go of it and it was deleted, so that its name is free again in that second.
      await fs.remove(LEFT);
      const shot = await api.takeScreenshot();
      expect(shot.path).toBe(LEFT);
      expect([...fs.files.keys()]).toEqual([LEFT.toLowerCase()]);
      expect(fs.files.get(LEFT.toLowerCase())).toBe(PNG);
    });

    it.each([0, 1000])(
      'leaves alone a file that somebody put at the name of the kept picture once it was gone, when the next request is %d ms later, and does not ask to take it away',
      async (laterBy) => {
        const { api, fs } = await withKeptPicture(laterBy);
        await fs.remove(LEFT);
        await fs.writeNewFile(LEFT, theirs);
        const told: boolean[] = [];
        const shot = await api.takeScreenshot(undefined, (changedAlready) => {
          told.push(changedAlready);
        });
        expect(shot.path).not.toBe(LEFT);
        expect(fs.files.get(LEFT.toLowerCase())).toBe(theirs);
        expect(fs.files.has(shot.path.toLowerCase())).toBe(true);
        // Nothing was taken away, so nothing was asked about: only the looks before the write, which are never "after a change".
        expect(told.length).toBeGreaterThanOrEqual(2);
        expect(told).not.toContain(true);
      },
    );

    it('forgets a kept picture that is gone, so that a file that comes to have its name later is never taken for it, whatever it holds', async () => {
      const { api, fs } = await withKeptPicture();
      await fs.remove(LEFT);
      await api.takeScreenshot();
      // Even the very same picture, copied back by somebody: it is theirs.
      await fs.writeNewFile(LEFT, PNG);
      await api.takeScreenshot();
      expect(fs.files.get(LEFT.toLowerCase())).toBe(PNG);
    });

    it('keeps hold of a kept picture that cannot be looked at, and takes it away once it can', async () => {
      const { api, fs } = await withKeptPicture();
      const fingerprint = fs.fingerprint.bind(fs);
      fs.fingerprint = () => Promise.reject(Object.assign(new Error('EBUSY'), { code: 'EBUSY' }));
      await api.takeScreenshot();
      expect(fs.files.has(LEFT.toLowerCase())).toBe(true);
      fs.fingerprint = fingerprint;
      await api.takeScreenshot();
      expect(fs.files.has(LEFT.toLowerCase())).toBe(false);
    });
  });
});
