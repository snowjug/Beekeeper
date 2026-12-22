/**
 * The bees as the app puts them together, for the tests of them: the real gate, the real runner and the real commands over a PC that is only a fake, a model that is a script, and
 * the run of a Queen that the test holds in its hand (her pause, her clock, what the user changes). Only what touches the PC or a model is a fake.
 */
import type { ProviderInfo } from '@shared/ai/providers';
import type { AuditEntry } from '@shared/guardian/audit';
import { GuardianSchema, type GuardianSettings } from '@shared/guardian/policy';
import { BUILTIN_ROLES, toolNamesOf, type AgentRole } from '@shared/hive/agents/roles';
import type { AgentMode } from '@shared/hive/settings';
import { AiError } from '@main/ai/errors';
import type { ChatMessage, ChatRequest, ToolCall } from '@main/ai/chat';
import type { RunHooks, RunOptions } from '@main/ai/chatRunner';
import type { CountedUsage } from '@main/ai/usageMeter';
import type { RunEvent } from '@main/ai/fallback';
import { allCommands } from '@main/commands';
import { AuditLog } from '@main/guardian/audit';
import { Guardian, type GuardTask, type TaskInfo } from '@main/guardian/gate';
import { EmergencyStop } from '@main/guardian/stop';
import { AgentRuntime, type DelegationRun } from '@main/hive/agents/runtime';
import type { PlanBudget, PlanEvent } from '@main/hive/queen/planner';
import { COMMAND_TOOLS } from '@main/hive/tools/commandTools';
import { createToolRunner } from '@main/hive/tools/executor';
import { createFileTools } from '@main/hive/tools/fileTools';
import { createWebTools } from '@main/hive/web/tools';
import { Toolbox } from '@main/hive/tools/toolbox';
import { createFakeLogger, createFakeServices, NOW } from '../../../commands/helpers';
import { FakeApprovals } from '../../../guardian/fakeApprovals';
import { MemoryAuditStorage } from '../../../guardian/support';

export const MODEL: ProviderInfo = {
  id: 'ollama',
  label: 'Ollama',
  kind: 'openai-compatible',
  model: 'llama3.2',
  local: true,
  tier: 'deliberate',
  capabilities: ['tools'],
  price: null,
};

export const text = (delta: string): RunEvent => ({ type: 'text', delta });
/** The words of a message, whatever it is made of. */
export const textOf = (message: ChatMessage | undefined): string =>
  message === undefined
    ? ''
    : typeof message.content === 'string'
      ? message.content
      : JSON.stringify(message.content);
export const call = (name: string, args: unknown, id: string): RunEvent => ({
  type: 'tool-call',
  call: { id, name, arguments: JSON.stringify(args) },
});
export const done: RunEvent = { type: 'done', reason: 'stop' };
/** A turn that ends with the model saying something and no tool call. */
export const says = (words: string): readonly RunEvent[] => [text(words), done];
/** A turn that ends with the model asking for one tool. */
export const asks = (name: string, args: unknown, id = `call-${name}`): readonly RunEvent[] => [
  call(name, args, id),
  { type: 'done', reason: 'tool-calls' },
];

/** A turn whose request the runner counted something for, as it tells it on the way (`counted`, one for each provider that was asked): the model then says `events`. */
export interface CountedTurn {
  counted: readonly CountedUsage[];
  events: readonly RunEvent[];
}

/** A turn that is answered only when something that the test holds has happened: the model waits for `after`, and then says `events`. */
export interface GatedTurn {
  after: Promise<unknown>;
  events: readonly RunEvent[];
}

/** What the model does the next time that it is asked: events (or a function that makes them from the request, or a turn that waits), a failure, or nothing until it is stopped. */
export type Turn =
  | readonly RunEvent[]
  | GatedTurn
  | CountedTurn
  | ((request: ChatRequest) => readonly RunEvent[] | GatedTurn | CountedTurn)
  | Error
  | 'hang';

/**
 * Turns for bees that ask at the same time: each is answered from a queue of its own, found by the words that tell it what it is ("scout"), or by that and a word of the note that it was
 * given ("scout:Paris"), whatever the order in which they ask, so that a test says what each bee does and not who asks first. `enough` turns are made, the same dispatcher each; a queue
 * that runs dry is an error of the test.
 */
export function perBee(queues: Readonly<Record<string, readonly Turn[]>>, enough = 24): Turn[] {
  const rest = new Map(Object.entries(queues).map(([key, turns]) => [key, [...turns]]));
  const dispatch = (request: ChatRequest): readonly RunEvent[] | GatedTurn | CountedTurn => {
    const system = textOf(request.messages[0]);
    const briefing = textOf(request.messages[2]);
    const matches = [...rest.keys()].filter((key) => {
      const [role = '', needle] = key.split(':');
      return (
        system.includes(`You are the ${titleOf(role)} Bee.`) &&
        (needle === undefined || briefing.includes(needle))
      );
    });
    // The more exact key first: a queue for a note is before the queue for the whole role.
    const key = matches.find((candidate) => candidate.includes(':')) ?? matches[0];
    const next = key === undefined ? undefined : rest.get(key)?.shift();
    if (next === undefined) throw new Error(`no turn is left for the bee that asked (${key})`);
    if (typeof next === 'function' || next instanceof Error || next === 'hang') {
      throw new Error('a turn of a bee that asks at the same time must be events or a gated turn');
    }
    return next;
  };
  return Array.from({ length: enough }, () => dispatch);
}

const titleOf = (id: string): string => `${id.charAt(0).toUpperCase()}${id.slice(1)}`;

export interface WorldOptions {
  guardian?: Partial<GuardianSettings>;
  /** One for each time that a model is asked, whoever asks: the Queen's planner and the bees share the script, in the order in which they ask. */
  turns?: readonly Turn[];
  /** The Queen's own budget. */
  budget?: PlanBudget;
  /** The bees that may be asked for. Default: all. */
  roles?: readonly AgentRole[];
  /** Whether the memory has anything for the Memory Bee: the block, or nothing (default: nothing). */
  memory?: string;
  /** The memory answers only when this resolves: a stop can come while the Queen waits for it. */
  memoryGate?: Promise<void>;
  /** Gives each bee every tool of the Queen, so that only the limits of the gate keep it to its role. */
  everyTool?: boolean;
  /** The bees that cannot be had now (their tools are not there): the kit of each is null. */
  unavailable?: readonly string[];
  /** Every step of a bee says that it may have changed the screen, as a step of the screen tools does. */
  acting?: boolean;
  services?: Parameters<typeof createFakeServices>[1];
  /** What the user said, as the Queen's run would give it to a bee. */
  request?: string;
  /** How the user chose that tasks think (`ai.agentMode`): the careful models, as always, by default. */
  thinking?: AgentMode;
}

/**
 * A model that is a script: it answers the n-th time that it is asked with the n-th turn, and keeps what it was asked. The runner says that it gave the memories when the request carries
 * them, as the real one does.
 */
export function scriptedModel(turns: readonly Turn[] | undefined) {
  const requests: ChatRequest[] = [];
  const optionsSeen: Array<RunOptions | undefined> = [];
  const aborted: boolean[] = [];
  const model = {
    async *run(
      request: ChatRequest,
      signal: AbortSignal,
      runOptions?: RunOptions,
      hooks?: RunHooks,
    ): AsyncGenerator<RunEvent> {
      requests.push({ ...request, messages: [...request.messages] });
      optionsSeen.push(runOptions);
      const turn = turns?.[requests.length - 1];
      if (turn === undefined)
        throw new Error('the model was asked more often than the script allows');
      if (turn === 'hang') {
        await new Promise<void>((resolve) => {
          if (signal.aborted) resolve();
          signal.addEventListener('abort', () => resolve(), { once: true });
        });
        aborted.push(signal.aborted);
        throw new AiError('aborted', 'The request was stopped.');
      }
      if (turn instanceof Error) throw turn;
      yield { type: 'provider', info: MODEL };
      // The runner says that it gave the memories, when the request carries them and the provider may have them.
      if (request.memory !== undefined) yield { type: 'memory', info: MODEL, included: true };
      const said = typeof turn === 'function' ? turn(request) : turn;
      if ('counted' in said) {
        // The runner tells what it counted before the events of the answer, as the real one does when a provider has been asked.
        for (const counted of said.counted) hooks?.counted?.(counted);
        yield* said.events;
      } else if ('after' in said) {
        await said.after;
        yield* said.events;
      } else {
        yield* said;
      }
    },
  };
  return { model, requests, optionsSeen, aborted };
}

export function agentWorld(options: WorldOptions = {}) {
  const storage = new MemoryAuditStorage();
  const audit = new AuditLog({ storage, now: () => NOW.getTime() });
  const stop = new EmergencyStop();
  const approvals = new FakeApprovals();
  approvals.autoAnswer = 'approved';
  const guardianSettings = GuardianSchema.parse({
    autonomy: 'ask',
    fileAccess: 'allow',
    ...options.guardian,
  });
  const real = new Guardian({
    settings: () => guardianSettings,
    audit,
    stop,
    approvals,
    privateMode: () => false,
    protectedPaths: () => [],
    newNonce: () => 'abcdef123456',
  });
  // What each bee's task was begun with, in order: the tree, the limits and the permissions that it was handed.
  const begun: TaskInfo[] = [];
  const tasks: GuardTask[] = [];
  const guardian = {
    beginTask: (info: TaskInfo): GuardTask => {
      begun.push(info);
      const task = real.beginTask(info);
      tasks.push(task);
      return task;
    },
  };

  const { model, requests, optionsSeen, aborted } = scriptedModel(options.turns);

  const files = createFileTools({
    files: {
      roots: () => ['C:\\Users\\me\\Documents'],
      find: () => Promise.resolve([]),
      open: () => Promise.resolve(true),
    },
    mail: { compose: () => Promise.resolve(true) },
  });
  // The reading of a page, which a bee of the kit `web` is given: a connection that answers with a short page.
  const web = createWebTools({
    fetcher: {
      fetch: (url) =>
        Promise.resolve({
          ok: true,
          url,
          status: 200,
          contentType: 'text/plain',
          body: 'A short page.',
          truncated: false,
        }),
    },
    enabled: () => true,
  });
  const tools = [...COMMAND_TOOLS, ...files.tools, ...web.tools];
  const services = createFakeServices(allCommands, options.services);
  let counter = 0;
  const newId = (): string => `id-${(counter += 1)}`;
  const kits: string[] = [];
  const kit = (role: AgentRole) => {
    kits.push(role.id);
    if (options.unavailable?.includes(role.id) === true) return null;
    const names = toolNamesOf(role);
    const toolbox = new Toolbox(
      options.everyTool === true ? tools : tools.filter((tool) => names.includes(tool.name)),
    );
    const run = createToolRunner({
      toolbox,
      modules: [...allCommands, ...files.modules, ...web.modules],
      services: () => services,
      settings: () => ({
        units: 'metric',
        weatherLocation: { mode: 'auto', city: '' },
        aiConfigured: false,
      }),
      readOnly: () => false,
      turns: () => [],
      logger: createFakeLogger(),
      newId,
      now: () => NOW,
    });
    const runTool: typeof run =
      options.acting === true
        ? async (toolCall, task) => ({ ...(await run(toolCall, task)), mayHaveActed: true })
        : run;
    return { toolbox, runTool };
  };

  const state = { enabled: true };
  const runtime = new AgentRuntime({
    gate: guardian,
    model,
    kit,
    roles: () => options.roles ?? BUILTIN_ROLES,
    enabled: () => state.enabled,
    // Without a choice there is no setting to ask, as it was before AI-05.
    ...(options.thinking === undefined ? {} : { thinking: () => options.thinking ?? 'deliberate' }),
    newId,
    now: () => NOW,
    logger: createFakeLogger(),
  });

  const root = real.beginTask({ taskId: 'root', actor: 'queen', instruction: 'the request' });
  const events: PlanEvent[] = [];
  const control = {
    /** Resolves a pause: `hold()` makes the Queen's run wait until `release()`. */
    gate: null as Promise<boolean> | null,
    elapsed: 0,
    /** The tool calls that the Queen herself has made so far. */
    spent: 0,
    changes: [] as string[],
  };
  const hold = (): (() => void) => {
    let release: (go: boolean) => void = () => undefined;
    control.gate = new Promise<boolean>((resolve) => {
      release = resolve;
    });
    return () => {
      release(true);
      control.gate = null;
    };
  };
  const flags = { orders: 0, delegated: 0, waiting: [] as boolean[] };
  const budget: PlanBudget = options.budget ?? {
    maxSteps: 12,
    maxToolCalls: 24,
    maxMillis: 10 * 60_000,
  };
  const run: DelegationRun = {
    task: root,
    request: () => options.request ?? 'Plan my morning',
    control: {
      proceed: () => control.gate ?? Promise.resolve(true),
      amendments: () => [],
      elapsedMs: () => control.elapsed,
    },
    budget,
    spent: () => control.spent,
    emit: (event) => events.push(event),
    amendmentsFrom: () => {
      let seen = control.changes.length;
      return () => {
        const fresh = control.changes.slice(seen);
        seen = control.changes.length;
        return fresh;
      };
    },
    ...(options.memory === undefined
      ? {}
      : {
          memory: async () => {
            await options.memoryGate;
            return options.memory;
          },
        }),
    onOrders: () => {
      flags.orders += 1;
    },
    onWaiting: (waiting) => flags.waiting.push(waiting),
    onDelegated: () => {
      flags.delegated += 1;
    },
  };
  const handlers = runtime.handlersFor(run);
  const delegate = handlers.delegate;
  const many = handlers.delegateMany;
  const askMany = (
    jobs: ReadonlyArray<{ bee: string; note: string; inputs?: readonly string[] }>,
    id = `many-${counter}`,
  ): ToolCall => ({
    id,
    name: 'delegate_many',
    arguments: JSON.stringify({ jobs }),
  });
  const ask = (
    bee: string,
    note: string,
    id = `delegate-${counter}`,
    inputs?: readonly string[],
  ): ToolCall => ({
    id,
    name: 'delegate',
    arguments: JSON.stringify({ bee, note, ...(inputs === undefined ? {} : { inputs }) }),
  });
  const entries = (): AuditEntry[] => audit.recent(500).reverse();
  const of = (taskId: string): AuditEntry[] => entries().filter((entry) => entry.taskId === taskId);
  const summary = (taskId: string): string[] =>
    of(taskId).map((entry) =>
      [entry.type, entry.kind, entry.verdict, entry.code, entry.outcome, entry.note]
        .filter(Boolean)
        .join(' '),
    );

  return {
    runtime,
    run,
    delegate,
    many,
    ask,
    askMany,
    root,
    events,
    requests,
    optionsSeen,
    aborted,
    approvals,
    audit,
    stop,
    entries,
    of,
    summary,
    begun,
    tasks,
    kits,
    state,
    control,
    hold,
    flags,
    services,
  };
}
