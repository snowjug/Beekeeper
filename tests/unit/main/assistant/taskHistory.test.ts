/** The link between a saved request and the task that it started (UX-15): the row is written once, when the task is over, in whichever order the two come. */
import { describe, expect, it } from 'vitest';
import type { TaskView } from '@shared/hive/task';
import { TaskRows, type TaskEnd, type TaskRow } from '@main/assistant/taskHistory';

const view = (id: string, state: TaskView['state'], steps = 0): TaskView => ({
  id,
  instruction: 'sort out my desk',
  state,
  steps: Array.from({ length: steps }, (_, index) => ({
    id: `${id}-${index}`,
    tool: 'set volume',
    summary: 'Changed the volume',
    state: 'done' as const,
    at: index,
  })),
  startedAt: 0,
});

const row = (id: string): TaskRow => ({ id, generation: 1, epoch: 2 });

function rows() {
  const written: Array<[TaskRow, TaskEnd]> = [];
  return { written, links: new TaskRows((at, end) => written.push([at, end])) };
}

describe('the rows of the history that wait for their task', () => {
  it.each([
    ['succeeded', 'done'],
    ['failed', 'failed'],
    ['cancelled', 'stopped'],
  ] as const)('are written with "%s" as "%s" and the number of its steps, once', (state, said) => {
    const { links, written } = rows();
    links.started('t1', row('r1'));
    links.changed(view('t1', 'running', 1), false);
    links.changed(view('t1', 'paused', 2), false);
    expect(written).toEqual([]);
    links.changed(view('t1', state, 3), true);
    links.changed(view('t1', state, 3), true);
    expect(written).toEqual([[row('r1'), { outcome: { state: said, steps: 3 }, isPrivate: true }]]);
  });

  it('are written when the task was over before the row was saved, and never for a task that no request started', () => {
    const { links, written } = rows();
    links.changed(view('quick', 'failed'), false);
    links.changed(view('other', 'succeeded', 2), false);
    expect(written).toEqual([]);
    links.started('quick', row('r1'));
    links.started('quick', row('r2'));
    expect(written).toEqual([
      [row('r1'), { outcome: { state: 'failed', steps: 0 }, isPrivate: false }],
    ]);
  });

  it('forget the oldest of what waits, so that neither side grows without end', () => {
    const { links, written } = rows();
    for (let index = 0; index < 9; index += 1) links.started(`t${index}`, row(`r${index}`));
    links.changed(view('t0', 'succeeded'), false);
    expect(written).toEqual([]);
    links.changed(view('t1', 'succeeded'), false);
    expect(written.map(([at]) => at.id)).toEqual(['r1']);
    for (let index = 0; index < 9; index += 1) links.changed(view(`u${index}`, 'failed'), false);
    links.started('u0', row('late'));
    links.started('u1', row('kept'));
    expect(written.map(([at]) => at.id)).toEqual(['r1', 'kept']);
  });
});
