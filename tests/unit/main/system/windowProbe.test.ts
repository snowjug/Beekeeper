import { describe, expect, it, vi } from 'vitest';
import { GuardianSchema, isOffLimits } from '@shared/guardian/policy';
import { excludedParts } from '@main/capture/exclude';
import {
  bindWin32Probe,
  createLazyWindowProbe,
  createWindowProbe,
  packPoint,
  type Win32Probe,
} from '@main/system/windowProbe';
import type { KoffiLike } from '@main/system/win32';
import type { ProbedWindow } from '@main/hive/drive/windows';

// `capture/exclude.ts` paints pictures with Electron, which these tests do not use.
vi.mock('electron', () => ({ nativeImage: {} }));

const signal = new AbortController().signal;
const SOME_WINDOW: ProbedWindow = {
  id: '10',
  pid: 100,
  app: 'notepad.exe',
  title: 'Untitled - Notepad',
  bounds: { x: 0, y: 0, width: 10, height: 10 },
  own: false,
};
const SELF_PID = 500;
const NOTEPAD_IMAGE = 'C:\\Windows\\System32\\notepad.exe';
const SELF_IMAGE = 'C:\\Program Files\\Beekeeper\\Beekeeper.exe';
const ENGINE_IMAGE = 'C:\\Users\\me\\AppData\\Roaming\\Beekeeper\\engines\\deskdive\\deskdive.exe';

interface FakeWindow {
  handle: number;
  pid: number;
  title?: string;
  rect?: { left: number; top: number; right: number; bottom: number };
  /** A frame that is drawn, which is not the rectangle of the window. */
  frame?: { left: number; top: number; right: number; bottom: number };
  parent?: number;
  visible?: boolean;
  minimised?: boolean;
  cloaked?: boolean;
  clickThrough?: boolean;
  /** The extended style of the window, when the test wants to say exactly which. */
  exStyle?: number;
  /** Neither of the calls that give the rectangle of the window answers. */
  unmeasurable?: boolean;
  /** The window of the store that is inside this frame. */
  core?: number;
  /** The class of the window (`GetClassNameW`); none when the test does not say. */
  className?: string;
}

interface FakeScreen {
  /** The windows of the stack, the one on top first. */
  stack: FakeWindow[];
  /** Windows that are not in the stack: children, which the point hit lands on. */
  others?: FakeWindow[];
  images: Record<number, string | undefined>;
  /** When each process began, in milliseconds since 1970; a process that is not here is one that Windows will not say it of. */
  began?: Record<number, number | undefined>;
  /** For a number that other processes are given one after the other: the process that each question opens, in the order of the questions. */
  reuse?: Record<number, Array<{ image: string; began: number }>>;
  front?: number;
  /** The window a point lands on, by handle: the first covering window of the stack when absent. */
  hit?: number;
  /** Things that go wrong. */
  throws?: boolean;
  noFrameBounds?: boolean;
  stackNeverEnds?: boolean;
  /** Windows does not let the window be given the keys: the call says so, and the window in front is the same. */
  refusesFocus?: boolean;
}

const RECT = { left: 0, top: 0, right: 800, bottom: 600 };

/** The 100-nanosecond steps that a FILETIME counts from 1601 to 1970, which is 11,644,473,600 seconds: written out and not computed. */
const FILETIME_AT_UNIX_EPOCH = 116_444_736_000_000_000n;
/** A handle of a process is 9000 and its number, and a number that is opened again is as far on as this for each time before. */
const HANDLE_TURN = 2 ** 33;

function fake(screen: FakeScreen) {
  const closed: number[] = [];
  const opened: number[] = [];
  /** The handles that Windows was asked when their processes began. */
  const times: number[] = [];
  const opens = new Map<number, number>();
  const asked: bigint[] = [];
  const focused: number[] = [];
  /** The windows whose class was asked for. */
  const classAsked: number[] = [];
  /** What a handle is of: the process that the question that opened it found, which a number that is given to another does not change. */
  const processAt = (handle: number): { image: string | undefined; began: number | undefined } => {
    const turn = Math.floor((handle - 9000) / HANDLE_TURN);
    const pid = handle - 9000 - turn * HANDLE_TURN;
    const sequence = screen.reuse?.[pid];
    if (sequence !== undefined) {
      const one = sequence[Math.min(turn, sequence.length - 1)];
      return { image: one?.image, began: one?.began };
    }
    return { image: screen.images[pid], began: screen.began?.[pid] };
  };
  const all = [...screen.stack, ...(screen.others ?? [])];
  const byHandle = (handle: number): FakeWindow | undefined =>
    all.find((window) => window.handle === handle);
  const stackIndex = (handle: number): number =>
    screen.stack.findIndex((window) => window.handle === handle);
  const guard = (): void => {
    if (screen.throws === true) throw new Error('The native call failed');
  };
  const win32: Win32Probe = {
    windowFromPhysicalPoint: (point) => {
      guard();
      asked.push(point);
      return screen.hit ?? screen.stack[0]?.handle ?? 0;
    },
    getAncestor: (handle) => byHandle(handle)?.parent ?? handle,
    getForegroundWindow: () => {
      guard();
      return screen.front ?? 0;
    },
    setForegroundWindow: (handle) => {
      guard();
      focused.push(handle);
      if (screen.refusesFocus === true) return 0;
      screen.front = handle;
      return 1;
    },
    getTopWindow: () => {
      guard();
      return screen.stack[0]?.handle ?? 0;
    },
    getWindow: (handle) => {
      const next = screen.stack[stackIndex(handle) + 1]?.handle ?? 0;
      return screen.stackNeverEnds === true && next === 0 ? (screen.stack[0]?.handle ?? 0) : next;
    },
    isWindowVisible: (handle) => (byHandle(handle)?.visible === false ? 0 : 1),
    isIconic: (handle) => (byHandle(handle)?.minimised === true ? 1 : 0),
    getWindowRect: (handle, rect) => {
      if (byHandle(handle)?.unmeasurable === true) return 0;
      const value = byHandle(handle)?.rect ?? RECT;
      rect.writeInt32LE(value.left, 0);
      rect.writeInt32LE(value.top, 4);
      rect.writeInt32LE(value.right, 8);
      rect.writeInt32LE(value.bottom, 12);
      return 1;
    },
    getWindowThreadProcessId: (handle, pid) => {
      pid.writeUInt32LE(byHandle(handle)?.pid ?? 0, 0);
      return 7;
    },
    getWindowTextW: (handle, text, max) => {
      const title = byHandle(handle)?.title ?? '';
      // As Windows copies a caption: at most max - 1 characters, and the number copied is what comes back.
      return text.write(title.slice(0, Math.max(0, max - 1)), 0, 'utf16le') / 2;
    },
    getWindowLongPtrW: (handle) => {
      const window = byHandle(handle);
      return window?.exStyle ?? (window?.clickThrough === true ? 0x80020 : 0x80);
    },
    findWindowExW: (parent) => byHandle(parent)?.core ?? 0,
    getClassNameW: (handle, name, max) => {
      classAsked.push(handle);
      // As Windows copies the name of a class: at most max - 1 characters, and the number copied is what comes back.
      const className = byHandle(handle)?.className ?? '';
      return name.write(className.slice(0, Math.max(0, max - 1)), 0, 'utf16le') / 2;
    },
    dwmGetWindowAttribute: (handle, attribute, value) => {
      const window = byHandle(handle);
      if (attribute === 14) {
        value.writeUInt32LE(window?.cloaked === true ? 2 : 0, 0);
        return 0;
      }
      const frame = window?.frame;
      if (screen.noFrameBounds === true || frame === undefined) return -1;
      value.writeInt32LE(frame.left, 0);
      value.writeInt32LE(frame.top, 4);
      value.writeInt32LE(frame.right, 8);
      value.writeInt32LE(frame.bottom, 12);
      return 0;
    },
    openProcess: (_access, _inherit, pid) => {
      opened.push(pid);
      const turn = opens.get(pid) ?? 0;
      opens.set(pid, turn + 1);
      if (screen.reuse?.[pid] === undefined && screen.images[pid] === undefined) return 0;
      return 9000 + pid + turn * HANDLE_TURN;
    },
    queryFullProcessImageNameW: (process, _flags, name, size) => {
      const image = processAt(process).image;
      if (image === undefined) return 0;
      const written = name.write(image, 0, 'utf16le') / 2;
      size.writeUInt32LE(written, 0);
      return 1;
    },
    getProcessTimes: (process, creation, exit, kernel, user) => {
      // Windows writes a time of eight bytes into each of the four buffers, and into what lies after the end of a smaller one.
      for (const buffer of [creation, exit, kernel, user]) {
        if (buffer.length < 8) throw new Error('A time of Windows is eight bytes.');
      }
      times.push(process);
      const began = processAt(process).began;
      if (began === undefined) return 0;
      creation.writeBigUInt64LE(BigInt(began) * 10_000n + FILETIME_AT_UNIX_EPOCH, 0);
      return 1;
    },
    closeHandle: (handle) => {
      closed.push(handle);
      return 1;
    },
  };
  return { win32, closed, opened, times, asked, focused, classAsked };
}

function probeOf(screen: FakeScreen, ownImages: readonly (string | null)[] = [SELF_IMAGE]) {
  const world = fake(screen);
  const probe = createWindowProbe(world.win32, { selfPid: SELF_PID, ownImages: () => ownImages });
  return { ...world, probe };
}

/** A native module that answers every function by name with the fake screen's. */
function koffiOf(win32: Win32Probe): KoffiLike {
  return {
    load: () => ({
      func: (definition: string) => {
        const name = /(\w+)\(/.exec(definition)?.[1] ?? '';
        return win32[`${name.charAt(0).toLowerCase()}${name.slice(1)}` as keyof Win32Probe];
      },
    }),
  };
}

const NOTEPAD: FakeWindow = {
  handle: 10,
  pid: 100,
  title: 'Untitled - Notepad',
  rect: { left: 100, top: 50, right: 700, bottom: 450 },
};
const MAIL: FakeWindow = { handle: 20, pid: 200, title: 'Inbox - Mail', rect: RECT };
const IMAGES = { 100: NOTEPAD_IMAGE, 200: 'C:\\Apps\\Mail\\Mail.EXE', [SELF_PID]: SELF_IMAGE };

describe('the window that gets a click', () => {
  it('is the window under the pixel, with its program, its title and where it is', async () => {
    const { probe, asked } = probeOf({ stack: [NOTEPAD, MAIL], images: IMAGES });
    const window = await probe.at({ x: 150, y: 80 }, signal);
    expect(window).toEqual({
      id: '10',
      pid: 100,
      app: 'notepad.exe',
      title: 'Untitled - Notepad',
      bounds: { x: 100, y: 50, width: 600, height: 400 },
      own: false,
    });
    expect(asked).toEqual([packPoint(150, 80)]);
  });

  it.each([
    [299, false],
    [300, false],
    [301, true],
    [4000, true],
  ])(
    'keeps 300 characters of a caption of %i and says that it was cut when it was: %s',
    async (length, cut) => {
      const window: FakeWindow = { ...NOTEPAD, title: `${'a'.repeat(length - 7)}PRIVATE` };
      const { probe } = probeOf({ stack: [window], images: IMAGES, front: 10 });
      const under = await probe.at({ x: 150, y: 80 }, signal);
      const listed = await probe.visible(signal);
      const front = await probe.foreground(signal);
      for (const found of [under, listed?.[0], front]) {
        expect(found?.title).toHaveLength(Math.min(length, 300));
        expect(found?.titleCut === true).toBe(cut);
      }
      // A caption that fits is kept whole, with the word that a rule may be written for at its end.
      expect(under?.title.endsWith('PRIVATE')).toBe(!cut);
    },
  );

  it('is the top-level window when the pixel is on a control inside it', async () => {
    const control: FakeWindow = { handle: 11, pid: 100, parent: 10 };
    const { probe } = probeOf({ stack: [NOTEPAD], others: [control], images: IMAGES, hit: 11 });
    expect((await probe.at({ x: 150, y: 80 }, signal))?.id).toBe('10');
  });

  it('is nothing where no window is, and nothing when it cannot be told', async () => {
    expect(
      await probeOf({ stack: [], images: IMAGES, hit: 0 }).probe.at({ x: 1, y: 1 }, signal),
    ).toBeNull();
    expect(
      await probeOf({ stack: [NOTEPAD], images: IMAGES, throws: true }).probe.at(
        { x: 1, y: 1 },
        signal,
      ),
    ).toBeNull();
    const noOwner: FakeWindow = { handle: 12, pid: 0 };
    expect(
      await probeOf({ stack: [noOwner], images: IMAGES }).probe.at({ x: 1, y: 1 }, signal),
    ).toBeNull();
  });

  it('packs a pixel the way Windows takes a point: x in the low half, y in the high, and negative ones whole', () => {
    expect(packPoint(1, 2)).toBe(2n * 2n ** 32n + 1n);
    // A monitor on the left of the main one has negative pixels.
    const point = BigInt.asUintN(64, packPoint(-5, 10));
    expect(point & 0xffff_ffffn).toBe(0xffff_fffbn);
    expect(point >> 32n).toBe(10n);
    expect(BigInt.asUintN(64, packPoint(3, -1)) >> 32n).toBe(0xffff_ffffn);
  });

  it('is told "the program is not known" when Windows will not say, and still knows the window', async () => {
    const { probe, closed } = probeOf({ stack: [NOTEPAD], images: {} });
    const window = await probe.at({ x: 150, y: 80 }, signal);
    expect(window).toMatchObject({ id: '10', app: null, own: false });
    expect(closed).toEqual([]);
  });

  it('closes the handle of every process it asked about', async () => {
    const { probe, opened, closed } = probeOf({ stack: [NOTEPAD], images: IMAGES });
    await probe.at({ x: 150, y: 80 }, signal);
    expect(opened).toEqual([100]);
    expect(closed).toEqual([9100]);
  });

  it('uses the frame that is drawn, not the rectangle with the borders that are not seen', async () => {
    const framed: FakeWindow = {
      ...NOTEPAD,
      frame: { left: 108, top: 50, right: 692, bottom: 442 },
    };
    const { probe } = probeOf({ stack: [framed], images: IMAGES });
    expect((await probe.at({ x: 150, y: 80 }, signal))?.bounds).toEqual({
      x: 108,
      y: 50,
      width: 584,
      height: 392,
    });
  });

  it('knows a program of the store by the window inside its frame, not by the frame', async () => {
    const frame: FakeWindow = { handle: 30, pid: 300, title: 'Calculator', core: 31 };
    const core: FakeWindow = { handle: 31, pid: 301 };
    const { probe } = probeOf({
      stack: [frame],
      others: [core],
      images: {
        300: 'C:\\Windows\\System32\\ApplicationFrameHost.exe',
        301: 'C:\\Program Files\\WindowsApps\\Calc\\CalculatorApp.exe',
      },
    });
    expect(await probe.at({ x: 1, y: 1 }, signal)).toMatchObject({
      id: '30',
      pid: 301,
      app: 'calculatorapp.exe',
    });
  });

  it('keeps the frame when it holds no window of the store that can be told', async () => {
    const frame: FakeWindow = { handle: 30, pid: 300, title: 'Calculator' };
    const { probe } = probeOf({
      stack: [frame],
      images: { 300: 'C:\\Windows\\System32\\ApplicationFrameHost.exe' },
    });
    expect(await probe.at({ x: 1, y: 1 }, signal)).toMatchObject({
      pid: 300,
      app: 'applicationframehost.exe',
    });
  });
});

describe("a window that is Beekeeper's own", () => {
  const mine: FakeWindow = { handle: 40, pid: SELF_PID, title: 'Beekeeper' };

  it('is told by the process of Beekeeper', async () => {
    const { probe } = probeOf({ stack: [mine], images: IMAGES });
    expect(await probe.at({ x: 1, y: 1 }, signal)).toMatchObject({ own: true });
  });

  it('is told by the file of a program that is its own, such as the screen engine, whatever the process', async () => {
    const overlay: FakeWindow = { handle: 41, pid: 900, title: 'Confirm' };
    const { probe } = probeOf({ stack: [overlay], images: { 900: ENGINE_IMAGE.toUpperCase() } }, [
      SELF_IMAGE,
      ENGINE_IMAGE,
      null,
    ]);
    expect(await probe.at({ x: 1, y: 1 }, signal)).toMatchObject({ own: true });
  });

  it('is not told for another program of the same folder, or of the same name elsewhere', async () => {
    const other: FakeWindow = { handle: 42, pid: 901 };
    const { probe } = probeOf({ stack: [other], images: { 901: 'C:\\Elsewhere\\Beekeeper.exe' } }, [
      SELF_IMAGE,
    ]);
    expect(await probe.at({ x: 1, y: 1 }, signal)).toMatchObject({ own: false });
  });

  it('asks for the programs that are its own once for a survey of all the windows, and not once for each of them', async () => {
    // The list holds the screen engine's file, which may be a big one that is read to be checked.
    const ownImages = vi.fn(() => [SELF_IMAGE, ENGINE_IMAGE]);
    const stack: FakeWindow[] = [
      NOTEPAD,
      MAIL,
      mine,
      { ...NOTEPAD, handle: 11 },
      { ...MAIL, handle: 21 },
    ];
    const world = fake({ stack, images: IMAGES });
    const probe = createWindowProbe(world.win32, { selfPid: SELF_PID, ownImages });
    const windows = await probe.visible(signal);
    expect(windows).toHaveLength(5);
    expect(windows?.map((window) => window.own)).toEqual([false, false, true, false, false]);
    expect(ownImages).toHaveBeenCalledTimes(1);
  });

  it('asks again for the next survey: what a program is called changes when the engine is put in or taken away', async () => {
    const ownImages = vi.fn(() => [SELF_IMAGE]);
    const world = fake({ stack: [NOTEPAD, MAIL], images: IMAGES });
    const probe = createWindowProbe(world.win32, { selfPid: SELF_PID, ownImages });
    await probe.visible(signal);
    await probe.visible(signal);
    expect(ownImages).toHaveBeenCalledTimes(2);
  });
});

describe('the windows that can be seen', () => {
  it('are the ones in the stack, the one on top first, each with what is known of it', async () => {
    const { probe } = probeOf({ stack: [NOTEPAD, MAIL], images: IMAGES });
    const windows = await probe.visible(signal);
    expect(windows?.map((window) => [window.id, window.app])).toEqual([
      ['10', 'notepad.exe'],
      ['20', 'mail.exe'],
    ]);
  });

  it.each([
    ['hidden', { visible: false }],
    ['minimised', { minimised: true }],
    ['on another desktop (cloaked)', { cloaked: true }],
    ['without any size', { rect: { left: 5, top: 5, right: 5, bottom: 900 } }],
    ['hidden, and not to be measured either', { visible: false, unmeasurable: true }],
  ] as const)('leave out a window that is %s', async (_what, change) => {
    const gone: FakeWindow = { handle: 50, pid: 100, title: 'Gone', ...change };
    const { probe } = probeOf({ stack: [gone, NOTEPAD], images: IMAGES });
    const windows = await probe.visible(signal);
    expect(windows?.map((window) => window.id)).toEqual(['10']);
  });

  it('are not told at all when a window that is drawn cannot be measured or told whose it is: the list would leave it out', async () => {
    const vault: FakeWindow = { handle: 70, pid: 200, title: 'Vault' };
    for (const broken of [
      { ...vault, unmeasurable: true },
      { ...vault, pid: 0 },
    ]) {
      const world = probeOf({ stack: [NOTEPAD, broken], images: IMAGES });
      expect(await world.probe.visible(signal)).toBeNull();
    }
    // The same window, measured and owned, is in the list: it is the failed question that makes the list one not to trust.
    const windows = await probeOf({ stack: [NOTEPAD, vault], images: IMAGES }).probe.visible(
      signal,
    );
    expect(windows?.map((window) => window.id)).toEqual(['10', '70']);
  });

  it('keep a window that lets every click through, marked as such: it is drawn on the screen, and a picture shows it', async () => {
    // A layered window with the transparent style (0x80020): clicks pass through it, but it is rendered all the same.
    const overlay: FakeWindow = { handle: 60, pid: 100, title: 'Overlay', clickThrough: true };
    const { probe } = probeOf({ stack: [overlay, NOTEPAD], images: IMAGES });
    const windows = await probe.visible(signal);
    expect(windows?.map((window) => window.id)).toEqual(['60', '10']);
    expect(windows?.[0]?.clickThrough).toBe(true);
    expect(windows?.[1]?.clickThrough).toBeUndefined();
  });

  it.each([
    ['transparent and layered', 0x80020, true],
    ['transparent and layered, with other styles', 0x80000 | 0x20 | 0x100 | 0x8, true],
    // The transparent style alone decides the order a window is painted in, and not who gets the mouse.
    ['transparent, and not layered', 0x20, false],
    ['transparent, and not layered, with other styles', 0x20 | 0x100 | 0x8, false],
    ['layered, and not transparent', 0x80000, false],
    ['neither', 0x80, false],
  ])(
    'take a window for one that lets clicks through only when it is layered and transparent: %s',
    async (_what, exStyle, passes) => {
      const other: FakeWindow = { handle: 61, pid: 100, title: 'Other', exStyle };
      const { probe } = probeOf({ stack: [other, NOTEPAD], images: IMAGES });
      const windows = await probe.visible(signal);
      // It is on the screen, and so in every list of windows, whatever its style.
      expect(windows?.map((window) => window.id)).toEqual(['61', '10']);
      expect(windows?.[0]?.clickThrough === true).toBe(passes);
    },
  );

  it.each([
    ['always on top', 0x8, true],
    ['always on top, with other styles', 0x8 | 0x100 | 0x80000, true],
    ['not always on top', 0x80, false],
    ['layered and transparent, and not always on top', 0x80020, false],
  ])('mark a window that is always on top, and no other: %s', async (_what, exStyle, topmost) => {
    const bar: FakeWindow = { handle: 62, pid: 100, title: 'Bar', exStyle };
    const { probe } = probeOf({ stack: [bar, NOTEPAD], images: IMAGES });
    const windows = await probe.visible(signal);
    expect(windows?.[0]?.topmost === true).toBe(topmost);
    expect(windows?.[1]?.topmost).toBeUndefined();
  });

  it('ask about the process of a program once, however many windows it has', async () => {
    const second: FakeWindow = { ...NOTEPAD, handle: 11 };
    const { probe, opened } = probeOf({ stack: [NOTEPAD, second, MAIL], images: IMAGES });
    await probe.visible(signal);
    expect(opened.filter((pid) => pid === 100)).toHaveLength(1);
  });

  it("keep a window that is Beekeeper's own, and say so", async () => {
    const mine: FakeWindow = { handle: 40, pid: SELF_PID, title: 'Beekeeper' };
    const windows = await probeOf({ stack: [mine, NOTEPAD], images: IMAGES }).probe.visible(signal);
    expect(windows?.map((window) => window.own)).toEqual([true, false]);
  });

  it('are not told at all when the stack has no end or the calls fail: a list that may be short is not one to trust', async () => {
    expect(
      await probeOf({ stack: [NOTEPAD, MAIL], images: IMAGES, stackNeverEnds: true }).probe.visible(
        signal,
      ),
    ).toBeNull();
    expect(
      await probeOf({ stack: [NOTEPAD], images: IMAGES, throws: true }).probe.visible(signal),
    ).toBeNull();
  });

  it('are an empty list, not "unknown", for a screen with no window on it', async () => {
    expect(await probeOf({ stack: [], images: IMAGES }).probe.visible(signal)).toEqual([]);
  });
});

describe('the windows that exist and are not on the screen', () => {
  it.each([
    ['hidden', { visible: false }],
    ['minimised', { minimised: true }],
    ['on another desktop (cloaked)', { cloaked: true }],
  ] as const)(
    'are the ones that are %s, and the windows that can be seen are the others',
    async (_what, change) => {
      const away: FakeWindow = { handle: 50, pid: 100, title: 'Away', ...change };
      const { probe } = probeOf({ stack: [NOTEPAD, away, MAIL], images: IMAGES });
      expect((await probe.notShown?.(signal))?.map((window) => window.id)).toEqual(['50']);
      expect((await probe.visible(signal))?.map((window) => window.id)).toEqual(['10', '20']);
    },
  );

  it('say which are on another virtual desktop, by the shell that hides them there', async () => {
    const away: FakeWindow = { handle: 50, pid: 100, title: 'Away', cloaked: true };
    const tiny: FakeWindow = { handle: 51, pid: 100, title: 'Down', minimised: true };
    const windows = await probeOf({ stack: [away, tiny], images: IMAGES }).probe.notShown?.(signal);
    expect(windows?.map((window) => [window.id, window.otherDesktop])).toEqual([
      ['50', true],
      ['51', undefined],
    ]);
  });

  it("tell what is known of each, and say which is Beekeeper's own", async () => {
    const away: FakeWindow = { handle: 50, pid: 100, title: 'Untitled - Notepad', minimised: true };
    const mine: FakeWindow = { handle: 40, pid: SELF_PID, title: 'Beekeeper', visible: false };
    const windows = await probeOf({ stack: [mine, away], images: IMAGES }).probe.notShown?.(signal);
    expect(windows?.map((window) => [window.id, window.pid, window.app, window.own])).toEqual([
      ['40', SELF_PID, 'beekeeper.exe', true],
      ['50', 100, 'notepad.exe', false],
    ]);
  });

  it('look into the windows of the programs that are wanted only: the caption of another is not read', async () => {
    const mail: FakeWindow = { handle: 51, pid: 200, title: 'Inbox - Mail', visible: false };
    const notepad: FakeWindow = { handle: 50, pid: 100, title: 'Untitled', minimised: true };
    const world = probeOf({ stack: [mail, notepad], images: IMAGES });
    const read: number[] = [];
    const probe = createWindowProbe(
      {
        ...world.win32,
        getWindowTextW: (handle, text, max) => {
          read.push(handle);
          return world.win32.getWindowTextW(handle, text, max);
        },
      },
      { selfPid: SELF_PID, ownImages: () => [SELF_IMAGE] },
    );
    const asked: string[] = [];
    const windows = await probe.notShown?.(signal, (app) => {
      asked.push(app);
      return app === 'notepad.exe';
    });
    expect(windows?.map((window) => window.id)).toEqual(['50']);
    // The name of the file is told in lower case, whatever case the file has.
    expect(asked).toEqual(['mail.exe', 'notepad.exe']);
    expect(read).toEqual([50]);
  });

  it('leave out a window that cannot be measured, or whose owner cannot be told, and go on to the next', async () => {
    const unmeasurable: FakeWindow = { handle: 52, pid: 100, visible: false, unmeasurable: true };
    const noOwner: FakeWindow = { handle: 53, pid: 0, visible: false };
    const flat: FakeWindow = { handle: 54, pid: 100, visible: false, rect: { ...RECT, right: 0 } };
    const away: FakeWindow = { handle: 50, pid: 100, title: 'Away', visible: false };
    const stack = [unmeasurable, noOwner, flat, away];
    const windows = await probeOf({ stack, images: IMAGES }).probe.notShown?.(signal);
    expect(windows?.map((window) => window.id)).toEqual(['50']);
  });

  it('leave out the window of a program that cannot be told when only some programs are wanted, and keep it, without a name, when all are', async () => {
    const unknown: FakeWindow = { handle: 55, pid: 300, title: 'Who', visible: false };
    const world = probeOf({ stack: [unknown], images: IMAGES });
    const all = await world.probe.notShown?.(signal);
    expect(all?.map((window) => [window.id, window.app])).toEqual([['55', null]]);
    expect(await world.probe.notShown?.(signal, () => true)).toEqual([]);
  });

  it('are not told at all when the stack has no end or the calls fail: a walk that may be short is not one to trust', async () => {
    const away: FakeWindow = { handle: 50, pid: 100, visible: false };
    const endless = probeOf({ stack: [away, MAIL], images: IMAGES, stackNeverEnds: true });
    expect(await endless.probe.notShown?.(signal)).toBeNull();
    const failing = probeOf({ stack: [away], images: IMAGES, throws: true });
    expect(await failing.probe.notShown?.(signal)).toBeNull();
  });

  it('are an empty list, not "unknown", when every window is on the screen', async () => {
    expect(
      await probeOf({ stack: [NOTEPAD, MAIL], images: IMAGES }).probe.notShown?.(signal),
    ).toEqual([]);
  });
});

describe('the window in front', () => {
  it('is the top-level window of the one that has the keys', async () => {
    const control: FakeWindow = { handle: 11, pid: 100, parent: 10 };
    const { probe } = probeOf({
      stack: [NOTEPAD],
      others: [control],
      images: IMAGES,
      front: 11,
    });
    expect(await probe.foreground(signal)).toMatchObject({ id: '10', app: 'notepad.exe' });
  });

  it('is nothing when none has the keys, or when it cannot be told', async () => {
    expect(
      await probeOf({ stack: [NOTEPAD], images: IMAGES, front: 0 }).probe.foreground(signal),
    ).toBeNull();
    expect(
      await probeOf({ stack: [NOTEPAD], images: IMAGES, throws: true }).probe.foreground(signal),
    ).toBeNull();
  });
});

describe('the program that a process runs', () => {
  it('is the name of its file in lower case, as a window of it is told by', async () => {
    const { probe } = probeOf({ stack: [NOTEPAD, MAIL], images: IMAGES });
    expect(typeof probe.program).toBe('function');
    expect(await probe.program?.(200, signal)).toBe('mail.exe');
    expect(await probe.program?.(100, signal)).toBe('notepad.exe');
    const listed = (await probe.visible(signal)) ?? [];
    expect(listed.map((window) => window.app)).toEqual(['notepad.exe', 'mail.exe']);
  });

  it('is told for a process that has no window of its own, which is what a window that holds the work of another process needs', async () => {
    const { probe } = probeOf({
      stack: [NOTEPAD],
      images: { ...IMAGES, 300: 'C:\\W\\WebView2.EXE' },
    });
    expect(await probe.program?.(300, signal)).toBe('webview2.exe');
  });

  it('is nothing when Windows will not say which program it is', async () => {
    const { probe } = probeOf({ stack: [], images: { 300: undefined } });
    expect(await probe.program?.(300, signal)).toBeNull();
  });

  it.each([0, -1, 1.5, Number.NaN, 2 ** 32, Number.MAX_SAFE_INTEGER + 2])(
    'does not ask Windows about what is no process: %s',
    async (pid) => {
      const { probe, opened } = probeOf({ stack: [], images: IMAGES });
      expect(await probe.program?.(pid, signal)).toBeNull();
      expect(opened).toEqual([]);
    },
  );

  it('closes the handle that it opened for the process', async () => {
    const { probe, opened, closed } = probeOf({ stack: [], images: IMAGES });
    await probe.program?.(200, signal);
    expect(opened).toEqual([200]);
    expect(closed).toEqual([9200]);
  });

  it('asks Windows each time: the number of a process that ended may be that of another program by then', async () => {
    const images: Record<number, string | undefined> = { 300: 'C:\\Apps\\First.exe' };
    const { probe, opened } = probeOf({ stack: [], images });
    expect(await probe.program?.(300, signal)).toBe('first.exe');
    images[300] = 'C:\\Apps\\Second.exe';
    expect(await probe.program?.(300, signal)).toBe('second.exe');
    expect(opened).toEqual([300, 300]);
  });

  it('is nothing, and does not throw, when the call to Windows fails', async () => {
    const world = fake({ stack: [], images: IMAGES });
    world.win32.openProcess = () => {
      throw new Error('The native call failed');
    };
    const probe = createWindowProbe(world.win32, { selfPid: SELF_PID, ownImages: () => [] });
    expect(await probe.program?.(200, signal)).toBeNull();
  });

  /**
   * The number of a process that ended is given to the next program that starts, and a read of a window asks which program a
   * process runs after it has walked the window: a process that began at or after the read began is not the one that the read saw.
   */
  describe('when it is asked since when', () => {
    const READ_BEGAN = Date.UTC(2026, 11, 20, 15, 24, 27, 123);
    const VIEWER = 'C:\\Apps\\Viewer.EXE';
    const viewerThatBegan = (began: number | undefined) =>
      probeOf({ stack: [], images: { 300: VIEWER }, began: { 300: began } });

    it.each([60_000, 1])(
      'is the name of its file when the process began %d ms before the moment',
      async (before) => {
        const { probe } = viewerThatBegan(READ_BEGAN - before);
        expect(await probe.program?.(300, signal, READ_BEGAN)).toBe('viewer.exe');
      },
    );

    it.each([0, 1, 5_000, 86_400_000])(
      'is nothing when the process began %d ms at or after the moment: its number was given to another program since',
      async (after) => {
        const { probe } = viewerThatBegan(READ_BEGAN + after);
        expect(await probe.program?.(300, signal, READ_BEGAN)).toBeNull();
      },
    );

    it('reads the time as Windows counts it: in steps of 100 nanoseconds from 1601, and not from 1970', async () => {
      const { probe } = viewerThatBegan(Date.UTC(2026, 11, 20, 15, 24, 27, 123));
      expect(await probe.program?.(300, signal, Date.UTC(2026, 11, 20, 15, 24, 27, 124))).toBe(
        'viewer.exe',
      );
      expect(
        await probe.program?.(300, signal, Date.UTC(2026, 11, 20, 15, 24, 27, 123)),
      ).toBeNull();
      expect(
        await probe.program?.(300, signal, Date.UTC(2026, 11, 20, 15, 24, 27, 122)),
      ).toBeNull();
    });

    it('is nothing when Windows will not say when the process began, though it says which program it is', async () => {
      const { probe } = viewerThatBegan(undefined);
      expect(await probe.program?.(300, signal, READ_BEGAN)).toBeNull();
      expect(await probe.program?.(300, signal)).toBe('viewer.exe');
    });

    it('does not ask when the process began when it is not asked since when', async () => {
      const { probe, times } = viewerThatBegan(READ_BEGAN + 1);
      expect(await probe.program?.(300, signal)).toBe('viewer.exe');
      expect(times).toEqual([]);
    });

    it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
      'is nothing, and does not ask Windows, when the moment is not a time: %s',
      async (since) => {
        const { probe, opened } = viewerThatBegan(READ_BEGAN - 1);
        expect(await probe.program?.(300, signal, since)).toBeNull();
        expect(opened).toEqual([]);
      },
    );

    it('asks which program it is, and when it began, through one handle, and closes it', async () => {
      const { probe, opened, times, closed } = viewerThatBegan(READ_BEGAN - 1);
      await probe.program?.(300, signal, READ_BEGAN);
      expect(opened).toEqual([300]);
      expect(times).toEqual([9300]);
      expect(closed).toEqual([9300]);
    });

    it('closes the handle when it is nothing', async () => {
      const { probe, closed } = viewerThatBegan(READ_BEGAN + 1);
      await probe.program?.(300, signal, READ_BEGAN);
      expect(closed).toEqual([9300]);
    });

    it('is the program that the process was when it was opened, though its number is given to another program before the next question', async () => {
      // The first question opens the program that the read saw; by the second, the number is an allowed program's, which began later.
      const { probe, opened } = probeOf({
        stack: [],
        images: {},
        reuse: {
          300: [
            { image: 'C:\\Apps\\Refused.exe', began: READ_BEGAN - 5_000 },
            { image: 'C:\\Apps\\Allowed.exe', began: READ_BEGAN + 700 },
          ],
        },
      });
      expect(await probe.program?.(300, signal, READ_BEGAN)).toBe('refused.exe');
      expect(opened).toEqual([300]);
      expect(await probe.program?.(300, signal, READ_BEGAN)).toBeNull();
    });
  });
});

describe('giving the keys to a window', () => {
  const stack = (): FakeScreen => ({ stack: [MAIL, NOTEPAD], images: IMAGES, front: 20 });

  it('asks Windows to put the window in front, and says that it is in front afterwards', async () => {
    const { probe, focused } = probeOf(stack());
    const notepad = (await probe.visible(signal))?.find((window) => window.id === '10');
    expect(notepad).toBeDefined();
    expect(await probe.activate(notepad as ProbedWindow, signal)).toBe(true);
    expect(focused).toEqual([10]);
    expect(await probe.foreground(signal)).toMatchObject({ id: '10', app: 'notepad.exe' });
  });

  it('says no when Windows will not give the keys: the window in front is the same, whatever the call said', async () => {
    const { probe, focused } = probeOf({ ...stack(), refusesFocus: true });
    const notepad = (await probe.visible(signal))?.find((window) => window.id === '10');
    expect(await probe.activate(notepad as ProbedWindow, signal)).toBe(false);
    expect(focused).toEqual([10]);
    expect(await probe.foreground(signal)).toMatchObject({ id: '20' });
  });

  it.each([
    ['a process that is not the one that owned the handle', { pid: 777 }],
    ['a program that is not the one that it was', { app: 'mail.exe' }],
  ])('does not give the keys to a handle that now belongs to %s', async (_what, change) => {
    const { probe, focused } = probeOf(stack());
    const notepad = (await probe.visible(signal))?.find((window) => window.id === '10');
    expect(await probe.activate({ ...(notepad as ProbedWindow), ...change }, signal)).toBe(false);
    expect(focused).toEqual([]);
  });

  it.each(['abc', '0', '-0', '1.5', ''])('does not take %j for a window', async (id) => {
    const { probe, focused } = probeOf(stack());
    const notepad = (await probe.visible(signal))?.find((window) => window.id === '10');
    expect(await probe.activate({ ...(notepad as ProbedWindow), id }, signal)).toBe(false);
    expect(focused).toEqual([]);
  });

  it('gives the keys to a window whose handle is negative: a handle with its high bit set is that number on 64-bit Windows', async () => {
    const sign = { ...NOTEPAD, handle: -2_147_483_646 };
    const { probe, focused } = probeOf({ stack: [MAIL, sign], images: IMAGES, front: 20 });
    const listed = (await probe.visible(signal))?.find((window) => window.id === '-2147483646');
    expect(listed).toBeDefined();
    expect(await probe.activate(listed as ProbedWindow, signal)).toBe(true);
    expect(focused).toEqual([-2_147_483_646]);
    expect(await probe.foreground(signal)).toMatchObject({ id: '-2147483646', app: 'notepad.exe' });
  });

  it('says no, and does not throw, when the call fails', async () => {
    const { probe } = probeOf({ ...stack(), throws: true });
    expect(await probe.activate(SOME_WINDOW, signal)).toBe(false);
  });

  it('does not ask Windows for the keys once the task was stopped, and gives them when it was not', async () => {
    const { probe, focused } = probeOf(stack());
    const notepad = (await probe.visible(signal))?.find((window) => window.id === '10');
    const stopped = new AbortController();
    stopped.abort();
    expect(await probe.activate(notepad as ProbedWindow, stopped.signal)).toBe(false);
    expect(focused).toEqual([]);
    expect(await probe.activate(notepad as ProbedWindow, signal)).toBe(true);
    expect(focused).toEqual([10]);
  });
});

describe('the window in front, read at once', () => {
  it('is the top-level window of the one that has the keys, with no wait: the answer is there when the question is over', () => {
    const control: FakeWindow = { handle: 11, pid: 100, parent: 10 };
    const { probe } = probeOf({ stack: [NOTEPAD], others: [control], images: IMAGES, front: 11 });
    expect(probe.foregroundNow?.()).toMatchObject({ id: '10', app: 'notepad.exe', own: false });
  });

  it('is nothing when none has the keys, or when it cannot be told, and never throws', () => {
    expect(
      probeOf({ stack: [NOTEPAD], images: IMAGES, front: 0 }).probe.foregroundNow?.(),
    ).toBeNull();
    expect(
      probeOf({ stack: [NOTEPAD], images: IMAGES, throws: true }).probe.foregroundNow?.(),
    ).toBeNull();
  });

  it('is the same window that the question that waits tells', async () => {
    const { probe } = probeOf({ stack: [NOTEPAD, MAIL], images: IMAGES, front: 20 });
    expect(probe.foregroundNow?.()).toEqual(await probe.foreground(signal));
  });
});

describe('a window of File Explorer that shows a folder (c-win 025413 F1)', () => {
  // As Windows reports it, with its capitals.
  const EXPLORER = 'C:\\Windows\\Explorer.EXE';
  const shell = (className: string, handle = 40): FakeWindow => ({
    handle,
    pid: 400,
    title: '',
    className,
  });
  const images = { 400: EXPLORER, 100: NOTEPAD_IMAGE };

  it.each(['CabinetWClass', 'ExploreWClass'])(
    'is told as one by its class (%s), for the window in front and in the list alike',
    async (className) => {
      const { probe } = probeOf({ stack: [shell(className)], images, front: 40 });
      expect(probe.foregroundNow?.()).toMatchObject({ app: 'explorer.exe', folder: true });
      expect((await probe.visible(signal))?.[0]).toMatchObject({ folder: true });
    },
  );

  it.each([
    ['the desktop', 'Progman'],
    ['the desktop behind the icons', 'WorkerW'],
    ['the taskbar', 'Shell_TrayWnd'],
    ['the taskbar of another screen', 'Shell_SecondaryTrayWnd'],
    ['the box of Run', '#32770'],
    ['a class that only begins like a folder’s', 'CabinetWClassX'],
    ['no class that Windows will say', ''],
  ])('is no folder window for %s', (_what, className) => {
    const { probe } = probeOf({ stack: [shell(className)], images, front: 40 });
    const front = probe.foregroundNow?.();
    expect(front?.app).toBe('explorer.exe');
    expect(front !== null && front !== undefined && 'folder' in front).toBe(false);
  });

  it('asks for the class of the windows of File Explorer only, and never calls another program’s window a folder', () => {
    const { probe, classAsked } = probeOf({
      stack: [{ ...NOTEPAD, className: 'CabinetWClass' }],
      images,
      front: 10,
    });
    expect(probe.foregroundNow?.()).not.toHaveProperty('folder');
    expect(classAsked).toEqual([]);
  });
});

describe('the probe of this PC', () => {
  it('tells nothing off Windows, and loads nothing', async () => {
    const load = vi.fn();
    const probe = createLazyWindowProbe({
      platform: 'linux',
      load,
      selfPid: SELF_PID,
      ownImages: () => [],
    });
    expect(await probe.at({ x: 1, y: 1 }, signal)).toBeNull();
    expect(await probe.visible(signal)).toBeNull();
    expect(await probe.notShown?.(signal)).toBeNull();
    expect(await probe.foreground(signal)).toBeNull();
    expect(probe.foregroundNow?.()).toBeNull();
    expect(await probe.activate(SOME_WINDOW, signal)).toBe(false);
    expect(await probe.program?.(100, signal)).toBeNull();
    expect(load).not.toHaveBeenCalled();
  });

  it('reads the window in front at once only after the native module was loaded: the first read starts the load and tells nothing, and the ones after it tell', async () => {
    const { win32 } = fake({ stack: [NOTEPAD], images: IMAGES, front: 10 });
    const load = vi.fn(() => Promise.resolve(koffiOf(win32)));
    const probe = createLazyWindowProbe({
      platform: 'win32',
      load,
      selfPid: SELF_PID,
      ownImages: () => [],
    });
    expect(probe.foregroundNow?.()).toBeNull();
    expect(load).toHaveBeenCalledTimes(1);
    // The load is over a moment later; any question that waits is after it.
    await probe.foreground(signal);
    expect(probe.foregroundNow?.()).toMatchObject({ id: '10', app: 'notepad.exe' });
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('reads nothing at once when the native module cannot be loaded, and does not try again for each read', async () => {
    const load = vi.fn(() => Promise.reject(new Error('no binary')));
    const probe = createLazyWindowProbe({
      platform: 'win32',
      load,
      selfPid: SELF_PID,
      ownImages: () => [],
    });
    expect(probe.foregroundNow?.()).toBeNull();
    await probe.visible(signal);
    expect(probe.foregroundNow?.()).toBeNull();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('tells which windows are put away once the native module is loaded, and passes on the programs that are wanted', async () => {
    const away: FakeWindow = { handle: 50, pid: 100, title: 'Away', minimised: true };
    const { win32 } = fake({ stack: [away, MAIL], images: IMAGES });
    const probe = createLazyWindowProbe({
      platform: 'win32',
      load: () => Promise.resolve(koffiOf(win32)),
      selfPid: SELF_PID,
      ownImages: () => [],
    });
    expect((await probe.notShown?.(signal))?.map((window) => window.id)).toEqual(['50']);
    expect(await probe.notShown?.(signal, (app) => app === 'mail.exe')).toEqual([]);
  });

  it('tells the program that a process runs once the native module is loaded, and nothing when it cannot be loaded', async () => {
    const { win32 } = fake({ stack: [NOTEPAD], images: IMAGES });
    const probe = createLazyWindowProbe({
      platform: 'win32',
      load: () => Promise.resolve(koffiOf(win32)),
      selfPid: SELF_PID,
      ownImages: () => [],
    });
    expect(await probe.program?.(100, signal)).toBe('notepad.exe');
    const broken = createLazyWindowProbe({
      platform: 'win32',
      load: () => Promise.reject(new Error('no binary')),
      selfPid: SELF_PID,
      ownImages: () => [],
    });
    expect(await broken.program?.(100, signal)).toBeNull();
  });

  it('passes the moment that a process is asked since on to the probe', async () => {
    const { win32 } = fake({ stack: [NOTEPAD], images: IMAGES, began: { 100: 5_000 } });
    const probe = createLazyWindowProbe({
      platform: 'win32',
      load: () => Promise.resolve(koffiOf(win32)),
      selfPid: SELF_PID,
      ownImages: () => [],
    });
    expect(await probe.program?.(100, signal, 5_001)).toBe('notepad.exe');
    expect(await probe.program?.(100, signal, 5_000)).toBeNull();
  });

  it('tells nothing when the native module cannot be loaded, and does not try again for each question', async () => {
    const load = vi.fn(() => Promise.reject(new Error('no binary')));
    const probe = createLazyWindowProbe({
      platform: 'win32',
      load,
      selfPid: SELF_PID,
      ownImages: () => [],
    });
    expect(await probe.visible(signal)).toBeNull();
    expect(await probe.foreground(signal)).toBeNull();
    expect(await probe.activate(SOME_WINDOW, signal)).toBe(false);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('gives no window the keys when the task was stopped while the native module was still loading', async () => {
    const { win32, focused } = fake({ stack: [MAIL, NOTEPAD], images: IMAGES, front: 20 });
    let ready: (koffi: KoffiLike) => void = () => undefined;
    const load = vi.fn(
      () =>
        new Promise<KoffiLike>((resolve) => {
          ready = resolve;
        }),
    );
    const probe = createLazyWindowProbe({
      platform: 'win32',
      load,
      selfPid: SELF_PID,
      ownImages: () => [SELF_IMAGE],
    });
    const stopped = new AbortController();
    const pending = probe.activate(SOME_WINDOW, stopped.signal);
    stopped.abort();
    ready(koffiOf(win32));
    expect(await pending).toBe(false);
    expect(focused).toEqual([]);
    // The same window is given the keys when the task goes on: the stop is the only thing that kept it from them.
    expect(await probe.activate(SOME_WINDOW, signal)).toBe(true);
    expect(focused).toEqual([10]);
  });

  it('binds every function it uses, by name, from the libraries of Windows', () => {
    const defined: string[] = [];
    const libraries: string[] = [];
    const koffi: KoffiLike = {
      load(library) {
        libraries.push(library);
        return {
          func(definition) {
            defined.push(/(\w+)\(/.exec(definition)?.[1] ?? definition);
            return () => 0;
          },
        };
      },
    };
    const bound = bindWin32Probe(koffi);
    expect(libraries).toEqual(['user32.dll', 'kernel32.dll', 'dwmapi.dll']);
    expect(defined.sort()).toEqual(
      [
        'CloseHandle',
        'DwmGetWindowAttribute',
        'FindWindowExW',
        'GetClassNameW',
        'GetAncestor',
        'GetForegroundWindow',
        'GetProcessTimes',
        'GetTopWindow',
        'GetWindow',
        'GetWindowLongPtrW',
        'GetWindowRect',
        'GetWindowTextW',
        'GetWindowThreadProcessId',
        'IsIconic',
        'IsWindowVisible',
        'OpenProcess',
        'QueryFullProcessImageNameW',
        'SetForegroundWindow',
        'WindowFromPhysicalPoint',
      ].sort(),
    );
    expect(Object.keys(bound)).toHaveLength(19);
  });

  it('asks Windows when a process began through the four times of a process, of which the first is the one that it reads, as the native call is declared', () => {
    const definitions: string[] = [];
    const koffi: KoffiLike = {
      load: () => ({
        func(text) {
          definitions.push(text);
          return () => 0;
        },
      }),
    };
    bindWin32Probe(koffi);
    expect(definitions).toContain(
      'int GetProcessTimes(intptr_t hProcess, void *lpCreationTime, void *lpExitTime, void *lpKernelTime, void *lpUserTime)',
    );
  });

  it('asks Windows for a window at a point of the screen, packed in 64 bits, as the native call is declared', () => {
    let definition = '';
    const koffi: KoffiLike = {
      load: () => ({
        func(text) {
          if (text.includes('WindowFromPhysicalPoint')) definition = text;
          return () => 0;
        },
      }),
    };
    bindWin32Probe(koffi);
    expect(definition).toBe('intptr_t WindowFromPhysicalPoint(int64 point)');
  });
});

// GU-06: what of a picture that the user takes is blacked out, from the windows as this probe tells them and the rules of Guardian.
describe('a picture of the screen that the user takes', () => {
  it('has a password manager blacked out whole, also what another window covers of it', async () => {
    const { probe } = probeOf({
      stack: [
        {
          handle: 1,
          pid: 10,
          title: 'Notes - Notepad',
          rect: { left: 0, top: 0, right: 50, bottom: 100 },
        },
        {
          handle: 2,
          pid: 20,
          title: 'Vault - KeePass',
          rect: { left: 0, top: 0, right: 100, bottom: 100 },
        },
      ],
      images: { 10: NOTEPAD_IMAGE, 20: 'C:\\Program Files\\KeePass Password Safe 2\\KeePass.exe' },
    });
    const settings = GuardianSchema.parse({});

    const parts = excludedParts(
      (await probe.visible(signal)) ?? [],
      { x: 0, y: 0, width: 100, height: 100 },
      (window) =>
        isOffLimits(settings, {
          app: window.app ?? undefined,
          title: window.title,
          titleCut: window.titleCut,
        }),
    );

    expect(parts).toEqual([{ x: 0, y: 0, width: 100, height: 100 }]);
  });
});
