import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createGuardianCore } from '@main/guardian';
import { EmergencyStop } from '@main/guardian/stop';
import { DeskDiveEngine } from '@main/hive/drive/engine';
import { screenEngineStop } from '@main/hive/drive/stopping';
import { createFakeLogger } from '../../commands/helpers';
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
  const engine = new DeskDiveEngine({
    launcher,
    binary: () => '/opt/deskdive/deskdive',
    logger: createFakeLogger(),
    version: '0.3.0',
    appVersion: '1.2.3',
    timeouts: { handshakeMs: 1000, observeMs: 2000, actMs: 3000, stopMs: 500 },
  });
  return { engine, deskdive, launcher, signal: new AbortController().signal };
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
