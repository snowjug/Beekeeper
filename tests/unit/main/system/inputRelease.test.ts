import { describe, expect, it } from 'vitest';
import { INPUT_SIZE, type Win32Input } from '@main/system/inputInjector';
import { createInputRelease, InputReleaseError, letGoOfHeldInput } from '@main/system/inputRelease';
import { failureForLog } from '@shared/failure';
import { DOWN, fakeKoffi, UP } from '../../support/fakeKoffi';

const VK_LBUTTON = 0x01;
const VK_RBUTTON = 0x02;
const VK_LSHIFT = 0xa0;
const VK_RCONTROL = 0xa3;
const VK_LWIN = 0x5b;

/** `taken` is how many events Windows takes of the ones it is given: all of them unless the test says otherwise. */
function fakeWin32(states: Readonly<Record<number, number>>, taken?: number) {
  const sent: { count: number; inputs: Buffer; size: number }[] = [];
  const win32: Win32Input = {
    sendInput: (count, inputs, size) => {
      sent.push({ count, inputs, size });
      return taken ?? count;
    },
    getAsyncKeyState: (vk) => states[vk] ?? UP,
  };
  return { win32, sent };
}

/** One INPUT of the buffer that was sent, as the numbers Windows reads from it. */
function inputAt(buffer: Buffer, index: number) {
  const at = index * INPUT_SIZE;
  return {
    type: buffer.readUInt32LE(at),
    vk: buffer.readUInt16LE(at + 8),
    scan: buffer.readUInt16LE(at + 10),
    keyFlags: buffer.readUInt32LE(at + 12),
    mouseFlags: buffer.readUInt32LE(at + 20),
  };
}

describe('letting go of what a program that was killed left pressed', () => {
  it('sends nothing when nothing is held, and a key that was only pressed since the last look is not held', () => {
    const { win32, sent } = fakeWin32({ [VK_LSHIFT]: 1, [VK_LBUTTON]: 1 });
    expect(letGoOfHeldInput(win32)).toEqual({ keys: 0, buttons: 0 });
    expect(sent).toEqual([]);
  });

  it('lets go of a mouse button that is down with the event that lets go of that button, and moves nothing', () => {
    const { win32, sent } = fakeWin32({ [VK_LBUTTON]: DOWN, [VK_RBUTTON]: DOWN });
    expect(letGoOfHeldInput(win32)).toEqual({ keys: 0, buttons: 2 });
    expect(sent).toHaveLength(1);
    const [call] = sent;
    expect(call?.count).toBe(2);
    expect(call?.size).toBe(INPUT_SIZE);
    expect(call?.inputs).toHaveLength(2 * INPUT_SIZE);
    const left = inputAt(call?.inputs ?? Buffer.alloc(0), 0);
    const right = inputAt(call?.inputs ?? Buffer.alloc(0), 1);
    expect([left.type, left.mouseFlags]).toEqual([0, 0x0004]);
    expect([right.type, right.mouseFlags]).toEqual([0, 0x0010]);
  });

  it('lets go of a modifier that is down with a key-up for that very key, the right-hand ones and the Windows key as extended keys', () => {
    const { win32, sent } = fakeWin32({ [VK_LSHIFT]: DOWN, [VK_RCONTROL]: DOWN, [VK_LWIN]: DOWN });
    expect(letGoOfHeldInput(win32)).toEqual({ keys: 3, buttons: 0 });
    const [call] = sent;
    const buffer = call?.inputs ?? Buffer.alloc(0);
    expect(call?.count).toBe(3);
    expect([0, 1, 2].map((index) => inputAt(buffer, index))).toMatchObject([
      { type: 1, vk: VK_LSHIFT, scan: 0, keyFlags: 0x0002 },
      { type: 1, vk: VK_RCONTROL, scan: 0, keyFlags: 0x0003 },
      { type: 1, vk: VK_LWIN, scan: 0, keyFlags: 0x0003 },
    ]);
  });

  it('lets go of buttons and modifiers together, in one call, and of nothing that is up', () => {
    const { win32, sent } = fakeWin32({ [VK_LBUTTON]: DOWN, [VK_LSHIFT]: DOWN, [VK_RBUTTON]: UP });
    expect(letGoOfHeldInput(win32)).toEqual({ keys: 1, buttons: 1 });
    expect(sent).toHaveLength(1);
    const buffer = sent[0]?.inputs ?? Buffer.alloc(0);
    expect(sent[0]?.count).toBe(2);
    expect(inputAt(buffer, 0)).toMatchObject({ type: 0, mouseFlags: 0x0004 });
    expect(inputAt(buffer, 1)).toMatchObject({ type: 1, vk: VK_LSHIFT, keyFlags: 0x0002 });
  });

  it.each([
    [0, 'none-taken'],
    [1, 'some-taken'],
  ])(
    'does not say that two were let go of when Windows takes %i of the two events: what was not taken is still down',
    (taken, reason) => {
      const { win32, sent } = fakeWin32({ [VK_LBUTTON]: DOWN, [VK_LSHIFT]: DOWN }, taken);
      let thrown: unknown;
      try {
        letGoOfHeldInput(win32);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(InputReleaseError);
      expect(thrown).toMatchObject({
        accepted: taken,
        requested: 2,
        kind: 'short-write',
        reason,
      });
      expect(sent).toHaveLength(1);
      // The log is told what kind of failure it was and whether any event was taken, and no more.
      expect(failureForLog(thrown).split(' | ')[0]).toBe(
        `InputReleaseError (kind short-write, reason ${reason})`,
      );
    },
  );
});

describe('the release that the screen engine is given', () => {
  it('loads the native module at the first call and lets go of what Windows says is down, through user32', async () => {
    const { koffi, sent, libraries } = fakeKoffi({ [VK_LSHIFT]: DOWN, [VK_LBUTTON]: DOWN });
    let loaded = 0;
    const release = createInputRelease({
      platform: 'win32',
      load: () => {
        loaded += 1;
        return Promise.resolve(koffi);
      },
    });
    expect(loaded).toBe(0);

    await release();

    expect(loaded).toBe(1);
    expect(libraries).toEqual(['user32.dll']);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.count).toBe(2);
  });

  it('does nothing, and loads nothing, where it is not Windows: nothing is held by an injected event there', async () => {
    let loaded = 0;
    const release = createInputRelease({
      platform: 'linux',
      load: () => {
        loaded += 1;
        return Promise.reject(new Error('there is no native module here'));
      },
    });

    await expect(release()).resolves.toBeUndefined();
    expect(loaded).toBe(0);
  });

  it('fails the call when the native module cannot be loaded, so that the engine can say that nothing was let go of', async () => {
    const release = createInputRelease({
      platform: 'win32',
      load: () => Promise.reject(new Error('the native module is blocked')),
    });

    await expect(release()).rejects.toThrow('the native module is blocked');
  });

  it('fails the call when Windows takes fewer of the events than it was given, so that the engine can say that something is still down', async () => {
    const { koffi } = fakeKoffi({ [VK_LSHIFT]: DOWN, [VK_LBUTTON]: DOWN }, 0);
    const release = createInputRelease({ platform: 'win32', load: () => Promise.resolve(koffi) });

    await expect(release()).rejects.toBeInstanceOf(InputReleaseError);
  });
});
