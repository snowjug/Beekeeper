import { describe, expect, it, vi } from 'vitest';
import type { TaskView } from '@shared/hive/task';
import type { ActivitySnapshot } from '@shared/hive/activity';
import { HiveActivity } from '@main/hive/monitor/activity';
import { HiveMonitor } from '@main/hive/monitor/monitor';

// AG-15: the monitor puts the tasks of the manager and the history together for the page, and tells the page when something changed: the latest snapshot, at most four times a second.

const view = (id: string, extra: Partial<TaskView> = {}): TaskView => ({
  id,
  instruction: 'Zq7instruction',
  state: 'running',
  steps: [],
  startedAt: 1_000,
  ...extra,
});

function setup(tasks: Array<{ view: TaskView; isPrivate: boolean }> = []) {
  const clock = { now: 1_000_000 };
  const timers: Array<{ fn: () => void; at: number; live: boolean }> = [];
  const listeners = new Set<() => void>();
  const manager = {
    overview: vi.fn(() => tasks),
    onChange: vi.fn((listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    }),
  };
  const activity = new HiveActivity({ enabled: () => true, isPrivate: () => false });
  const sent: ActivitySnapshot[] = [];
  const monitor = new HiveMonitor({
    manager,
    activity,
    send: (snapshot) => sent.push(snapshot),
    now: () => clock.now,
    setTimer: (fn, ms) => {
      const timer = { fn, at: clock.now + ms, live: true };
      timers.push(timer);
      return timer;
    },
    clearTimer: (handle) => {
      (handle as { live: boolean }).live = false;
    },
  });
  /** Moves the clock and runs the timers that are due. */
  const wait = (ms: number): void => {
    clock.now += ms;
    for (const timer of timers) {
      if (timer.live && timer.at <= clock.now) {
        timer.live = false;
        timer.fn();
      }
    }
  };
  const touch = (): void => {
    for (const listener of [...listeners]) listener();
  };
  return { monitor, manager, activity, sent, wait, touch, clock, listeners, tasks };
}

describe('what the monitor tells', () => {
  it('is the task that runs and the ones that ended, each as the page may see it, with the history, and a number that grows', () => {
    const { monitor } = setup([
      { view: view('task-1'), isPrivate: false },
      { view: view('task-0', { state: 'succeeded', endedAt: 2_000 }), isPrivate: false },
    ]);

    const one = monitor.snapshot();
    const two = monitor.snapshot();

    expect(one.tasks.map((task) => task.id)).toEqual(['task-1', 'task-0']);
    expect(one).toMatchObject({ recording: true, private: false, kept: 0, recent: [], roles: [] });
    expect(two.revision).toBeGreaterThan(one.revision);
  });

  it('is no more than that a private task exists: nothing of it, not its id', () => {
    const { monitor } = setup([{ view: view('task-9'), isPrivate: true }]);
    const snapshot = monitor.snapshot();
    expect(snapshot.tasks).toEqual([{ private: true, id: 'private', state: 'running' }]);
    expect(JSON.stringify(snapshot)).not.toMatch(/task-9|Zq7/);
  });
});

describe('counting the records', () => {
  it('is how many are kept, and asks for no snapshot', () => {
    const { monitor, activity, manager } = setup([{ view: view('task-9'), isPrivate: false }]);
    expect(monitor.kept()).toBe(0);
    activity.recording()?.(view('task-4', { state: 'succeeded', endedAt: 5_000 }));
    expect(monitor.kept()).toBe(1);
    expect(manager.overview).not.toHaveBeenCalled();
  });

  it('counts, apart from the records, the tasks that ended and are still listed, whether a record of them was made or not, and not the task that runs', () => {
    const { monitor, activity } = setup([
      { view: view('task-1'), isPrivate: false },
      { view: view('task-0', { state: 'succeeded', endedAt: 2_000 }), isPrivate: false },
      { view: view('task-8', { state: 'cancelled', endedAt: 1_000 }), isPrivate: false },
      { view: view('task-7', { state: 'failed', endedAt: 900 }), isPrivate: false },
    ]);

    expect(monitor.held()).toBe(3);
    expect(monitor.kept()).toBe(0);
    expect(activity.kept()).toBe(0);
  });

  it('counts none when nothing ended, and only the task that runs is listed', () => {
    const { monitor } = setup([{ view: view('task-1'), isPrivate: false }]);
    expect(monitor.held()).toBe(0);
  });
});

describe('clearing the history', () => {
  it('forgets the records, and answers with the snapshot that follows, which is a newer one', () => {
    const { monitor, activity } = setup();
    activity.recording()?.(view('task-4', { state: 'succeeded', endedAt: 5_000 }));
    const before = monitor.snapshot();
    expect(before.kept).toBe(1);

    const after = monitor.clear();

    expect(after).toMatchObject({ kept: 0, recent: [], roles: [] });
    expect(after.revision).toBeGreaterThan(before.revision);
    expect(monitor.snapshot().kept).toBe(0);
  });
});

describe('telling the page that something changed', () => {
  it('tells at once the first time, and the latest of what came after it once the time between two is over', () => {
    const { monitor, sent, wait, touch } = setup();
    monitor.start();

    touch();
    expect(sent).toHaveLength(1);
    touch();
    touch();
    touch();
    expect(sent).toHaveLength(1);

    wait(249);
    expect(sent).toHaveLength(1);
    wait(1);
    expect(sent).toHaveLength(2);
    // What it tells is the snapshot as it is then, and a later one than the first.
    expect(sent[1]!.revision).toBeGreaterThan(sent[0]!.revision);

    // The next change is told as well: a snapshot that was told after the time between two does not hold the following ones back.
    wait(250);
    touch();
    expect(sent).toHaveLength(3);
  });

  it('tells at once again when the time has passed with nothing to tell, and says nothing when nothing changed', () => {
    const { monitor, sent, wait, touch } = setup();
    monitor.start();
    touch();
    wait(1_000);
    expect(sent).toHaveLength(1);
    touch();
    expect(sent).toHaveLength(2);
    wait(1_000);
    expect(sent).toHaveLength(2);
  });

  it('is told of a change of the history too: a record or a clear', () => {
    const { monitor, sent } = setup();
    monitor.start();
    monitor.changed();
    expect(sent).toHaveLength(1);
  });

  it('does not tell once it is stopped, and lets go of the manager', () => {
    const { monitor, sent, wait, touch, listeners } = setup();
    monitor.start();
    touch();
    touch();
    monitor.stop();
    wait(1_000);
    expect(sent).toHaveLength(1);
    expect(listeners.size).toBe(0);
    monitor.changed();
    expect(sent).toHaveLength(1);
  });

  it('stays stopped: it does not listen again when it is started after it was stopped', () => {
    const { monitor, listeners, sent, touch } = setup();
    monitor.start();
    monitor.stop();
    monitor.start();
    touch();
    expect(listeners.size).toBe(0);
    expect(sent).toHaveLength(0);
  });

  it('starts once: a second start listens to the manager no more than the first', () => {
    const { monitor, listeners } = setup();
    monitor.start();
    monitor.start();
    expect(listeners.size).toBe(1);
  });

  it('is not broken by a page that cannot be told', () => {
    const tasks: Array<{ view: TaskView; isPrivate: boolean }> = [];
    const monitor = new HiveMonitor({
      manager: { overview: () => tasks, onChange: () => () => undefined },
      activity: new HiveActivity({ enabled: () => true, isPrivate: () => false }),
      send: () => {
        throw new Error('the window is gone');
      },
    });
    expect(() => monitor.changed()).not.toThrow();
  });
});
