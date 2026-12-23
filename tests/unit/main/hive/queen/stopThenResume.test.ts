/**
 * The emergency stop and the Resume of a task that was held, met by the real engine, the real Guardian and the real
 * manager, with only the program of the screen faked: what the user saw acknowledged as stopped stays stopped, whatever
 * the Resume that comes after it was pressed for.
 */
import { describe, expect, it, vi } from 'vitest';
import { GuardianSchema } from '@shared/guardian/policy';
import type { RunEvent } from '@main/ai/fallback';
import { AuditLog } from '@main/guardian/audit';
import { Guardian } from '@main/guardian/gate';
import { EmergencyStop } from '@main/guardian/stop';
import { DeskDiveEngine } from '@main/hive/drive/engine';
import { screenEngineStop } from '@main/hive/drive/stopping';
import { TaskManager } from '@main/hive/queen/manager';
import { DEFAULT_BUDGET } from '@main/hive/queen/planner';
import { Toolbox } from '@main/hive/tools/toolbox';
import { createFakeLogger } from '../../commands/helpers';
import { FakeApprovals } from '../../guardian/fakeApprovals';
import { MemoryAuditStorage } from '../../guardian/support';
import { FakeDeskDive, FakeLauncher } from '../drive/fakeDeskDive';

const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

function setup() {
  const desk = new FakeDeskDive();
  const logger = createFakeLogger();
  const engine = new DeskDiveEngine({
    launcher: new FakeLauncher(desk),
    binary: () => '/fake/deskdive',
    logger,
    version: '0.3.0',
  });
  const stop = new EmergencyStop();
  stop.register(screenEngineStop(engine, logger));
  const guardian = new Guardian({
    settings: () => GuardianSchema.parse({}),
    audit: new AuditLog({ storage: new MemoryAuditStorage(), now: () => 1000 }),
    stop,
    approvals: new FakeApprovals(),
    privateMode: () => false,
    protectedPaths: () => [],
    newNonce: () => 'abcdef123456',
  });
  // The model that is still thinking when the user takes over and when everything is stopped.
  let release!: () => void;
  const thinking = new Promise<void>((resolve) => {
    release = resolve;
  });
  const resumeScreen = vi.fn((_taskId: string, signal: AbortSignal) => engine.resume(signal));
  const manager = new TaskManager({
    gate: guardian,
    planner: {
      model: {
        async *run(): AsyncGenerator<RunEvent> {
          await thinking;
          yield { type: 'done', reason: 'stop' };
        },
      },
      toolbox: new Toolbox([]),
      runTool: vi.fn(),
      newId: () => 'task-1',
    },
    logger,
    prompt: () => 'SYSTEM',
    budget: () => DEFAULT_BUDGET,
    now: () => 1000,
    isPrivate: () => false,
    resumeScreen,
  });
  return { desk, engine, stop, manager, resumeScreen, release };
}

describe('a Resume that comes after the emergency stop', () => {
  it('does not bring the screen engine back: the stop that was acknowledged stays, and the task ends as cancelled', async () => {
    const { desk, engine, stop, manager, resumeScreen, release } = setup();
    await engine.state(new AbortController().signal);
    const started = manager.start('do it');
    if (!started.ok) throw new Error(started.reason);
    await tick();

    // The user takes over the screen while the task works it: the task is held for that.
    desk.userTakesOver();
    manager.pauseForTakeover(started.view.id);
    expect(manager.current()).toMatchObject({ state: 'paused' });

    // Esc: the program is stopped and the task is cancelled, though it is still on its way out (its model has not ended).
    stop.trigger('esc');
    await tick();
    expect(desk.state).toBe('terminated');
    const stopsSeen = desk.calls.filter((call) => call.tool === 'session_stop').length;
    expect(stopsSeen).toBe(1);

    // The Resume of the card, pressed late, is refused: nothing is sent to the program, and it is still stopped.
    expect(manager.control(started.view.id, 'resume')).toBe(false);
    await tick();
    release();
    await manager.idle();
    expect(resumeScreen).not.toHaveBeenCalled();
    expect(desk.calls.some((call) => call.tool === 'session_resume')).toBe(false);
    expect(desk.state).toBe('terminated');
    expect(manager.list()[0]).toMatchObject({ state: 'cancelled' });
    await engine.terminate();
  });
});
