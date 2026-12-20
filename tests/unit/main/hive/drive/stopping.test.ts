import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DesktopAction } from '@shared/hive/drive';
import { createGuardianCore } from '@main/guardian';
import { EmergencyStop } from '@main/guardian/stop';
import { DeskDiveEngine } from '@main/hive/drive/engine';
import { holdQuitForEngine, screenEngineStop } from '@main/hive/drive/stopping';
import { createInputRelease } from '@main/system/inputRelease';
import type { KoffiLike, KoffiLoader } from '@main/system/win32';
import { DOWN, fakeKoffi } from '../../../support/fakeKoffi';
import { createFakeLogger, loggedText } from '../../commands/helpers';
import { FakeDeskDive, FakeLauncher } from './fakeDeskDive';

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'beekeeper-stopping-'));
  folders.push(dir);
  return dir;
}

/** Lets what was started finish its first steps. */
const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

function realEngine() {
  const deskdive = new FakeDeskDive();
  const launcher = new FakeLauncher(deskdive);
  const logger = createFakeLogger();
  const engine = new DeskDiveEngine({
    launcher,
    binary: () => '/opt/deskdive/deskdive',
    logger,
    version: '0.3.0',
    appVersion: '1.2.3',
    timeouts: { handshakeMs: 1000, observeMs: 2000, actMs: 3000, stopMs: 500 },
  });
  return { engine, deskdive, launcher, logger, signal: new AbortController().signal };
}

describe('the screen engine, as the emergency stop meets it', () => {
  it('is stopped, and counted as something that was reached, when a program is running; the stop is not waited for', () => {
    let finish: () => void = () => undefined;
    const engine = {
      running: true,
      stop: vi.fn(
        () =>
          new Promise<void>((resolve) => {
            finish = resolve;
          }),
      ),
    };
    const operation = screenEngineStop(engine, createFakeLogger());
    expect(operation.id).toBe('screen-engine');
    expect(operation.cancel('esc')).toBe(1);
    expect(engine.stop).toHaveBeenCalledTimes(1);
    finish();
  });

  it('is still asked to stop when no program is running, so that what waits to be sent is not sent, and counts nothing', () => {
    const engine = { running: false, stop: vi.fn(() => Promise.resolve()) };
    expect(screenEngineStop(engine, createFakeLogger()).cancel('esc')).toBe(0);
    expect(engine.stop).toHaveBeenCalledTimes(1);
  });

  it('counts the programs that could not be ended with the one that runs, and says that not all that it reached could be ended', () => {
    const engine = { running: true, stranded: 2, stop: vi.fn(() => Promise.resolve()) };
    expect(screenEngineStop(engine, createFakeLogger()).cancel('esc')).toEqual({
      cancelled: 3,
      incomplete: true,
    });
    expect(engine.stop).toHaveBeenCalledTimes(1);
  });

  it('counts a program that could not be ended when none runs, and still asks the engine to stop, which ends it again', () => {
    const engine = { running: false, stranded: 1, stop: vi.fn(() => Promise.resolve()) };
    expect(screenEngineStop(engine, createFakeLogger()).cancel('esc')).toEqual({
      cancelled: 1,
      incomplete: true,
    });
    expect(engine.stop).toHaveBeenCalledTimes(1);
  });

  it('says in the log when the stop fails later, and the stop that was counted stands', async () => {
    const logger = createFakeLogger();
    const engine = { running: true, stop: () => Promise.reject(new Error('the pipe broke')) };
    expect(screenEngineStop(engine, logger).cancel('ui')).toBe(1);
    await settle();
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  describe('in the audit log', () => {
    it('writes a stop that reached only the program that works the screen, with a count that is not nothing', () => {
      const auditDir = join(scratch(), 'audit');
      const core = createGuardianCore({ auditDir, logger: createFakeLogger() });
      // The task is over, and the program is still up for the minute after it: only the engine is left to stop.
      core.stop.register(
        screenEngineStop({ running: true, stop: () => Promise.resolve() }, createFakeLogger()),
      );
      const result = core.stop.trigger('esc');
      expect(result.cancelled).toEqual({ 'screen-engine': 1 });
      expect(core.audit().recent(5)).toMatchObject([
        { type: 'stop', actor: 'esc', note: 'cancelled screen-engine 1' },
      ]);
    });

    it('leaves a stop out of the log when there was no program to stop, as it does any stop that found nothing', () => {
      const auditDir = join(scratch(), 'audit');
      const core = createGuardianCore({ auditDir, logger: createFakeLogger() });
      core.stop.register(
        screenEngineStop({ running: false, stop: () => Promise.resolve() }, createFakeLogger()),
      );
      expect(core.stop.trigger('esc').cancelled).toEqual({ 'screen-engine': 0 });
      expect(core.audit().recent(5)).toEqual([]);
    });
  });

  describe('against the real engine', () => {
    it('is running from the moment the program starts until it is let go', async () => {
      const { engine, signal } = realEngine();
      expect(engine.running).toBe(false);
      await engine.state(signal);
      expect(engine.running).toBe(true);
      engine.release();
      expect(engine.running).toBe(false);
    });

    it('is running while the program shakes hands, since a stop reaches it then too', async () => {
      const { engine, launcher, signal } = realEngine();
      launcher.mute = true;
      const looking = engine.state(signal).catch(() => undefined);
      await settle();
      expect(launcher.started).toHaveLength(1);
      expect(engine.running).toBe(true);
      await engine.stop();
      await looking;
      expect(engine.running).toBe(false);
    });

    it('is not running when the program ended by itself, though nobody has asked it anything since', async () => {
      const { engine, launcher, signal } = realEngine();
      await engine.state(signal);
      launcher.last.exit('crashed');
      expect(engine.running).toBe(false);
    });

    it('is reached by the stop, which sends session_stop and is on record', async () => {
      const { engine, deskdive, signal } = realEngine();
      await engine.state(signal);
      const stop = new EmergencyStop();
      stop.register(screenEngineStop(engine, createFakeLogger()));
      const result = stop.trigger('esc');
      expect(result.cancelled).toEqual({ 'screen-engine': 1 });
      await vi.waitFor(() => expect(deskdive.called('session_stop')).toHaveLength(1));
    });

    it('is not counted when the program was never started, and starts nothing', async () => {
      const { engine, launcher } = realEngine();
      const stop = new EmergencyStop();
      stop.register(screenEngineStop(engine, createFakeLogger()));
      expect(stop.trigger('esc').cancelled).toEqual({ 'screen-engine': 0 });
      await settle();
      expect(launcher.started).toHaveLength(0);
    });
  });
});

describe('the emergency stop, and a program whose tree could not be ended (c-wire 191041 F2)', () => {
  /** The program of the screen has gone, and what it started has not: ending that was refused, and the engine kept it. */
  async function endedWithATreeThatStays() {
    const made = realEngine();
    await made.engine.state(made.signal);
    const proc = made.launcher.last;
    proc.treeHolds = true;
    await expect(made.engine.terminate()).rejects.toThrow('could not end everything');
    const stopLogger = createFakeLogger();
    const core = createGuardianCore({ auditDir: join(scratch(), 'audit'), logger: stopLogger });
    core.stop.register(screenEngineStop(made.engine, stopLogger));
    return { ...made, proc, core };
  }

  it('is counted as something that the stop reached, is written in the audit log as not all ended, and is ended again', async () => {
    const { engine, proc, core } = await endedWithATreeThatStays();
    expect(engine.running).toBe(false);

    const result = core.stop.trigger('ui');

    expect(result.cancelled).toEqual({ 'screen-engine': 1 });
    expect(result.failed).toEqual(['screen-engine']);
    expect(core.audit().recent(5)).toMatchObject([
      {
        type: 'stop',
        actor: 'ui',
        note: 'cancelled screen-engine 1; could not cancel all of screen-engine',
      },
    ]);
    await vi.waitFor(() => expect(proc.kills).toBe(2));
  });

  it('is ended again behind the stop: nothing waits for the answer, and the stop that is asked for is over while there is none', async () => {
    const { engine, proc, core } = await endedWithATreeThatStays();
    proc.treeEnd = () => new Promise<void>(() => undefined);

    expect(core.stop.trigger('esc').cancelled).toEqual({ 'screen-engine': 1 });
    const outcome = await Promise.race([
      engine.stop().then(() => 'over'),
      settle().then(() => 'held'),
    ]);

    expect(outcome).toBe('over');
    expect(proc.kills).toBe(2);
  });

  it('is not ended a second time by a stop that comes while it is being ended again, and is still counted then, for it is not over', async () => {
    const { engine, proc, core } = await endedWithATreeThatStays();
    let finish: () => void = () => undefined;
    proc.treeEnd = () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      });

    core.stop.trigger('esc');
    await vi.waitFor(() => expect(proc.kills).toBe(2));
    const second = core.stop.trigger('ui');
    await settle();

    expect(proc.kills).toBe(2);
    expect(second.cancelled).toEqual({ 'screen-engine': 1 });
    expect(second.failed).toEqual(['screen-engine']);
    finish();
    await vi.waitFor(() => expect(engine.ending).toBe(false));
  });

  it('is forgotten once it is ended: the next stop says that nothing was running, and writes nothing, and the log says that it is ended', async () => {
    const { engine, logger, proc, core } = await endedWithATreeThatStays();
    proc.treeHolds = false;

    core.stop.trigger('esc');
    await vi.waitFor(() => expect(engine.ending).toBe(false));
    const next = core.stop.trigger('esc');

    expect(next.cancelled).toEqual({ 'screen-engine': 0 });
    expect(next.failed).toEqual([]);
    expect(core.audit().recent(5)).toHaveLength(1);
    expect(loggedText(logger)).toContain('What DeskDive started has been ended now');
  });

  it('stays counted for as long as what the program started stays: each stop ends it again, says so, and the log tells that it is still not ended', async () => {
    const { engine, logger, proc, core } = await endedWithATreeThatStays();

    for (const kills of [2, 3]) {
      const result = core.stop.trigger('esc');
      expect(result.cancelled).toEqual({ 'screen-engine': 1 });
      expect(result.failed).toEqual(['screen-engine']);
      await vi.waitFor(() => expect(proc.kills).toBe(kills));
      await settle();
    }

    expect(engine.ending).toBe(true);
    expect(core.audit().recent(5)).toHaveLength(2);
    expect(loggedText(logger).match(/What DeskDive started could not be ended/g)).toHaveLength(3);
  });

  it('counts the program that runs besides the one that could not be ended', async () => {
    const { engine, signal, core } = await endedWithATreeThatStays();
    await engine.state(signal);
    expect(engine.running).toBe(true);

    const result = core.stop.trigger('esc');

    expect(result.cancelled).toEqual({ 'screen-engine': 2 });
    expect(result.failed).toEqual(['screen-engine']);
  });

  it('stops the program that runs all the same when ending the other again throws: the stop does not depend on it, and the log says that it could not be tried again', async () => {
    const { engine, deskdive, logger, proc, signal, core } = await endedWithATreeThatStays();
    await engine.state(signal);
    const stopsBefore = deskdive.called('session_stop').length;
    proc.treeEnd = () => {
      throw new Error('the adapter broke');
    };

    const result = core.stop.trigger('esc');

    expect(result.cancelled).toEqual({ 'screen-engine': 2 });
    await vi.waitFor(() => expect(deskdive.called('session_stop')).toHaveLength(stopsBefore + 1));
    expect(loggedText(logger)).toContain('could not be ended again');
    expect(loggedText(logger)).not.toContain('the adapter broke');
    expect(engine.stranded).toBe(1);
  });

  it('does not count a program that is being ended for the first time: it is on its way out, and a stop has nothing to add', async () => {
    const { engine, launcher, signal } = realEngine();
    launcher.slowToGo = true;
    await engine.state(signal);
    engine.release();
    expect(engine.ending).toBe(true);
    const stopLogger = createFakeLogger();
    const core = createGuardianCore({ auditDir: join(scratch(), 'audit'), logger: stopLogger });
    core.stop.register(screenEngineStop(engine, stopLogger));

    const result = core.stop.trigger('esc');

    expect(result.cancelled).toEqual({ 'screen-engine': 0 });
    expect(result.failed).toEqual([]);
    expect(core.audit().recent(5)).toEqual([]);
    // It is asked to stop and ended once, as it was when it was let go of: a stop does not end it again.
    await vi.waitFor(() => expect(launcher.last.kills).toBe(1));
    await settle();
    expect(launcher.last.kills).toBe(1);
  });
});

describe('the quit of the app, for the screen engine', () => {
  /** An engine that says what the quit asks of it, and ends its program when the test says so. */
  function fakeEngine(state: { running: boolean; ending: boolean }) {
    let gone: () => void = () => undefined;
    let late: (error: Error) => void = () => undefined;
    const engine = {
      get running() {
        return state.running;
      },
      get ending() {
        return state.ending;
      },
      shutdown: vi.fn(),
      terminate: vi.fn(
        (_timeoutMs: number) =>
          new Promise<void>((resolve, reject) => {
            gone = resolve;
            late = reject;
          }),
      ),
    };
    return { engine, gone: () => gone(), late: (error: Error) => late(error) };
  }

  it.each([
    ['a program that runs', { running: true, ending: false }],
    ['a program that was ended a moment ago and has not gone', { running: false, ending: true }],
  ])('is held for %s, until it is gone, and is then asked for again', async (_what, state) => {
    const { engine, gone } = fakeEngine(state);
    const quit = vi.fn();

    expect(holdQuitForEngine(engine, quit, createFakeLogger(), 1234)).toBe(true);

    expect(engine.shutdown).toHaveBeenCalledTimes(1);
    expect(engine.terminate).toHaveBeenCalledWith(1234);
    await settle();
    expect(quit).not.toHaveBeenCalled();
    gone();
    await settle();
    expect(quit).toHaveBeenCalledTimes(1);
  });

  it('is not held when there is nothing to wait for: the engine is shut, and the quit goes on at once', async () => {
    const { engine } = fakeEngine({ running: false, ending: false });
    const quit = vi.fn();

    expect(holdQuitForEngine(engine, quit, createFakeLogger())).toBe(false);

    expect(engine.shutdown).toHaveBeenCalledTimes(1);
    expect(engine.terminate).not.toHaveBeenCalled();
    await settle();
    expect(quit).not.toHaveBeenCalled();
  });

  it('is asked for again when the program is not gone in time, and the log says that, and nothing of the failure', async () => {
    const { engine, late } = fakeEngine({ running: true, ending: false });
    const quit = vi.fn();
    const logger = createFakeLogger();

    holdQuitForEngine(engine, quit, logger);
    late(new Error('The screen engine did not end in time at C:\\Users\\Tom\\secret'));
    await settle();

    expect(quit).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(loggedText(logger)).toContain('The screen engine was still running when the app quit');
    expect(loggedText(logger)).not.toContain('Tom');
  });

  it('waits for the real engine to be asked to stop and to be gone: the key that its step holds is let go of first', async () => {
    const { engine, deskdive, launcher, signal } = realEngine();
    launcher.slowToGo = true;
    await engine.state(signal);
    const proc = launcher.last;
    const quit = vi.fn();

    expect(holdQuitForEngine(engine, quit, createFakeLogger())).toBe(true);

    await vi.waitFor(() => expect(deskdive.called('session_stop')).toHaveLength(1));
    await vi.waitFor(() => expect(proc.killed).toBe(true));
    expect(quit).not.toHaveBeenCalled();
    proc.exit('gone');
    await vi.waitFor(() => expect(quit).toHaveBeenCalledTimes(1));
    expect(engine.running).toBe(false);
    expect(engine.ending).toBe(false);
  });

  it('is held while the stop is not answered, and again while the program that was ended is slow to go: it does not go on before the program is gone', async () => {
    vi.useFakeTimers();
    try {
      const { engine, deskdive, launcher, signal } = realEngine();
      launcher.slowToGo = true;
      await engine.state(signal);
      deskdive.silent.add('session_stop');
      const quit = vi.fn();

      expect(holdQuitForEngine(engine, quit, createFakeLogger())).toBe(true);
      // The stop is asked and not answered: the program is ended when the time for a stop is over, and not before.
      await vi.advanceTimersByTimeAsync(499);
      expect(launcher.last.killed).toBe(false);
      await vi.advanceTimersByTimeAsync(2);
      expect(launcher.last.killed).toBe(true);
      // It is ended and is not gone: the app waits for it, for as long as it may.
      await vi.advanceTimersByTimeAsync(1000);
      expect(quit).not.toHaveBeenCalled();

      launcher.last.exit('gone');
      await vi.advanceTimersByTimeAsync(0);
      expect(quit).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('still counts a program whose tree could not be ended: the quit is held, ends it again, and goes on saying that it was still running', async () => {
    const { engine, launcher, signal } = realEngine();
    await engine.state(signal);
    const proc = launcher.last;
    proc.treeHolds = true;
    await expect(engine.terminate()).rejects.toThrow('could not end everything');
    const quit = vi.fn();
    const logger = createFakeLogger();

    expect(holdQuitForEngine(engine, quit, logger)).toBe(true);

    await vi.waitFor(() => expect(quit).toHaveBeenCalledTimes(1));
    expect(proc.kills).toBe(2);
    expect(loggedText(logger)).toContain('The screen engine was still running when the app quit');
  });
});

describe('the engine as the application makes it: with the release of what a step left pressed', () => {
  const VK_LSHIFT = 0xa0;

  it('lets go of the key that a step held, through user32, when its program is ended without having said that it stopped', async () => {
    vi.useFakeTimers();
    try {
      const { koffi, sent, libraries } = fakeKoffi({ [VK_LSHIFT]: DOWN });
      const deskdive = new FakeDeskDive();
      const launcher = new FakeLauncher(deskdive);
      launcher.slowToGo = true;
      const engine = new DeskDiveEngine({
        launcher,
        binary: () => '/opt/deskdive/deskdive',
        logger: createFakeLogger(),
        version: '0.3.0',
        appVersion: '1.2.3',
        timeouts: { handshakeMs: 1000, observeMs: 2000, actMs: 3000, stopMs: 500 },
        releaseInput: createInputRelease({ platform: 'win32', load: () => Promise.resolve(koffi) }),
      });
      await engine.act(
        { type: 'click', at: { x: 0.25, y: 0.5 }, button: 'left', count: 1 },
        new AbortController().signal,
      );
      deskdive.silent.add('session_stop');

      engine.release();
      await vi.advanceTimersByTimeAsync(501);
      // Not before the program is gone: one that still runs could press it again.
      expect(sent).toHaveLength(0);
      launcher.last.exit('gone');
      await vi.advanceTimersByTimeAsync(0);

      expect(libraries).toEqual(['user32.dll']);
      expect(sent).toHaveLength(1);
      expect(sent[0]?.count).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the quit of the app, and the keys that the program of the screen left pressed', () => {
  const VK_LSHIFT = 0xa0;
  const CLICK: DesktopAction = { type: 'click', at: { x: 0.25, y: 0.5 }, button: 'left', count: 1 };

  /** A native module that is loaded after `ms`, and one that never is. */
  const loadedAfter =
    (koffi: KoffiLike, ms: number): KoffiLoader =>
    () =>
      new Promise<KoffiLike>((resolve) => setTimeout(() => resolve(koffi), ms));
  const neverLoaded: KoffiLoader = () => new Promise<KoffiLike>(() => undefined);

  /** The engine as the application makes it, with a program that was given a step and never answers a stop. */
  async function engineWithAStepGiven(load: KoffiLoader) {
    const deskdive = new FakeDeskDive();
    const launcher = new FakeLauncher(deskdive);
    launcher.slowToGo = true;
    const logger = createFakeLogger();
    const engine = new DeskDiveEngine({
      launcher,
      binary: () => '/opt/deskdive/deskdive',
      logger,
      version: '0.3.0',
      appVersion: '1.2.3',
      timeouts: { handshakeMs: 1000, observeMs: 2000, actMs: 3000, stopMs: 500 },
      releaseInput: createInputRelease({ platform: 'win32', load }),
    });
    await engine.act(CLICK, new AbortController().signal);
    deskdive.silent.add('session_stop');
    return { engine, launcher, logger };
  }

  it('is held until the key is let go of, which takes a later tick than the end of the program: the key goes first', async () => {
    vi.useFakeTimers();
    try {
      const { koffi, sent } = fakeKoffi({ [VK_LSHIFT]: DOWN });
      const { engine, launcher, logger } = await engineWithAStepGiven(loadedAfter(koffi, 50));
      const sentWhenQuit: number[] = [];
      const quit = vi.fn(() => sentWhenQuit.push(sent.length));

      expect(holdQuitForEngine(engine, quit, logger)).toBe(true);
      await vi.advanceTimersByTimeAsync(501);
      launcher.last.exit('gone');
      await vi.advanceTimersByTimeAsync(0);
      // The program is gone, and its native module is still being loaded: nothing was let go of, and the app does not quit.
      expect(sent).toHaveLength(0);
      expect(quit).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(50);
      expect(quit).toHaveBeenCalledTimes(1);
      expect(sentWhenQuit).toEqual([1]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('is held when the program is gone already and only its key is being let go of', async () => {
    vi.useFakeTimers();
    try {
      const { koffi, sent } = fakeKoffi({ [VK_LSHIFT]: DOWN });
      const { engine, launcher, logger } = await engineWithAStepGiven(loadedAfter(koffi, 50));
      engine.release();
      await vi.advanceTimersByTimeAsync(501);
      launcher.last.exit('gone');
      await vi.advanceTimersByTimeAsync(0);
      expect(engine.running).toBe(false);
      const sentWhenQuit: number[] = [];
      const quit = vi.fn(() => sentWhenQuit.push(sent.length));

      expect(holdQuitForEngine(engine, quit, logger)).toBe(true);
      await vi.advanceTimersByTimeAsync(49);
      expect(quit).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);

      expect(quit).toHaveBeenCalledTimes(1);
      expect(sentWhenQuit).toEqual([1]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not wait for longer than it may when letting go never finishes: the app quits at the end of the time, and the log says so', async () => {
    vi.useFakeTimers();
    try {
      const { engine, launcher, logger } = await engineWithAStepGiven(neverLoaded);
      const quit = vi.fn();

      expect(holdQuitForEngine(engine, quit, logger, 1000)).toBe(true);
      await vi.advanceTimersByTimeAsync(501);
      launcher.last.exit('gone');
      await vi.advanceTimersByTimeAsync(498);
      expect(quit).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(2);
      expect(quit).toHaveBeenCalledTimes(1);
      expect(loggedText(logger)).toContain('The screen engine was still running when the app quit');
    } finally {
      vi.useRealTimers();
    }
  });
});
