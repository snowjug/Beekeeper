import { describe, expect, it, vi } from 'vitest';
import { physicalBounds } from '../../../../../src/main/capture/screen';
import { CaptureNotChecked } from '../../../../../src/main/capture/notChecked';
import type { ProbedWindow } from '../../../../../src/main/hive/drive/windows';
import { leavesProtectedOut } from '../../../../../src/main/studio/scroll/electron';
import { bindMouse, wheelInputs } from '../../../../../src/main/studio/scroll/mouse';
import {
  createScrollCapture,
  pickTarget,
  type ScrollCaptureDeps,
  type ScrollTarget,
} from '../../../../../src/main/studio/scroll/service';
import type { Frame } from '../../../../../src/main/studio/scroll/stitch';
import { EmergencyStop } from '../../../../../src/main/guardian/stop';
import { pageRows, WIDTH } from './page';

const toScreenPoint = vi.hoisted(() => vi.fn());
vi.mock('electron', () => ({
  nativeImage: {},
  globalShortcut: {},
  screen: { dipToScreenPoint: toScreenPoint },
}));

const HEIGHT = 300;
const DISPLAY = {
  bounds: { x: 0, y: 0, width: 800, height: 640 },
  workArea: { x: 0, y: 0, width: 800, height: 600 },
  scaleFactor: 1,
};

function window(id: string, over: Partial<ProbedWindow> = {}): ProbedWindow {
  return {
    id,
    pid: Number(id),
    app: 'notepad.exe',
    title: 'notes',
    bounds: { x: 40, y: 20, width: WIDTH, height: HEIGHT },
    own: false,
    ...over,
  };
}

describe('the window that scroll capture scrolls', () => {
  const work = { x: 0, y: 0, width: 800, height: 600 };

  it('is the one in front, not one of Beekeeper, the desktop, the taskbar or a mark on top', () => {
    const windows = [
      window('1', { own: true }),
      window('2', { clickThrough: true }),
      window('3', { topmost: true }),
      window('4', { app: 'explorer.exe' }),
      window('5', { bounds: { x: 0, y: 0, width: 150, height: 150 } }),
      window('6'),
      window('7', { app: 'explorer.exe', folder: true }),
    ];
    expect(pickTarget(windows, work, undefined)?.window.id).toBe('6');
    expect(pickTarget(windows, work, '7')?.window.id).toBe('7');
    // The one in front may be always on top: the user keeps it there to read it.
    expect(pickTarget(windows, work, '3')?.window.id).toBe('3');
    // One of Beekeeper's in front (the bar) leaves the topmost one that the picture shows.
    expect(pickTarget(windows, work, '1')?.window.id).toBe('6');
  });

  it('is scrolled only where it is on this display', () => {
    const half = window('1', { bounds: { x: -100, y: 400, width: 500, height: 500 } });
    const other = window('2', { bounds: { x: 900, y: 0, width: 500, height: 500 } });
    expect(pickTarget([other, half], work, '2')).toEqual({
      window: half,
      area: { x: 0, y: 400, width: 400, height: 200 },
    });
    expect(pickTarget([other], work, undefined)).toBeNull();
  });
});

/** A PC with one window of a long page, turned by the wheel. */
function fakePc(over: Partial<ScrollCaptureDeps> = {}, rows = 1000, perNotch = 40) {
  const page = pageRows(rows);
  const target = window('1');
  const state = {
    at: 0,
    cursor: { x: 500, y: 500 },
    turns: 0,
    list: [target],
    front: target as ProbedWindow | null,
  };
  const calls: string[] = [];
  let pressEscape: (() => void) | undefined;
  const stop = new EmergencyStop();
  const frames: Frame[] = [];
  const deps: ScrollCaptureDeps = {
    windows: {
      visible: () => Promise.resolve(state.list),
      foreground: () => Promise.resolve(state.front),
      activate: (activated) => {
        calls.push(`activate ${activated.id}`);
        state.front = activated;
        return Promise.resolve(true);
      },
    },
    mouse: () =>
      Promise.resolve({
        position: () => state.cursor,
        move: (point) => {
          state.cursor = point;
        },
        watchKeys: () => () => false,
        wheel: (notches) => {
          state.turns += 1;
          const by = Math.round(notches * perNotch);
          state.at = Math.max(0, Math.min(rows - HEIGHT, state.at - by));
          return true;
        },
      }),
    grabber: () =>
      Promise.resolve({
        grab: (rect) => {
          const bitmap = Buffer.alloc(rect.height * rect.width * 4, 0xff);
          page.copy(bitmap, 0, state.at * WIDTH * 4, (state.at + rect.height) * WIDTH * 4);
          return { width: rect.width, height: rect.height, bitmap };
        },
      }),
    physical: ({ workArea }) => workArea,
    offLimits: (candidate) => candidate.app === 'keepass.exe',
    cover: () => false,
    hideOverlays: () => {
      calls.push('hide overlays');
      return () => calls.push('show overlays');
    },
    mark: () => {
      calls.push('mark');
      return () => calls.push('unmark');
    },
    onEscape: (press) => {
      pressEscape = press;
      return () => calls.push('release Esc');
    },
    stop,
    encode: (frame) => {
      frames.push(frame);
      return Buffer.from('png');
    },
    logger: { info: vi.fn() },
    sleep: () => Promise.resolve(),
    ...over,
  };
  return { deps, state, calls, frames, stop, target, escape: () => pressEscape?.() };
}

/** The window of the fake PC, as it was told when the picture was taken. */
const TARGET: ScrollTarget = { id: '1', pid: 1, app: 'notepad.exe' };
const run = (deps: ScrollCaptureDeps, signal = new AbortController().signal, target = TARGET) =>
  createScrollCapture(deps).run(DISPLAY, signal, target);

/** The mouse adapter over a keyboard whose key states the test sets. */
function keyboard() {
  const states = new Map<number, number>();
  // As GetAsyncKeyState tells it: "pressed since" is told once, down for as long as it is.
  const read = (key: number): number => {
    const state = states.get(key) ?? 0;
    states.set(key, state & ~1);
    return state;
  };
  const mouse = bindMouse({
    load: () => ({
      func: (definition: string) => (definition.includes('GetAsyncKeyState') ? read : () => 1),
    }),
  });
  return { mouse, states };
}

describe('scroll capture on this PC', () => {
  it('brings the window to the front, keeps its own overlays out, and gives the whole page', async () => {
    const pc = fakePc();
    await expect(run(pc.deps)).resolves.toEqual({
      status: 'ok',
      png: Buffer.from('png'),
      width: WIDTH,
      height: 1000,
      end: 'end',
    });
    expect(pc.frames[0]!.data.equals(pageRows(1000))).toBe(true);
    expect(pc.calls).toEqual([
      'hide overlays',
      'mark',
      'activate 1',
      'unmark',
      'show overlays',
      'release Esc',
    ]);
  });

  it('scrolls the window of the picture, and never another one that has its place', async () => {
    const pc = fakePc();
    const newer = window('2', { bounds: { x: 400, y: 20, width: 300, height: 300 } });
    pc.state.list = [newer, pc.target];
    pc.state.front = newer;
    await expect(run(pc.deps)).resolves.toMatchObject({ status: 'ok' });
    expect(pc.calls).toContain('activate 1');

    // It was closed since: the one in front now is not scrolled in its place.
    const gone = fakePc();
    gone.state.list = [newer];
    gone.state.front = newer;
    await expect(run(gone.deps)).resolves.toEqual({ status: 'nothing' });
    expect(gone.state.turns).toBe(0);
  });

  it('sends nothing where Windows will not give the window the keys', async () => {
    const pc = fakePc();
    pc.deps.windows.activate = () => Promise.resolve(false);
    await expect(run(pc.deps)).resolves.toEqual({ status: 'unavailable' });
    expect(pc.state.turns).toBe(0);
    expect(pc.calls).toEqual(['hide overlays', 'mark', 'unmark', 'show overlays', 'release Esc']);
  });

  it('turns nothing more once another window has the keys, though the target is still under the pointer', async () => {
    const pc = fakePc({
      sleep: () => {
        if (pc.state.turns === 2) pc.state.front = window('2');
        return Promise.resolve();
      },
    });
    await expect(run(pc.deps)).resolves.toMatchObject({ status: 'ok', end: 'covered' });
    expect(pc.state.turns).toBe(2);
  });

  it('measures a display scaled unlike the primary one by its own scale', () => {
    // A 150 % display left of a 100 % primary one: Windows places its corner.
    toScreenPoint.mockReturnValue({ x: -1920, y: 0 });
    const workArea = { x: -1280, y: 0, width: 1280, height: 680 };
    expect(physicalBounds(workArea, 1.5)).toEqual({ x: -1920, y: 0, width: 1920, height: 1020 });
    expect(toScreenPoint).toHaveBeenCalledWith({ x: -1280, y: 0 });
  });

  it('shows its mark only where Windows leaves it out of pictures', () => {
    expect(leavesProtectedOut('10.0.17763')).toBe(false);
    expect(leavesProtectedOut('10.0.22631')).toBe(true);
  });

  it('tells which window a picture shows on top', async () => {
    const pc = fakePc();
    pc.state.list = [window('9', { own: true }), pc.target];
    await expect(createScrollCapture(pc.deps).under(DISPLAY)).resolves.toEqual(TARGET);
    pc.state.list = [];
    pc.deps.windows.foreground = () => Promise.resolve(null);
    await expect(createScrollCapture(pc.deps).under(DISPLAY)).resolves.toBeNull();
  });

  it('looks again where one look at the windows fails or ends early, as while one closes', async () => {
    const pc = fakePc();
    // A walk that failed, then one that ended at the closed window, without the target below it.
    const answers: (ProbedWindow[] | null)[] = [null, [window('9', { own: true })]];
    pc.deps.windows.visible = () =>
      Promise.resolve(answers.length > 0 ? answers.shift()! : pc.state.list);
    await expect(createScrollCapture(pc.deps).under(DISPLAY)).resolves.toEqual(TARGET);
  });

  it('takes no other window for the one in front, which the walks do not list', async () => {
    const pc = fakePc();
    // Another window, or another program's under the handle of the one in front.
    for (const list of [[window('2')], [window('1', { pid: 9, app: 'chrome.exe' })]]) {
      pc.state.list = list;
      await expect(createScrollCapture(pc.deps).under(DISPLAY)).resolves.toBeNull();
    }
  });

  it('asks again for keys not given at once, and goes on after one failed look at the wheel', async () => {
    const pc = fakePc();
    const activate = pc.deps.windows.activate.bind(pc.deps.windows);
    let asked = 0;
    pc.deps.windows.activate = (window, signal) =>
      (asked += 1) === 1 ? Promise.resolve(false) : activate(window, signal);
    let looks = 0;
    pc.deps.windows.visible = () =>
      Promise.resolve(pc.state.turns === 2 && (looks += 1) === 1 ? null : pc.state.list);
    await expect(run(pc.deps)).resolves.toMatchObject({ status: 'ok', height: 1000, end: 'end' });
  });

  it('touches no program that Guardian keeps it from, nor one that it cannot tell', async () => {
    for (const app of ['keepass.exe', null, 'applicationframehost.exe']) {
      const pc = fakePc();
      pc.state.list = [window('1', { app })];
      pc.deps.windows.foreground = () => Promise.resolve(null);
      await expect(run(pc.deps, undefined, { ...TARGET, app })).resolves.toEqual({
        status: 'not-allowed',
      });
      expect(pc.state.turns).toBe(0);
      // Nothing is hidden, marked or brought forward: only Esc was listened for meanwhile.
      expect(pc.calls).toEqual(['release Esc']);
    }
  });

  it('takes no other program for the window of the picture, also under its handle', async () => {
    for (const other of [
      { pid: 9 },
      { app: 'keepass.exe' },
      { pid: 9, app: 'chrome.exe' },
    ] as const) {
      const pc = fakePc();
      pc.state.list = [window('1', other)];
      await expect(run(pc.deps)).resolves.toEqual({ status: 'nothing' });
      expect(pc.calls).toEqual(['release Esc']);
    }
  });

  it('sees a key pressed and let go between two pictures, also where Esc belongs to another', async () => {
    let clock = 0;
    let from = Infinity;
    const pc = fakePc({
      // Dictation has the Esc shortcut: this one hears nothing of it.
      onEscape: () => () => undefined,
      sleep: (ms) => {
        if (pc.state.turns === 2 && from === Infinity) from = clock + 30;
        clock += ms;
        return Promise.resolve();
      },
    });
    const mouse = (await pc.deps.mouse())!;
    // Down for 40 ms; the "pressed since" bit was taken by another program.
    mouse.watchKeys = () => () => clock > from && clock <= from + 40;
    pc.deps.mouse = () => Promise.resolve(mouse);
    await expect(run(pc.deps)).resolves.toMatchObject({ status: 'ok', end: 'mouse' });
    expect(pc.state.turns).toBe(2);
  });

  it('says that it could not where Windows takes no input', async () => {
    const pc = fakePc();
    const mouse = (await pc.deps.mouse())!;
    mouse.wheel = () => false;
    pc.deps.mouse = () => Promise.resolve(mouse);
    await expect(run(pc.deps)).resolves.toEqual({ status: 'unavailable' });
  });

  it('blacks out a program that is never touched where it lies under the window, while Guardian says so', async () => {
    const pc = fakePc({ cover: () => true }, HEIGHT + 120);
    const secret = window('2', {
      app: 'keepass.exe',
      bounds: { x: 40, y: 20, width: 80, height: 50 },
    });
    pc.state.list = [pc.target, secret];
    await expect(run(pc.deps)).resolves.toMatchObject({ status: 'ok' });
    const { data } = pc.frames[0]!;
    const black = (x: number, y: number): boolean =>
      data.readUInt32LE((y * WIDTH + x) * 4) === 0xff000000;
    expect(black(0, 0)).toBe(true);
    expect(black(79, 49)).toBe(true);
    expect(black(80, 0)).toBe(false);
    expect(black(0, 50)).toBe(false);
  });

  it('throws away a picture whose windows could not be listed after it, never checking it later', async () => {
    // The walk fails, or ends above the window that is scrolled (or gives its handle to another program's), as while a
    // protected pop-up in the picture closes.
    for (const broken of [null, [], [window('1', { pid: 9 })]]) {
      const pc = fakePc({ cover: () => true }, HEIGHT + 120);
      const grabber = (await pc.deps.grabber())!;
      let failNext = false;
      pc.deps.grabber = () =>
        Promise.resolve({
          grab: (rect) => {
            failNext = true;
            return grabber.grab(rect);
          },
        });
      pc.deps.windows.visible = () => {
        const fails = failNext;
        failNext = false;
        return Promise.resolve(fails ? broken : pc.state.list);
      };
      await expect(run(pc.deps)).rejects.toBeInstanceOf(CaptureNotChecked);
      expect(pc.frames).toEqual([]);
    }
  });

  it('paints a pop-up that closes right after a picture taken again, also as a stop comes', async () => {
    for (const stopIt of ['during the wait', 'at the retake'] as const) {
      const abort = new AbortController();
      const pc = fakePc({ cover: () => true }, HEIGHT + 200);
      // Over the lower part of the window, which the result takes from the last picture.
      const popup = window('2', {
        app: 'keepass.exe',
        bounds: { x: 40, y: 290, width: 30, height: 20 },
      });
      const grabber = (await pc.deps.grabber())!;
      let failNext = false;
      let failed = false;
      pc.deps.grabber = () =>
        Promise.resolve({
          grab: (rect) => {
            const picture = grabber.grab(rect);
            if (pc.state.list.includes(popup)) {
              // In this picture, and closed right after it.
              for (let y = 270; y < 290; y += 1) {
                picture.bitmap.fill(
                  Buffer.from([0xff, 0, 0xff, 0xff]),
                  y * rect.width * 4,
                  (y * rect.width + 30) * 4,
                );
              }
              pc.state.list = [pc.target];
              abort.abort();
            } else if (pc.state.turns === 2 && !failed) {
              [failNext, failed] = [true, true];
              pc.state.list = [popup, pc.target];
            }
            return picture;
          },
        });
      pc.deps.windows.visible = () => {
        const fails = failNext;
        failNext = false;
        return Promise.resolve(fails ? null : pc.state.list);
      };
      pc.deps.sleep = () => {
        if (failed && stopIt === 'during the wait') abort.abort();
        return Promise.resolve();
      };
      await run(pc.deps, abort.signal);
      expect(pc.frames[0]!.data.includes(Buffer.from([0xff, 0, 0xff, 0xff]))).toBe(false);
    }
  });

  it('stops at Esc and at the emergency stop, and keeps what it has', async () => {
    for (const stopIt of ['esc', 'stop'] as const) {
      const pc = fakePc({
        sleep: () => {
          if (pc.state.turns === 2) {
            if (stopIt === 'esc') pc.escape();
            else pc.stop.trigger('ui');
          }
          return Promise.resolve();
        },
      });
      const outcome = await run(pc.deps);
      expect(outcome).toMatchObject({ status: 'ok', end: 'stopped' });
      expect(outcome.status === 'ok' && outcome.height).toBeLessThan(1000);
      expect(pc.state.turns).toBe(2);
    }
  });

  it('says that there is nothing to scroll when nothing moves or no window is there', async () => {
    await expect(run(fakePc({}, HEIGHT).deps)).resolves.toEqual({ status: 'nothing' });
    const none = fakePc();
    none.state.list = [];
    none.deps.windows.foreground = () => Promise.resolve(null);
    await expect(run(none.deps)).resolves.toEqual({ status: 'nothing' });
  });

  it('says that it could not where the page leaps past what can be put together', async () => {
    await expect(run(fakePc({}, 9000, 4000).deps)).resolves.toEqual({ status: 'unavailable' });
  });

  it('takes the stop from the first moment: what loads after it gets no input', async () => {
    const pc = fakePc();
    const mouse = await pc.deps.mouse();
    let load = (): void => undefined;
    const loading = new Promise<typeof mouse>((resolve) => {
      load = () => resolve(mouse);
    });
    pc.deps.mouse = () => loading;
    const running = run(pc.deps);
    pc.stop.trigger('ui');
    load();
    await expect(running).resolves.toEqual({ status: 'stopped' });
    expect(pc.state.turns).toBe(0);
    expect(pc.calls).toEqual(['release Esc']);
  });

  it('touches nothing when it is stopped or aborted while the windows are asked for, or before', async () => {
    for (const early of ['stop', 'abort', 'aborted before'] as const) {
      const pc = fakePc();
      const abort = new AbortController();
      let answer = (): void => undefined;
      let asked = (): void => undefined;
      const asking = new Promise<void>((resolve) => {
        asked = resolve;
      });
      pc.deps.windows.visible = () =>
        new Promise((resolve) => {
          answer = () => resolve(pc.state.list);
          asked();
        });
      if (early === 'aborted before') abort.abort();
      const running = run(pc.deps, abort.signal);
      if (early !== 'aborted before') await asking;
      if (early === 'stop') pc.stop.trigger('ui');
      if (early === 'abort') abort.abort();
      answer();
      await expect(running).resolves.toEqual({ status: 'stopped' });
      expect(pc.calls).toEqual(['release Esc']);
      expect(pc.state.turns).toBe(0);
    }
  });

  it('sends nothing to Windows once it is aborted', async () => {
    const abort = new AbortController();
    const pc = fakePc();
    pc.deps.windows.activate = () => {
      abort.abort();
      return Promise.resolve(false);
    };
    await expect(run(pc.deps, abort.signal)).resolves.toEqual({ status: 'stopped' });
    expect(pc.state.turns).toBe(0);
  });

  it('takes every key for a sign of the user, also one pressed and let go since it looked last', () => {
    const { mouse, states } = keyboard();
    const acted = mouse.watchKeys();
    expect(acted()).toBe(false);
    for (const [key, state] of [
      [0x41, 0x8000],
      [0x20, 0x0001],
      [0x28, -0x8000],
    ] as const) {
      states.clear();
      states.set(key, state);
      expect(acted()).toBe(true);
    }
  });

  it('takes a key held as it starts for none, until it is let go and pressed again', () => {
    const { mouse, states } = keyboard();
    // Enter pressed the button, and is still down.
    states.set(0x0d, -0x7fff);
    const acted = mouse.watchKeys();
    expect(acted()).toBe(false);
    states.clear();
    expect(acted()).toBe(false);
    states.set(0x0d, 0x0001);
    expect(acted()).toBe(true);
    // Let go and pressed again between two looks, still down or already up.
    for (const state of [-0x7fff, 0x0001]) {
      states.set(0x0d, -0x8000);
      const again = mouse.watchKeys();
      states.set(0x0d, state);
      expect(again()).toBe(true);
    }
  });

  it('stops before anything moves for a key tapped while it loads or brings the window forward', async () => {
    for (const when of ['settling', 'activating'] as const) {
      // GetAsyncKeyState's "pressed since" bit: told once.
      let tapped = false;
      const tap = (): void => {
        tapped = true;
      };
      const pc = fakePc({
        sleep: () => {
          if (when === 'settling' && pc.calls.length === 0) tap();
          return Promise.resolve();
        },
      });
      const mouse = (await pc.deps.mouse())!;
      mouse.watchKeys = () => () => {
        const now = tapped;
        tapped = false;
        return now;
      };
      pc.deps.mouse = () => Promise.resolve(mouse);
      if (when === 'activating') {
        const activate = pc.deps.windows.activate.bind(pc.deps.windows);
        pc.deps.windows.activate = (window, signal) => {
          tap();
          return activate(window, signal);
        };
      }
      await expect(run(pc.deps)).resolves.toEqual({ status: 'stopped' });
      expect(pc.state.turns).toBe(0);
      if (when === 'settling') expect(pc.calls).toEqual(['release Esc']);
    }
  });

  it('gives the picture once the keys that stopped it are let go', async () => {
    let clock = 0;
    let from = Infinity;
    const pc = fakePc({
      sleep: (ms) => {
        if (pc.state.turns === 2 && from === Infinity) from = clock + 20;
        clock += ms;
        return Promise.resolve();
      },
    });
    const mouse = (await pc.deps.mouse())!;
    // Alt, Shift and S held for 400 ms.
    mouse.watchKeys = () => () => clock > from && clock <= from + 400;
    pc.deps.mouse = () => Promise.resolve(mouse);
    await expect(run(pc.deps)).resolves.toMatchObject({ status: 'ok', end: 'mouse' });
    expect(clock).toBeGreaterThan(from + 400);
  });

  it('brings the bar back at once when it is stopped while the keys are still held', async () => {
    let clock = 0;
    let from = Infinity;
    const abort = new AbortController();
    const pc = fakePc({
      sleep: (ms) => {
        if (pc.state.turns === 2 && from === Infinity) from = clock + 20;
        clock += ms;
        if (clock > from + 200) abort.abort();
        return Promise.resolve();
      },
    });
    const mouse = (await pc.deps.mouse())!;
    mouse.watchKeys = () => () => clock > from;
    pc.deps.mouse = () => Promise.resolve(mouse);
    await expect(run(pc.deps, abort.signal)).resolves.toMatchObject({ status: 'ok' });
    expect(clock).toBeLessThan(from + 500);
  });

  it('turns the wheel a notch at a time or by a part of one, down being negative', () => {
    const inputs = wheelInputs(-2);
    expect(inputs).toHaveLength(80);
    for (const offset of [0, 40]) {
      expect(inputs.readUInt32LE(offset)).toBe(0);
      expect(inputs.readInt32LE(offset + 16)).toBe(-120);
      expect(inputs.readUInt32LE(offset + 20)).toBe(0x0800);
    }
    expect(wheelInputs(0.5).readInt32LE(16)).toBe(60);
    expect(wheelInputs(0)).toHaveLength(0);
  });
});
