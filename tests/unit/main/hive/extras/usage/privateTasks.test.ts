import { describe, expect, it } from 'vitest';
import type { TaskView } from '@shared/hive/task';
import { PrivateTasks } from '@main/hive/extras/usage/privateTasks';

function view(id: string, state: TaskView['state']): TaskView {
  return { id, instruction: 'x', state, steps: [], startedAt: 1 };
}

const PRIVATE = { isPrivate: true };
const PUBLIC = { isPrivate: false };

describe('PrivateTasks: whether a private task is under way', () => {
  it('is not, until a private task is seen', () => {
    const tasks = new PrivateTasks();
    expect(tasks.active()).toBe(false);
    tasks.onTask(view('a', 'running'), PUBLIC);
    expect(tasks.active()).toBe(false);
  });

  it('is, from the first view of a private task, whatever its state, until it ends', () => {
    for (const state of ['running', 'paused'] as const) {
      const tasks = new PrivateTasks();
      tasks.onTask(view('a', state), PRIVATE);
      expect(tasks.active()).toBe(true);
    }
  });

  it.each(['succeeded', 'failed', 'cancelled'] as const)(
    'is not once the private task has %s, also when that view says that it is not private',
    (state) => {
      const tasks = new PrivateTasks();
      tasks.onTask(view('a', 'running'), PRIVATE);
      tasks.onTask(view('a', state), PRIVATE);
      expect(tasks.active()).toBe(false);
      tasks.onTask(view('b', 'running'), PRIVATE);
      tasks.onTask(view('b', state), PUBLIC);
      expect(tasks.active()).toBe(false);
    },
  );

  it('is, from the view in which a task that was not private has become so (it was told something in a private session)', () => {
    const tasks = new PrivateTasks();
    tasks.onTask(view('a', 'running'), PUBLIC);
    expect(tasks.active()).toBe(false);
    tasks.onTask(view('a', 'running'), PRIVATE);
    expect(tasks.active()).toBe(true);
  });

  it('stays while any private task has not ended, and a view of the end of a task that was never seen changes nothing', () => {
    const tasks = new PrivateTasks();
    tasks.onTask(view('a', 'running'), PRIVATE);
    tasks.onTask(view('b', 'running'), PRIVATE);
    tasks.onTask(view('a', 'succeeded'), PRIVATE);
    expect(tasks.active()).toBe(true);
    tasks.onTask(view('zzz', 'succeeded'), PRIVATE);
    expect(tasks.active()).toBe(true);
    tasks.onTask(view('b', 'cancelled'), PRIVATE);
    expect(tasks.active()).toBe(false);
  });

  it('is told once for a task that is told again and again', () => {
    const tasks = new PrivateTasks();
    for (let n = 0; n < 5; n += 1) tasks.onTask(view('a', 'running'), PRIVATE);
    tasks.onTask(view('a', 'failed'), PRIVATE);
    expect(tasks.active()).toBe(false);
  });
});
