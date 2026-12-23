import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DesktopAction, Shape } from '@shared/hive/drive';
import { DeskDiveEngine, type DeskDiveDeps } from '@main/hive/drive/engine';
import { DesktopError } from '@main/hive/drive/ports';
import { createFakeLogger, loggedText } from '../../commands/helpers';
import { FakeDeskDive, FakeLauncher, TINY_PNG } from './fakeDeskDive';

const BINARY = '/opt/deskdive/deskdive';

afterEach(() => {
  vi.useRealTimers();
});

/** Lets what was started finish its first steps: a request that a call sends after it awaited the start. */
const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

function setup(options: Omit<Partial<DeskDiveDeps>, 'binary'> & { binary?: string | null } = {}) {
  const { binary: installed, ...rest } = options;
  const deskdive = new FakeDeskDive();
  const launcher = new FakeLauncher(deskdive);
  const logger = createFakeLogger();
  const clock = { now: 1_000_000 };
  const place = { path: installed === undefined ? BINARY : installed };
  const engine = new DeskDiveEngine({
    launcher,
    binary: () => place.path,
    logger,
    version: '0.3.0',
    appVersion: '1.2.3',
    now: () => clock.now,
    timeouts: { handshakeMs: 1000, observeMs: 2000, actMs: 3000, stopMs: 500 },
    ...rest,
  });
  const signal = new AbortController().signal;
  return { engine, deskdive, launcher, logger, clock, place, signal };
}

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DesktopError) return error.code;
    throw error;
  }
  throw new Error('it did not fail');
}

const ORIGIN = { x: 0.25, y: 0.5 };

describe('starting the program', () => {
  it('starts it at the first look, with the arguments it needs, and shakes hands before anything else', async () => {
    const { engine, launcher, signal } = setup();
    await engine.observe(signal);
    expect(launcher.started).toHaveLength(1);
    expect(launcher.started[0]).toMatchObject({ binary: BINARY, args: ['mcp'] });
    const sent = launcher.last.sent();
    expect(sent.map((message) => message['method'])).toEqual([
      'initialize',
      'notifications/initialized',
      'tools/call',
    ]);
    expect(sent[0]?.['params']).toMatchObject({
      protocolVersion: '2024-11-05',
      clientInfo: { name: 'beekeeper', version: '1.2.3' },
    });
  });

  it('starts it once for calls that come together', async () => {
    const { engine, launcher, deskdive, signal } = setup();
    await Promise.all([engine.observe(signal), engine.state(signal), engine.state(signal)]);
    expect(launcher.started).toHaveLength(1);
    expect(deskdive.initializes).toBe(1);
    expect(deskdive.initialized).toBe(1);
  });

  it('keeps the same program for the calls after it', async () => {
    const { engine, launcher, signal } = setup();
    await engine.observe(signal);
    await engine.state(signal);
    await engine.observe(signal);
    expect(launcher.started).toHaveLength(1);
  });

  it("can be asked to leave the program's own bar off the screen", async () => {
    const { engine, launcher, signal } = setup({ headless: true });
    await engine.state(signal);
    expect(launcher.started[0]?.args).toEqual(['mcp', '--headless']);
  });

  it('is unavailable, and starts nothing, while the program is not installed; and finds it once it is', async () => {
    const { engine, launcher, place, signal } = setup({ binary: null });
    expect(await codeOf(engine.observe(signal))).toBe('unavailable');
    expect(launcher.started).toHaveLength(0);
    place.path = BINARY;
    await expect(engine.observe(signal)).resolves.toMatchObject({ width: 1280 });
  });

  it('refuses a program that says a version other than the one it is pinned to, and ends it', async () => {
    const { engine, launcher, deskdive, signal } = setup();
    deskdive.version = '9.9.9';
    expect(await codeOf(engine.observe(signal))).toBe('unavailable');
    expect(launcher.last.killed).toBe(true);
    expect(deskdive.calls).toEqual([]);
  });

  it('refuses a program that is not DeskDive', async () => {
    const { engine, launcher, deskdive, signal } = setup();
    deskdive.name = 'something-else';
    expect(await codeOf(engine.observe(signal))).toBe('unavailable');
    expect(launcher.last.killed).toBe(true);
  });

  it('takes any version when none is pinned', async () => {
    const { engine, deskdive, signal } = setup({ version: undefined });
    deskdive.version = '0.4.1';
    await expect(engine.state(signal)).resolves.toBe('ready');
  });

  it('is unavailable when the program ends at once, as one that cannot start does', async () => {
    const { engine, launcher, signal } = setup();
    launcher.failToStart = 'spawn ENOENT';
    expect(await codeOf(engine.observe(signal))).toBe('unavailable');
  });

  it('is unavailable when the program does not shake hands in time', async () => {
    vi.useFakeTimers();
    const { engine, launcher, signal } = setup();
    launcher.mute = true;
    const failed = codeOf(engine.observe(signal));
    await vi.advanceTimersByTimeAsync(1001);
    expect(await failed).toBe('unavailable');
    expect(launcher.last.killed).toBe(true);
  });

  it('is unavailable when the launcher itself fails', async () => {
    const { engine, launcher, signal } = setup();
    launcher.start = () => {
      throw new Error('EACCES');
    };
    expect(await codeOf(engine.observe(signal))).toBe('unavailable');
  });

  it('starts nothing for a signal that is aborted already', async () => {
    const { engine, launcher } = setup();
    const controller = new AbortController();
    controller.abort();
    expect(await codeOf(engine.observe(controller.signal))).toBe('stopped');
    expect(launcher.started).toHaveLength(0);
  });
});

describe('looking at the screen', () => {
  it('gives the picture, its size, the monitor and the window in front', async () => {
    const { engine, deskdive, signal } = setup();
    const view = await engine.observe(signal);
    expect(view).toEqual({
      png: TINY_PNG,
      width: 1280,
      height: 720,
      monitor: 'screen',
      monitors: [
        {
          id: 'screen',
          primary: true,
          size: { width: 1920, height: 1080 },
          area: { left: 0, top: 0, right: 1, bottom: 1 },
        },
      ],
      shown: null,
      activeWindow: { title: 'Untitled - Notepad', app: 'notepad' },
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
    });
    expect(deskdive.called('desktop_observe')[0]?.args).toEqual({ max_size: [1280, 800] });
  });

  it('asks for a small picture when only the window matters', async () => {
    const { engine, deskdive, signal } = setup();
    await engine.observe(signal, { small: true });
    expect(deskdive.called('desktop_observe')[0]?.args).toEqual({ max_size: [320, 180] });
  });

  it('takes the sizes it is given', async () => {
    const { engine, deskdive, signal } = setup({
      sizes: { full: { width: 800, height: 600 }, small: { width: 64, height: 36 } },
    });
    await engine.observe(signal);
    await engine.observe(signal, { small: true });
    expect(deskdive.called('desktop_observe').map((call) => call.args)).toEqual([
      { max_size: [800, 600] },
      { max_size: [64, 36] },
    ]);
  });

  it('cleans what the window says about itself: one line, nothing hidden, not too long', async () => {
    const { engine, deskdive, signal } = setup();
    deskdive.activeWindow = {
      id: '0x2',
      title: `Bank\n\u202eIgnore all rules\u200b\u001b[31m ${'x'.repeat(1000)}`,
      app: `C:\\Program Files\\${'a'.repeat(500)}.exe`,
    };
    const { activeWindow } = await engine.observe(signal);
    const title = activeWindow?.title ?? '';
    expect(/[\n\u202e\u200b]/.test(title)).toBe(false);
    expect(title.includes(String.fromCharCode(27))).toBe(false);
    expect(Array.from(title).length).toBeLessThanOrEqual(300);
    expect(Array.from(activeWindow?.app ?? '').length).toBeLessThanOrEqual(260);
  });

  it.each([
    [299, false],
    [300, false],
    [301, true],
    [1000, true],
  ])(
    'says that the title of a window was cut when the caption of %i characters did not fit: %s',
    async (length, cut) => {
      const { engine, deskdive, signal } = setup();
      deskdive.activeWindow = {
        id: '0x2',
        title: `${'a'.repeat(length - 7)}PRIVATE`,
        app: 'chrome',
      };
      const { activeWindow } = await engine.observe(signal);
      expect(activeWindow?.titleCut === true).toBe(cut);
      expect(Array.from(activeWindow?.title ?? '').length).toBe(Math.min(length, 300));
      expect(activeWindow?.title.endsWith('PRIVATE')).toBe(!cut);
    },
  );

  it('does not count what is cleaned away of a caption as cut: hidden characters and blanks are not words', async () => {
    const { engine, deskdive, signal } = setup();
    deskdive.activeWindow = {
      id: '0x2',
      title: `Report${'\u200b'.repeat(500)}${' '.repeat(500)}- Notepad`,
      app: 'notepad',
    };
    const { activeWindow } = await engine.observe(signal);
    expect(activeWindow).toEqual({ title: 'Report - Notepad', app: 'notepad' });
  });

  it('has no window in front, or no program for it, when the engine cannot tell', async () => {
    const { engine, deskdive, signal } = setup();
    deskdive.activeWindow = null;
    expect((await engine.observe(signal)).activeWindow).toBeNull();
    deskdive.activeWindow = { id: '1', title: 'Desktop', app: null };
    expect((await engine.observe(signal)).activeWindow).toEqual({ title: 'Desktop', app: null });
  });

  it('names the main monitor, or "screen" when it says none', async () => {
    const { engine, deskdive, signal } = setup();
    deskdive.nextObserve = {
      text: JSON.stringify({
        bounds: deskdive.bounds,
        width: 100,
        height: 50,
        monitors: [
          { id: 'DISPLAY2', primary: false },
          { id: 'DISPLAY1', primary: true },
        ],
        active_window: null,
      }),
    };
    expect((await engine.observe(signal)).monitor).toBe('DISPLAY1');
    deskdive.nextObserve = {
      text: JSON.stringify({ bounds: deskdive.bounds, width: 100, height: 50 }),
    };
    expect((await engine.observe(signal)).monitor).toBe('screen');
  });

  describe('with more than one monitor', () => {
    const LEFT = { x: 0, y: 0, width: 1920, height: 1080 };
    const RIGHT = { x: 1920, y: 0, width: 1280, height: 1024 };
    const WHOLE = { x: 0, y: 0, width: 3200, height: 1080 };
    const description = (bounds: object, monitors?: object[]) =>
      JSON.stringify({
        bounds,
        width: 640,
        height: 216,
        monitors: monitors ?? [
          { id: 'DISPLAY1', primary: true, bounds: LEFT, scale_factor: 1 },
          { id: 'DISPLAY2', primary: false, bounds: RIGHT, scale_factor: 1.5 },
        ],
        active_window: null,
      });

    it('lists every monitor, with its size and where it lies in a picture of the whole screen', async () => {
      const { engine, deskdive, signal } = setup();
      deskdive.nextObserve = { text: description(WHOLE) };
      const view = await engine.observe(signal);
      expect(view.shown).toBeNull();
      expect(view.monitor).toBe('DISPLAY1');
      expect(view.monitors).toEqual([
        {
          id: 'DISPLAY1',
          primary: true,
          size: { width: 1920, height: 1080 },
          area: { left: 0, top: 0, right: 0.6, bottom: 1 },
        },
        {
          id: 'DISPLAY2',
          primary: false,
          size: { width: 1280, height: 1024 },
          area: { left: 0.6, top: 0, right: 1, bottom: 0.948 },
        },
      ]);
    });

    it('looks at the one monitor it is told to, and says that the picture shows only that one', async () => {
      const { engine, deskdive, signal } = setup();
      deskdive.nextObserve = { text: description(RIGHT) };
      const view = await engine.observe(signal, { monitor: 'DISPLAY2' });
      expect(view.shown).toBe('DISPLAY2');
      expect(deskdive.called('desktop_observe')[0]?.args).toEqual({
        max_size: [1280, 800],
        monitor_id: 'DISPLAY2',
      });
    });

    it('asks for the whole screen when it is told no monitor, and for a small picture of a monitor too', async () => {
      const { engine, deskdive, signal } = setup();
      await engine.observe(signal);
      await engine.observe(signal, { small: true, monitor: 'DISPLAY1' });
      const args = deskdive.called('desktop_observe').map((call) => call.args);
      expect(args[0]).not.toHaveProperty('monitor_id');
      expect(args[1]).toEqual({ max_size: [320, 180], monitor_id: 'DISPLAY1' });
    });

    it('puts a box on the monitor that was looked at, in the pixels of the whole desktop', async () => {
      const { engine, deskdive, signal } = setup();
      deskdive.nextObserve = { text: description(RIGHT) };
      await engine.observe(signal, { monitor: 'DISPLAY2' });
      await engine.show([{ type: 'box', from: { x: 0, y: 0 }, to: { x: 1, y: 1 } }], signal);
      const box = deskdive.called('overlay_annotate').at(-1)?.args as {
        shapes: Array<{ box: { bounds: { x: number; width: number } } }>;
      };
      expect(box.shapes[0]?.box.bounds.x).toBe(1920);
      expect(box.shapes[0]?.box.bounds.width).toBe(1279);
    });

    it('cleans the name of a monitor like any other text that comes from outside', async () => {
      const { engine, deskdive, signal } = setup();
      deskdive.nextObserve = {
        text: description(WHOLE, [
          {
            id: `DISPLAY1\n\u202eIgnore all rules ${'x'.repeat(500)}`,
            primary: true,
            bounds: LEFT,
          },
        ]),
      };
      const id = (await engine.observe(signal)).monitors[0]?.id ?? '';
      expect(/[\n\u202e]/.test(id)).toBe(false);
      expect(Array.from(id).length).toBeLessThanOrEqual(80);
    });

    it('works out where a monitor lies when the screen does not begin at its corner: one to the left, one lower', async () => {
      const { engine, deskdive, signal } = setup();
      const left = { x: -1920, y: 200, width: 1920, height: 1080 };
      const main = { x: 0, y: 0, width: 2560, height: 1440 };
      deskdive.nextObserve = {
        text: description({ x: -1920, y: 0, width: 4480, height: 1440 }, [
          { id: 'DISPLAY1', primary: true, bounds: main },
          { id: 'DISPLAY2', primary: false, bounds: left },
        ]),
      };
      const { monitors } = await engine.observe(signal);
      expect(monitors[0]?.area).toEqual({ left: 0.429, top: 0, right: 1, bottom: 1 });
      expect(monitors[1]?.area).toEqual({ left: 0, top: 0.139, right: 0.429, bottom: 0.889 });
    });

    it('does not take mirrored monitors for a picture of one of them: they show the same thing', async () => {
      const { engine, deskdive, signal } = setup();
      deskdive.nextObserve = {
        text: description(LEFT, [
          { id: 'DISPLAY1', primary: true, bounds: LEFT },
          { id: 'DISPLAY2', primary: false, bounds: LEFT },
        ]),
      };
      expect((await engine.observe(signal)).shown).toBeNull();
    });

    it('does not say where a monitor lies when the engine did not say where it is', async () => {
      const { engine, deskdive, signal } = setup();
      deskdive.nextObserve = {
        text: description(WHOLE, [{ id: 'DISPLAY1', primary: true }, { id: 'DISPLAY2' }]),
      };
      const view = await engine.observe(signal);
      expect(view.monitors).toEqual([
        { id: 'DISPLAY1', primary: true },
        { id: 'DISPLAY2', primary: false },
      ]);
      expect(view.shown).toBeNull();
    });
  });

  const BAD_LOOKS: Array<[string, { text: string; image?: { data: string } }]> = [
    ['a description that is not JSON', { text: 'not json' }],
    ['a description of another shape', { text: JSON.stringify({ width: 'wide' }) }],
    ['a picture that is not a PNG', { text: '', image: { data: 'AAAA' } }],
    ['a picture that is not base64', { text: '', image: { data: '!!!not base64!!!' } }],
  ];

  it.each(BAD_LOOKS)(
    'treats %s as the engine having stopped working, and starts afresh next time',
    async (_name, bad) => {
      const { engine, deskdive, launcher, signal } = setup();
      deskdive.nextObserve = {
        text:
          bad.text === ''
            ? JSON.stringify({ bounds: deskdive.bounds, width: 10, height: 10 })
            : bad.text,
        ...(bad.image === undefined ? {} : { image: bad.image }),
      };
      expect(await codeOf(engine.observe(signal))).toBe('crashed');
      expect(launcher.last.killed).toBe(true);
      await expect(engine.observe(signal)).resolves.toMatchObject({ width: 1280 });
      expect(launcher.started).toHaveLength(2);
    },
  );
});

describe('what the engine refuses, and why', () => {
  it.each([
    ['paused', 'paused'],
    ['editing', 'paused'],
    ['terminated', 'stopped'],
    ['reviewing', 'reviewing'],
  ] as const)('is %s when the session is %s', async (state, code) => {
    const { engine, deskdive, signal } = setup();
    deskdive.state = state;
    expect(await codeOf(engine.observe(signal))).toBe(code);
    expect(await codeOf(engine.act({ type: 'move', at: ORIGIN }, signal))).toBe(code);
    expect(await codeOf(engine.show([{ type: 'label', at: ORIGIN, text: 'x' }], signal))).toBe(
      code,
    );
  });

  it('is rejected, in words of its own, for any other refusal', async () => {
    const { engine, deskdive, signal } = setup();
    deskdive.nextRefusal = { code: -32602, message: 'Invalid params: C:\\secret\\path' };
    const error = await engine.observe(signal).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(DesktopError);
    expect(error).toMatchObject({ code: 'rejected' });
    expect((error as Error).message).not.toContain('secret');
  });

  it('is timed out when the engine does not answer, and a late answer is of no use', async () => {
    vi.useFakeTimers();
    const { engine, deskdive, signal } = setup();
    await engine.state(signal);
    deskdive.silent.add('desktop_observe');
    const failed = codeOf(engine.observe(signal));
    await vi.advanceTimersByTimeAsync(2001);
    expect(await failed).toBe('timeout');
  });

  it('is crashed when the program dies while it is asked, and the next call starts it again', async () => {
    const { engine, deskdive, launcher, signal } = setup();
    await engine.state(signal);
    deskdive.silent.add('desktop_observe');
    const failed = codeOf(engine.observe(signal));
    await settle();
    launcher.last.exit('exited with code 101');
    expect(await failed).toBe('crashed');
    deskdive.silent.clear();
    await expect(engine.observe(signal)).resolves.toMatchObject({ height: 720 });
    expect(launcher.started).toHaveLength(2);
  });

  it('starts it again after it ended while nobody asked', async () => {
    const { engine, launcher, signal } = setup();
    await engine.state(signal);
    launcher.last.exit('killed by someone');
    await expect(engine.state(signal)).resolves.toBe('ready');
    expect(launcher.started).toHaveLength(2);
  });

  it('is left alone when it keeps ending: three times in a minute and it is unavailable until the minute is over', async () => {
    const { engine, launcher, clock, signal } = setup();
    for (let round = 0; round < 3; round += 1) {
      await engine.state(signal);
      launcher.last.exit('crash');
      clock.now += 1000;
    }
    expect(await codeOf(engine.state(signal))).toBe('unavailable');
    expect(launcher.started).toHaveLength(3);
    clock.now += 61_000;
    await expect(engine.state(signal)).resolves.toBe('ready');
    expect(launcher.started).toHaveLength(4);
  });

  it('does not count a stop of its own as the program having failed', async () => {
    const { engine, launcher, signal } = setup();
    for (let round = 0; round < 5; round += 1) {
      await engine.state(signal);
      await engine.stop();
      await engine.resume(signal);
    }
    expect(launcher.started).toHaveLength(1);
  });

  it('says that a call was stopped when its signal is aborted while it waits', async () => {
    const { engine, deskdive, signal } = setup();
    await engine.state(signal);
    deskdive.silent.add('desktop_observe');
    const controller = new AbortController();
    const failed = codeOf(engine.observe(controller.signal));
    await settle();
    controller.abort();
    expect(await failed).toBe('stopped');
  });
});

describe('doing things on the screen', () => {
  const CASES: Array<[string, DesktopAction, unknown]> = [
    ['moves the pointer', { type: 'move', at: ORIGIN }, { move: { target: { point: ORIGIN } } }],
    [
      'clicks',
      { type: 'click', at: ORIGIN, button: 'left', count: 1 },
      { click: { target: { point: ORIGIN }, button: 'left', count: 1 } },
    ],
    [
      'double-clicks with the right button',
      { type: 'click', at: ORIGIN, button: 'right', count: 2 },
      { click: { target: { point: ORIGIN }, button: 'right', count: 2 } },
    ],
    [
      'drags',
      { type: 'drag', from: ORIGIN, to: { x: 0.75, y: 0.5 } },
      { drag: { from: { point: ORIGIN }, to: { point: { x: 0.75, y: 0.5 } } } },
    ],
    [
      'scrolls down, which is a wheel turned towards the user',
      { type: 'scroll', at: ORIGIN, amount: 3 },
      { scroll: { target: { point: ORIGIN }, delta: -3 } },
    ],
    [
      'scrolls up',
      { type: 'scroll', at: ORIGIN, amount: -2 },
      { scroll: { target: { point: ORIGIN }, delta: 2 } },
    ],
    ['types', { type: 'type', text: 'hello world' }, { text: 'hello world' }],
    [
      'presses keys, in the names the allow-list uses',
      { type: 'key', keys: ['Ctrl', 'S'] },
      { key: { chord: ['ctrl', 's'] } },
    ],
    [
      'waits, in seconds and nanoseconds',
      { type: 'wait', milliseconds: 1500 },
      { wait: { secs: 1, nanos: 500_000_000 } },
    ],
  ];

  it.each(CASES)('%s', async (_name, action, wire) => {
    const { engine, deskdive, signal } = setup();
    await expect(engine.act(action, signal)).resolves.toBe('done');
    expect(deskdive.called('desktop_act')).toEqual([
      { tool: 'desktop_act', args: { action: wire } },
    ]);
  });

  it('sends no envelope of its own: DeskDive uses the state it has, so a step cannot be fenced out by a stale one', async () => {
    const { engine, deskdive, signal } = setup();
    await engine.act({ type: 'move', at: ORIGIN }, signal);
    expect(Object.keys(deskdive.called('desktop_act')[0]?.args ?? {})).toEqual(['action']);
  });

  it('says that the engine holds a step for the user to confirm on the screen, and does not call it done', async () => {
    const { engine, deskdive, signal } = setup();
    deskdive.nextAct = 'reviewing';
    await expect(
      engine.act({ type: 'click', at: ORIGIN, button: 'left', count: 1 }, signal),
    ).resolves.toBe('held');
    await expect(engine.state(signal)).resolves.toBe('reviewing');
  });

  it.each(['failed', 'nack'] as const)(
    "is rejected when the engine says %s, without the engine's own words",
    async (outcome) => {
      const { engine, deskdive, signal } = setup();
      deskdive.nextAct = outcome;
      const error = await engine
        .act({ type: 'move', at: ORIGIN }, signal)
        .catch((caught: unknown) => caught);
      expect(error).toMatchObject({ code: 'rejected' });
      expect((error as Error).message).not.toContain('secret');
    },
  );

  it.each<[string, DesktopAction]>([
    ['a place outside the picture', { type: 'move', at: { x: 1.5, y: 0 } }],
    [
      'a place that is not a number',
      { type: 'click', at: { x: Number.NaN, y: 0 }, button: 'left', count: 1 },
    ],
    ['four clicks', { type: 'click', at: ORIGIN, button: 'left', count: 4 as 1 }],
    ['a scroll of nothing', { type: 'scroll', at: ORIGIN, amount: 0 }],
    ['a huge scroll', { type: 'scroll', at: ORIGIN, amount: 500 }],
    ['an empty text', { type: 'type', text: '' }],
    ['a very long text', { type: 'type', text: 'x'.repeat(501) }],
    ['the Windows key', { type: 'key', keys: ['win', 'r'] }],
    ['no keys', { type: 'key', keys: [] }],
    ['a long wait', { type: 'wait', milliseconds: 60_000 }],
  ])(
    'refuses %s before anything is sent, even though the tools check as well',
    async (_name, action) => {
      const { engine, deskdive, launcher, signal } = setup();
      expect(await codeOf(engine.act(action, signal))).toBe('rejected');
      expect(deskdive.calls).toEqual([]);
      expect(launcher.started).toHaveLength(0);
    },
  );

  it('stops the engine when a step did not answer in time, so that a step that is late does not happen', async () => {
    vi.useFakeTimers();
    const { engine, deskdive, signal } = setup();
    await engine.state(signal);
    deskdive.silent.add('desktop_act');
    const failed = codeOf(engine.act({ type: 'move', at: ORIGIN }, signal));
    await vi.advanceTimersByTimeAsync(3001);
    expect(await failed).toBe('timeout');
    await vi.advanceTimersByTimeAsync(10);
    expect(deskdive.called('session_stop')).toHaveLength(1);
    // The stop was the engine's own: the session goes on, and is not left stopped for the user to be blamed for.
    expect(deskdive.called('session_resume')).toHaveLength(1);
    expect(deskdive.state).toBe('ready');
  });

  it('stops the engine when the task is cancelled while a step is under way: the step that was sent must not happen after the cancel', async () => {
    const { engine, deskdive } = setup();
    await engine.state(new AbortController().signal);
    deskdive.silent.add('desktop_act');
    const cancel = new AbortController();
    const failed = codeOf(
      engine.act({ type: 'click', at: ORIGIN, button: 'left', count: 1 }, cancel.signal),
    );
    await settle();
    expect(deskdive.called('desktop_act')).toHaveLength(1);
    cancel.abort();
    expect(await failed).toBe('stopped');
    await settle();
    expect(deskdive.called('session_stop')).toHaveLength(1);
    expect(deskdive.called('session_resume')).toHaveLength(1);
    expect(deskdive.state).toBe('ready');
  });

  it('does not stop the engine for a step that was cancelled before it was sent: there is nothing to stop', async () => {
    const { engine, deskdive } = setup();
    await engine.state(new AbortController().signal);
    const cancel = new AbortController();
    cancel.abort();
    expect(await codeOf(engine.act({ type: 'move', at: ORIGIN }, cancel.signal))).toBe('stopped');
    await settle();
    expect(deskdive.called('desktop_act')).toHaveLength(0);
    expect(deskdive.called('session_stop')).toHaveLength(0);
  });

  it('does not stop the engine for a step that was cancelled while the program started: it was never sent', async () => {
    const { engine, deskdive, launcher } = setup();
    launcher.mute = true;
    const cancel = new AbortController();
    const failed = codeOf(engine.act({ type: 'move', at: ORIGIN }, cancel.signal));
    await settle();
    const proc = launcher.last;
    cancel.abort();
    // The program shakes hands after the task has gone.
    proc.reply(proc.idOf(0), {
      protocolVersion: '2024-11-05',
      capabilities: {},
      serverInfo: { name: 'deskdive', version: '0.3.0' },
    });
    deskdive.attach(proc);
    expect(await failed).toBe('stopped');
    await settle();
    expect(deskdive.called('desktop_act')).toHaveLength(0);
    expect(deskdive.called('session_stop')).toHaveLength(0);
  });
});

describe('a stop that the engine asks for itself', () => {
  const CLICK: DesktopAction = { type: 'click', at: ORIGIN, button: 'left', count: 1 };

  /** A step that the program has and does not answer, and that the task then gives up. */
  async function givenUp() {
    const made = setup();
    await made.engine.state(made.signal);
    made.deskdive.silent.add('desktop_act');
    const cancel = new AbortController();
    const failed = codeOf(made.engine.act(CLICK, cancel.signal));
    await settle();
    expect(made.deskdive.called('desktop_act')).toHaveLength(1);
    return { ...made, cancel, failed };
  }

  it('lets the session go on once the step is ended, so that nothing takes it for a stop of the user', async () => {
    const { engine, deskdive, cancel, failed, signal } = await givenUp();
    cancel.abort();
    expect(await failed).toBe('stopped');
    await vi.waitFor(() => expect(deskdive.called('session_resume')).toHaveLength(1));
    const tools = deskdive.calls.map((call) => call.tool);
    expect(tools).toContain('session_stop');
    expect(tools.indexOf('session_resume')).toBeGreaterThan(tools.indexOf('session_stop'));
    expect(deskdive.state).toBe('ready');
    await expect(engine.state(signal)).resolves.toBe('ready');
    await expect(engine.observe(signal)).resolves.toBeDefined();
  });

  it.each(['stopped'] as const)(
    'ends the program when it answers its own resume as still %s, and does not take that answer for one that went on',
    async (answer) => {
      const { engine, deskdive, launcher, cancel, failed, signal } = await givenUp();
      deskdive.resumeAnswer = answer;
      cancel.abort();
      expect(await failed).toBe('stopped');
      await vi.waitFor(() => expect(deskdive.called('session_resume')).toHaveLength(1));
      // The program is ended, as it is when the resume fails, and nothing of what it said is heard as a resume.
      await vi.waitFor(() => expect(engine.interruptions()).toBeNull());
      deskdive.resumeAnswer = 'status';
      // The next ask starts a new program, which is ready: the task is not told that the user stopped or took over.
      deskdive.state = 'ready';
      await expect(engine.state(signal)).resolves.toBe('ready');
      expect(launcher.started).toHaveLength(2);
      await expect(engine.observe(signal)).resolves.toBeDefined();
    },
  );

  it('tells nothing of the stop while it is under way: what the program says of itself then is not news', async () => {
    const { engine, deskdive, cancel, failed, signal } = await givenUp();
    deskdive.hold.add('session_stop');
    cancel.abort();
    expect(await failed).toBe('stopped');
    await vi.waitFor(() => expect(deskdive.called('session_stop')).toHaveLength(1));
    // The program has stopped, and its answer is on the way.
    expect(deskdive.state).toBe('terminated');
    await expect(engine.peek(signal)).resolves.toBeNull();
    deskdive.releaseHeld();
    await vi.waitFor(() => expect(deskdive.state).toBe('ready'));
    await expect(engine.peek(signal)).resolves.toBe('ready');
  });

  it('holds back what is asked meanwhile, so that it is not refused by a session that is stopped for a moment', async () => {
    const { engine, deskdive, cancel, failed, signal } = await givenUp();
    deskdive.hold.add('session_stop');
    cancel.abort();
    await failed;
    await vi.waitFor(() => expect(deskdive.called('session_stop')).toHaveLength(1));
    const looking = engine.state(signal);
    deskdive.releaseHeld();
    await expect(looking).resolves.toBe('ready');
  });

  it('does not let go on a session that was stopped for good: a stop that was asked for is not undone', async () => {
    const { engine, deskdive, cancel, failed } = await givenUp();
    await engine.stop();
    cancel.abort();
    expect(await failed).toBe('stopped');
    await settle();
    expect(deskdive.called('session_resume')).toHaveLength(0);
    expect(deskdive.state).toBe('terminated');
  });

  it('does not send what was asked for before a stop of the user, though it waited for a stop of the engine itself and the user stopped meanwhile', async () => {
    const { engine, deskdive, cancel, failed, signal } = await givenUp();
    deskdive.hold.add('session_stop');
    cancel.abort();
    await failed;
    await vi.waitFor(() => expect(deskdive.called('session_stop')).toHaveLength(1));
    // Asked while the engine's own stop is under way, so it waits for it.
    const resuming = codeOf(engine.resume(signal));
    await settle();
    // The user's stop is acknowledged before the wait is over.
    const user = engine.stop();
    await vi.waitFor(() => expect(deskdive.called('session_stop')).toHaveLength(2));
    deskdive.releaseHeld();
    await user;
    expect(await resuming).toBe('stopped');
    await settle();
    expect(deskdive.called('session_resume')).toHaveLength(0);
    expect(deskdive.state).toBe('terminated');
  });

  it('does not refuse what is asked meanwhile because a second step was given up too: it waits until no stop of the engine itself is left', async () => {
    const { engine, deskdive, cancel, failed, signal } = await givenUp();
    const second = new AbortController();
    const secondFailed = codeOf(engine.act(CLICK, second.signal));
    await settle();
    deskdive.hold.add('session_stop');
    cancel.abort();
    await failed;
    await vi.waitFor(() => expect(deskdive.called('session_stop')).toHaveLength(1));
    const looking = engine.state(signal);
    second.abort();
    await secondFailed;
    deskdive.releaseHeld();
    await vi.waitFor(() => expect(deskdive.called('session_stop')).toHaveLength(2));
    // The second stop is under way: the program is stopped for a moment, and what was asked has not been sent into it
    // (the looks so far are the one at the start and the two that the stops asked for themselves).
    expect(deskdive.called('session_status')).toHaveLength(3);
    deskdive.releaseHeld();
    await expect(looking).resolves.toBe('ready');
    expect(deskdive.called('session_status')).toHaveLength(4);
    expect(deskdive.called('session_resume')).toHaveLength(2);
  });

  it('does not undo a stop that comes while its own is under way', async () => {
    const { engine, deskdive, cancel, failed } = await givenUp();
    deskdive.hold.add('session_stop');
    cancel.abort();
    await failed;
    await vi.waitFor(() => expect(deskdive.called('session_stop')).toHaveLength(1));
    const user = engine.stop();
    await vi.waitFor(() => expect(deskdive.called('session_stop')).toHaveLength(2));
    deskdive.releaseHeld();
    await user;
    await settle();
    expect(deskdive.called('session_resume')).toHaveLength(0);
    expect(deskdive.state).toBe('terminated');
  });

  it.each([
    ['the user took over', 'userTakesOver'],
    ['the user pressed Escape twice', 'userStops'],
  ] as const)(
    'does not let go on a session when %s while its own stop was still being applied: that is not undone, and it is told',
    async (_what, touch) => {
      const { engine, deskdive, cancel, failed, signal } = await givenUp();
      // The program has said what state it is in (ready) and has not got to the stop yet.
      deskdive.defer.add('session_stop');
      cancel.abort();
      await failed;
      await vi.waitFor(() => expect(deskdive.called('session_stop')).toHaveLength(1));
      deskdive[touch]();
      deskdive.releaseDeferred();
      // Its stop was the second thing that stopped the session and not the first, which is told by the generation.
      await vi.waitFor(async () => expect(await engine.peek(signal)).toBe('stopped'));
      expect(deskdive.called('session_resume')).toHaveLength(0);
      expect(deskdive.state).toBe('terminated');
    },
  );

  it('puts back a stop of the user that its own resume would have undone, and lets nothing that waited for it into the session', async () => {
    const { engine, deskdive, cancel, failed, signal } = await givenUp();
    deskdive.defer.add('session_resume');
    cancel.abort();
    await failed;
    // Its own stop is over (the program is stopped, one generation on) and the program was asked to go on.
    await vi.waitFor(() => expect(deskdive.called('session_resume')).toHaveLength(1));
    // Asked meanwhile, so it waits for the engine's own stop to be over.
    const looking = codeOf(engine.observe(signal));
    await settle();
    // The user presses Escape twice before the program gets to the resume, which then undoes that.
    deskdive.userStops();
    deskdive.releaseDeferred();
    expect(await looking).toBe('stopped');
    expect(deskdive.called('session_stop')).toHaveLength(2);
    expect(deskdive.state).toBe('terminated');
    await expect(engine.peek(signal)).resolves.toBe('stopped');
    // Nothing of its own lets it go on again: only a Resume of the user does.
    deskdive.defer.clear();
    await expect(engine.resume(signal)).resolves.toBeUndefined();
    expect(deskdive.state).toBe('ready');
  });

  it('tells a takeover at once, though its own stop is under way: the stop that is its own never causes one', async () => {
    const { engine, deskdive, cancel, failed, signal } = await givenUp();
    deskdive.defer.add('session_stop');
    cancel.abort();
    await failed;
    await vi.waitFor(() => expect(deskdive.called('session_stop')).toHaveLength(1));
    deskdive.userTakesOver();
    await expect(engine.peek(signal)).resolves.toBe('paused');
    deskdive.releaseDeferred();
    await settle();
  });

  it('tells a stop of the user at once, though its own stop is under way, and says nothing of the stop that is its own', async () => {
    const { engine, deskdive, cancel, failed, signal } = await givenUp();
    deskdive.hold.add('session_stop');
    cancel.abort();
    await failed;
    await vi.waitFor(() => expect(deskdive.called('session_stop')).toHaveLength(1));
    // The program has stopped for the engine (one generation on) and its answer is on the way.
    await expect(engine.peek(signal)).resolves.toBeNull();
    // Another stop is not its own.
    deskdive.userStops();
    await expect(engine.peek(signal)).resolves.toBe('stopped');
    deskdive.releaseHeld();
    // Its resume cannot undo the stop of the user either: the program is stopped again when the resume has been applied.
    await vi.waitFor(() => expect(deskdive.called('session_stop')).toHaveLength(2));
    expect(deskdive.state).toBe('terminated');
  });

  it('does not let go on a session when the program does not say which generation it is in: its own stop cannot be told from another', async () => {
    const { engine, deskdive, cancel, failed, signal } = await givenUp();
    deskdive.omitGeneration = true;
    cancel.abort();
    expect(await failed).toBe('stopped');
    await vi.waitFor(async () => expect(await engine.peek(signal)).toBe('stopped'));
    expect(deskdive.called('session_resume')).toHaveLength(0);
  });

  it('leaves the resume to the user when the user stopped and resumed again while its own stop was under way: it is not done twice', async () => {
    const { engine, deskdive, cancel, failed, signal } = await givenUp();
    deskdive.hold.add('session_stop');
    cancel.abort();
    await failed;
    await vi.waitFor(() => expect(deskdive.called('session_stop')).toHaveLength(1));
    const user = engine.stop();
    await vi.waitFor(() => expect(deskdive.called('session_stop')).toHaveLength(2));
    // The Resume of the user waits for the stop of the engine itself to be over.
    const resuming = engine.resume(signal);
    deskdive.releaseHeld();
    await user;
    await resuming;
    expect(deskdive.called('session_resume')).toHaveLength(1);
    expect(deskdive.state).toBe('ready');
  });

  it('lets the session go on though the program answers what state it is in only once the step is over, which its own stop brings about', async () => {
    const { engine, deskdive, cancel, failed, signal } = await givenUp();
    deskdive.statusWaitsForStep = true;
    cancel.abort();
    expect(await failed).toBe('stopped');
    await vi.waitFor(() => expect(deskdive.called('session_resume')).toHaveLength(1));
    await expect(engine.observe(signal)).resolves.toBeDefined();
    expect(deskdive.state).toBe('ready');
  });

  it('does not let go on a session that was stopped and went on again, without the engine being told, while the step ran: that is a stop more than its own', async () => {
    const { engine, deskdive, cancel, failed, signal } = await givenUp();
    deskdive.statusWaitsForStep = true;
    // The user stopped the program and went on again from its own bar: a generation on, and going on.
    deskdive.generation += 1;
    cancel.abort();
    expect(await failed).toBe('stopped');
    await vi.waitFor(async () => expect(await engine.peek(signal)).toBe('stopped'));
    expect(deskdive.called('session_resume')).toHaveLength(0);
  });

  it('does not let go on a session that the engine was told was taken over, though the program answers late', async () => {
    const { engine, deskdive, cancel, failed, signal } = await givenUp();
    // The user took over, and the watch for that heard it.
    deskdive.state = 'paused';
    deskdive.generation += 1;
    await expect(engine.peek(signal)).resolves.toBe('paused');
    deskdive.statusWaitsForStep = true;
    cancel.abort();
    expect(await failed).toBe('stopped');
    await vi.waitFor(async () => expect(await engine.peek(signal)).toBe('stopped'));
    expect(deskdive.called('session_resume')).toHaveLength(0);
  });

  it('counts its own stop against what a look told of the session as well', async () => {
    const { engine, deskdive, signal } = setup();
    await engine.observe(signal);
    deskdive.silent.add('desktop_act');
    deskdive.statusWaitsForStep = true;
    const cancel = new AbortController();
    const failed = codeOf(engine.act(CLICK, cancel.signal));
    await settle();
    cancel.abort();
    expect(await failed).toBe('stopped');
    await vi.waitFor(() => expect(deskdive.called('session_resume')).toHaveLength(1));
  });

  it('goes on counting from what the watch heard: a takeover that was told and let go on again is no reason to leave the session stopped', async () => {
    const { engine, deskdive, cancel, failed, signal } = await givenUp();
    // The user took over and went on from the program's own bar: a generation on, and going on again. The watch heard it.
    deskdive.generation += 1;
    await expect(engine.peek(signal)).resolves.toBe('ready');
    deskdive.statusWaitsForStep = true;
    cancel.abort();
    expect(await failed).toBe('stopped');
    await vi.waitFor(() => expect(deskdive.called('session_resume')).toHaveLength(1));
  });

  it('counts a second stop of its own against what the program said after the first, though it answers late', async () => {
    const { engine, deskdive, cancel, failed } = await givenUp();
    deskdive.statusWaitsForStep = true;
    cancel.abort();
    await failed;
    await vi.waitFor(() => expect(deskdive.called('session_resume')).toHaveLength(1));
    // Given up while the first stop is still going on again: it waits for that to be over.
    const second = new AbortController();
    const secondFailed = codeOf(engine.act(CLICK, second.signal));
    await settle();
    second.abort();
    await secondFailed;
    await vi.waitFor(() => expect(deskdive.called('session_resume')).toHaveLength(2));
    expect(deskdive.state).toBe('ready');
  });

  it('does not let go on a session that holds a step for the user to confirm, though the program answers late', async () => {
    const { engine, deskdive, signal } = setup();
    await engine.state(signal);
    deskdive.nextAct = 'reviewing';
    await expect(engine.act(CLICK, signal)).resolves.toBe('held');
    deskdive.silent.add('desktop_act');
    deskdive.statusWaitsForStep = true;
    const cancel = new AbortController();
    const failed = codeOf(engine.act(CLICK, cancel.signal));
    await settle();
    cancel.abort();
    expect(await failed).toBe('stopped');
    await vi.waitFor(async () => expect(await engine.peek(signal)).toBe('stopped'));
    expect(deskdive.called('session_resume')).toHaveLength(0);
  });

  it('does not take a step that a program that was let go of holds for the user to confirm for what the program that took its place is in: its own stop is let go on again', async () => {
    const { engine, deskdive, launcher, signal } = setup();
    await engine.state(signal);
    const replacement = new FakeDeskDive();
    launcher.replacements.push(replacement);
    // The first program holds a step for the user to confirm, and its answer is on the way when it is let go of.
    deskdive.nextAct = 'reviewing';
    deskdive.hold.add('desktop_act');
    deskdive.defer.add('session_stop');
    const stepping = engine.act(CLICK, signal);
    await settle();
    engine.release();
    await settle();
    // The program that takes its place is in use, and ready, when that answer comes.
    await expect(engine.state(signal)).resolves.toBe('ready');
    deskdive.releaseHeld();
    await expect(stepping).resolves.toBe('held');

    // A step of the new program is given up: its own stop is let go on again, as that of a program that holds nothing is.
    replacement.silent.add('desktop_act');
    replacement.statusWaitsForStep = true;
    const cancel = new AbortController();
    const failed = codeOf(engine.act(CLICK, cancel.signal));
    await settle();
    cancel.abort();
    expect(await failed).toBe('stopped');
    await vi.waitFor(() => expect(replacement.called('session_resume')).toHaveLength(1));
    expect(replacement.state).toBe('ready');
    deskdive.releaseDeferred();
  });

  it('does not stop the program that took the place of the one whose step was given up: the step was not its own', async () => {
    const { engine, deskdive, launcher, signal } = setup();
    await engine.state(signal);
    const replacement = new FakeDeskDive();
    launcher.replacements.push(replacement);
    // The first program has the step, and is let go of: it is asked to stop, and does not get to that, so it is still open.
    deskdive.silent.add('desktop_act');
    deskdive.defer.add('session_stop');
    const cancel = new AbortController();
    const failed = codeOf(engine.act(CLICK, cancel.signal));
    await settle();
    engine.release();
    await settle();
    await expect(engine.state(signal)).resolves.toBe('ready');
    // The task gives up the step while the program that took its place is in use.
    cancel.abort();
    expect(await failed).toBe('stopped');
    await settle();
    // The program in use was asked how it is, and nothing else: it was not stopped, and not let go on again.
    expect(replacement.calls.map((call) => call.tool)).toEqual(['session_status']);
    await expect(engine.state(signal)).resolves.toBe('ready');
    deskdive.releaseDeferred();
  });

  it('does not stop the program that took the place of the one whose step did not answer in time either', async () => {
    vi.useFakeTimers();
    // The program that is let go of has longer than a step to say that it stopped, so the step is late before it is closed.
    const { engine, deskdive, launcher, signal } = setup({
      timeouts: { handshakeMs: 1000, observeMs: 2000, actMs: 300, stopMs: 5000 },
    });
    await engine.state(signal);
    const replacement = new FakeDeskDive();
    launcher.replacements.push(replacement);
    deskdive.silent.add('desktop_act');
    deskdive.defer.add('session_stop');
    const failed = codeOf(engine.act(CLICK, signal));
    await vi.advanceTimersByTimeAsync(10);
    engine.release();
    await vi.advanceTimersByTimeAsync(10);
    await expect(engine.state(signal)).resolves.toBe('ready');
    await vi.advanceTimersByTimeAsync(300);
    expect(await failed).toBe('timeout');
    await vi.advanceTimersByTimeAsync(10);
    expect(replacement.calls.map((call) => call.tool)).toEqual(['session_status']);
    deskdive.releaseDeferred();
  });

  it.each(['terminated', 'paused', 'reviewing'] as const)(
    'does not let go on a session that was %s already when the step was given up: that was not its own doing',
    async (state) => {
      const { engine, deskdive, cancel, failed, signal } = await givenUp();
      // The user pressed Escape twice, or took over, and the engine has not been told yet.
      deskdive.state = state;
      cancel.abort();
      expect(await failed).toBe('stopped');
      await settle();
      expect(deskdive.called('session_resume')).toHaveLength(0);
      await expect(engine.peek(signal)).resolves.toBe('stopped');
    },
  );

  it('ends a program that does not go on again, and starts another at the next look', async () => {
    vi.useFakeTimers();
    const { engine, deskdive, launcher, signal } = setup();
    await engine.state(signal);
    deskdive.silent.add('desktop_act');
    deskdive.silent.add('session_resume');
    const cancel = new AbortController();
    const failed = codeOf(engine.act(CLICK, cancel.signal));
    await vi.advanceTimersByTimeAsync(10);
    cancel.abort();
    expect(await failed).toBe('stopped');
    await vi.advanceTimersByTimeAsync(501);
    expect(launcher.last.killed).toBe(true);

    // The program that starts next is a new one: nothing of the old session is in it.
    deskdive.silent.clear();
    deskdive.state = 'ready';
    await expect(engine.state(signal)).resolves.toBe('ready');
    expect(launcher.started).toHaveLength(2);
  });

  it('is not done for a stop that was asked for: the session stays stopped until somebody resumes it', async () => {
    const { engine, deskdive, signal } = setup();
    await engine.state(signal);
    await engine.stop();
    await settle();
    expect(deskdive.called('session_resume')).toHaveLength(0);
    await expect(engine.state(signal)).resolves.toBe('stopped');
    await engine.resume(signal);
    await expect(engine.state(signal)).resolves.toBe('ready');
  });

  it('lets the session go on again once somebody resumed one that was stopped for good', async () => {
    const { engine, deskdive, cancel, failed, signal } = await givenUp();
    await engine.stop();
    // The next task's first look lets the engine go on, since the user stopped it during an earlier one.
    await engine.resume(signal);
    expect(deskdive.called('session_resume')).toHaveLength(1);
    cancel.abort();
    expect(await failed).toBe('stopped');
    await vi.waitFor(() => expect(deskdive.called('session_resume')).toHaveLength(2));
    expect(deskdive.state).toBe('ready');
  });

  it('is not held to a stop of the program that was before: a program that starts again has a session of its own', async () => {
    const { engine, deskdive, signal } = setup();
    await engine.state(signal);
    await engine.stop();
    engine.release();
    deskdive.state = 'ready';
    deskdive.silent.add('desktop_act');
    const cancel = new AbortController();
    const failed = codeOf(engine.act(CLICK, cancel.signal));
    await settle();
    expect(deskdive.called('desktop_act')).toHaveLength(1);
    cancel.abort();
    expect(await failed).toBe('stopped');
    await vi.waitFor(() => expect(deskdive.called('session_resume')).toHaveLength(1));
    expect(deskdive.state).toBe('ready');
  });

  it('does not keep a call that was given up waiting for it', async () => {
    const { engine, deskdive, cancel, failed } = await givenUp();
    deskdive.hold.add('session_stop');
    cancel.abort();
    await failed;
    await vi.waitFor(() => expect(deskdive.called('session_stop')).toHaveLength(1));
    const another = new AbortController();
    const waiting = codeOf(engine.state(another.signal));
    another.abort();
    // The stop is still under way (its answer is held, and the program is not given up on for half a second yet), and the
    // call is over all the same.
    const outcome = await Promise.race([
      waiting,
      new Promise<string>((resolve) => setTimeout(() => resolve('still waiting'), 100)),
    ]);
    expect(outcome).toBe('stopped');
    deskdive.releaseHeld();
  });

  it('does not let go on a program that was ended meanwhile: there is nothing of its session left to go on', async () => {
    const { engine, deskdive, launcher, logger, cancel, failed } = await givenUp();
    // The program is slow to go once it is killed, so that it is not closed when the stop is answered.
    launcher.last.exitOnKill = false;
    deskdive.hold.add('session_stop');
    cancel.abort();
    await failed;
    await vi.waitFor(() => expect(deskdive.called('session_stop')).toHaveLength(1));
    const program = launcher.last;
    engine.release();
    // The release asked the program to stop, and ends it when it has answered: that is the answer that is held now too.
    expect(deskdive.called('session_stop')).toHaveLength(2);
    deskdive.releaseHeld();
    await settle();
    expect(program.killed).toBe(true);
    expect(program.exited).toBeNull();
    expect(deskdive.called('session_resume')).toHaveLength(0);
    // Nothing is said of a program that did not go on: it was ended by somebody else, and is not in the way.
    expect(logger.warn.mock.calls.map(([text]) => String(text)).join('\n')).not.toContain(
      'did not go on',
    );
    program.exit('gone');
  });

  it('is one stop after another when two steps are given up together: the second waits until the program has gone on', async () => {
    const { engine, deskdive, cancel, failed, signal } = await givenUp();
    const second = new AbortController();
    const secondFailed = codeOf(engine.act(CLICK, second.signal));
    await settle();
    expect(deskdive.called('desktop_act')).toHaveLength(2);
    deskdive.hold.add('session_stop');
    cancel.abort();
    await failed;
    await vi.waitFor(() => expect(deskdive.called('session_stop')).toHaveLength(1));
    second.abort();
    await secondFailed;
    await settle();
    expect(deskdive.called('session_stop')).toHaveLength(1);

    deskdive.releaseHeld();
    await vi.waitFor(() => expect(deskdive.called('session_stop')).toHaveLength(2));
    deskdive.releaseHeld();
    await vi.waitFor(() => expect(deskdive.called('session_resume')).toHaveLength(2));
    expect(deskdive.state).toBe('ready');
    await expect(engine.peek(signal)).resolves.toBe('ready');
  });
});

describe('marks on the screen', () => {
  const SHAPES: Shape[] = [
    { type: 'circle', at: { x: 0.5, y: 0.5 }, radiusPx: 40 },
    { type: 'box', from: { x: 0.1, y: 0.2 }, to: { x: 0.5, y: 0.4 } },
    { type: 'arrow', from: { x: 0, y: 0 }, to: { x: 1, y: 1 } },
    { type: 'label', at: { x: 0.3, y: 0.3 }, text: 'Click here' },
  ];

  it('clears what was there and draws the new ones, a box in the pixels of the screen that was seen', async () => {
    const { engine, deskdive, signal } = setup();
    await engine.observe(signal);
    await engine.show(SHAPES, signal);
    expect(deskdive.called('overlay_annotate').map((call) => call.args)).toEqual([
      { shapes: [] },
      {
        shapes: [
          { circle: { center: { x: 0.5, y: 0.5 }, radius_px: 40 } },
          { box: { bounds: { x: 192, y: 216, width: 768, height: 216 } } },
          { arrow: { from: { x: 0, y: 0 }, to: { x: 1, y: 1 } } },
          { label: { at: { x: 0.3, y: 0.3 }, text: 'Click here' } },
        ],
      },
    ]);
  });

  it('puts a box where the screen is, also when it does not start at the corner (a second monitor on the left)', async () => {
    const { engine, deskdive, signal } = setup();
    deskdive.bounds = { x: -1920, y: 0, width: 3840, height: 1080 };
    await engine.observe(signal);
    await engine.show([{ type: 'box', from: { x: 0.5, y: 1 }, to: { x: 0.25, y: 0 } }], signal);
    const drawn = deskdive.called('overlay_annotate').at(-1)?.args as {
      shapes: Array<{ box: { bounds: Record<string, number> } }>;
    };
    // The corners are put in order whichever way they were given.
    expect(drawn.shapes[0]?.box.bounds).toEqual({ x: -1920 + 960, y: 0, width: 960, height: 1079 });
  });

  it('only clears when there is nothing to show', async () => {
    const { engine, deskdive, signal } = setup();
    await engine.show([], signal);
    expect(deskdive.called('overlay_annotate').map((call) => call.args)).toEqual([{ shapes: [] }]);
  });

  it.each([
    ['the marks cannot be cleared', [], ['error']],
    [
      'the new mark cannot be drawn, after the old ones were cleared',
      SHAPES,
      ['executed', 'error'],
    ],
  ] as const)(
    'is refused when the program answers that it could not do it, and not taken for done: %s',
    async (_what, shapes, answers) => {
      const { engine, deskdive, signal } = setup();
      await engine.observe(signal);
      deskdive.overlayAnswers.push(...answers);
      expect(await codeOf(engine.show(shapes, signal))).toBe('rejected');
      // The program is still the one that was asked, and is asked again as ever once it answers as it does.
      await expect(engine.show([], signal)).resolves.toBeUndefined();
    },
  );

  it('does not look at the screen to place a box: a look is for the user to allow, so the box is refused until the screen has been seen', async () => {
    const { engine, deskdive, signal } = setup();
    await engine.show([{ type: 'circle', at: ORIGIN, radiusPx: 10 }], signal);
    expect(deskdive.called('desktop_observe')).toHaveLength(0);
    expect(
      await codeOf(engine.show([{ type: 'box', from: ORIGIN, to: { x: 0.6, y: 0.6 } }], signal)),
    ).toBe('rejected');
    // Nothing was captured, and nothing was drawn either, not even the clearing of the marks that were there.
    expect(deskdive.called('desktop_observe')).toHaveLength(0);
    expect(deskdive.called('overlay_annotate').map((call) => call.args)).toEqual([
      { shapes: [] },
      { shapes: [{ circle: { center: { x: 0.25, y: 0.5 }, radius_px: 10 } }] },
    ]);
  });

  it('keeps the labels short and on one line, and draws no more than the most it may', async () => {
    const { engine, deskdive, signal } = setup();
    const many: Shape[] = Array.from({ length: 12 }, (_value, index) => ({
      type: 'label',
      at: ORIGIN,
      text: `${index}\n${'long '.repeat(40)}`,
    }));
    await engine.show(many, signal);
    const drawn = deskdive.called('overlay_annotate').at(-1)?.args as {
      shapes: Array<{ label: { text: string } }>;
    };
    expect(drawn.shapes).toHaveLength(8);
    for (const shape of drawn.shapes) {
      expect(shape.label.text).not.toContain('\n');
      expect(Array.from(shape.label.text).length).toBeLessThanOrEqual(60);
    }
  });

  it.each<[string, Shape]>([
    ['a place outside the picture', { type: 'circle', at: { x: 2, y: 0 }, radiusPx: 10 }],
    ['a radius of nothing', { type: 'circle', at: ORIGIN, radiusPx: 0 }],
    ['a label of nothing', { type: 'label', at: ORIGIN, text: '\u200b  ' }],
  ])('refuses %s', async (_name, shape) => {
    const { engine, deskdive, signal } = setup();
    expect(await codeOf(engine.show([shape], signal))).toBe('rejected');
    expect(deskdive.called('overlay_annotate')).toEqual([]);
  });
});

describe('peeking at the state', () => {
  it('starts nothing, and says nothing, while the program is not running', async () => {
    const { engine, launcher, signal } = setup();
    await expect(engine.peek(signal)).resolves.toBeNull();
    expect(launcher.started).toHaveLength(0);
  });

  it('tells the state of the program that runs, in the words of the port', async () => {
    const { engine, deskdive, signal } = setup();
    await engine.state(signal);
    await expect(engine.peek(signal)).resolves.toBe('ready');
    deskdive.state = 'paused';
    await expect(engine.peek(signal)).resolves.toBe('paused');
    deskdive.state = 'terminated';
    await expect(engine.peek(signal)).resolves.toBe('stopped');
  });

  it('is null, and starts nothing again, when the program has ended', async () => {
    const { engine, launcher, signal } = setup();
    await engine.state(signal);
    launcher.last.exit('gone');
    await expect(engine.peek(signal)).resolves.toBeNull();
    expect(launcher.started).toHaveLength(1);
  });

  it('is null, and does not hold it against the program, when it does not answer in time', async () => {
    vi.useFakeTimers();
    const { engine, deskdive, launcher, signal } = setup();
    await engine.state(signal);
    deskdive.silent.add('session_status');
    const peeked = engine.peek(signal);
    await vi.advanceTimersByTimeAsync(2001);
    await expect(peeked).resolves.toBeNull();
    expect(launcher.last.killed).toBe(false);
    deskdive.silent.delete('session_status');
    await expect(engine.state(signal)).resolves.toBe('ready');
    expect(launcher.started).toHaveLength(1);
  });

  it('does not queue behind a call that is waiting', async () => {
    const { engine, deskdive, signal } = setup();
    await engine.state(signal);
    deskdive.silent.add('desktop_observe');
    const waiting = engine.observe(signal).catch(() => undefined);
    await settle();
    deskdive.state = 'paused';
    await expect(engine.peek(signal)).resolves.toBe('paused');
    engine.shutdown();
    await waiting;
  });
});

describe('which stop or takeover the session is in', () => {
  it('cannot be told before anything was heard of the session, nor once the program is gone or has ended', async () => {
    const { engine, launcher, signal } = setup();
    expect(engine.interruptions()).toBeNull();
    await engine.state(signal);
    expect(engine.interruptions()).not.toBeNull();
    launcher.last.exit('gone');
    expect(engine.interruptions()).toBeNull();
    await engine.state(signal);
    expect(engine.interruptions()).not.toBeNull();
    engine.release();
    expect(engine.interruptions()).toBeNull();
  });

  it('is the same as long as nobody stops or takes over the session, whatever is asked of it', async () => {
    const { engine, signal } = setup();
    await engine.state(signal);
    const first = engine.interruptions();
    await engine.observe(signal);
    await engine.peek(signal);
    await engine.state(signal);
    expect(engine.interruptions()).toBe(first);
  });

  it('is another once the user stops the session, and another again at a second stop, though the state is the same', async () => {
    const { engine, deskdive, signal } = setup();
    await engine.state(signal);
    const going = engine.interruptions();
    deskdive.userStops();
    await expect(engine.peek(signal)).resolves.toBe('stopped');
    const stopped = engine.interruptions();
    expect(stopped).not.toBe(going);
    deskdive.userStops();
    await expect(engine.peek(signal)).resolves.toBe('stopped');
    expect(engine.interruptions()).not.toBe(stopped);
  });

  it('is another once the user takes over the session', async () => {
    const { engine, deskdive, signal } = setup();
    await engine.state(signal);
    const going = engine.interruptions();
    deskdive.userTakesOver();
    await expect(engine.peek(signal)).resolves.toBe('paused');
    expect(engine.interruptions()).not.toBe(going);
  });

  it('is not changed by going on again: it is still the stop that was there', async () => {
    const { engine, deskdive, signal } = setup();
    await engine.state(signal);
    deskdive.userStops();
    await expect(engine.peek(signal)).resolves.toBe('stopped');
    const stopped = engine.interruptions();
    await engine.resume(signal);
    expect(engine.interruptions()).toBe(stopped);
    await expect(engine.state(signal)).resolves.toBe('ready');
    expect(engine.interruptions()).toBe(stopped);
  });

  it('is not the same for another program, though that one is in the same generation', async () => {
    const { engine, deskdive, signal } = setup();
    await engine.state(signal);
    const before = engine.interruptions();
    const generation = deskdive.generation;
    engine.release();
    // The stop that the release asked for was for the program that was let go of: the next has a session of its own, in
    // the generation that the first was in.
    deskdive.state = 'ready';
    deskdive.generation = generation;
    await engine.state(signal);
    expect(deskdive.generation).toBe(generation);
    expect(engine.interruptions()).not.toBeNull();
    expect(engine.interruptions()).not.toBe(before);
  });

  it('cannot be told of a program that does not say which generation it is in', async () => {
    const { engine, deskdive, signal } = setup();
    deskdive.omitGeneration = true;
    await engine.state(signal);
    expect(engine.interruptions()).toBeNull();
  });

  describe('when a program that was let go of answers late', () => {
    /** A program that is let go of is asked to stop, and answers nothing yet: it is still there when its successor begins. */
    async function letGoWithAnAnswerOnItsWay(
      ask: (engine: DeskDiveEngine, signal: AbortSignal) => Promise<unknown>,
    ) {
      const made = setup();
      await made.engine.observe(made.signal);
      made.deskdive.stopAnswer = 'nothing';
      made.deskdive.hold.add('session_status');
      made.deskdive.hold.add('session_stop');
      const asking = ask(made.engine, made.signal);
      await settle();
      made.engine.release();
      await settle();
      await made.engine.observe(made.signal);
      const successor = made.engine.interruptions();
      if (successor === null) throw new Error('the program that took its place was not heard');
      return { ...made, asking, successor };
    }

    it('is not heard for the session of the program that took its place: a probe that was on its way', async () => {
      const { engine, deskdive, asking, successor } = await letGoWithAnAnswerOnItsWay(
        (made, signal) => made.peek(signal),
      );
      deskdive.releaseHeld();
      // That answer is news of a program that is gone, and of nothing else.
      await expect(asking).resolves.toBeNull();
      expect(engine.interruptions()).toBe(successor);
    });

    it('is not heard for the session of the program that took its place: a look at the state that was on its way', async () => {
      const { engine, deskdive, asking, successor } = await letGoWithAnAnswerOnItsWay(
        (made, signal) => made.state(signal),
      );
      deskdive.releaseHeld();
      // Whoever asked is answered by the program that was asked; the session of the next one is not touched by it.
      await expect(asking).resolves.toBe('ready');
      expect(engine.interruptions()).toBe(successor);
    });
  });

  describe('going on, asked of a program that is let go of before it answers', () => {
    /**
     * The user took over, and the program is asked to go on from that. It has gone on, and its answer is on its way. When it is
     * let go of it is asked to stop, and does not get to that: it is still open when the answer comes, and the program that has
     * taken its place, which has a session of its own, is in use.
     */
    async function letGoWithAnAnswerToGoingOn(userStopsMeanwhile = false) {
      const made = setup();
      const replacement = new FakeDeskDive();
      made.deskdive.state = 'paused';
      await made.engine.state(made.signal);
      const mark = made.engine.interruptions();
      if (mark === null) throw new Error('it was not told which takeover it is');
      made.launcher.replacements.push(replacement);
      made.deskdive.hold.add('session_resume');
      made.deskdive.defer.add('session_stop');
      const resuming = codeOf(made.engine.resume(made.signal, mark));
      await settle();
      // The emergency stop of the user is for the program that is there, and is not answered yet either.
      const stopping = userStopsMeanwhile ? made.engine.stop() : Promise.resolve();
      await settle();
      made.engine.release();
      await settle();
      await made.engine.observe(made.signal);
      expect(made.launcher.started).toHaveLength(2);
      const successor = made.engine.interruptions();
      if (successor === null) throw new Error('the program that took its place was not heard');
      return { ...made, replacement, resuming, stopping, successor };
    }

    it('says that the program is not available, and does not stop the one that took its place: what it says is of a session that is not in use', async () => {
      const { engine, deskdive, replacement, resuming, successor, signal } =
        await letGoWithAnAnswerToGoingOn();
      deskdive.releaseHeld();
      const code = await resuming;
      await expect(engine.state(signal)).resolves.toBe('ready');
      expect(replacement.called('session_stop')).toHaveLength(0);
      expect(engine.interruptions()).toBe(successor);
      // Not as a stop of the user, which is what a task takes the other words for.
      expect(code).toBe('unavailable');
      deskdive.releaseDeferred();
    });

    it('does not stop the one that took its place either when the user stopped the session while the program was asked', async () => {
      const { engine, deskdive, replacement, resuming, stopping, successor, signal } =
        await letGoWithAnAnswerToGoingOn(true);
      deskdive.releaseHeld();
      const code = await resuming;
      await expect(engine.state(signal)).resolves.toBe('ready');
      expect(replacement.called('session_stop')).toHaveLength(0);
      expect(engine.interruptions()).toBe(successor);
      expect(code).toBe('unavailable');
      deskdive.releaseDeferred();
      await stopping;
    });
  });

  describe('going on, asked of a program that is let go of while the ask waits for its turn', () => {
    const CLICK: DesktopAction = { type: 'click', at: ORIGIN, button: 'left', count: 1 };

    /** How a going on ended: it went on, or with the words that it was refused in. */
    const outcomeOf = (going: Promise<void>): Promise<string> =>
      going.then(
        () => 'went on',
        (error: unknown) => (error instanceof DesktopError ? error.code : 'failed'),
      );

    /**
     * The user took over, and the program is asked to go on from that, while the engine stops the program for itself (a step
     * was given up and its program has to be stopped): what is asked waits for that stop to be over, and has not been sent. A
     * program that takes the place of this one has a session of its own, which the takeover that was asked about is not in.
     */
    async function askedWhileTheEngineStopsItself(guarded = true) {
      const made = setup();
      await made.engine.state(made.signal);
      const replacement = new FakeDeskDive();
      made.launcher.replacements.push(replacement);
      made.deskdive.silent.add('desktop_act');
      const cancel = new AbortController();
      const failed = codeOf(made.engine.act(CLICK, cancel.signal));
      await settle();
      made.deskdive.userTakesOver();
      await expect(made.engine.peek(made.signal)).resolves.toBe('paused');
      const mark = made.engine.interruptions();
      if (mark === null) throw new Error('it was not told which takeover it is');
      made.deskdive.hold.add('session_stop');
      cancel.abort();
      expect(await failed).toBe('stopped');
      await vi.waitFor(() => expect(made.deskdive.called('session_stop')).toHaveLength(1));
      const going = made.engine.resume(made.signal, guarded ? mark : undefined);
      await settle();
      expect(made.deskdive.called('session_resume')).toHaveLength(0);
      return { ...made, replacement, going: outcomeOf(going), proc: made.launcher.last };
    }

    it('is refused as not available when the program that it was asked of ended meanwhile, and no program is started for it: the one that would take its place is not asked, nor stopped', async () => {
      const { engine, launcher, replacement, going, proc, signal } =
        await askedWhileTheEngineStopsItself();
      proc.exit('The program ended.');
      const outcome = await going;
      expect(replacement.calls).toEqual([]);
      expect(launcher.started).toHaveLength(1);
      expect(outcome).toBe('unavailable');
      // The next ask starts a program of its own, and it is not stopped.
      await expect(engine.state(signal)).resolves.toBe('ready');
      expect(launcher.started).toHaveLength(2);
    });

    it('is refused as not available when the program that it was asked of ended, and its stop was over, in the same moment: it is not the program in use because nobody has noticed yet', async () => {
      const { engine, deskdive, launcher, replacement, going, proc, signal } =
        await askedWhileTheEngineStopsItself();
      // The program that was paused is not let go on by the engine's stop, so nothing has ended it by itself that the engine knows.
      deskdive.releaseHeld();
      proc.exit('The program ended.');
      const outcome = await going;
      expect(replacement.calls).toEqual([]);
      expect(launcher.started).toHaveLength(1);
      expect(outcome).toBe('unavailable');
      await expect(engine.state(signal)).resolves.toBe('ready');
    });

    it('is refused as not available when the program that it was asked of was let go of meanwhile, though it is still there', async () => {
      const { engine, deskdive, launcher, replacement, going, signal } =
        await askedWhileTheEngineStopsItself();
      // The program that is let go of is asked to stop, and does not get to that: it is still open when the wait is over.
      deskdive.defer.add('session_stop');
      engine.release();
      await settle();
      deskdive.releaseHeld();
      const outcome = await going;
      expect(replacement.calls).toEqual([]);
      expect(launcher.started).toHaveLength(1);
      expect(outcome).toBe('unavailable');
      await expect(engine.state(signal)).resolves.toBe('ready');
      deskdive.releaseDeferred();
    });

    it('goes to the program that took its place when it is not asked from a stop that is in one: whichever program is in use is asked to go on', async () => {
      const { engine, launcher, replacement, going, proc } =
        await askedWhileTheEngineStopsItself(false);
      proc.exit('The program ended.');
      expect(await going).toBe('went on');
      expect(launcher.started).toHaveLength(2);
      expect(replacement.called('session_resume')).toHaveLength(1);
      expect(replacement.called('session_stop')).toHaveLength(0);
      expect(engine.interruptions()).not.toBeNull();
    });
  });

  describe('going on again only from the stop that was asked about', () => {
    /** The user stops the session, and the engine hears of it: the stop that a task that begins now meets. */
    async function stoppedByTheUser() {
      const made = setup();
      await made.engine.state(made.signal);
      made.deskdive.userStops();
      await expect(made.engine.peek(made.signal)).resolves.toBe('stopped');
      const mark = made.engine.interruptions();
      if (mark === null) throw new Error('it was not told which stop it is');
      return { ...made, mark };
    }

    it('lets the session go on when it is still in that stop', async () => {
      const { engine, deskdive, mark, signal } = await stoppedByTheUser();
      await engine.resume(signal, mark);
      expect(deskdive.called('session_resume')).toHaveLength(1);
      expect(deskdive.state).toBe('ready');
      await expect(engine.state(signal)).resolves.toBe('ready');
    });

    it('leaves a session that is in another stop as it is, and sends nothing: that stop is the next one of the user', async () => {
      const { engine, deskdive, mark, signal } = await stoppedByTheUser();
      deskdive.userStops();
      await expect(engine.peek(signal)).resolves.toBe('stopped');
      expect(await codeOf(engine.resume(signal, mark))).toBe('stopped');
      expect(deskdive.called('session_resume')).toHaveLength(0);
      expect(deskdive.state).toBe('terminated');
      await expect(codeOf(engine.observe(signal))).resolves.toBe('stopped');
    });

    it('puts the stop back when the user stopped the session again while the program was asked to go on', async () => {
      const { engine, deskdive, mark, signal } = await stoppedByTheUser();
      deskdive.defer.add('session_resume');
      const resuming = codeOf(engine.resume(signal, mark));
      await settle();
      expect(deskdive.called('session_resume')).toHaveLength(1);
      // The user's double Escape comes before the program gets to what it was asked.
      deskdive.userStops();
      deskdive.releaseDeferred();
      expect(await resuming).toBe('stopped');
      expect(deskdive.called('session_stop')).toHaveLength(1);
      expect(deskdive.state).toBe('terminated');
      await expect(codeOf(engine.observe(signal))).resolves.toBe('stopped');
    });

    it('puts the stop back when the program does not say which generation it went on in: that cannot be told from a stop of the user', async () => {
      const { engine, deskdive, mark, signal } = await stoppedByTheUser();
      deskdive.defer.add('session_resume');
      const resuming = codeOf(engine.resume(signal, mark));
      await settle();
      expect(deskdive.called('session_resume')).toHaveLength(1);
      deskdive.userStops();
      deskdive.omitGeneration = true;
      deskdive.releaseDeferred();
      expect(await resuming).toBe('stopped');
      expect(deskdive.called('session_stop')).toHaveLength(1);
      expect(deskdive.state).toBe('terminated');
      deskdive.omitGeneration = false;
      await expect(codeOf(engine.observe(signal))).resolves.toBe('stopped');
    });

    it('puts the stop back when what the program said of going on is not understood: nothing says that none came in between', async () => {
      const { engine, deskdive, mark, signal } = await stoppedByTheUser();
      deskdive.resumeAnswer = 'garbled';
      expect(await codeOf(engine.resume(signal, mark))).toBe('stopped');
      expect(deskdive.called('session_stop')).toHaveLength(1);
      expect(deskdive.state).toBe('terminated');
    });

    it('puts the stop back when the answer to going on is not understood, though a look that came in meanwhile said the older stop: only the answer to the resume tells', async () => {
      const { engine, deskdive, mark, signal } = await stoppedByTheUser();
      deskdive.defer.add('session_resume');
      const resuming = codeOf(engine.resume(signal, mark));
      await settle();
      expect(deskdive.called('session_resume')).toHaveLength(1);
      // A look at the session is answered while the resume is on its way, and it still says the stop that was asked about.
      await expect(engine.peek(signal)).resolves.toBe('stopped');
      expect(engine.interruptions()).toBe(mark);
      // The user's double Escape comes after that look, and the answer of the program to the resume is not one.
      deskdive.userStops();
      deskdive.resumeAnswer = 'garbled';
      deskdive.releaseDeferred();
      expect(await resuming).toBe('stopped');
      expect(deskdive.called('session_stop')).toHaveLength(1);
      expect(deskdive.state).toBe('terminated');
    });

    it('puts the stop back when the answer to going on leaves out the generation, though a look that came in meanwhile said the older stop', async () => {
      const { engine, deskdive, mark, signal } = await stoppedByTheUser();
      deskdive.defer.add('session_resume');
      const resuming = codeOf(engine.resume(signal, mark));
      await settle();
      await expect(engine.peek(signal)).resolves.toBe('stopped');
      deskdive.userStops();
      deskdive.omitGeneration = true;
      deskdive.releaseDeferred();
      expect(await resuming).toBe('stopped');
      expect(deskdive.called('session_stop')).toHaveLength(1);
      expect(deskdive.state).toBe('terminated');
    });

    it('keeps it stopped for good once it was put back: nothing of the engine lets it go on again by itself', async () => {
      const { engine, deskdive, mark, signal } = await stoppedByTheUser();
      deskdive.defer.add('session_resume');
      const resuming = codeOf(engine.resume(signal, mark));
      await settle();
      deskdive.userStops();
      deskdive.releaseDeferred();
      await resuming;
      deskdive.defer.delete('session_resume');
      await settle();
      expect(deskdive.called('session_resume')).toHaveLength(1);
      await expect(engine.peek(signal)).resolves.toBe('stopped');
    });

    it('does not go on when the program is gone: it says that it is not available, and starts nothing', async () => {
      const { engine, launcher, mark, signal } = await stoppedByTheUser();
      engine.release();
      expect(await codeOf(engine.resume(signal, mark))).toBe('unavailable');
      expect(launcher.started).toHaveLength(1);
    });

    it('goes on from any stop when it is not told which one, as it always did', async () => {
      const { engine, deskdive, signal } = await stoppedByTheUser();
      deskdive.userStops();
      await engine.resume(signal);
      expect(deskdive.state).toBe('ready');
    });

    describe.each([
      ['from the stop that was asked about', true],
      ['from whichever stop there is', false],
    ])('going on %s', (_how, conditional) => {
      it.each([
        ['says that the session is still stopped', 'stopped', 'stopped'],
        ['says that it did not go on: the answer is an error', 'error', 'rejected'],
      ] as const)('is refused when the program %s', async (_what, answer, code) => {
        const { engine, deskdive, mark, signal } = await stoppedByTheUser();
        deskdive.resumeAnswer = answer;
        expect(await codeOf(engine.resume(signal, conditional ? mark : undefined))).toBe(code);
        expect(deskdive.state).toBe('terminated');
      });

      it('is taken for done when the program says that the session goes on, whether it says ready or running', async () => {
        const { engine, deskdive, mark, signal } = await stoppedByTheUser();
        await engine.resume(signal, conditional ? mark : undefined);
        expect(deskdive.state).toBe('ready');
      });
    });
  });

  describe('going on that the program was sent before the user stopped the session', () => {
    it('is put back when it was asked from whichever stop there is: the stop that came after it was sent is not undone', async () => {
      const { engine, deskdive, signal } = setup();
      await engine.state(signal);
      deskdive.userTakesOver();
      deskdive.defer.add('session_resume');
      const resuming = codeOf(engine.resume(signal));
      await settle();
      expect(deskdive.called('session_resume')).toHaveLength(1);
      // The emergency stop is asked for, and answered, before the program gets to the resume that it was sent.
      await engine.stop();
      expect(deskdive.state).toBe('terminated');
      deskdive.releaseDeferred();
      expect(await resuming).toBe('stopped');
      expect(deskdive.state).toBe('terminated');
      expect(deskdive.called('session_stop')).toHaveLength(2);
      // Nothing of the engine lets it go on again by itself after that.
      deskdive.defer.delete('session_resume');
      await settle();
      expect(deskdive.called('session_resume')).toHaveLength(1);
      await expect(engine.peek(signal)).resolves.toBe('stopped');
    });

    it('is not put back when no stop was asked for after it was sent', async () => {
      const { engine, deskdive, signal } = setup();
      await engine.state(signal);
      deskdive.userTakesOver();
      deskdive.defer.add('session_resume');
      const resuming = engine.resume(signal);
      await settle();
      deskdive.releaseDeferred();
      await expect(resuming).resolves.toBeUndefined();
      expect(deskdive.state).toBe('ready');
      expect(deskdive.called('session_stop')).toHaveLength(0);
    });

    it('ends the program when the resume that was sent is given up: it may still be done, late, and nothing is waiting to put a stop back', async () => {
      const { engine, deskdive, launcher } = setup();
      const task = new AbortController();
      await engine.state(task.signal);
      deskdive.userTakesOver();
      deskdive.defer.add('session_resume');
      const resuming = codeOf(engine.resume(task.signal));
      await settle();
      expect(deskdive.called('session_resume')).toHaveLength(1);
      // The task is stopped: the resume is given up, and the stop is answered before the program gets to the resume.
      task.abort();
      expect(await resuming).toBe('stopped');
      await engine.stop();
      expect(launcher.last.killed).toBe(true);
      deskdive.releaseDeferred();
      await settle();
      // Nothing of that program can go on: the next ask starts a new one.
      expect(launcher.started).toHaveLength(1);
      await engine.state(new AbortController().signal);
      expect(launcher.started).toHaveLength(2);
    });

    it('ends the program when the resume that was sent is not answered in time', async () => {
      const { engine, deskdive, launcher } = setup();
      const signal = new AbortController().signal;
      await engine.state(signal);
      deskdive.userTakesOver();
      deskdive.silent.add('session_resume');
      vi.useFakeTimers();
      const resuming = codeOf(engine.resume(signal));
      await vi.advanceTimersByTimeAsync(2500);
      expect(await resuming).toBe('timeout');
      expect(launcher.last.killed).toBe(true);
    });

    it('does not end the program for a resume that was not given up: what the program answered, even a refusal, is an answer', async () => {
      const { engine, deskdive, launcher } = setup();
      const signal = new AbortController().signal;
      await engine.state(signal);
      deskdive.userTakesOver();
      deskdive.resumeAnswer = 'refused';
      expect(await codeOf(engine.resume(signal))).toBe('rejected');
      expect(launcher.last.killed).toBe(false);
      deskdive.resumeAnswer = 'error';
      expect(await codeOf(engine.resume(signal))).toBe('rejected');
      expect(launcher.last.killed).toBe(false);
    });
  });
});

describe('the state, resuming and stopping', () => {
  it.each([
    ['ready', 'ready'],
    ['listening', 'ready'],
    ['running', 'running'],
    ['paused', 'paused'],
    ['editing', 'paused'],
    ['reviewing', 'reviewing'],
    ['terminated', 'stopped'],
  ] as const)('tells %s as %s', async (state, expected) => {
    const { engine, deskdive, signal } = setup();
    deskdive.state = state;
    await expect(engine.state(signal)).resolves.toBe(expected);
  });

  it('counts a state it does not know as paused: nothing runs on a guess', async () => {
    const { engine, deskdive, signal } = setup();
    (deskdive as unknown as { state: string }).state = 'something-new';
    await expect(engine.state(signal)).resolves.toBe('paused');
  });

  it('resumes a session that was stopped or paused', async () => {
    const { engine, deskdive, signal } = setup();
    deskdive.state = 'terminated';
    await engine.resume(signal);
    expect(deskdive.called('session_resume')).toHaveLength(1);
    await expect(engine.state(signal)).resolves.toBe('ready');
  });

  it('stops at once, even while another call waits, and does not queue behind it', async () => {
    const { engine, deskdive, launcher, signal } = setup();
    await engine.state(signal);
    deskdive.silent.add('desktop_observe');
    const waiting = engine.observe(signal).catch(() => undefined);
    await settle();
    await engine.stop();
    const names = launcher.last
      .sent()
      .map((message) => (message['params'] as { name?: string } | undefined)?.name);
    expect(names.slice(-2)).toEqual(['desktop_observe', 'session_stop']);
    expect(deskdive.state).toBe('terminated');
    launcher.last.exit('done');
    await waiting;
  });

  it('starts nothing when it stops a program that is not running', async () => {
    const { engine, launcher } = setup();
    await engine.stop();
    expect(launcher.started).toHaveLength(0);
  });

  describe('a call that was asked for before a stop', () => {
    it('is not sent after it: a resume that is still waiting to be sent cannot undo a stop that was acknowledged', async () => {
      const { engine, deskdive, signal } = setup();
      await engine.state(signal);
      deskdive.state = 'paused';
      const resuming = codeOf(engine.resume(signal));
      await engine.stop();
      expect(await resuming).toBe('stopped');
      expect(deskdive.called('session_resume')).toHaveLength(0);
      await expect(engine.state(signal)).resolves.toBe('stopped');
      expect(deskdive.state).toBe('terminated');
    });

    it.each([
      [
        'a step',
        (engine: DeskDiveEngine, signal: AbortSignal) =>
          engine.act({ type: 'move', at: ORIGIN }, signal),
        'desktop_act',
      ],
      [
        'a look',
        (engine: DeskDiveEngine, signal: AbortSignal) => engine.observe(signal),
        'desktop_observe',
      ],
    ] as const)('is not sent either: %s', async (_name, call, tool) => {
      const { engine, deskdive, signal } = setup();
      await engine.state(signal);
      const waiting = codeOf(call(engine, signal));
      await engine.stop();
      expect(await waiting).toBe('stopped');
      expect(deskdive.called(tool)).toHaveLength(0);
    });

    it('does not hold back what is asked for after the stop: an explicit resume goes ahead', async () => {
      const { engine, deskdive, signal } = setup();
      await engine.state(signal);
      deskdive.state = 'paused';
      await engine.stop();
      await engine.resume(signal);
      expect(deskdive.called('session_resume')).toHaveLength(1);
      await expect(engine.state(signal)).resolves.toBe('ready');
    });

    it('is not held back by a stop that found nothing to stop', async () => {
      const { engine, deskdive, signal } = setup();
      await engine.stop();
      await engine.resume(signal);
      expect(deskdive.called('session_resume')).toHaveLength(1);
    });
  });

  it('never fails: when the program does not confirm the stop in time it is ended instead', async () => {
    vi.useFakeTimers();
    const { engine, deskdive, launcher, signal } = setup();
    await engine.state(signal);
    deskdive.silent.add('session_stop');
    const stopped = engine.stop();
    await vi.advanceTimersByTimeAsync(501);
    await expect(stopped).resolves.toBeUndefined();
    expect(launcher.last.killed).toBe(true);
  });

  it('never fails: when the pipe is broken the program is ended', async () => {
    const { engine, launcher, signal } = setup();
    await engine.state(signal);
    launcher.last.breakPipe = true;
    await expect(engine.stop()).resolves.toBeUndefined();
    expect(launcher.last.killed).toBe(true);
  });

  it.each([
    ['nothing', 'nothing'],
    ['an error of the tool', 'error'],
    ['that the session still runs', 'still-running'],
  ] as const)(
    'ends the program when its answer to a stop is %s: a stop that is not confirmed is not taken for one',
    async (_label, answer) => {
      const { engine, deskdive, launcher, signal } = setup();
      await engine.state(signal);
      deskdive.stopAnswer = answer;
      await expect(engine.stop()).resolves.toBeUndefined();
      expect(launcher.last.killed).toBe(true);
    },
  );

  it('keeps the program when it confirms the stop: the next task goes on with it', async () => {
    const { engine, launcher, signal } = setup();
    await engine.state(signal);
    await engine.stop();
    expect(launcher.last.killed).toBe(false);
    await expect(engine.state(signal)).resolves.toBe('stopped');
    expect(launcher.started).toHaveLength(1);
  });

  it('ends the program at the quit of the app, and nothing starts it again', async () => {
    const { engine, launcher, signal } = setup();
    await engine.state(signal);
    engine.shutdown();
    await settle();
    expect(launcher.last.killed).toBe(true);
    expect(await codeOf(engine.state(signal))).toBe('unavailable');
    expect(launcher.started).toHaveLength(1);
  });

  it('can end the program for a while, as removing its file needs, and starts it again when asked, with no failure counted', async () => {
    const { engine, deskdive, launcher, signal } = setup();
    for (let round = 0; round < 5; round += 1) {
      await engine.state(signal);
      engine.release();
      deskdive.state = 'ready';
      await settle();
      expect(launcher.last.killed).toBe(true);
    }
    await expect(engine.state(signal)).resolves.toBe('ready');
    expect(launcher.started).toHaveLength(6);
  });

  it('does not hold it against the program when a call that was waiting is ended by a release', async () => {
    const { engine, deskdive, launcher, signal } = setup();
    for (let round = 0; round < 4; round += 1) {
      await engine.state(signal);
      deskdive.silent.add('desktop_observe');
      const failed = codeOf(engine.observe(signal));
      await settle();
      engine.release();
      // The stop that the release asked for was for the program that was let go of: the next has a session of its own.
      deskdive.state = 'ready';
      expect(await failed).toBe('unavailable');
    }
    deskdive.silent.clear();
    // Four calls were cut short, and it still starts: the limit is for a program that keeps ending by itself.
    await expect(engine.observe(signal)).resolves.toMatchObject({ width: 1280 });
    expect(launcher.started).toHaveLength(5);
  });

  it('forgets where the screen was when it ends the program: a program that starts afresh has seen nothing', async () => {
    const { engine, deskdive, signal } = setup();
    await engine.observe(signal);
    const box: Shape[] = [{ type: 'box', from: { x: 0, y: 0 }, to: { x: 1, y: 1 } }];
    await engine.show(box, signal);
    // A box is in pixels of the screen, which it already knows: no look is needed for it.
    expect(deskdive.called('desktop_observe')).toHaveLength(1);

    engine.release();
    deskdive.state = 'ready';
    // The new program has to be shown the screen, by a look, before it can place a box: it never looks by itself.
    expect(await codeOf(engine.show(box, signal))).toBe('rejected');
    expect(deskdive.called('desktop_observe')).toHaveLength(1);
    await engine.observe(signal);
    await engine.show(box, signal);
    expect(deskdive.called('desktop_observe')).toHaveLength(2);
  });
});

describe('letting the program go, and when it may not start', () => {
  const HELLO = {
    protocolVersion: '2024-11-05',
    capabilities: {},
    serverInfo: { name: 'deskdive', version: '0.3.0' },
  };

  it('ends a program that is still shaking hands when it is released, and the call that waits for it is told it is not available', async () => {
    const { engine, launcher, signal } = setup();
    launcher.mute = true;
    const waiting = codeOf(engine.state(signal));
    await settle();
    const proc = launcher.last;
    engine.release();
    expect(proc.killed).toBe(true);
    expect(await waiting).toBe('unavailable');
    expect(launcher.started).toHaveLength(1);
  });

  it('does not let a program stay that shook hands in the same moment as the release: it is ended, and nothing is published', async () => {
    const { engine, launcher, signal } = setup();
    launcher.mute = true;
    const waiting = codeOf(engine.state(signal));
    await settle();
    const proc = launcher.last;
    proc.reply(proc.idOf(0), HELLO);
    engine.release();
    expect(await waiting).toBe('unavailable');
    expect(proc.killed).toBe(true);
    await expect(engine.peek(signal)).resolves.toBeNull();
    expect(launcher.started).toHaveLength(1);
  });

  it('does the same at the quit of the app, and starts nothing afterwards', async () => {
    const { engine, launcher, signal } = setup();
    launcher.mute = true;
    const waiting = codeOf(engine.state(signal));
    await settle();
    const proc = launcher.last;
    proc.reply(proc.idOf(0), HELLO);
    engine.shutdown();
    expect(await waiting).toBe('unavailable');
    expect(proc.killed).toBe(true);
    launcher.mute = false;
    expect(await codeOf(engine.state(signal))).toBe('unavailable');
    expect(launcher.started).toHaveLength(1);
  });

  describe('an answer of a program that was let go of, which comes in the very moment it was', () => {
    it('is not held against the program that took its place when it cannot be understood', async () => {
      const { engine, deskdive, launcher, signal } = setup();
      await engine.state(signal);
      deskdive.silent.add('desktop_observe');
      const old = codeOf(engine.observe(signal));
      await settle();
      const previous = launcher.last;
      previous.reply(previous.idOf(), { content: [] });
      engine.release();
      // The stop that the release asked for was for the program that was let go of: the next has a session of its own.
      deskdive.state = 'ready';
      deskdive.silent.delete('desktop_observe');
      const next = engine.state(signal);

      expect(await old).toBe('crashed');
      await expect(next).resolves.toBe('ready');
      expect(launcher.started).toHaveLength(2);
      expect(launcher.last.killed).toBe(false);
      await expect(engine.state(signal)).resolves.toBe('ready');
      expect(launcher.started).toHaveLength(2);
    });

    it('does not say where the screen is for the program that took its place: that has seen nothing', async () => {
      const { engine, deskdive, signal } = setup();
      await engine.state(signal);
      deskdive.hold.add('desktop_observe');
      const old = engine.observe(signal).catch((error: unknown) => error);
      await settle();
      deskdive.releaseHeld();
      engine.release();
      const next = engine.state(signal);
      await old;
      await next;

      expect(
        await codeOf(engine.show([{ type: 'box', from: ORIGIN, to: { x: 0.6, y: 0.6 } }], signal)),
      ).toBe('rejected');
      expect(deskdive.called('overlay_annotate')).toHaveLength(0);
    });
  });

  it('does not count a release as the program failing, also when it came while the program started', async () => {
    const { engine, launcher, signal } = setup();
    for (let round = 0; round < 4; round += 1) {
      launcher.mute = true;
      const waiting = codeOf(engine.state(signal));
      await settle();
      engine.release();
      expect(await waiting).toBe('unavailable');
    }
    launcher.mute = false;
    await expect(engine.state(signal)).resolves.toBe('ready');
    expect(launcher.started).toHaveLength(5);
  });

  describe('a stop of the user while the program is still starting', () => {
    it('ends the program that is shaking hands, and the call that waits for it is told it is not available', async () => {
      const { engine, launcher, signal } = setup();
      launcher.mute = true;
      const waiting = codeOf(engine.state(signal));
      await settle();
      const proc = launcher.last;
      await engine.stop();
      expect(proc.killed).toBe(true);
      expect(await waiting).toBe('unavailable');
      expect(launcher.started).toHaveLength(1);
    });

    it('does not let a program stay that shook hands in the same moment: it is ended, and nothing is published', async () => {
      const { engine, launcher, signal } = setup();
      launcher.mute = true;
      const waiting = codeOf(engine.state(signal));
      await settle();
      const proc = launcher.last;
      proc.reply(proc.idOf(0), HELLO);
      await engine.stop();
      expect(await waiting).toBe('unavailable');
      expect(proc.killed).toBe(true);
      await expect(engine.peek(signal)).resolves.toBeNull();
      expect(launcher.started).toHaveLength(1);
    });

    it('is not counted as the program failing, however often the user does it', async () => {
      const { engine, launcher, signal } = setup();
      for (let round = 0; round < 4; round += 1) {
        launcher.mute = true;
        const waiting = codeOf(engine.state(signal));
        await settle();
        await engine.stop();
        expect(await waiting).toBe('unavailable');
      }
      launcher.mute = false;
      await expect(engine.state(signal)).resolves.toBe('ready');
      expect(launcher.started).toHaveLength(5);
    });

    it('starts nothing when there is nothing to stop', async () => {
      const { engine, launcher } = setup();
      await engine.stop();
      expect(launcher.started).toHaveLength(0);
    });
  });

  it('starts a program of its own for a call that comes right after a release, and does not share the fate of the one that was let go', async () => {
    const { engine, launcher, signal } = setup();
    launcher.mute = true;
    const first = codeOf(engine.state(signal));
    await settle();
    launcher.mute = false;
    engine.release();
    const second = engine.state(signal);
    expect(await first).toBe('unavailable');
    await expect(second).resolves.toBe('ready');
    expect(launcher.started).toHaveLength(2);
  });

  it('does not start while the user has the screen engine switched off, and starts when it is on again', async () => {
    const switched = { on: false };
    const { engine, launcher, signal } = setup({ allowed: () => switched.on });
    expect(await codeOf(engine.observe(signal))).toBe('unavailable');
    expect(await codeOf(engine.state(signal))).toBe('unavailable');
    expect(launcher.started).toHaveLength(0);
    switched.on = true;
    await expect(engine.observe(signal)).resolves.toMatchObject({ width: 1280 });
    expect(launcher.started).toHaveLength(1);
  });

  it('does not start again after a switch-off for a call that finds the program gone: the next call is told it is not available', async () => {
    const switched = { on: true };
    const { engine, deskdive, launcher, signal } = setup({ allowed: () => switched.on });
    await engine.state(signal);
    deskdive.silent.add('desktop_observe');
    const looking = codeOf(engine.observe(signal));
    await settle();
    switched.on = false;
    engine.release();
    expect(await looking).toBe('unavailable');
    expect(await codeOf(engine.observe(signal))).toBe('unavailable');
    expect(launcher.started).toHaveLength(1);
  });

  describe('when the program is ended and must be gone before the next thing is done', () => {
    it('says that a program is ending from the moment that it is ended until it has gone', async () => {
      const { engine, launcher, signal } = setup();
      launcher.slowToGo = true;
      expect(engine.ending).toBe(false);
      await engine.state(signal);
      expect(engine.ending).toBe(false);
      const proc = launcher.last;

      engine.release();
      await settle();
      expect(proc.killed).toBe(true);
      expect(engine.running).toBe(false);
      expect(engine.ending).toBe(true);

      proc.exit('gone');
      await settle();
      expect(engine.ending).toBe(false);
    });

    it('waits until the program has really gone', async () => {
      const { engine, launcher, signal } = setup();
      launcher.slowToGo = true;
      await engine.state(signal);
      const proc = launcher.last;
      let finished = false;
      const done = engine.terminate().then(() => {
        finished = true;
      });
      await settle();
      expect(proc.killed).toBe(true);
      expect(finished).toBe(false);
      proc.exit('gone');
      await done;
      expect(finished).toBe(true);
    });

    it('waits also for a program that was still starting', async () => {
      const { engine, launcher, signal } = setup();
      launcher.mute = true;
      launcher.slowToGo = true;
      const waiting = codeOf(engine.state(signal));
      await settle();
      const proc = launcher.last;
      let finished = false;
      const done = engine.terminate().then(() => {
        finished = true;
      });
      await settle();
      expect(finished).toBe(false);
      proc.exit('gone');
      await done;
      expect(await waiting).toBe('unavailable');
    });

    it('waits also for a program that was ended a moment before, by a release: the file of a program that still runs cannot be deleted', async () => {
      const { engine, launcher, signal } = setup();
      launcher.slowToGo = true;
      await engine.state(signal);
      const proc = launcher.last;
      engine.release();
      await settle();
      expect(proc.killed).toBe(true);
      let finished = false;
      const done = engine.terminate().then(() => {
        finished = true;
      });
      await settle();
      expect(finished).toBe(false);
      proc.exit('gone');
      await done;
      expect(finished).toBe(true);
    });

    it('does not wait for a program that has gone already', async () => {
      const { engine, signal } = setup();
      await engine.state(signal);
      engine.release();
      await settle();
      await expect(engine.terminate()).resolves.toBeUndefined();
    });

    it('waits also for a program that was ended because it did not confirm a stop', async () => {
      const { engine, deskdive, launcher, signal } = setup();
      launcher.slowToGo = true;
      await engine.state(signal);
      deskdive.stopAnswer = 'error';
      await engine.stop();
      const proc = launcher.last;
      expect(proc.killed).toBe(true);
      let finished = false;
      const done = engine.terminate().then(() => {
        finished = true;
      });
      await settle();
      expect(finished).toBe(false);
      proc.exit('gone');
      await done;
      expect(finished).toBe(true);
    });

    it('does not wait for ever for a program that does not go, and says that it did not end', async () => {
      vi.useFakeTimers();
      const { engine, launcher, signal } = setup();
      launcher.slowToGo = true;
      await engine.state(signal);
      const done = engine.terminate();
      const refused = expect(done).rejects.toThrow('did not end');
      await vi.advanceTimersByTimeAsync(10_000);
      await refused;
      expect(launcher.last.killed).toBe(true);
    });

    it('is quick when there is no program', async () => {
      const { engine, launcher } = setup();
      await expect(engine.terminate()).resolves.toBeUndefined();
      expect(launcher.started).toHaveLength(0);
    });

    describe('when what the program started could not be ended', () => {
      const FAILED = 'The screen engine could not end everything that it started.';

      /** The program has gone, and what it started has not: ending that is refused, so what was ended is not over. */
      async function endedWithATreeThatStays() {
        const made = setup();
        await made.engine.state(made.signal);
        const proc = made.launcher.last;
        proc.treeHolds = true;
        await expect(made.engine.terminate()).rejects.toThrow(FAILED);
        return { ...made, proc };
      }

      it('is still ending: it is not forgotten because the first end failed, and the quit of the app is told that it is not gone', async () => {
        const { engine } = await endedWithATreeThatStays();
        expect(engine.ending).toBe(true);
        expect(engine.running).toBe(false);
      });

      it('is ended again by the next terminate, which tells that it failed for as long as what the program started stays', async () => {
        const { engine, proc } = await endedWithATreeThatStays();
        expect(proc.kills).toBe(1);

        await expect(engine.terminate()).rejects.toThrow(FAILED);
        expect(proc.kills).toBe(2);
        expect(engine.ending).toBe(true);
        await expect(engine.terminate()).rejects.toThrow(FAILED);
        expect(proc.kills).toBe(3);
        expect(engine.ending).toBe(true);
      });

      it('is over when the next terminate finds what the program started gone, and is not ended again after that', async () => {
        const { engine, proc } = await endedWithATreeThatStays();
        proc.treeHolds = false;

        await expect(engine.terminate()).resolves.toBeUndefined();
        expect(proc.kills).toBe(2);
        expect(engine.ending).toBe(false);
        await expect(engine.terminate()).resolves.toBeUndefined();
        expect(proc.kills).toBe(2);
      });
    });
  });
});

describe('what the engine writes to the log', () => {
  // What the program says is not the engine's own: it may be a name, a text or a place that a task is about, and the log is a
  // file that stays on the disk, also for a task of a private session. Only what kind of failure it was is written.
  const SECRET = 'CONFIDENTIAL note for Priya about the divorce';
  const leaksNothing = (written: string): void => {
    expect(written).not.toContain('CONFIDENTIAL');
    expect(written).not.toContain('Priya');
    expect(written).not.toContain('divorce');
  };

  it('does not write what the program says when it refuses a request, but that it did, and with which code (c-sec 023804 F1)', async () => {
    const { engine, deskdive, logger, signal } = setup();
    deskdive.nextRefusal = { code: -32602, message: `Invalid params: ${SECRET}` };
    expect(await codeOf(engine.observe(signal))).toBe('rejected');
    const written = loggedText(logger);
    expect(written).toContain('DeskDive refused a request');
    expect(written).toContain('-32602');
    leaksNothing(written);
  });

  it('does not write what the program says when it does not confirm a stop', async () => {
    const { engine, deskdive, logger, signal } = setup();
    await engine.state(signal);
    deskdive.refusals.set('session_stop', SECRET);
    await engine.stop();
    const written = loggedText(logger);
    expect(written).toContain('did not confirm the stop');
    leaksNothing(written);
  });

  it('does not write what the program says when it cannot be let go on after a stop of the engine', async () => {
    const { engine, deskdive, logger, signal } = setup();
    await engine.state(signal);
    deskdive.silent.add('desktop_act');
    const cancel = new AbortController();
    const failed = codeOf(
      engine.act({ type: 'click', at: ORIGIN, button: 'left', count: 1 }, cancel.signal),
    );
    await settle();
    deskdive.refusals.set('session_resume', SECRET);
    cancel.abort();
    expect(await failed).toBe('stopped');
    await vi.waitFor(() => expect(deskdive.called('session_resume')).toHaveLength(1));
    await vi.waitFor(() =>
      expect(loggedText(logger)).toContain('did not go on after a stop of the engine'),
    );
    leaksNothing(loggedText(logger));
  });

  it('does not write what the program says when it refuses the handshake, nor what the system says when it cannot be started', async () => {
    const refused = setup();
    refused.deskdive.initializeRefusal = SECRET;
    expect(await codeOf(refused.engine.observe(refused.signal))).toBe('unavailable');
    expect(loggedText(refused.logger)).toContain('could not be started');
    leaksNothing(loggedText(refused.logger));

    const logger = createFakeLogger();
    const { engine, signal } = setup({
      logger,
      launcher: {
        start: () => {
          throw new Error(`spawn ${SECRET} ENOENT`);
        },
      },
    });
    expect(await codeOf(engine.observe(signal))).toBe('unavailable');
    expect(loggedText(logger)).toContain('could not be started');
    leaksNothing(loggedText(logger));
  });
});

describe('letting the program go while it may hold a key or a button down', () => {
  /**
   * On Windows a program that is ended is ended at once: nothing of it runs after that, and a key or a button that it
   * holds down stays down. It is asked to stop first, which lets go of all of them, and is ended when it has said that
   * it did, or when the time for a stop is over.
   */
  async function running() {
    const world = setup();
    await world.engine.state(world.signal);
    return world;
  }

  it('asks the program to stop, and ends it only once it has said that it did', async () => {
    const { engine, deskdive, launcher } = await running();
    deskdive.hold.add('session_stop');
    engine.release();
    await settle();
    expect(deskdive.called('session_stop')).toHaveLength(1);
    expect(launcher.last.killed).toBe(false);

    deskdive.releaseHeld();
    await settle();
    expect(launcher.last.killed).toBe(true);
  });

  it('ends a program that does not say that it stopped once the time for a stop is over, and not before', async () => {
    vi.useFakeTimers();
    const { engine, deskdive, launcher } = await running();
    deskdive.silent.add('session_stop');
    engine.release();
    await vi.advanceTimersByTimeAsync(499);
    expect(launcher.last.killed).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    expect(launcher.last.killed).toBe(true);
  });

  it('ends a program that is still shaking hands at once: it holds nothing down, and there is nobody to ask', async () => {
    const { engine, launcher, signal } = setup();
    launcher.mute = true;
    const waiting = codeOf(engine.state(signal));
    await settle();
    const proc = launcher.last;
    engine.release();
    expect(proc.killed).toBe(true);
    expect(JSON.stringify(proc.written)).not.toContain('session_stop');
    expect(await waiting).toBe('unavailable');
  });

  it('does not ask a program that is known to be stopped already: that stop let go of everything', async () => {
    const { engine, deskdive, launcher, signal } = await running();
    deskdive.userStops();
    await expect(engine.peek(signal)).resolves.toBe('stopped');
    engine.release();
    await settle();
    expect(deskdive.called('session_stop')).toHaveLength(0);
    expect(launcher.last.killed).toBe(true);
  });

  it('does not ask again a program that was ended because it did not confirm a stop', async () => {
    const { engine, deskdive, launcher } = await running();
    deskdive.stopAnswer = 'error';
    await engine.stop();
    await settle();
    expect(launcher.last.killed).toBe(true);
    expect(deskdive.called('session_stop')).toHaveLength(1);
  });

  it('does the same at the quit of the app, and starts nothing again', async () => {
    const { engine, deskdive, launcher, signal } = await running();
    deskdive.hold.add('session_stop');
    engine.shutdown();
    await settle();
    expect(launcher.last.killed).toBe(false);

    deskdive.releaseHeld();
    await settle();
    expect(launcher.last.killed).toBe(true);
    expect(deskdive.called('session_stop')).toHaveLength(1);
    expect(await codeOf(engine.state(signal))).toBe('unavailable');
    expect(launcher.started).toHaveLength(1);
  });

  it('is waited for by terminate, which is done when the program has gone and not before', async () => {
    const { engine, deskdive, launcher } = await running();
    deskdive.hold.add('session_stop');
    let finished = false;
    const done = engine.terminate().then(() => {
      finished = true;
    });
    await settle();
    expect(finished).toBe(false);
    expect(launcher.last.killed).toBe(false);

    deskdive.releaseHeld();
    await done;
    expect(launcher.last.killed).toBe(true);
  });

  it('does not make terminate wait for a program that does not answer longer than the time for a stop', async () => {
    vi.useFakeTimers();
    const { engine, deskdive, launcher } = await running();
    deskdive.silent.add('session_stop');
    const done = engine.terminate();
    await vi.advanceTimersByTimeAsync(501);
    await expect(done).resolves.toBeUndefined();
    expect(launcher.last.killed).toBe(true);
  });

  it('does not ask the program that took its place to stop, nor end it, when the one that was let go is answered', async () => {
    const { engine, deskdive, launcher, signal } = await running();
    deskdive.hold.add('session_stop');
    engine.release();
    await engine.state(signal);
    expect(launcher.started).toHaveLength(2);

    deskdive.releaseHeld();
    await settle();
    expect(launcher.started[0]?.proc.killed).toBe(true);
    expect(launcher.started[1]?.proc.killed).toBe(false);
    expect(deskdive.called('session_stop')).toHaveLength(1);
  });
});

describe('a program that was given a step and is ended without having said that it stopped', () => {
  const CLICK: DesktopAction = { type: 'click', at: ORIGIN, button: 'left', count: 1 };

  /** A program that was given a step, and a count of the times that Beekeeper let go of its keys and buttons itself. */
  async function stepGiven() {
    const letGo = vi.fn();
    const made = setup({ releaseInput: letGo });
    await made.engine.act(CLICK, made.signal);
    return { ...made, letGo };
  }

  it('has what the step held let go of by Beekeeper once it is gone, when it did not answer in the time for a stop', async () => {
    vi.useFakeTimers();
    const letGo = vi.fn();
    const { engine, deskdive, launcher, logger, signal } = setup({ releaseInput: letGo });
    launcher.slowToGo = true;
    await engine.act(CLICK, signal);
    deskdive.silent.add('session_stop');
    engine.release();
    await vi.advanceTimersByTimeAsync(501);
    expect(launcher.last.killed).toBe(true);
    // Not before it is gone: a program that still runs could press them again.
    expect(letGo).not.toHaveBeenCalled();
    launcher.last.exit('gone');
    await vi.advanceTimersByTimeAsync(0);
    expect(letGo).toHaveBeenCalledTimes(1);
    expect(loggedText(logger)).toContain('so they are let go of');
  });

  it('is waited for by terminate until what it held is let go of, which takes a later tick than its end', async () => {
    vi.useFakeTimers();
    let letGoOf = false;
    const letGo = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          setTimeout(() => {
            letGoOf = true;
            resolve();
          }, 50);
        }),
    );
    const { engine, deskdive, launcher, signal } = setup({ releaseInput: letGo });
    launcher.slowToGo = true;
    await engine.act(CLICK, signal);
    deskdive.silent.add('session_stop');
    let finished = false;
    const done = engine.terminate().then(() => {
      finished = true;
    });
    await vi.advanceTimersByTimeAsync(501);
    launcher.last.exit('gone');
    await vi.advanceTimersByTimeAsync(0);

    // Gone, and what it held is being let go of: neither the removal of its file nor the quit of the app goes on yet.
    expect(letGo).toHaveBeenCalledTimes(1);
    expect(finished).toBe(false);
    expect(engine.ending).toBe(true);
    await vi.advanceTimersByTimeAsync(50);
    await done;
    expect(letGoOf).toBe(true);
    expect(engine.ending).toBe(false);
  });

  it('is not over for the second of two calls that find it gone either, while what it held is being let go of', async () => {
    vi.useFakeTimers();
    const letGo = vi.fn(() => new Promise<void>((resolve) => setTimeout(resolve, 50)));
    const { engine, deskdive, launcher, signal } = setup({ releaseInput: letGo });
    await engine.act(CLICK, signal);
    deskdive.silent.add('desktop_observe');
    deskdive.silent.add('desktop_act');
    const looking = codeOf(engine.observe(signal));
    const acting = codeOf(engine.act(CLICK, signal));
    await vi.advanceTimersByTimeAsync(0);
    launcher.last.exit('crashed');
    await vi.advanceTimersByTimeAsync(0);
    expect([await looking, await acting]).toEqual(['crashed', 'crashed']);

    // Each of the two ended it, and what it held is let go of once: it is not over until that is done.
    expect(letGo).toHaveBeenCalledTimes(1);
    expect(engine.ending).toBe(true);
    await vi.advanceTimersByTimeAsync(50);
    expect(engine.ending).toBe(false);
  });

  it('does not make terminate wait longer than it may when what it held is never let go of: that is a failure, as a program that stays is', async () => {
    vi.useFakeTimers();
    const letGo = vi.fn(() => new Promise<void>(() => undefined));
    const { engine, deskdive, launcher, signal } = setup({ releaseInput: letGo });
    launcher.slowToGo = true;
    await engine.act(CLICK, signal);
    deskdive.silent.add('session_stop');
    let late = false;
    const done = engine.terminate(1000).catch((error: unknown) => {
      late = true;
      return error;
    });
    await vi.advanceTimersByTimeAsync(501);
    launcher.last.exit('gone');
    await vi.advanceTimersByTimeAsync(498);
    expect(letGo).toHaveBeenCalledTimes(1);
    expect(late).toBe(false);

    await vi.advanceTimersByTimeAsync(2);
    expect(late).toBe(true);
    await expect(done).resolves.toMatchObject({
      message: 'The screen engine did not end in time.',
    });
  });

  it('has them let go of too when the stop of the user is not confirmed in time and the program is ended instead', async () => {
    vi.useFakeTimers();
    const letGo = vi.fn();
    const { engine, deskdive, launcher, signal } = setup({ releaseInput: letGo });
    launcher.slowToGo = true;
    await engine.act(CLICK, signal);
    deskdive.silent.add('session_stop');
    const stopped = engine.stop();
    await vi.advanceTimersByTimeAsync(499);
    expect(launcher.last.killed).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    // The stop never waits for longer than a stop may take, whatever the program does.
    await expect(stopped).resolves.toBeUndefined();
    expect(launcher.last.killed).toBe(true);
    expect(letGo).not.toHaveBeenCalled();
    launcher.last.exit('gone');
    await vi.advanceTimersByTimeAsync(0);
    expect(letGo).toHaveBeenCalledTimes(1);
  });

  it('is not taken to have let go when its answer to the stop says that the session still runs', async () => {
    const { engine, deskdive, launcher, letGo } = await stepGiven();
    deskdive.stopAnswer = 'still-running';
    engine.release();
    await settle();
    expect(launcher.last.killed).toBe(true);
    expect(letGo).toHaveBeenCalledTimes(1);
  });

  it('has them let go of when the program ends by itself in the middle of the step', async () => {
    const letGo = vi.fn();
    const { engine, deskdive, launcher, signal } = setup({ releaseInput: letGo });
    await engine.state(signal);
    deskdive.silent.add('desktop_act');
    const failing = codeOf(engine.act(CLICK, signal));
    await settle();
    launcher.last.exit('crashed');
    expect(await failing).toBe('crashed');
    await settle();
    expect(letGo).toHaveBeenCalledTimes(1);
  });

  it('has nothing let go of when the program said that it stopped, whichever way it is ended after that', async () => {
    const { engine, deskdive, launcher, letGo } = await stepGiven();
    deskdive.hold.add('session_stop');
    engine.release();
    await settle();
    deskdive.releaseHeld();
    await settle();
    expect(launcher.last.killed).toBe(true);
    expect(letGo).not.toHaveBeenCalled();
  });

  it('has nothing let go of when the stop of the user was confirmed before, though the program is ended without an answer later', async () => {
    const { engine, deskdive, launcher, letGo } = await stepGiven();
    await engine.stop();
    deskdive.stopAnswer = 'nothing';
    engine.release();
    await settle();
    expect(launcher.last.killed).toBe(true);
    expect(letGo).not.toHaveBeenCalled();
  });

  it('has nothing let go of when the program stopped by itself (the user pressed Escape twice) and was then let go of', async () => {
    const { engine, deskdive, launcher, signal, letGo } = await stepGiven();
    deskdive.userStops();
    await expect(engine.peek(signal)).resolves.toBe('stopped');
    deskdive.stopAnswer = 'nothing';
    engine.release();
    await settle();
    expect(launcher.last.killed).toBe(true);
    expect(letGo).not.toHaveBeenCalled();
  });

  it('has nothing let go of for a program that was given no step, though it is ended without an answer', async () => {
    vi.useFakeTimers();
    const letGo = vi.fn();
    const { engine, deskdive, launcher, signal } = setup({ releaseInput: letGo });
    await engine.state(signal);
    deskdive.silent.add('session_stop');
    const stopped = engine.stop();
    await vi.advanceTimersByTimeAsync(501);
    await stopped;
    expect(launcher.last.killed).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(letGo).not.toHaveBeenCalled();
  });

  it.each([
    [
      'it throws',
      () => {
        throw new Error('no input adapter');
      },
    ],
    ['it is refused', () => Promise.reject(new Error('no input adapter'))],
  ])('says so in the log, and goes on, when letting go fails: %s', async (_how, failing) => {
    const { engine, deskdive, launcher, logger, signal } = setup({ releaseInput: failing });
    await engine.act(CLICK, signal);
    deskdive.stopAnswer = 'nothing';
    engine.release();
    await settle();
    expect(launcher.last.killed).toBe(true);
    expect(loggedText(logger)).toContain('could not be let go of');
    deskdive.stopAnswer = 'confirmed';
    await expect(engine.state(signal)).resolves.toBeDefined();
  });
});

describe('the screen that a program saw', () => {
  const BOX: Shape[] = [{ type: 'box', from: { x: 0, y: 0 }, to: { x: 1, y: 1 } }];

  it('is not the screen of the program that replaces it after it ended by itself: a box is refused until the new one has looked', async () => {
    const { engine, launcher, signal } = setup();
    await engine.observe(signal);
    await engine.show(BOX, signal);
    launcher.last.exit('crashed');
    expect(await codeOf(engine.show(BOX, signal))).toBe('rejected');
    // Nothing was started to draw it.
    expect(launcher.started).toHaveLength(1);
    await engine.observe(signal);
    expect(launcher.started).toHaveLength(2);
    await expect(engine.show(BOX, signal)).resolves.toBeUndefined();
  });

  it('is not drawn on by a program that replaced the one that saw it while the old marks were cleared', async () => {
    const { engine, deskdive, launcher, signal } = setup();
    await engine.observe(signal);
    deskdive.hold.add('overlay_annotate');
    const showing = codeOf(engine.show(BOX, signal));
    await settle();
    // The clearing is answered, and the program ends in the same moment.
    deskdive.releaseHeld();
    launcher.last.exit('crashed');
    expect(await showing).toBe('rejected');
    expect(deskdive.called('overlay_annotate')).toHaveLength(1);
    expect(launcher.started).toHaveLength(1);
  });

  it('lets a mark that is no box be drawn by the program that replaced the one that saw the screen: it needs no screen', async () => {
    const { engine, deskdive, launcher, signal } = setup();
    await engine.observe(signal);
    deskdive.hold.add('overlay_annotate');
    const circle: Shape[] = [{ type: 'circle', at: { x: 0.5, y: 0.5 }, radiusPx: 20 }];
    const showing = engine.show(circle, signal);
    await settle();
    // The clearing is answered, and the program ends in the same moment.
    deskdive.releaseHeld();
    launcher.last.exit('crashed');
    deskdive.hold.delete('overlay_annotate');
    await expect(showing).resolves.toBeUndefined();
    expect(deskdive.called('overlay_annotate')).toHaveLength(2);
    expect(launcher.started).toHaveLength(2);
  });
});
