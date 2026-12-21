import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { taskCardOf, type TaskView } from '@shared/hive/task';
import { TaskCardView, statusLine } from '@renderer/assistant/cards/tasks';
import { ControllerContext } from '@renderer/assistant/context';
import type { AssistantController } from '@renderer/assistant/controller';

// The card of a task that was split between bees: who they are, where each stands, and which of them took each step (AG-15, the live view of who is doing what).

const START = 1_000_000;

function split(overrides: Partial<TaskView> = {}): TaskView {
  return {
    id: 't1',
    instruction: 'Plan my morning',
    state: 'running',
    startedAt: START,
    agents: [
      {
        id: 'scout-1',
        role: 'scout',
        name: 'Scout Bee',
        state: 'done',
        startedAt: START + 1000,
        endedAt: START + 5000,
        steps: 1,
      },
      {
        id: 'memory-1',
        role: 'memory',
        name: 'Memory Bee',
        state: 'done',
        startedAt: START + 5000,
        endedAt: START + 6000,
        steps: 0,
      },
      {
        id: 'worker-1',
        role: 'worker',
        name: 'Worker Bee',
        state: 'working',
        startedAt: START + 6000,
        steps: 1,
      },
    ],
    steps: [
      { id: 'a', tool: 'delegate', summary: 'Scout Bee finished', state: 'done', at: START + 1000 },
      {
        id: 'b',
        tool: 'get weather',
        summary: 'Look up the weather in Paris',
        state: 'done',
        at: START + 2000,
        agent: 'scout-1',
      },
      {
        id: 'c',
        tool: 'delegate',
        summary: 'Handing a part to a bee\u2026',
        state: 'running',
        at: START + 6000,
      },
      {
        id: 'd',
        tool: 'set alarm',
        summary: 'Set an alarm for 07:30',
        state: 'running',
        at: START + 7000,
        agent: 'worker-1',
      },
    ],
    ...overrides,
  };
}

function renderCard(task: TaskView) {
  const controller = {
    controlTask: vi.fn(() => Promise.resolve()),
    amendTask: vi.fn(() => Promise.resolve(true)),
    answerTask: vi.fn(() => Promise.resolve(true)),
    answerByVoice: vi.fn(() => Promise.resolve()),
    runAction: vi.fn(),
    copyCard: vi.fn(),
    openUrl: vi.fn(),
  };
  render(
    <ControllerContext.Provider value={controller as unknown as AssistantController}>
      <TaskCardView card={taskCardOf(task)} index={0} />
    </ControllerContext.Provider>,
  );
}

describe('the bees on the card of a task', () => {
  it('are listed in the order that they were asked, each with where it stands and how many steps it took', () => {
    renderCard(split());

    const bees = within(screen.getByRole('list', { name: 'Bees' })).getAllByRole('listitem');
    expect(bees.map((bee) => bee.textContent)).toEqual([
      'Scout Bee: Done, 1 step',
      'Memory Bee: Done, 0 steps',
      'Worker Bee: Working, 1 step',
    ]);
  });

  it('are not there when the Queen did it all herself', () => {
    renderCard(split({ agents: undefined, steps: [] }));
    expect(screen.queryByRole('list', { name: 'Bees' })).toBeNull();
  });

  it('say which bee works on the line that says what goes on right now, and only for a step that a bee takes', () => {
    expect(statusLine(split())).toBe('Worker Bee: Set an alarm for 07:30');

    const queens = split({
      steps: [
        {
          id: 'q',
          tool: 'delegate',
          summary: 'Handing a part to a bee\u2026',
          state: 'running',
          at: START,
        },
      ],
    });
    expect(statusLine(queens)).toBe('Handing a part to a bee\u2026');
    // A bee that is not on the card (a view that is out of step with its steps) is not named.
    expect(
      statusLine(
        split({
          steps: [
            { id: 'z', tool: 'x', summary: 'Do x', state: 'running', at: START, agent: 'ghost-9' },
          ],
        }),
      ),
    ).toBe('Do x');
  });

  it('are named in front of each step that they took, and the Queen’s own steps are not', async () => {
    renderCard(split());
    await userEvent.click(screen.getByRole('button', { name: /Show steps/ }));

    const lines = within(screen.getByRole('list', { name: 'Steps' })).getAllByRole('listitem');
    expect(lines.map((line) => line.textContent?.replace(/\+\d+s$/, ''))).toEqual([
      'Done: Scout Bee finished',
      'Done: Scout BeeLook up the weather in Paris',
      'Working: Handing a part to a bee\u2026',
      'Working: Worker BeeSet an alarm for 07:30',
    ]);
  });
});
