import { describe, expect, it } from 'vitest';
import type { TaskView } from '@shared/hive/task';
import { liveOf, MAX_LIVE_INSTRUCTION_CHARS, MAX_LIVE_STEPS } from '@shared/hive/activity';

// AG-15: what the page of the monitor is told of a task that runs or ran: built by hand, field by field, so that nothing that is not named is ever sent, and a private task is no more than that it exists.

const view = (extra: Partial<TaskView> = {}): TaskView => ({
  id: 'task-7',
  instruction: 'Open the report  and\n  e-mail it',
  state: 'running',
  startedAt: 1_000,
  steps: [
    {
      id: 's1',
      tool: 'open app',
      summary: 'Open Notepad',
      state: 'done',
      at: 1_100,
      detail: 'Zq7detail',
    },
    {
      id: 's2',
      tool: 'delegate',
      summary: 'Handing a part to a bee…',
      state: 'running',
      at: 1_200,
    },
    {
      id: 's3',
      tool: 'get weather',
      summary: 'Get the weather',
      state: 'done',
      at: 1_300,
      agent: 'scout-1',
    },
  ],
  agents: [
    {
      id: 'scout-1',
      role: 'scout',
      name: 'Scout Bee',
      state: 'working',
      startedAt: 1_250,
      steps: 1,
      usage: { requests: 1, inputTokens: 10, outputTokens: 2, costUsd: 0.5, unpricedRequests: 0 },
    },
  ],
  usage: { requests: 2, inputTokens: 30, outputTokens: 4, costUsd: 0, unpricedRequests: 1 },
  model: 'llama3.2',
  said: ['Zq7said'],
  notice: 'Zq7notice',
  warning: 'Zq7warning',
  question: 'Zq7question',
  questionId: 3,
  answer: 'Zq7answer',
  usingScreen: true,
  saveable: true,
  ...extra,
});

describe('what the monitor is told of a task', () => {
  it('is the words that the card shows, the steps, the bees and what they used, and nothing else of the view', () => {
    expect(liveOf(view(), false)).toEqual({
      private: false,
      id: 'task-7',
      instruction: 'Open the report and e-mail it',
      state: 'running',
      startedAt: 1_000,
      model: 'llama3.2',
      usingScreen: true,
      stepCount: 3,
      steps: [
        { id: 's1', tool: 'open app', summary: 'Open Notepad', state: 'done', at: 1_100 },
        {
          id: 's2',
          tool: 'delegate',
          summary: 'Handing a part to a bee…',
          state: 'running',
          at: 1_200,
        },
        {
          id: 's3',
          tool: 'get weather',
          summary: 'Get the weather',
          state: 'done',
          at: 1_300,
          agent: 'scout-1',
        },
      ],
      agents: [
        {
          id: 'scout-1',
          role: 'scout',
          name: 'Scout Bee',
          state: 'working',
          startedAt: 1_250,
          steps: 1,
          usage: {
            requests: 1,
            inputTokens: 10,
            outputTokens: 2,
            costUsd: 0.5,
            unpricedRequests: 0,
          },
        },
      ],
      usage: { requests: 2, inputTokens: 30, outputTokens: 4, costUsd: 0, unpricedRequests: 1 },
    });
  });

  it('does not send what the model said, what the user is asked, the answer or a detail of a step: they are for the card in the bar', () => {
    const text = JSON.stringify(liveOf(view(), false));
    for (const word of [
      'Zq7said',
      'Zq7notice',
      'Zq7warning',
      'Zq7question',
      'Zq7answer',
      'Zq7detail',
    ]) {
      expect(text, word).not.toContain(word);
    }
  });

  it('says of a step that asked the user a question that it asked, and not what: the question is for the card in the bar, and the tool wrote it into the line of the step', () => {
    const live = liveOf(
      view({
        steps: [
          {
            id: 'q',
            tool: 'ask user',
            summary: 'Asked: Which file, Zq7secret.docx?',
            state: 'done',
            at: 1_400,
          },
          { id: 'r', tool: 'set volume', summary: 'Change the volume', state: 'done', at: 1_500 },
        ],
      }),
      false,
    );
    if (live.private) throw new Error('not private');
    expect(live.steps.map((step) => step.summary)).toEqual([
      'Asked you a question',
      'Change the volume',
    ]);
    expect(JSON.stringify(live)).not.toContain('Zq7secret');
  });

  it('is no more than that a private task exists and how it stands: no id, no words, no steps, no bees, no times, no usage', () => {
    const live = liveOf(view({ state: 'succeeded', endedAt: 9_000 }), true);
    expect(live).toEqual({ private: true, id: 'private', state: 'succeeded' });
    const text = JSON.stringify(live);
    for (const word of ['task-7', 'Open', 'scout', 'Scout', 'llama', '1000', '9000', 'Zq7']) {
      expect(text, word).not.toContain(word);
    }
  });

  it('says when a task ended, and has no bees or usage when it had none', () => {
    const live = liveOf(
      view({ state: 'failed', endedAt: 5_000, agents: undefined, usage: undefined }),
      false,
    );
    expect(live).toMatchObject({ state: 'failed', endedAt: 5_000, agents: [] });
    expect(live).not.toHaveProperty('usage');
  });

  it('keeps the newest steps of a task that took very many, and cuts a request that is very long', () => {
    const many = Array.from({ length: MAX_LIVE_STEPS + 5 }, (_, at) => ({
      id: `s${at}`,
      tool: 'x',
      summary: `Step ${at}`,
      state: 'done' as const,
      at: at + 1,
    }));
    const live = liveOf(
      view({ steps: many, instruction: 'a'.repeat(MAX_LIVE_INSTRUCTION_CHARS + 50) }),
      false,
    );
    if (live.private) throw new Error('not private');
    expect(live.steps).toHaveLength(MAX_LIVE_STEPS);
    expect(live.steps.at(-1)?.id).toBe(`s${MAX_LIVE_STEPS + 4}`);
    // How many there were is told as well, so that the page can say that it shows the newest of them.
    expect(live.stepCount).toBe(MAX_LIVE_STEPS + 5);
    expect(live.instruction.length).toBeLessThanOrEqual(MAX_LIVE_INSTRUCTION_CHARS);
  });

  it('copies: what is sent does not change when the view does', () => {
    const source = view();
    const live = liveOf(source, false);
    if (live.private) throw new Error('not private');
    source.steps[0]!.state = 'failed';
    source.agents![0]!.steps = 99;
    expect(live.steps[0]?.state).toBe('done');
    expect(live.agents[0]?.steps).toBe(1);
  });
});
