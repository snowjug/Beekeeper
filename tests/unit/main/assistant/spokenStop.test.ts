import { describe, expect, it, vi } from 'vitest';
import { SettingsSchema } from '@shared/settings';
import { allCommands, createCommandEngine } from '@main/commands';
import type { CommandServices } from '@main/commands/types';
import {
  AssistantService,
  type AnswerStreamer,
  type QueenPort,
} from '@main/assistant/assistantService';
import { createUiBridge, type UiBridgeDeps } from '@main/assistant/uiBridge';
import { SpeechActivity } from '@main/assistant/speechActivity';
import type { AppContext } from '@main/context';
import { RollbackRegistry } from '@main/guardian/rollback';
import { EmergencyStop, StopError, type StopResult } from '@main/guardian/stop';
import { STOP_OPERATIONS } from '@main/guardian/stopReport';
import { focusStop } from '@main/hive/tools/focus/stop';
import { createPalette } from '@main/hive/tools/palette/service';
import { registerCoreHandlers } from '@main/ipc/handlers';
import type { IpcRouter } from '@main/ipc/router';
import { createMemory } from '@main/memory/compose';
import type { MemoryFileName, MemoryFiles } from '@main/memory/ports';
import { commandToolbox } from '@main/hive/tools/toolbox';
import { ConfirmationServiceImpl } from '@main/services/confirmation';
import type { SecretCipher } from '@main/services/secureKeys';
import type { SystemApi } from '@main/system/types';
import { createWorkflows } from '@main/workflows/compose';
import { createFakeLogger, createFakeServices, createFakeSystem, NOW } from '../commands/helpers';
import {
  fakeModel,
  fakePhrases,
  fakeRecording,
  fakeSchedules,
  fakeTriggers,
  fakeWatched,
  FakeWorkflowFiles,
  sha256,
  workflowOf,
} from '../workflows/support';

// The things of Electron that the bridge of the commands to the application and the handlers of the bar use.
vi.mock('electron', () => ({
  app: { getVersion: () => '0.0.0' },
  clipboard: { writeText: () => Promise.resolve() },
  nativeTheme: { shouldUseDarkColors: false },
  screen: {},
  shell: { openExternal: () => Promise.resolve() },
  BrowserWindow: class {},
}));

/** The files of the memory, kept in a list: the folder of the user data of a PC that is not there. */
class FakeFiles implements MemoryFiles {
  readonly bytes = new Map<string, Uint8Array>();

  /** When it is set, a write waits for it before it is made: the file is held, as it is by an antivirus that has it open. */
  held: Promise<void> | null = null;

  /** When it is set, the write that waited fails with it, as one does when the program that holds the file keeps it past the retries. */
  failure: Error | null = null;

  read(name: MemoryFileName): Uint8Array | null {
    return this.bytes.get(name) ?? null;
  }

  async write(name: MemoryFileName, data: Uint8Array): Promise<void> {
    if (this.held !== null) await this.held;
    if (this.failure !== null) throw this.failure;
    this.bytes.set(name, new Uint8Array(data));
  }

  moveAside(): void {
    this.bytes.clear();
  }

  removeStale(): void {
    // No temporary file is ever made here.
  }
}

/** The cipher of the machine: it seals by reversing. */
const CIPHER: SecretCipher = {
  isEncryptionAvailable: () => true,
  encryptString: (text) => Buffer.from([...text].reverse().join(''), 'utf8'),
  decryptString: (sealed) => [...sealed.toString('utf8')].reverse().join(''),
};

interface WorldOptions {
  /** The memory as the application puts it together, switched on. */
  memory?: boolean;
  /**
   * What the Queen says of whether a task is under way. By default she says that one is when the test began one; `null` is a Queen
   * who does not say (the port has no such function).
   */
  active?: (() => boolean) | null;
  /** The confirmations of the application (a restart that counts down, a question that waits for a click): the real service, registered with the stop. */
  confirmations?: boolean;
  /** The workflows of the application over a window of Windows that waits to be pressed: the real composition, registered with the stop, and one the bar asks about. */
  workflows?: boolean;
  /** What is asked, besides the Queen, of whether something that a stop would end is under way. By default the confirmations and the window of a workflow say it. */
  stoppable?: () => boolean;
  /** A model is configured, and the answer that it streams is one that does not end by itself: only a stop (or the end of the test) ends it. */
  streams?: boolean;
  /** What the commands run on of the system (the apps that are found, and how fast): a test holds a command by holding what it waits for. */
  system?: Partial<SystemApi>;
}

type RunHandler = (input: unknown, context: { role: string; sender: { id: number } }) => unknown;

/**
 * The workflows as the application puts them together, over a window of Windows that stays open until it is closed: only a stop (or the end of the test) closes it, as it does the message box.
 * `open` asks for the run of a workflow that was kept, and says when its window is open; it returns the answer that the page will get, which comes when the window is closed.
 */
function workflowsWorld(
  logger: ReturnType<typeof createFakeLogger>,
  newId: () => string,
  stop: EmergencyStop,
) {
  const handlers = new Map<string, RunHandler>();
  const pending: Array<(yes: boolean) => void> = [];
  // The register of what a run changed (GU-18), the real one, with three changes of the volume by the task of the run; the first look before a change is put back waits for `release`.
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let looks = 0;
  const done: number[] = [];
  const register = new RollbackRegistry({
    handlers: () => ({
      volume: {
        verify: async () => {
          looks += 1;
          if (looks === 1) await held;
          return 'as-left';
        },
        undo: () => {
          done.push(looks);
          return Promise.resolve();
        },
      },
    }),
    audit: () => ({ append: () => undefined }),
    readOnly: () => false,
    protectedPaths: () => [],
    isPrivate: () => false,
    stop,
    now: () => NOW.getTime(),
    newId,
    logger,
  });
  for (let n = 0; n < 3; n += 1) {
    register.record({
      kind: 'volume',
      data: { before: { percent: 65, muted: false }, after: { percent: 40, muted: false } },
      taskId: 'task-1',
    });
  }
  const workflows = createWorkflows({
    dir: 'not-used',
    enabled: () => true,
    history: () => false,
    isPrivate: () => false,
    phrases: fakePhrases().document,
    reads: () => false,
    model: fakeModel().port,
    notice: () => undefined,
    schedules: fakeSchedules().document,
    triggers: fakeTriggers().document,
    watch: fakeWatched().ports,
    chooseFolder: () => Promise.resolve(null),
    recording: fakeRecording().ports,
    planner: {
      available: () => false,
      start: () => ({ ok: false, reason: 'busy', message: 'busy' }),
    },
    offersEnabled: () => false,
    notify: () => undefined,
    changed: () => undefined,
    confirm: {
      ask: (_page, _owner, signal) =>
        new Promise<boolean>((resolve) => {
          pending.push(resolve);
          signal.addEventListener('abort', () => resolve(false), { once: true });
        }),
    },
    transfer: {
      chooseToSave: () => new Promise(() => undefined),
      chooseToOpen: () => new Promise(() => undefined),
      read: () => Promise.resolve({ ok: false, reason: 'unreadable' }),
      write: () => Promise.resolve(false),
    },
    undo: () => ({
      list: () => register.list(),
      undoTask: (taskId, options) => register.undoTask(taskId, options),
    }),
    newId,
    newToken: () => `token-${newId()}-${'x'.repeat(40)}`,
    now: () => NOW.getTime(),
    logger,
    files: new FakeWorkflowFiles(),
    sha256,
  });
  workflows.attach({
    manager: {
      startWorkflow: vi.fn(() => ({ ok: true, view: { id: 'task-1' } })),
      recordOf: vi.fn(() => null),
      cancelWorkflow: vi.fn(() => true),
      captureChanged: vi.fn(),
      current: vi.fn(() => null),
    } as never,
    toolbox: commandToolbox(),
  });
  workflows.handle({
    handle: (channel: string, handler: RunHandler) => {
      handlers.set(channel, handler);
    },
  } as never);
  const turn = (): Promise<void> => new Promise<void>((resolve) => setImmediate(resolve));
  const call = (channel: string, input: unknown): Promise<unknown> => {
    const handler = handlers.get(channel);
    if (handler === undefined) throw new Error(`${channel} is not answered.`);
    return Promise.resolve(handler(input, { role: 'settings', sender: { id: 1 } }));
  };
  const open = async (): Promise<{ answer: Promise<unknown>; id: string }> => {
    const saved = await workflows.store.save(workflowOf(1));
    if (saved.outcome !== 'saved') throw new Error('The workflow was not kept.');
    const answer = call('workflows:run', { id: saved.id, values: {} });
    await turn();
    return { answer, id: saved.id };
  };
  /** A workflow is run, and what it changed is asked to be put back and said yes to: the first change is being put back. */
  const undoing = async (): Promise<{ answer: Promise<unknown> }> => {
    const run = await open();
    pending.at(-1)?.(true);
    await run.answer;
    const answer = call('workflows:undoRun', { id: run.id });
    await turn();
    pending.at(-1)?.(true);
    await turn();
    if (looks !== 1) throw new Error('Nothing is being put back.');
    return { answer };
  };
  return { workflows, open, undoing, release: () => release(), done };
}

/**
 * The assistant as the application builds it, with no fake of what a spoken stop goes through: the real engine and the real stop
 * command, the real bridge of the commands to the application, and the real registry of the emergency stop. Only the windows are
 * a list of what was sent to them. With `memory` the real memory is there too (the store, the sealed file over a fake folder, the
 * words that it understands), and the Queen says whether a task is under way, as the application does.
 */
function world(options: WorldOptions = {}) {
  const stop = new EmergencyStop();
  const stopped: StopResult[] = [];
  /** What the user was told in a notice of Windows, where the bar could not show it. */
  const notices: Array<{ title: string; body: string }> = [];
  stop.onStop((result) => stopped.push(result));
  const sent: Array<{ role: string; channel: string }> = [];
  const logger = createFakeLogger();
  const late: { service: AssistantService | null } = { service: null };
  const ui = createUiBridge({
    windows: {
      send: (role: string, channel: string): void => {
        sent.push({ role, channel });
      },
    } as unknown as UiBridgeDeps['windows'],
    openers: {} as unknown as UiBridgeDeps['openers'],
    stop,
    getAssistant: () => {
      if (late.service === null) throw new Error('The assistant is not made yet.');
      return late.service;
    },
    startCircle: vi.fn(),
    startCapture: vi.fn(),
    openCaptureStudio: vi.fn(),
    startDictation: vi.fn(),
    logger,
  });
  const services: CommandServices = {
    ...createFakeServices(),
    ...(options.system === undefined ? {} : { system: createFakeSystem(options.system) }),
    ui,
  };
  let counter = 0;
  const newId = (): string => `id-${String((counter += 1)).padStart(5, '0')}`;
  const state = { readOnly: false, running: false };
  const files = new FakeFiles();
  const memory =
    options.memory === true
      ? createMemory({
          dir: 'memory',
          secret: CIPHER,
          enabled: () => true,
          readOnly: () => state.readOnly,
          isPrivate: () => false,
          changed: () => undefined,
          newId,
          now: () => NOW.getTime(),
          files,
        })
      : null;
  const queen: QueenPort | null =
    options.memory === true
      ? {
          takes: () => false,
          start: () => ({ ok: false, reason: 'busy', message: 'No task here.' }),
          ...(options.active === null ? {} : { active: options.active ?? (() => state.running) }),
        }
      : null;
  // A real service of the confirmations, as app.ts builds it, with timers that the test holds in its own hand: a countdown does not end by itself.
  const confirmations =
    options.confirmations === true
      ? new ConfirmationServiceImpl({
          newId,
          setTimer: (fn) => ({ fn }),
          clearTimer: () => undefined,
        })
      : null;
  const workflows = options.workflows === true ? workflowsWorld(logger, newId, stop) : null;
  const stoppable =
    options.stoppable ??
    (confirmations === null && workflows === null
      ? undefined
      : () => (confirmations?.activeCount() ?? 0) > 0 || workflows?.workflows.stoppable() === true);
  const streamer: AnswerStreamer | null =
    options.streams === true
      ? {
          isConfigured: () => true,
          modelName: () => 'local-model',
          stream: (_request, signal) =>
            new Promise<void>((resolve) => {
              signal.addEventListener('abort', () => resolve(), { once: true });
            }),
        }
      : null;
  const service = new AssistantService({
    engine: createCommandEngine({ modules: allCommands, logger }),
    getServices: () => services,
    getSettings: () => SettingsSchema.parse({}),
    logger,
    streamer,
    emitStream: vi.fn(),
    notify: (notice) => {
      notices.push(notice);
    },
    ...(memory === null ? {} : { memory: memory.assistant }),
    ...(queen === null ? {} : { queen }),
    ...(stoppable === undefined ? {} : { stoppable }),
    now: () => NOW,
    newId,
  });
  late.service = service;
  // As app.ts registers them: the emergency stop reaches the confirmations, the window of a workflow and the changes of the memory that are waiting.
  if (confirmations !== null) {
    stop.register({ id: STOP_OPERATIONS.confirmations, cancel: () => confirmations.stopAll() });
  }
  if (workflows !== null) {
    stop.register({ id: STOP_OPERATIONS.workflows, cancel: () => workflows.workflows.stopped() });
  }
  stop.register({ id: STOP_OPERATIONS.memory, cancel: () => service.cancelMemory() });
  if (streamer !== null) {
    stop.register({ id: STOP_OPERATIONS.streams, cancel: () => service.cancelStreams() });
  }
  /** A task of the Queen begins: the emergency stop can end it, and she says that one is under way. */
  const begin = (id: string) => {
    state.running = true;
    return stop.begin(id);
  };
  return {
    service,
    stop,
    stopped,
    sent,
    memory,
    files,
    confirmations,
    workflows,
    notices,
    state,
    begin,
  };
}

// c-docs 163326 F1 [P0]: the bar sends the words of a stop that was said as the answer to a question as a request, so that this is what
// happens to them. Nothing else of the application tells the voice from the keyboard, or an answer from a request: a stop is the stop.
describe('a spoken stop, through everything that the bar relies on', () => {
  it('runs the stop command, triggers the emergency stop with the voice as its source, and cancels the task that is running', async () => {
    const { service, stop, stopped, sent } = world();
    const task = stop.begin('t1');
    expect(task.signal.aborted).toBe(false);

    const result = await service.submit('stop', 'voice');

    expect(result).toMatchObject({ cards: [], closeNow: true });
    expect(stopped.map((one) => one.source)).toEqual(['voice']);
    expect(stopped[0]?.cancelled).toEqual({ 'task:t1': 1, memory: 0 });
    expect(task.signal.aborted).toBe(true);
    expect(task.signal.reason).toBeInstanceOf(StopError);
    expect(task.signal.reason).toMatchObject({ source: 'voice' });
    expect(sent).toEqual([{ role: 'assistant', channel: 'assistant:stopSpeaking' }]);
  });

  it.each([
    'Stop.',
    'never mind',
    'cancel',
    'be quiet',
    "that's all",
    'Hey Beekeeper, stop please',
  ])('does the same for %j', async (words) => {
    const { service, stop, stopped } = world();
    const task = stop.begin('t1');

    const result = await service.submit(words, 'voice');

    expect(result.closeNow).toBe(true);
    expect(stopped.map((one) => one.source)).toEqual(['voice']);
    expect(task.signal.aborted).toBe(true);
  });

  // Words that only close the bar or quiet it are not said to the keeping of windows out of the way (focus mode, TO-16): the same stop, with the same source, ends everything else that it always ended.
  it.each([
    ['stop', true],
    ['Stop.', true],
    ['cancel', true],
    ['Hey Beekeeper, stop please', true],
    ['close', false],
    ['dismiss', false],
    ['never mind', false],
    ['be quiet', false],
    ["that's all", false],
    ['enough', false],
  ])('%j ends the keeping of the windows of focus mode: %s', async (words, ends) => {
    const { service, stop, stopped } = world();
    const task = stop.begin('t1');
    const stopKeeping = vi.fn(() => true);
    stop.register(focusStop({ stopKeeping }));

    await service.submit(words, 'voice');

    expect(stopKeeping).toHaveBeenCalledTimes(ends ? 1 : 0);
    expect(stopped.map((one) => one.source)).toEqual(['voice']);
    expect(task.signal.aborted).toBe(true);
  });

  it('leaves a task alone when what is said is another request', async () => {
    const { service, stop, stopped } = world();
    const task = stop.begin('t1');

    await service.submit('what time is it', 'voice');

    expect(stopped).toEqual([]);
    expect(task.signal.aborted).toBe(false);
  });
});

// The helpers of the three describes that follow.
type World = ReturnType<typeof world>;
const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
/** The memory holds these, and the last thing that was shown to the user is the list of them. */
const showMemories = async (w: World, facts: readonly string[]): Promise<void> => {
  for (const fact of facts) await w.service.submit(`remember that ${fact}`, 'text');
  await w.service.submit('what do you remember', 'text');
};
/** What the memory holds, as the words of its memories in order. */
const kept = (w: World): string[] =>
  (w.memory?.store.view().items ?? []).map((item) => item.text).sort();
const titleOf = (result: { cards: readonly { kind: string }[] }): string | undefined => {
  const card = result.cards[0];
  return card !== undefined && 'title' in card ? String(card.title) : undefined;
};

// c-sec 181040 F1 [P0]: "forget that" is a request of the memory when a list was shown, and it is a stop in the same words. The memory is
// asked first, so it took the words: it forgot a memory, or asked which one, or said that read-only mode is on, and the stop command never
// ran: a task that the user told to stop went on. While a task is under way a complete stop is the stop, whoever else could take the words.
describe('a stop that is also a request of the memory, while a task is under way', () => {
  it.each(['forget that', 'Forget that.', 'please forget that'])(
    'is the stop for %j: the task is cancelled, the emergency stop is triggered with the voice as its source, and the memory is as it was',
    async (words) => {
      const w = world({ memory: true });
      await showMemories(w, ['my cat is Mo']);
      const task = w.begin('t1');

      const result = await w.service.submit(words, 'voice');

      expect(result).toMatchObject({ cards: [], closeNow: true });
      expect(w.stopped.map((one) => one.source)).toEqual(['voice']);
      expect(w.stopped[0]?.cancelled).toEqual({ 'task:t1': 1, memory: 0 });
      expect(task.signal.aborted).toBe(true);
      expect(kept(w)).toEqual(['my cat is Mo']);
    },
  );

  it('is the stop when several memories were shown, and does not ask which one is meant', async () => {
    const w = world({ memory: true });
    await showMemories(w, ['my cat is Mo', 'my dog is Rex']);
    const task = w.begin('t1');

    const result = await w.service.submit('forget that', 'voice');

    expect(result).toMatchObject({ cards: [], closeNow: true });
    expect(w.stopped.map((one) => one.source)).toEqual(['voice']);
    expect(task.signal.aborted).toBe(true);
    expect(kept(w)).toEqual(['my cat is Mo', 'my dog is Rex']);
  });

  it('is the stop when read-only mode is on: the memory does not take the words to say that it is', async () => {
    const w = world({ memory: true });
    await showMemories(w, ['my cat is Mo']);
    w.state.readOnly = true;
    const task = w.begin('t1');

    const result = await w.service.submit('forget that', 'voice');

    expect(result).toMatchObject({ cards: [], closeNow: true });
    expect(w.stopped.map((one) => one.source)).toEqual(['voice']);
    expect(task.signal.aborted).toBe(true);
  });

  it('is the stop when the Queen cannot say whether a task is under way: a stop is never given to the memory on a guess', async () => {
    const w = world({
      memory: true,
      active: () => {
        throw new Error('The tasks cannot be read.');
      },
    });
    await showMemories(w, ['my cat is Mo']);
    const task = w.begin('t1');

    const result = await w.service.submit('forget that', 'voice');

    expect(result).toMatchObject({ cards: [], closeNow: true });
    expect(task.signal.aborted).toBe(true);
    expect(kept(w)).toEqual(['my cat is Mo']);
  });

  it('is the request of the memory when no task is under way: what was shown is forgotten and nothing is stopped', async () => {
    const w = world({ memory: true });
    await showMemories(w, ['my cat is Mo']);

    const result = await w.service.submit('forget that', 'voice');

    expect(result.cards[0]).toMatchObject({ kind: 'status', title: 'Forgotten' });
    expect(result.closeNow).toBeUndefined();
    expect(w.stopped).toEqual([]);
    expect(kept(w)).toEqual([]);
  });

  it('asks the memory first, as before, when the Queen is one who does not say whether a task is under way', async () => {
    const w = world({ memory: true, active: null });
    await showMemories(w, ['my cat is Mo']);
    const task = w.begin('t1');

    const result = await w.service.submit('forget that', 'voice');

    expect(result.cards[0]).toMatchObject({ kind: 'status', title: 'Forgotten' });
    expect(w.stopped).toEqual([]);
    expect(task.signal.aborted).toBe(false);
    expect(kept(w)).toEqual([]);
  });

  it.each([
    ['forget number 1', []],
    ['what do you remember', ['my cat is Mo']],
    ['remember that my dog is Rex', ['my cat is Mo', 'my dog is Rex']],
  ])(
    'leaves every other request of the memory to the memory while a task is under way: %j',
    async (words, expected) => {
      const w = world({ memory: true });
      await showMemories(w, ['my cat is Mo']);
      const task = w.begin('t1');

      const result = await w.service.submit(words, 'voice');

      expect(result.closeNow).toBeUndefined();
      expect(w.stopped).toEqual([]);
      expect(task.signal.aborted).toBe(false);
      expect(kept(w)).toEqual(expected);
    },
  );
});

// c-cor 183241 F2 [P1]: the memory is answered before the commands, and what it was asked to change can wait behind another change (a file that
// an antivirus holds). The emergency stop did not reach it: Esc or "stop" closed the bar, and the change was made when the file was let go.
describe('a stop while a change of the memory waits behind another', () => {
  /** A change is in the file, which holds it, and another waits behind it: `release` lets the file go. */
  async function waiting() {
    const w = world({ memory: true });
    await w.service.submit('remember that my cat is Mo', 'text');
    let release: () => void = () => undefined;
    w.files.held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = w.service.submit('remember that I like tea', 'voice');
    await flush();
    const second = w.service.submit('remember that my dog is Rex', 'voice');
    await flush();
    return { ...w, release, first, second };
  }

  it.each(['stop', 'never mind', 'cancel'])(
    'is not made after %j was said: the stop command triggers the emergency stop that the memory is registered with',
    async (words) => {
      const w = await waiting();

      const stopping = await w.service.submit(words, 'voice');
      expect(stopping.closeNow).toBe(true);
      w.release();

      // What was in the file is finished whole, and what waited was not made.
      expect(titleOf(await w.first)).toBe('Remembered');
      expect(titleOf(await w.second)).toBe('Stopped');
      expect(kept(w)).toEqual(['I like tea', 'my cat is Mo']);
    },
  );

  it('is not made after Esc: the emergency stop is triggered from the keyboard', async () => {
    const w = await waiting();

    w.stop.trigger('esc');
    w.release();

    expect(titleOf(await w.first)).toBe('Remembered');
    expect(titleOf(await w.second)).toBe('Stopped');
    expect(kept(w)).toEqual(['I like tea', 'my cat is Mo']);
  });

  it('makes a change that is asked for after the stop', async () => {
    const w = await waiting();
    w.stop.trigger('esc');
    w.release();
    await w.first;
    await w.second;

    expect(titleOf(await w.service.submit('remember that my dog is Rex', 'voice'))).toBe(
      'Remembered',
    );
    expect(kept(w)).toEqual(['I like tea', 'my cat is Mo', 'my dog is Rex']);
  });

  it('makes the change that waits when nothing is stopped', async () => {
    const w = await waiting();
    w.release();

    expect(titleOf(await w.first)).toBe('Remembered');
    expect(titleOf(await w.second)).toBe('Remembered');
    expect(kept(w)).toEqual(['I like tea', 'my cat is Mo', 'my dog is Rex']);
  });
});

// A review of the fix of c-sec 181040 F1 [P0], by a reviewer of my own: the guard knew only the tasks of the Queen. The emergency stop reaches the
// confirmations too, and a restart that is counting down ("you can cancel it") is one that a stop must end: "forget that", said then, was taken by the
// memory, the stop never ran, and the PC restarted when the countdown ended.
describe('a stop that is also a request of the memory, while a confirmation waits, counts down or runs', () => {
  const confirmation = (
    run: (signal: AbortSignal) => Promise<void>,
    countdownSeconds?: number,
  ) => ({
    action: 'restart' as const,
    title: 'Restart the PC?',
    confirmLabel: 'Restart',
    danger: true,
    ...(countdownSeconds === undefined ? {} : { countdownSeconds }),
    run,
  });
  /** An action that goes on until the stop ends it, as the helper that closes a program does. */
  const untilStopped = (signal: AbortSignal): Promise<void> =>
    new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error('stopped')));
    });
  const confirmationsOf = (w: World) => {
    if (w.confirmations === null) throw new Error('no confirmations in this world');
    return w.confirmations;
  };

  it.each(['forget that', 'please forget that'])(
    'cancels the countdown of a restart for %j, so that the PC is not restarted, and leaves the memory as it was',
    async (words) => {
      const w = await showWorld();
      const run = vi.fn(() => Promise.resolve());
      const card = confirmationsOf(w).request(confirmation(run, 10));
      expect(await confirmationsOf(w).confirm(card.confirmId)).toMatchObject({
        status: 'countdown',
      });

      const result = await w.service.submit(words, 'voice');

      expect(result).toMatchObject({ cards: [], closeNow: true });
      expect(w.stopped.map((one) => one.source)).toEqual(['voice']);
      expect(w.stopped[0]?.cancelled).toEqual({ confirmations: 1, memory: 0 });
      expect(confirmationsOf(w).activeCount()).toBe(0);
      expect(run).not.toHaveBeenCalled();
      expect(kept(w)).toEqual(['my cat is Mo']);
    },
  );

  it('cancels a question that waits for a click, which the stop would cancel: the memory is not asked either', async () => {
    const w = await showWorld();
    const run = vi.fn(() => Promise.resolve());
    confirmationsOf(w).request(confirmation(run));

    const result = await w.service.submit('forget that', 'voice');

    expect(result).toMatchObject({ cards: [], closeNow: true });
    expect(w.stopped[0]?.cancelled).toEqual({ confirmations: 1, memory: 0 });
    expect(run).not.toHaveBeenCalled();
    expect(kept(w)).toEqual(['my cat is Mo']);
  });

  it('ends an action that is running, which the stop would end', async () => {
    const w = await showWorld();
    const card = confirmationsOf(w).request(confirmation(untilStopped));
    const outcome = confirmationsOf(w).confirm(card.confirmId);
    await flush();
    expect(confirmationsOf(w).activeCount()).toBe(1);

    const result = await w.service.submit('forget that', 'voice');

    expect(result).toMatchObject({ cards: [], closeNow: true });
    expect(w.stopped[0]?.cancelled).toEqual({ confirmations: 1, memory: 0 });
    expect(await outcome).toMatchObject({ status: 'stopped' });
    expect(kept(w)).toEqual(['my cat is Mo']);
  });

  it('is the request of the memory once nothing waits, counts down or runs: what was shown is forgotten and nothing is stopped', async () => {
    const w = await showWorld();
    const card = confirmationsOf(w).request(confirmation(() => Promise.resolve()));
    expect(await confirmationsOf(w).confirm(card.confirmId)).toEqual({ status: 'executed' });
    expect(confirmationsOf(w).activeCount()).toBe(0);

    const result = await w.service.submit('forget that', 'voice');

    expect(result.cards[0]).toMatchObject({ kind: 'status', title: 'Forgotten' });
    expect(w.stopped).toEqual([]);
    expect(kept(w)).toEqual([]);
  });

  it('is the stop when what is asked of the confirmations cannot be told: a stop is never given to the memory on a guess', async () => {
    const w = world({
      memory: true,
      stoppable: () => {
        throw new Error('The confirmations cannot be read.');
      },
    });
    await showMemories(w, ['my cat is Mo']);

    const result = await w.service.submit('forget that', 'voice');

    expect(result).toMatchObject({ cards: [], closeNow: true });
    expect(w.stopped.map((one) => one.source)).toEqual(['voice']);
    expect(kept(w)).toEqual(['my cat is Mo']);
  });

  it('leaves every other request of the memory to the memory while a restart counts down', async () => {
    const w = await showWorld();
    const card = confirmationsOf(w).request(confirmation(() => Promise.resolve(), 10));
    await confirmationsOf(w).confirm(card.confirmId);

    const result = await w.service.submit('what do you remember', 'voice');

    expect(result.closeNow).toBeUndefined();
    expect(w.stopped).toEqual([]);
    expect(confirmationsOf(w).activeCount()).toBe(1);
  });

  /** The memory holds one thing and it was just shown, and the confirmations are there: no task of the Queen. */
  async function showWorld() {
    const w = world({ memory: true, confirmations: true });
    await showMemories(w, ['my cat is Mo']);
    return w;
  }
});

// c-sec 142849 F1 [P1]: "forget that" is a stop and a request of the memory, and the memory is asked first unless something is under way that the stop would end. The window in which a workflow is confirmed is
// such a thing (Esc and "stop" close it), and it was not on the list: while only it was open, "forget that" forgot the memory that was shown and the window stayed open.
describe('a stop that is also a request of the memory, while the window of a workflow is open', () => {
  const workflowsOf = (w: World) => {
    if (w.workflows === null) throw new Error('no workflows in this world');
    return w.workflows;
  };
  const openWorld = async () => {
    const w = world({ memory: true, workflows: true });
    await showMemories(w, ['my cat is Mo']);
    const run = await workflowsOf(w).open();
    expect(workflowsOf(w).workflows.stoppable()).toBe(true);
    return { w, run };
  };

  it.each(['forget that', 'please forget that'])(
    'closes the window for %j, which the stop does, and the memory that was shown is still kept',
    async (words) => {
      const { w, run } = await openWorld();

      const result = await w.service.submit(words, 'voice');

      expect(result).toMatchObject({ cards: [], closeNow: true });
      expect(w.stopped.map((one) => one.source)).toEqual(['voice']);
      expect(w.stopped[0]?.cancelled).toEqual({ workflows: 1, memory: 0 });
      expect(workflowsOf(w).workflows.stoppable()).toBe(false);
      await expect(run.answer).resolves.toMatchObject({ ok: false });
      expect(kept(w)).toEqual(['my cat is Mo']);
    },
  );

  // c-cor 063119 F1, c-sec 063747 F1 [P0]: once the window of Undo had been answered, what a run changed was being put back and "forget that" forgot the memory that was shown, while the putting back went on.
  it.each(['forget that', 'please forget that'])(
    'ends the putting back of what a run changed for %j, which the stop does: nothing more is put back, and the memory that was shown is still kept',
    async (words) => {
      const w = world({ memory: true, workflows: true });
      await showMemories(w, ['my cat is Mo']);
      const undo = await workflowsOf(w).undoing();

      const result = await w.service.submit(words, 'voice');

      expect(result).toMatchObject({ cards: [], closeNow: true });
      expect(w.stopped.map((one) => one.source)).toEqual(['voice']);
      workflowsOf(w).release();
      await expect(undo.answer).resolves.toEqual({ ok: true, undone: 0, left: 3, stopped: true });
      expect(workflowsOf(w).done).toEqual([]);
      expect(workflowsOf(w).workflows.stoppable()).toBe(false);
      expect(kept(w)).toEqual(['my cat is Mo']);
    },
  );

  it('is the request of the memory once the window is closed: what was shown is forgotten and nothing is stopped', async () => {
    const { w, run } = await openWorld();
    workflowsOf(w).workflows.stopped();
    await run.answer;

    const result = await w.service.submit('forget that', 'voice');

    expect(result.cards[0]).toMatchObject({ kind: 'status', title: 'Forgotten' });
    expect(w.stopped).toEqual([]);
    expect(kept(w)).toEqual([]);
  });

  it('leaves every other request of the memory to the memory while the window is open', async () => {
    const { w, run } = await openWorld();

    const result = await w.service.submit('what do you remember', 'voice');

    expect(result.closeNow).toBeUndefined();
    expect(w.stopped).toEqual([]);
    expect(workflowsOf(w).workflows.stoppable()).toBe(true);
    workflowsOf(w).workflows.stopped();
    await run.answer;
  });
});

// c-wire 171411 F1 [P0]: a file that the palette is opening is such a thing as well: "forget that" forgot the memory that was shown, and the file was opened all the same.
describe('a stop that is also a request of the memory, while the palette is opening a file', () => {
  /** The palette of app.ts with one file listed, whose handing to Windows waits until it is released. */
  async function paletteWorld() {
    const handed: string[] = [];
    let release: () => void = () => undefined;
    const found = {
      path: 'C:\\Users\\me\\Documents\\plan.txt',
      name: 'plan.txt',
      folder: 'Documents',
      modifiedAt: 0,
      sizeBytes: 1,
      kind: 'file' as const,
    };
    const palette = createPalette({
      settings: () =>
        SettingsSchema.parse({ tools: { files: true, palette: true, paletteFiles: true } }),
      files: {
        unavailable: () => null,
        search: (query) =>
          Promise.resolve({
            ok: true,
            value: {
              query,
              description: '',
              found: [found],
              truncated: false,
              searched: ['Documents'],
              places: [],
            },
          }),
        open: async (path, _signal, beforeHandoff) => {
          await new Promise<void>((resolve) => (release = resolve));
          if (beforeHandoff !== undefined && !(await beforeHandoff()))
            return { ok: true, value: false };
          handed.push(path);
          return { ok: true, value: true };
        },
        reveal: () => Promise.reject(new Error('not used')),
      },
      commands: () => [],
      routes: () => null,
      apps: { findApps: () => Promise.resolve([]) },
      newId: () => 'r1',
      isPrivate: () => false,
    });
    await palette.query('plan', 'slow');
    return { palette, handed, release: () => release() };
  }

  it.each(['forget that', 'please forget that'])(
    'ends the opening for %j, which the stop does, and the memory that was shown is still kept',
    async (words) => {
      const { palette, handed, release } = await paletteWorld();
      const w = world({ memory: true, stoppable: () => palette.opening() });
      w.stop.register({ id: STOP_OPERATIONS.palette, cancel: () => palette.end() });
      await showMemories(w, ['my cat is Mo']);
      const opening = palette.open('r1');

      const result = await w.service.submit(words, 'voice');

      expect(result).toMatchObject({ cards: [], closeNow: true });
      expect(w.stopped[0]?.cancelled).toMatchObject({ palette: 1 });
      expect(kept(w)).toEqual(['my cat is Mo']);
      release();
      await expect(opening).resolves.toEqual({ ok: false, why: 'failed' });
      expect(handed).toEqual([]);
    },
  );
});

// c-wire 043204 F1 [P1]: a change of the memory whose write has begun is not stopped, and the stop says that it could not end it. The bar that Esc or "stop" closes took the card that said
// "Remembered" with it, and nothing else told the user: the memory had changed after a stop that looked as if it had worked. c-cor 160533 F2 [P1]: the notice is made when the stop is, before the
// write is over (it can still fail), so it does not say that the change was made.
describe('a stop that could not end a change of the memory that had begun', () => {
  /** A change is in the file, which holds it: the change has begun, and `release` lets the file go. */
  async function writing() {
    const w = world({ memory: true });
    await w.service.submit('remember that my cat is Mo', 'text');
    let release: () => void = () => undefined;
    w.files.held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const change = w.service.submit('remember that I like tea', 'voice');
    await flush();
    return { ...w, release, change };
  }

  /** The handlers of the bar as the application registers them, over the real stop and the real assistant of this world. */
  function bar(w: World) {
    const handlers = new Map<string, (input: unknown, meta: { role: string }) => unknown>();
    const router = {
      handle: (channel: string, handler: (input: unknown, meta: { role: string }) => unknown) => {
        handlers.set(channel, handler);
      },
    } as unknown as IpcRouter;
    const hide = vi.fn();
    registerCoreHandlers(router, {
      logger: createFakeLogger(),
      models: { onProgress: () => undefined },
      stop: w.stop,
      speech: new SpeechActivity(),
      assistant: { hide },
      assistantService: w.service,
    } as unknown as AppContext);
    return {
      hide,
      call: (channel: string, input: unknown) =>
        handlers.get(channel)?.(input, { role: 'assistant' }),
    };
  }

  const TOLD = {
    title: 'Not everything could be stopped',
    body: 'A change to your memory had already begun and could not be stopped. Settings > Memory shows whether it was made.',
  };

  it.each(['stop', 'never mind'])(
    'tells the user in a notice, when %j closes the bar, that the change that was being written was not stopped',
    async (words) => {
      const w = await writing();

      const result = await w.service.submit(words, 'voice');

      expect(result.closeNow).toBe(true);
      expect(w.stopped[0]).toMatchObject({
        source: 'voice',
        cancelled: { memory: 0 },
        failed: ['memory'],
      });
      expect(w.notices).toEqual([TOLD]);
      w.release();
      await w.change;
      expect(kept(w)).toEqual(['I like tea', 'my cat is Mo']);
    },
  );

  it('does not tell the user that the change was made when the write then fails: the memory is as it was and the notice said nothing that is not so', async () => {
    const w = await writing();
    w.files.failure = new Error('the file is held by another program');
    const { call } = bar(w);

    call('assistant:close', { reason: 'escape' });

    expect(w.notices).toEqual([TOLD]);
    w.release();
    await w.change;
    expect(kept(w)).toEqual(['my cat is Mo']);
    expect(w.notices).toEqual([TOLD]);
  });

  it('tells the user in the same notice when Esc closes the bar', async () => {
    const w = await writing();
    const { call, hide } = bar(w);

    call('assistant:close', { reason: 'escape' });

    expect(hide).toHaveBeenCalledWith('escape');
    expect(w.stopped.map((one) => one.source)).toEqual(['esc']);
    expect(w.notices).toEqual([TOLD]);
    w.release();
    await w.change;
  });

  it('tells the user in the same notice when the bar is told to stop everything that is pending', async () => {
    const w = await writing();
    const { call } = bar(w);

    expect(call('assistant:cancelPending', {})).toEqual({ cancelled: 0 });

    expect(w.notices).toEqual([TOLD]);
    w.release();
    await w.change;
  });

  it('tells nothing of a stop that ended everything it reached, and nothing of a close that is not a stop', async () => {
    const w = world({ memory: true });
    const task = w.begin('t1');
    const { call } = bar(w);

    call('assistant:close', { reason: 'backdrop' });
    expect(w.stopped).toEqual([]);

    call('assistant:close', { reason: 'escape' });
    expect(task.signal.aborted).toBe(true);
    expect(w.stopped[0]?.failed).toEqual([]);
    expect(await w.service.submit('stop', 'voice')).toMatchObject({ closeNow: true });
    expect(w.notices).toEqual([]);
  });
});

// c-adv 021346 F4 [P1]: the guard of the memory knew the tasks of the Queen and the confirmations, and not an answer that a model is streaming: "forget that", said to
// end the answer, was taken by the memory as well (the stop aborted the answer, and then the memory forgot what it had shown).
describe('a stop that is also a request of the memory, while a model is answering', () => {
  /** The memory holds one thing and it was just shown, a model is configured, and a question that it answers is under way. */
  async function answering() {
    const w = world({ memory: true, streams: true });
    await showMemories(w, ['my cat is Mo']);
    const reply = await w.service.submit('How does a rainbow form?', 'text');
    expect(reply.cards[0]?.kind).toBe('answer');
    return w;
  }

  it.each(['forget that', 'please forget that'])(
    'is the stop for %j: the answer is ended, the emergency stop is triggered, and the memory is as it was',
    async (words) => {
      const w = await answering();

      const result = await w.service.submit(words, 'voice');

      expect(result).toMatchObject({ cards: [], closeNow: true });
      expect(w.stopped.map((one) => one.source)).toEqual(['voice']);
      expect(w.stopped[0]?.cancelled).toMatchObject({ 'ai-streams': 1, memory: 0 });
      expect(kept(w)).toEqual(['my cat is Mo']);
    },
  );

  it('is the request of the memory once the answer is over: what was shown is forgotten and nothing is stopped', async () => {
    const w = await answering();
    await w.service.submit('stop', 'voice');
    expect(w.stopped).toHaveLength(1);
    await flush();

    const result = await w.service.submit('forget that', 'voice');

    expect(result.cards[0]).toMatchObject({ kind: 'status', title: 'Forgotten' });
    expect(result.closeNow).toBeUndefined();
    expect(w.stopped).toHaveLength(1);
    expect(kept(w)).toEqual([]);
  });

  it('leaves every other request of the memory to the memory while a model is answering', async () => {
    const w = await answering();

    const result = await w.service.submit('what do you remember', 'voice');

    expect(result.closeNow).toBeUndefined();
    expect(w.stopped).toEqual([]);
    expect(kept(w)).toEqual(['my cat is Mo']);
  });
});

// c-adv 095539 F2 [P0]: the guard knew the tasks of the Queen, the confirmations and an answer that a model streams, and not a command that is running, nor a change of the memory that is being
// made or waits for its turn: "forget that", said while an app was being looked for, or while "remember that" was in the file, was taken by the memory, which forgot what it had listed (and, in the
// second case, was queued behind the change that was in the file, so that the stop never ran).
describe('a stop that is also a request of the memory, while a command runs or a change of the memory is made', () => {
  /** The memory holds one thing and it was just shown, and the search for an app is held: `release` lets it go. */
  async function looking() {
    let release: () => void = () => undefined;
    const lookup = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered: () => void = () => undefined;
    const searching = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const w = world({
      memory: true,
      system: {
        findApps: () => {
          entered();
          return lookup.then(() => []);
        },
      },
    });
    await showMemories(w, ['my cat is Mo']);
    const opening = w.service.submit('open Notepad', 'text');
    await searching;
    return { ...w, release, opening };
  }

  it.each(['forget that', 'please forget that'])(
    'is the stop for %j while an app is being looked for: the stop command runs, and the memory is as it was',
    async (words) => {
      const w = await looking();

      const result = await w.service.submit(words, 'voice');
      w.release();
      await w.opening;

      expect(result).toMatchObject({ cards: [], closeNow: true });
      expect(w.stopped.map((one) => one.source)).toEqual(['voice']);
      expect(kept(w)).toEqual(['my cat is Mo']);
    },
  );

  it('is the request of the memory once the command is over: what was shown is forgotten and nothing is stopped', async () => {
    const w = await looking();
    w.release();
    await w.opening;

    const result = await w.service.submit('forget that', 'voice');

    expect(result.cards[0]).toMatchObject({ kind: 'status', title: 'Forgotten' });
    expect(result.closeNow).toBeUndefined();
    expect(w.stopped).toEqual([]);
    expect(kept(w)).toEqual([]);
  });

  it('leaves every other request of the memory to the memory while a command runs', async () => {
    const w = await looking();

    const result = await w.service.submit('what do you remember', 'voice');
    w.release();
    await w.opening;

    expect(result.closeNow).toBeUndefined();
    expect(w.stopped).toEqual([]);
    expect(kept(w)).toEqual(['my cat is Mo']);
  });

  it.each(['forget that', 'please forget that'])(
    'is the stop for %j while a change of the memory is in the file: it is not queued behind the change as the deletion of what was listed, and the change is finished whole',
    async (words) => {
      const w = world({ memory: true });
      await showMemories(w, ['my cat is Mo']);
      let release: () => void = () => undefined;
      w.files.held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const remembering = w.service.submit('remember that my dog is Rex', 'text');
      await flush();

      const stopping = await w.service.submit(words, 'voice');
      release();
      await remembering;

      expect(stopping).toMatchObject({ cards: [], closeNow: true });
      expect(w.stopped.map((one) => one.source)).toEqual(['voice']);
      expect(kept(w)).toEqual(['my cat is Mo', 'my dog is Rex']);
    },
  );

  it('leaves another change of the memory to the memory while one is in the file: both are made, in order', async () => {
    const w = world({ memory: true });
    let release: () => void = () => undefined;
    w.files.held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = w.service.submit('remember that my cat is Mo', 'text');
    await flush();
    const second = w.service.submit('remember that my dog is Rex', 'text');
    await flush();
    release();

    expect(titleOf(await first)).toBe('Remembered');
    expect(titleOf(await second)).toBe('Remembered');
    expect(kept(w)).toEqual(['my cat is Mo', 'my dog is Rex']);
  });
});
