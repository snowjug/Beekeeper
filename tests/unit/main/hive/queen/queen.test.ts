/**
 * The Queen as `app.ts` builds her: the real tool runner, planner and manager under the real Guardian gate, with a
 * scripted model, fake ports and a user that is a function. It proves the parts are put together the way the
 * pieces were tested apart: the tools she has, when she takes a request, what the planner is told, and the limits.
 */
import { describe, expect, it, vi } from 'vitest';
import type { ProviderInfo } from '@shared/ai/providers';
import { GuardianSchema } from '@shared/guardian/policy';
import { SettingsSchema, type Settings } from '@shared/settings';
import type { ChatRequest } from '@main/ai/chat';
import type { RunEvent } from '@main/ai/fallback';
import type { RunOptions } from '@main/ai/chatRunner';
import { allCommands } from '@main/commands';
import { AuditLog } from '@main/guardian/audit';
import { Guardian } from '@main/guardian/gate';
import { EmergencyStop } from '@main/guardian/stop';
import { createQueen } from '@main/hive/queen/queen';
import { PLAN_OPTIONS } from '@main/hive/queen/planner';
import type { FoundFile, MailDraft } from '@main/hive/tools/ports';
import { createFakeLogger, createFakeServices, NOW } from '../../commands/helpers';
import { FakeApprovals } from '../../guardian/fakeApprovals';
import { MemoryAuditStorage } from '../../guardian/support';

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

const REPORT: FoundFile = {
  path: 'C:\\Users\\me\\Documents\\Q3 Report.docx',
  name: 'Q3 Report.docx',
  folder: 'Documents',
  modifiedAt: NOW.getTime(),
  sizeBytes: 1000,
};

const text = (delta: string): RunEvent => ({ type: 'text', delta });
const call = (name: string, args: unknown, id: string): RunEvent => ({
  type: 'tool-call',
  call: { id, name, arguments: JSON.stringify(args) },
});
const done: RunEvent = { type: 'done', reason: 'stop' };

function setup(
  options: {
    ai?: Partial<Settings['ai']>;
    turns?: readonly (readonly RunEvent[])[];
    available?: boolean;
    earlier?: readonly string[];
    isPrivate?: boolean;
  } = {},
) {
  const settings = SettingsSchema.parse({ ai: { agentEnabled: true, ...options.ai } });
  const stop = new EmergencyStop();
  const approvals = new FakeApprovals();
  approvals.autoAnswer = 'approved';
  const guardian = new Guardian({
    settings: () => GuardianSchema.parse({}),
    audit: new AuditLog({ storage: new MemoryAuditStorage(), now: () => NOW.getTime() }),
    stop,
    approvals,
    privateMode: () => false,
    protectedPaths: () => [],
    newNonce: () => 'abcdef123456',
  });

  const requests: ChatRequest[] = [];
  const optionsSeen: Array<RunOptions | undefined> = [];
  const isAvailable = vi.fn((_options?: RunOptions) => options.available ?? true);
  const chat = {
    isAvailable,
    // eslint-disable-next-line @typescript-eslint/require-await
    async *run(
      request: ChatRequest,
      _signal: AbortSignal,
      runOptions?: RunOptions,
    ): AsyncGenerator<RunEvent> {
      requests.push({ ...request, messages: [...request.messages] });
      optionsSeen.push(runOptions);
      const turn = options.turns?.[requests.length - 1];
      if (turn === undefined)
        throw new Error('the model was asked more often than the script allows');
      yield { type: 'provider', info: MODEL };
      yield* turn;
    },
  };

  const find = vi.fn((_query: string, _limit: number, _signal: AbortSignal) =>
    Promise.resolve([REPORT]),
  );
  const open = vi.fn((_path: string) => Promise.resolve(true));
  const compose = vi.fn((_draft: MailDraft) => Promise.resolve(true));
  let counter = 0;
  const queen = createQueen({
    guardian,
    chat,
    settings: () => settings,
    files: { roots: () => ['C:\\Users\\me\\Documents'], find, open },
    mail: { compose },
    services: () => createFakeServices(allCommands),
    commandSettings: () => ({
      units: 'metric',
      weatherLocation: { mode: 'auto', city: '' },
      aiConfigured: false,
    }),
    turns: () =>
      (options.earlier ?? []).map((words, index) => ({
        id: String(index),
        at: index,
        text: words,
        commandId: null,
      })),
    isPrivate: () => options.isPrivate ?? false,
    logger: createFakeLogger(),
    newId: () => `id-${(counter += 1)}`,
    now: () => NOW,
  });
  return { queen, requests, optionsSeen, isAvailable, find, open, compose, approvals, settings };
}

describe('when the Queen takes a request', () => {
  it('is never, until the user turns her on', () => {
    const { queen, isAvailable } = setup({ ai: { agentEnabled: false } });
    expect(queen.port.takes('open the report and then email it to Priya')).toBe(false);
    expect(isAvailable).not.toHaveBeenCalled();
  });

  it('is for requests that ask for something to be done, and not for questions', () => {
    const { queen } = setup();
    expect(queen.port.takes('open the report, then e-mail it to Priya')).toBe(true);
    expect(queen.port.takes('find my tax documents')).toBe(true);
    expect(queen.port.takes('what is the capital of France')).toBe(false);
    expect(queen.port.takes('tell me a joke')).toBe(false);
  });

  it('asks whether a model can plan with tools, and leaves the request alone when none can', () => {
    const none = setup({ available: false });
    expect(none.queen.port.takes('open the report')).toBe(false);
    expect(none.isAvailable).toHaveBeenCalledWith(PLAN_OPTIONS);

    const some = setup({ available: true });
    expect(some.queen.port.takes('open the report')).toBe(true);
  });
});

describe('the Queen at work', () => {
  const REQUEST = 'open the report, then e-mail it to Priya';
  const script: readonly (readonly RunEvent[])[] = [
    [call('find_files', { query: 'report' }, 'a'), done],
    [call('open_file', { path: REPORT.path }, 'b'), done],
    [
      call(
        'compose_email',
        { to: 'priya@example.com', subject: 'Q3 report', body: 'Hi Priya, here it is.' },
        'c',
      ),
      done,
    ],
    [text('I opened the report and wrote a draft to Priya. Nothing was sent.'), done],
  ];

  it('has every command, the three file and mail tools, and the question to the user', async () => {
    const { queen, requests } = setup({ turns: script });
    expect(queen.port.start(REQUEST).ok).toBe(true);
    await queen.manager.idle();
    const names = (requests[0]?.tools ?? []).map((tool) => tool.name);
    expect(names).toContain('find_files');
    expect(names).toContain('open_file');
    expect(names).toContain('compose_email');
    expect(names).toContain('ask_user');
    expect(names).toContain('set_volume');
    expect(names.length).toBeGreaterThanOrEqual(34);
    expect(new Set(names).size).toBe(names.length);
  });

  it('carries out "open the report, then e-mail it" through Guardian, and the draft is never sent', async () => {
    const { queen, find, open, compose, approvals } = setup({ turns: script });
    const started = queen.port.start(REQUEST);
    expect(started.ok).toBe(true);
    await queen.manager.idle();

    expect(find).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith(REPORT.path);
    expect(compose).toHaveBeenCalledWith({
      to: 'priya@example.com',
      subject: 'Q3 report',
      body: 'Hi Priya, here it is.',
    });
    // Every step was put to the user: reading files, opening one, writing the draft.
    expect(approvals.asked.length).toBeGreaterThanOrEqual(3);
    const [view] = queen.manager.list();
    expect(view).toMatchObject({
      state: 'succeeded',
      answer: 'I opened the report and wrote a draft to Priya. Nothing was sent.',
      steps: [{ state: 'done' }, { state: 'done' }, { state: 'done' }],
    });
  });

  it('asks a model that can call tools and thinks carefully, with the time, the style and what was asked before', async () => {
    const { queen, requests, optionsSeen } = setup({
      turns: [[text('Done.'), done]],
      earlier: ['what is the weather in Paris'],
      ai: { personality: 'brief', instructions: 'I live in Pune.' },
    });
    queen.port.start('open the report');
    await queen.manager.idle();

    expect(optionsSeen).toEqual([PLAN_OPTIONS]);
    const system = requests[0]?.messages[0];
    expect(system?.role).toBe('system');
    const prompt = system?.role === 'system' ? system.content : '';
    expect(prompt).toContain('You are Beekeeper\u2019s planner');
    expect(prompt).toContain('It is now 2026-');
    expect(prompt).toContain('keep every answer to one or two short sentences');
    expect(prompt).toContain('I live in Pune.');
    expect(prompt).toContain('- what is the weather in Paris');
    expect(requests[0]?.messages[1]).toEqual({ role: 'user', content: 'open the report' });
  });

  it('stops when the limit of the user is reached', async () => {
    const forever: readonly (readonly RunEvent[])[] = Array.from({ length: 8 }, (_, index) => [
      call('find_files', { query: `report ${index}` }, `call-${index}`),
      done,
    ]);
    const { queen, find } = setup({ turns: forever, ai: { agentMaxSteps: 4 } });
    queen.port.start(REQUEST);
    await queen.manager.idle();
    const [view] = queen.manager.list();
    expect(view).toMatchObject({ state: 'failed' });
    expect(view?.answer).toContain('I stopped after 4 steps');
    expect(find).toHaveBeenCalledTimes(4);
  });

  it('takes one task at a time through the same door', async () => {
    const { queen } = setup({
      turns: [
        [call('find_files', { query: 'x' }, 'a'), done],
        [text('Ok.'), done],
      ],
    });
    expect(queen.port.start('find x').ok).toBe(true);
    expect(queen.port.start('find y')).toMatchObject({ ok: false, reason: 'busy' });
    await queen.manager.idle();
  });
});
