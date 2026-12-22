/**
 * VI-12 in the task manager of the Queen, run with the real planner and the real Guardian gate and a scripted model: the program that was in front is asked for once for a task of hers,
 * with the signal of the task, told to the planner for that task only, and put on the card once a provider was asked with it. A run of a workflow asks for none.
 */
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { ProviderInfo } from '@shared/ai/providers';
import { GuardianSchema } from '@shared/guardian/policy';
import { isTaskFinished, type TaskView } from '@shared/hive/task';
import { parseWorkflow, workflowDigest } from '@shared/hive/workflow';
import { reviewWorkflow } from '@shared/hive/workflowReview';
import type { ChatRequest } from '@main/ai/chat';
import type { RunEvent } from '@main/ai/fallback';
import { AuditLog } from '@main/guardian/audit';
import { Guardian } from '@main/guardian/gate';
import { EmergencyStop } from '@main/guardian/stop';
import { TaskManager } from '@main/hive/queen/manager';
import { DEFAULT_BUDGET, type PlanHint } from '@main/hive/queen/planner';
import type { StepOutcome } from '@main/hive/tools/executor';
import { Toolbox } from '@main/hive/tools/toolbox';
import { defineTool } from '@main/hive/tools/types';
import { createFakeLogger, loggedText } from '../../../commands/helpers';
import { FakeApprovals } from '../../../guardian/fakeApprovals';
import { MemoryAuditStorage } from '../../../guardian/support';

const MODEL: ProviderInfo = {
  id: 'ollama',
  label: 'Ollama',
  kind: 'openai-compatible',
  model: 'llama3.2',
  local: true,
  tier: 'deliberate',
  capabilities: ['tools'],
  price: null,
};

const HINT = 'THE-HINT: the program in front was Notepad.';
const done: RunEvent = { type: 'done', reason: 'stop' };
const answers: readonly RunEvent[] = [{ type: 'text', delta: 'Done.' }, done];
const calls: readonly RunEvent[] = [
  { type: 'tool-call', call: { id: 'c1', name: 'open_app', arguments: '{}' } },
  done,
];

const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

function setup(
  turns: ReadonlyArray<readonly RunEvent[]>,
  hint?: (signal: AbortSignal) => Promise<PlanHint | null>,
) {
  const audit = new AuditLog({ storage: new MemoryAuditStorage(), now: () => 1_000 });
  const guardian = new Guardian({
    settings: () => GuardianSchema.parse({}),
    audit,
    stop: new EmergencyStop(),
    approvals: new FakeApprovals(),
    privateMode: () => false,
    protectedPaths: () => [],
    newNonce: () => 'abcdef123456',
  });
  const requests: ChatRequest[] = [];
  const logger = createFakeLogger();
  let counter = 0;
  const asked = vi.fn(hint ?? (() => Promise.resolve(null)));
  const manager = new TaskManager({
    gate: guardian,
    planner: {
      model: {
        // eslint-disable-next-line @typescript-eslint/require-await
        async *run(request: ChatRequest): AsyncGenerator<RunEvent> {
          requests.push({ ...request, messages: [...request.messages] });
          const turn = turns[requests.length - 1];
          if (turn === undefined) throw new Error('the model was asked more often than scripted');
          yield { type: 'provider', info: MODEL };
          yield* turn;
        },
      },
      toolbox: new Toolbox([
        defineTool({
          name: 'open_app',
          description: 'open',
          args: z.object({}).strict(),
          plan: () => ({ ok: false, message: 'not run here' }),
        }),
      ]),
      runTool: vi.fn((): Promise<StepOutcome> =>
        Promise.resolve({
          tool: 'open_app',
          status: 'done',
          summary: 'Opened it',
          observation: 'ok',
          cards: [],
        }),
      ),
      newId: () => `id-${(counter += 1)}`,
    },
    logger,
    prompt: () => 'SYSTEM',
    budget: () => DEFAULT_BUDGET,
    now: () => 1_000,
    isPrivate: () => false,
    workflows: { digestOf: (workflow) => workflowDigest(workflow, sha256) },
    ...(hint === undefined ? {} : { hint: asked }),
  });
  const views: TaskView[] = [];
  manager.onChange((view) => views.push(structuredClone(view)));
  const run = async (instruction = 'close this'): Promise<TaskView> => {
    const started = manager.start(instruction);
    if (!started.ok) throw new Error(started.reason);
    await vi.waitFor(() => expect(isTaskFinished((views.at(-1) as TaskView).state)).toBe(true));
    return views.at(-1) as TaskView;
  };
  return { manager, requests, asked, views, run, logger };
}

const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

const notepad = (): Promise<PlanHint | null> =>
  Promise.resolve({ name: 'Notepad', text: () => HINT });

describe('the task manager and the program that was in front', () => {
  it('asks for it once for a task, with the signal of the task, gives it to every turn and puts it on the card once a provider was asked', async () => {
    const world = setup([calls, answers], notepad);
    const view = await world.run();
    expect(view.state).toBe('succeeded');
    expect(world.asked).toHaveBeenCalledTimes(1);
    expect(world.asked.mock.calls[0]?.[0]).toBeInstanceOf(AbortSignal);
    for (const request of world.requests) {
      expect(request.messages.at(-1)).toEqual({ role: 'user', content: HINT });
    }
    expect(view.told).toBe('Notepad');
    // Not before a provider was asked with it: the card of the first view does not say it.
    expect(world.views[0]?.told).toBeUndefined();
  });

  it('asks again for the next task, and the card of the one before keeps what it said', async () => {
    const world = setup([answers, answers], notepad);
    const first = await world.run();
    const second = await world.run('and this');
    expect(world.asked).toHaveBeenCalledTimes(2);
    expect(first.told).toBe('Notepad');
    expect(second.told).toBe('Notepad');
  });

  it.each([
    ['there is no provider of it', undefined],
    ['it gives nothing', () => Promise.resolve(null)],
  ])('tells nothing when %s', async (_why, hint) => {
    const world = setup([answers], hint);
    const view = await world.run();
    expect(view.state).toBe('succeeded');
    expect(world.requests[0]?.messages.map((message) => message.role)).toEqual(['system', 'user']);
    expect(view.told).toBeUndefined();
    expect('told' in view).toBe(false);
  });

  it('goes on without it when it fails, and says so in the log without what it said', async () => {
    const world = setup([answers], () =>
      Promise.reject(new Error('Notepad: the window could not be read')),
    );
    const view = await world.run();
    expect(view.state).toBe('succeeded');
    expect(view.told).toBeUndefined();
    expect(world.logger.warn).toHaveBeenCalledTimes(1);
    expect(loggedText(world.logger)).not.toContain('the window could not be read');
  });

  it('asks no model when the task is cancelled while the program is looked for', async () => {
    let give: (hint: PlanHint | null) => void = () => undefined;
    const world = setup(
      [],
      () =>
        new Promise<PlanHint | null>((resolve) => {
          give = resolve;
        }),
    );
    const started = world.manager.start('close this');
    if (!started.ok) throw new Error(started.reason);
    await tick();
    expect(world.asked).toHaveBeenCalledTimes(1);
    world.manager.control(started.view.id, 'cancel');
    // The signal of the task itself, so that a lookup that waits on Windows is let go of with the task.
    expect(world.asked.mock.calls[0]?.[0].aborted).toBe(true);
    give({ name: 'Notepad', text: () => HINT });
    await vi.waitFor(() =>
      expect(isTaskFinished((world.views.at(-1) as TaskView).state)).toBe(true),
    );
    expect(world.views.at(-1)?.state).toBe('cancelled');
    expect(world.requests).toEqual([]);
    expect(world.views.at(-1)?.told).toBeUndefined();
  });

  it('is not asked for a run of a workflow', async () => {
    const world = setup([], notepad);
    const parsed = parseWorkflow({
      format: 'beekeeper-workflow',
      version: 1,
      name: 'Start my day',
      steps: [{ id: 'a', tool: 'open_app', args: {}, maxRisk: 'low' }],
      source: 'written',
    });
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
    const started = world.manager.startWorkflow({
      workflowId: 'w1',
      workflow: parsed.workflow,
      digest: workflowDigest(parsed.workflow, sha256),
      values: {},
      review: reviewWorkflow(parsed.workflow, {}, () => ({
        said: 'a step',
        detail: null,
        risk: 'low',
      })),
      semantics: 1,
    });
    expect(started.ok).toBe(true);
    await vi.waitFor(() =>
      expect(isTaskFinished((world.views.at(-1) as TaskView).state)).toBe(true),
    );
    expect(world.asked).not.toHaveBeenCalled();
    expect(world.requests).toEqual([]);
    expect(world.views.at(-1)?.told).toBeUndefined();
  });
});
