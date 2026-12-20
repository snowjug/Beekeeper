/**
 * The real DeskDive, driven by the real engine and the real launcher, on a display of this test's own (Xvfb), with
 * `xev` as the window that reports what reaches it. It is skipped everywhere the program, Xvfb or xev is missing,
 * which includes Windows and every machine that did not download the pinned release. Set BEEKEEPER_DESKDIVE to the
 * program's path to use another place than the default one. Only the processes this file starts are stopped, by
 * their own handles, and never anything that was already there.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DeskDiveEngine } from '@main/hive/drive/engine';
import { DesktopError } from '@main/hive/drive/ports';
import type { SidecarLauncher, SidecarProcess } from '@main/hive/drive/sidecar';
import { createSpawnLauncher } from '@main/drive/spawnSidecar';
import { createFakeLogger } from '../commands/helpers';

const BINARY =
  process.env['BEEKEEPER_DESKDIVE'] ??
  join(homedir(), 'beekeeper-run', 'tools', 'deskdive-0.3.0', 'deskdive');
const VERSION = '0.3.0';
const SCREEN = { width: 1280, height: 720 };
const XEV = { x: 400, y: 200, width: 400, height: 300 };

function onPath(name: string): boolean {
  return (process.env['PATH'] ?? '')
    .split(delimiter)
    .some((folder) => folder !== '' && existsSync(join(folder, name)));
}

const available =
  process.platform === 'linux' && existsSync(BINARY) && onPath('Xvfb') && onPath('xev');

/** The first display number from 96 up that nothing uses: never one below 90, and never one that is taken. */
function freeDisplay(): string {
  for (let number = 96; number < 140; number += 1) {
    if (!existsSync(`/tmp/.X11-unix/X${number}`) && !existsSync(`/tmp/.X${number}-lock`)) {
      return `:${number}`;
    }
  }
  throw new Error('no free display number');
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function until(done: () => boolean, what: string, ms = 8000): Promise<void> {
  const limit = Date.now() + ms;
  while (!done()) {
    if (Date.now() > limit) throw new Error(`${what} did not happen in time`);
    await sleep(20);
  }
}

/** A launcher that keeps what it started, so that a test can end a program as a crash does. */
function recordingLauncher(display: string) {
  const inner = createSpawnLauncher({ extraEnv: { DISPLAY: display } });
  const started: SidecarProcess[] = [];
  const launcher: SidecarLauncher = {
    start(binary, args) {
      const proc = inner.start(binary, args);
      started.push(proc);
      return proc;
    },
  };
  return { launcher, started };
}

const fractionOf = (pixel: number, size: number): number => pixel / (size - 1);

/** The PNG's own size, read from its header. */
function pngSize(base64: string): { width: number; height: number } {
  const header = Buffer.from(base64.slice(0, 48), 'base64');
  return { width: header.readUInt32BE(16), height: header.readUInt32BE(20) };
}

describe.skipIf(!available)('the real DeskDive, on a display of its own', () => {
  let display = '';
  let xvfb: ChildProcess | null = null;
  let xev: ChildProcess | null = null;
  let heard = '';
  const engines: DeskDiveEngine[] = [];
  const signal = new AbortController().signal;

  function engineFor(launcher: SidecarLauncher, version: string | undefined = VERSION) {
    const engine = new DeskDiveEngine({
      launcher,
      binary: () => BINARY,
      logger: createFakeLogger(),
      ...(version === undefined ? {} : { version }),
      headless: true,
      appVersion: 'test',
      timeouts: { handshakeMs: 15_000, observeMs: 15_000, actMs: 15_000, stopMs: 3000 },
    });
    engines.push(engine);
    return engine;
  }

  beforeAll(async () => {
    display = freeDisplay();
    xvfb = spawn(
      'Xvfb',
      [display, '-screen', '0', `${SCREEN.width}x${SCREEN.height}x24`, '-nolisten', 'tcp'],
      { stdio: 'ignore' },
    );
    const socket = `/tmp/.X11-unix/X${display.slice(1)}`;
    await until(() => existsSync(socket), 'the display starting');
    await sleep(300);
    xev = spawn(
      'xev',
      ['-display', display, '-geometry', `${XEV.width}x${XEV.height}+${XEV.x}+${XEV.y}`],
      { stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, DISPLAY: display } },
    );
    xev.stdout?.setEncoding('utf8');
    xev.stdout?.on('data', (text: string) => {
      heard += text;
    });
    await until(
      () => heard.includes('Expose') || heard.includes('MapNotify'),
      'the window showing',
    );
    await sleep(300);
  }, 30_000);

  afterAll(() => {
    for (const engine of engines) engine.shutdown();
    xev?.kill();
    xvfb?.kill();
  });

  it('shakes hands, says ready, and gives a real picture of the screen at its size', async () => {
    const { launcher } = recordingLauncher(display);
    const engine = engineFor(launcher);
    await expect(engine.state(signal)).resolves.toMatch(/ready|running/);
    const view = await engine.observe(signal);
    expect(view.width).toBe(SCREEN.width);
    expect(view.height).toBe(SCREEN.height);
    expect(pngSize(view.png)).toEqual({ width: SCREEN.width, height: SCREEN.height });
    expect(view.monitor.length).toBeGreaterThan(0);
    const small = await engine.observe(signal, { small: true });
    expect(small.width).toBeLessThanOrEqual(320);
    expect(small.png).not.toBe(view.png);
  });

  it('puts a click where it was told: the window under that place hears a press of the left button', async () => {
    const { launcher } = recordingLauncher(display);
    const engine = engineFor(launcher);
    await engine.observe(signal);
    const before = heard.length;
    const at = {
      x: fractionOf(XEV.x + XEV.width / 2, SCREEN.width),
      y: fractionOf(XEV.y + XEV.height / 2, SCREEN.height),
    };
    await expect(engine.act({ type: 'click', at, button: 'left', count: 1 }, signal)).resolves.toBe(
      'done',
    );
    await until(() => /ButtonPress/.test(heard.slice(before)), 'the click arriving');
    const text = heard.slice(before);
    expect(text).toMatch(/button 1,/);
    // In the middle of the window, as asked: its own coordinates are about half of its size.
    expect(text).toMatch(/\((19\d|20\d),(14\d|15\d)\)/);
  });

  it('types text and presses keys into the window under the pointer', async () => {
    const { launcher } = recordingLauncher(display);
    const engine = engineFor(launcher);
    await engine.observe(signal);
    const inside = {
      x: fractionOf(XEV.x + 60, SCREEN.width),
      y: fractionOf(XEV.y + 60, SCREEN.height),
    };
    await engine.act({ type: 'move', at: inside }, signal);
    const before = heard.length;
    await engine.act({ type: 'type', text: 'hi' }, signal);
    await until(() => /keysym 0x69/.test(heard.slice(before)), 'the typed letters arriving');
    expect(heard.slice(before)).toMatch(/keysym 0x68, h/);
    const mark = heard.length;
    await engine.act({ type: 'key', keys: ['ctrl', 'a'] }, signal);
    await until(() => /keysym 0x61/.test(heard.slice(mark)), 'the chord arriving');
    expect(heard.slice(mark)).toMatch(/Control_L/);
  });

  it("scrolls down with the wheel turned towards the user: a task's positive amount is button 5", async () => {
    const { launcher } = recordingLauncher(display);
    const engine = engineFor(launcher);
    await engine.observe(signal);
    const inside = {
      x: fractionOf(XEV.x + 100, SCREEN.width),
      y: fractionOf(XEV.y + 100, SCREEN.height),
    };
    let before = heard.length;
    await engine.act({ type: 'scroll', at: inside, amount: 2 }, signal);
    await until(() => /button [45],/.test(heard.slice(before)), 'the wheel arriving');
    const down = heard.slice(before);
    expect(down).toMatch(/button 5,/);
    expect(down).not.toMatch(/button 4,/);
    before = heard.length;
    await engine.act({ type: 'scroll', at: inside, amount: -2 }, signal);
    await until(() => /button [45],/.test(heard.slice(before)), 'the wheel arriving');
    expect(heard.slice(before)).toMatch(/button 4,/);
  });

  it('refuses what the engine must not do before it reaches the program, and with its own words', async () => {
    const { launcher, started } = recordingLauncher(display);
    const engine = engineFor(launcher);
    const error = await engine
      .act({ type: 'key', keys: ['win', 'r'] }, signal)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(DesktopError);
    expect(error).toMatchObject({ code: 'rejected' });
    expect(started).toHaveLength(0);
  });

  it('stops at once while a step runs: the stop is confirmed fast, the step ends, and the next task can go on', async () => {
    const { launcher } = recordingLauncher(display);
    const engine = engineFor(launcher);
    await engine.state(signal);
    const running = engine.act({ type: 'wait', milliseconds: 4000 }, signal).then(
      () => 'finished' as const,
      (error: unknown) => (error instanceof DesktopError ? error.code : 'unexpected'),
    );
    await sleep(300);
    const asked = performance.now();
    await engine.stop();
    const took = performance.now() - asked;
    // DeskDive measures about 11 ms for this; a second is the most that anything a person sees would allow.
    expect(took).toBeLessThan(1000);
    const ended = performance.now();
    const outcome = await running;
    expect(performance.now() - ended).toBeLessThan(2000);
    expect(['finished', 'stopped', 'rejected', 'crashed']).toContain(outcome);
    await expect(engine.state(signal)).resolves.toBe('stopped');
    expect(
      await engine.observe(signal).catch((error: unknown) => (error as DesktopError).code),
    ).toBe('stopped');
    await engine.resume(signal);
    await expect(engine.state(signal)).resolves.toMatch(/ready|running/);
    await expect(engine.observe(signal)).resolves.toMatchObject({ width: SCREEN.width });
    // The measurement is the point of this test, so it is printed.
    console.info(`DeskDive stop confirmed in ${took.toFixed(1)} ms`);
  });

  it('can be asked what state it is in without being started, and sees a stop and a resume', async () => {
    const { launcher, started } = recordingLauncher(display);
    const engine = engineFor(launcher);
    await expect(engine.peek(signal)).resolves.toBeNull();
    expect(started).toHaveLength(0);

    await engine.state(signal);
    await expect(engine.peek(signal)).resolves.toMatch(/ready|running/);
    await engine.stop();
    await expect(engine.peek(signal)).resolves.toBe('stopped');
    await engine.resume(signal);
    await expect(engine.peek(signal)).resolves.toMatch(/ready|running/);
    expect(started).toHaveLength(1);
  });

  it('tells which stop the session is in, counts a stop of a stopped session as another, and goes on only from the stop that it was asked about', async () => {
    const { launcher } = recordingLauncher(display);
    const engine = engineFor(launcher);
    await engine.state(signal);
    const going = engine.interruptions();
    expect(going).not.toBeNull();
    await engine.stop();
    await expect(engine.peek(signal)).resolves.toBe('stopped');
    const stopped = engine.interruptions();
    expect(stopped).not.toBe(going);
    // Stopped again while it is stopped (a second double Escape of the user): the state is the same, the stop is another.
    await engine.stop();
    await expect(engine.peek(signal)).resolves.toBe('stopped');
    const again = engine.interruptions();
    expect(again).not.toBe(stopped);
    // The first stop is not the one that it is in: nothing goes on from it, and nothing is sent.
    await expect(engine.resume(signal, stopped ?? '')).rejects.toMatchObject({ code: 'stopped' });
    await expect(engine.peek(signal)).resolves.toBe('stopped');
    // The one that it is in is gone on from, and going on changes no stop.
    await engine.resume(signal, again ?? '');
    await expect(engine.peek(signal)).resolves.toMatch(/ready|running/);
    expect(engine.interruptions()).toBe(again);
    await expect(engine.observe(signal)).resolves.toMatchObject({ width: SCREEN.width });
  });

  it('lets the session go on after a step was given up: its own stop is one stop that the program counts once, and no stop of anybody else', async () => {
    const { launcher } = recordingLauncher(display);
    const engine = engineFor(launcher);
    await engine.state(signal);
    const cancel = new AbortController();
    const running = engine.act({ type: 'wait', milliseconds: 4000 }, cancel.signal).then(
      () => 'finished' as const,
      (error: unknown) => (error instanceof DesktopError ? error.code : 'unexpected'),
    );
    await sleep(300);
    cancel.abort();
    expect(await running).toBe('stopped');
    // What is asked next waits for the engine's own stop to be over. A program that counted the stop other than as one,
    // or that was not in the state that it said, would have been left stopped, and the look would be refused.
    await expect(engine.observe(signal)).resolves.toMatchObject({ width: SCREEN.width });
    await expect(engine.peek(signal)).resolves.toMatch(/ready|running/);
  });

  it('draws marks and clears them, a box in the pixels of the screen', async () => {
    const { launcher } = recordingLauncher(display);
    const engine = engineFor(launcher);
    await engine.observe(signal);
    await engine.show(
      [
        { type: 'circle', at: { x: 0.5, y: 0.5 }, radiusPx: 30 },
        { type: 'box', from: { x: 0.1, y: 0.1 }, to: { x: 0.3, y: 0.3 } },
        { type: 'arrow', from: { x: 0.2, y: 0.2 }, to: { x: 0.6, y: 0.6 } },
        { type: 'label', at: { x: 0.4, y: 0.4 }, text: 'Click here' },
      ],
      signal,
    );
    await engine.show([], signal);
    await expect(engine.observe(signal)).resolves.toMatchObject({ width: SCREEN.width });
  });

  it('refuses a program of another version than the one that is pinned, and ends it', async () => {
    const { launcher, started } = recordingLauncher(display);
    const engine = engineFor(launcher, '0.0.1');
    const error = await engine.observe(signal).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: 'unavailable' });
    const proc = started[0];
    expect(proc).toBeDefined();
    const reason = await new Promise<string>((resolve) => proc?.onExit(resolve));
    expect(reason).toMatch(/ended by|exited/);
  });

  it('starts the program again after it was ended, as a crash would', async () => {
    const { launcher, started } = recordingLauncher(display);
    const engine = engineFor(launcher);
    await engine.observe(signal);
    const gone = new Promise<void>((resolve) => started[0]?.onExit(() => resolve()));
    void started[0]?.kill();
    await gone;
    await expect(engine.observe(signal)).resolves.toMatchObject({ width: SCREEN.width });
    expect(started).toHaveLength(2);
  });
});
