/**
 * Runs one tool call of a model. The model's words are checked first (a known tool, arguments that parse and
 * pass the tool's schema, a plan that makes sense); then Guardian decides, and only then the command runs, under
 * the emergency stop. A question the command asks of the user (power, the Recycle Bin, a force close) is put to
 * Guardian instead, as the kind of step it is. What comes back is data: it reaches a model only inside an
 * untrusted block that Guardian has scanned for injection.
 */
import type { Card, CommandResult, ConfirmCard, ConversationTurn, Picture } from '@shared/cards';
import { failureForLog } from '@shared/failure';
import { MAX_TARGET_PROGRAMS } from '@shared/guardian/policy';
import type { Logger } from '@shared/logger';
import type { ToolCall } from '../../ai/chat';
import { APP_LOOKUP_LIMIT, browserMatches, decideLaunch } from '../../commands/apps-web/open-app';
import { runIntent } from '../../commands/runner';
import type {
  AnyCommandModule,
  BeforeHandoff,
  CommandServices,
  CommandSettings,
  ConfirmRequest,
  MemoryService,
  RunContext,
} from '../../commands/types';
import type { GateRequest, GateRun, GuardTask } from '../../guardian/gate';
import type { RollbackOrigin, RollbackRegistry } from '../../guardian/rollback';
import { scanPieces } from '../../guardian/untrusted';
import { isBrowserRequest, type BrowserPreference } from '../../memory/typed';
import { watchReadOnly } from '../../assistant/readOnlyServices';
import { guardServices } from './guarded';
import { observationOf } from './observation';
import type { HandedOver, HandlerPort } from './ports';
import { scopeOf, type Toolbox } from './toolbox';
import { describeArgsProblem, type Forget, type ToolPlan, type ToolUndo } from './types';

export type StepStatus = 'done' | 'refused' | 'denied' | 'declined' | 'stopped' | 'failed';

export interface StepOutcome {
  tool: string;
  status: StepStatus;
  /** What the model is told. Whatever came from outside is already inside an untrusted block. */
  observation: string;
  /** One line for the timeline the user sees. */
  summary: string;
  /** What the command showed the user, when it ran. */
  cards: Card[];
  /** What the model is shown next to the text, such as what is on the screen. */
  pictures?: Picture[];
  /** The step did not end as done, but it may have changed the screen all the same: see `CommandResult.mayHaveActed`. */
  mayHaveActed?: boolean;
  /** What the step told is forgotten after a while: see `Forget`. */
  forget?: Forget;
  /**
   * What of this step is not kept for long is all in `forget`, none included: the user's own answer, or a bee's, whose conversation was cleared on the way. Any other step may
   * repeat what an earlier one found, and expires with it.
   */
  accounted?: true;
}

export interface ExecutorDeps {
  toolbox: Toolbox;
  modules: readonly AnyCommandModule[];
  services: () => CommandServices;
  settings: () => CommandSettings;
  /**
   * Whether read-only mode is on, asked again at every call of a step that changes something, since a step can wait
   * (for the apps to be found) after Guardian allowed it, and the mode can be switched on in that time.
   */
  readOnly: () => boolean;
  turns: () => readonly ConversationTurn[];
  logger: Logger;
  newId: () => string;
  now?: () => Date;
  /**
   * Which program Windows starts for what a step hands over (a web address, a file, a mail draft). Without it no
   * such step can say which program it is about, and each of them is asked about.
   */
  handlers?: HandlerPort;
  /**
   * The register of what can be undone (GU-18): a step whose tool says how it is put back (`ToolUndo`) is asked what it is about to change before the question is put, and
   * leaves its receipt here once it was done. Without it nothing is read and nothing is kept, and no question says that a step can be undone.
   */
  rollback?: Pick<RollbackRegistry, 'record' | 'origin'>;
}

export type ToolRunner = (call: ToolCall, task: GuardTask) => Promise<StepOutcome>;

const MAX_OBSERVATION_CHARS = 1500;
/** The most a tool may be shown of what it read, however much its plan asks for. */
const MAX_LARGE_OBSERVATION_CHARS = 12_000;
const MAX_NAME_SHOWN = 40;
const NO_INPUT = { raw: '', text: '', tokens: [] as string[] };

function clip(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > MAX_NAME_SHOWN ? `${flat.slice(0, MAX_NAME_SHOWN - 1)}\u2026` : flat;
}

function outcome(
  tool: string,
  status: StepStatus,
  summary: string,
  observation: string,
  cards: Card[] = [],
): StepOutcome {
  return { tool, status, summary, observation, cards };
}

function parseArguments(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text.trim() === '' ? '{}' : text) as unknown };
  } catch {
    return { ok: false };
  }
}

/** What the card says of a step that Guardian refused: a step that the Guardian Bee said no to, or could not look at when it was required, is told as that, and not only as not allowed. */
function deniedWords(code: string): string {
  if (code.startsWith('vetoed-')) return 'the Guardian Bee said no';
  if (code === 'review-unavailable') return 'the Guardian Bee could not be asked';
  return 'not allowed';
}

/**
 * Why Guardian did not let a step run, in words for the model, and what the user sees. `begun`: the step had done something (it counted as begun, see `ReadOnlyWatch.changed`) when
 * the stop that ended it came: what it did stands, and it may have been done in part (c-wire F1: Guardian does not wait for a step that is stopped, so what the step would have said
 * of itself is thrown away with it).
 */
function notRun(
  tool: string,
  summary: string,
  run: Exclude<GateRun<unknown>, { status: 'done' } | { status: 'failed' }>,
  begun = false,
): StepOutcome {
  switch (run.status) {
    case 'denied':
      return outcome(
        tool,
        'denied',
        `${summary}: ${deniedWords(run.decision.code)}`,
        `Not allowed: ${run.decision.message}`,
      );
    case 'declined':
      return outcome(
        tool,
        'declined',
        `${summary}: ${run.answer === 'expired' ? 'no answer' : 'you said no'}`,
        run.answer === 'expired'
          ? 'The user did not answer in time, so the step was not done.'
          : 'The user said no, so the step was not done. Do not try it again unless the user asks.',
      );
    case 'stopped':
      return begun
        ? outcome(
            tool,
            'stopped',
            `${summary}: stopped while it was being done, so it may be done in part`,
            'The user stopped the task while this step was being done. What it had done stands and it may have been done in part: it is not tried again.',
          )
        : outcome(tool, 'stopped', `${summary}: stopped`, 'The user stopped the task.');
  }
}

const STOPPED = Symbol('stopped');

/**
 * What a lookup comes to, unless the task is stopped first. The lookups that a step is checked against (which apps there
 * are, which program opens an address) cannot be called off themselves, and a stop is not made to wait for them: what they
 * find after it is thrown away. Nothing is asked once the task was stopped.
 */
function untilStopped<T>(
  start: () => Promise<T>,
  signal: AbortSignal,
): Promise<T | typeof STOPPED> {
  if (signal.aborted) return Promise.resolve(STOPPED);
  return new Promise((resolve, reject) => {
    const onStop = (): void => resolve(STOPPED);
    signal.addEventListener('abort', onStop, { once: true });
    (async () => start())()
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', onStop));
  });
}

/**
 * What a command will start for a name: the app, none, or that it cannot be told. A shortcut also says the program that it
 * leads to, which is what is started whatever the shortcut is called (null: that cannot be told), and whether that program
 * starts whatever its arguments say. A packaged app starts a program that is not read (null as well).
 */
type Launch =
  | {
      kind: 'app';
      name: string;
      key: string;
      target: string;
      program?: string | null;
      opaque?: boolean;
    }
  | { kind: 'none' }
  | { kind: 'unknown' };

/**
 * Looks for the app as the command does, with the same list and the same choice, so that what is checked is what opens. For the browser that the
 * memory says (`onlyBrowser`) only the apps that are that browser are chosen from, as the command chooses from them.
 */
async function launchOf(
  query: string,
  system: CommandServices['system'],
  onlyBrowser = false,
): Promise<Launch> {
  try {
    const found = await system.findApps(query, APP_LOOKUP_LIMIT);
    const decision = decideLaunch(query, onlyBrowser ? browserMatches(query, found) : found);
    if (decision.kind !== 'launch') return { kind: 'none' };
    const { app } = decision.match;
    return {
      kind: 'app',
      name: app.name,
      key: app.key,
      target: app.target,
      ...(app.kind === 'shortcut'
        ? { program: app.program ?? null, opaque: app.opaque === true }
        : app.kind === 'uwp'
          ? { program: null }
          : {}),
    };
  } catch {
    // A list of apps that cannot be had is an answer that is not known.
    return { kind: 'unknown' };
  }
}

/** A process that a step was asked about, as it is told from another: its id and its name. */
interface CheckedProcess {
  pid: number;
  name: string;
}

/**
 * What closing a name comes to: the processes that it would close (found as the command finds them), or that this cannot
 * be told. A name that comes close to a password manager, or that ends the title of a window of a shell, is a request to
 * close that program, and the program is what the rules are about.
 */
type Closing =
  { kind: 'processes'; processes: CheckedProcess[]; programs: string[] } | { kind: 'unknown' };

async function closingOf(query: string, system: CommandServices['system']): Promise<Closing> {
  try {
    const { processes } = await system.findOpenApps(query);
    const programs = [...new Set(processes.map((process) => process.name.toLowerCase()))];
    // More programs than a step can be asked about at once are never cut short: that is a list that cannot be told.
    if (programs.length > MAX_TARGET_PROGRAMS) return { kind: 'unknown' };
    return {
      kind: 'processes',
      processes: processes.map(({ pid, name }) => ({ pid, name })),
      programs,
    };
  } catch {
    // A list of windows that cannot be had is an answer that is not known.
    return { kind: 'unknown' };
  }
}

/** The program that Windows opens a thing in: a question to Windows that fails is an answer that is not known. */
async function programOf(
  handlers: HandlerPort | undefined,
  opens: HandedOver,
): Promise<string | null> {
  try {
    return (await handlers?.programFor(opens)) ?? null;
  } catch {
    return null;
  }
}

/** What a step is about to change, as its tool reads it (`ToolUndo.before`), or null: the tool has no undo, the state cannot be read, or there is nothing for the step to change. */
async function readBefore(
  undo: ToolUndo | undefined,
  services: CommandServices,
  signal: AbortSignal,
): Promise<{ value: unknown } | null> {
  if (undo === undefined) return null;
  try {
    const value = await undo.before(services, signal);
    return value === null ? null : { value };
  } catch {
    // A state that cannot be read is no state to put back: the step is not said to be undoable.
    return null;
  }
}

/** The receipt of a step that was done, put in the register. A receipt that cannot be made, or kept, only means that the step cannot be undone. */
async function keepReceipt(input: {
  undo: ToolUndo;
  before: unknown;
  services: CommandServices;
  taskId: string;
  /** The request is private (it began in a private session, or was told something in one): what it changed is forgotten with the session, and not kept after it. */
  isPrivate: boolean;
  /** Where the step began, taken before anything was awaited: a step that began in a private session that has ended since leaves nothing, though another is on when it is done. */
  origin: RollbackOrigin;
  signal: AbortSignal;
  rollback: NonNullable<ExecutorDeps['rollback']>;
  logger: Logger;
}): Promise<void> {
  try {
    const receipt = await input.undo.receipt(input.before, input.services, input.signal);
    if (receipt === null) return;
    input.rollback.record({
      kind: receipt.kind,
      data: receipt.data,
      taskId: input.taskId,
      origin: input.origin,
      ...(input.isPrivate ? { private: true } : {}),
    });
  } catch (error) {
    input.logger.warn('A step did not leave what it takes to put it back', failureForLog(error));
  }
}

/** What a step that hands something to Windows was allowed for: that program, as it was told when Guardian was asked. */
interface Handover {
  opens: HandedOver;
  program: string | null;
}

/** The name that a step that opens an app is checked for, and what the memory said for it when that is "my browser". */
interface AppAsked {
  /** The name that is looked for and opened. */
  name: string;
  /** The memory said one browser, and the name is its: only an app that is that browser is looked for under it. */
  remembered: boolean;
  /** The memory said no one browser: what it said. The step opens nothing, and the command says it. */
  said?: BrowserPreference;
}

/**
 * The name that a step that opens an app is checked for and opened under: what the model said, but for "my browser", which is the
 * browser that the memory says when it says one (a name from a fixed list). The memory is asked once, here, so that what is checked is
 * what opens, whatever is taught in between; when it says none the name stays, which no app has, nothing is opened for it, and what the
 * memory said goes with the step, so that what the command says is what was checked.
 */
function browserNamed(query: string, memory: MemoryService | undefined): AppAsked {
  if (!isBrowserRequest(query)) return { name: query, remembered: false };
  const preference = memory?.browser() ?? { state: 'unknown' as const };
  return preference.state === 'known'
    ? { name: preference.browser, remembered: true }
    : { name: query, remembered: false, said: preference };
}

/**
 * What a model is told of a step that was for the browser that the memory says (`remembered`), or that opened nothing because the memory says more than one
 * browser (`said`): what came of it, and not which browser. The cards of the step say which, and they are for the user; the memories go to a model in the cloud
 * only when the user allows that, in the block that is made for it (`memoryBlock`), and the result of a step is not that block. Nothing for any other step: an
 * app that the model named, or a browser that the memory could not say, tells nothing that the memory holds.
 */
function browserFromTheMemory(slots: unknown, status: StepStatus): string | null {
  if (typeof slots !== 'object' || slots === null) return null;
  const { remembered, said } = slots as { remembered?: unknown; said?: { state?: unknown } | null };
  if (said?.state === 'conflict') {
    return 'Nothing was opened: it is not known which browser the user wants, and they were asked.';
  }
  if (remembered !== true) return null;
  return status === 'done'
    ? "Opened the user's browser."
    : "The user's browser could not be opened.";
}

/**
 * What Guardian is asked about a step, and what the command is told to do. A step that hands something to Windows, to
 * be opened in the program that the user chose for it, is about that program: it is added to the step, so that the rules
 * for apps hold for it as they do for an app that is named. So is a step that starts the app that a name comes closest
 * to (the program that opens is what the rules are about, and "command" opens the Command Prompt), and the command is told
 * to open that app and no other; and a step that closes an app by a name is about every process that the name comes to,
 * which the command is told to close and no others. A program that cannot be told is said to be unknown and never left
 * out: a step that the rules cannot be held to must not look like one that has none.
 */
async function gateOf(
  planned: Extract<ToolPlan, { ok: true }>,
  handlers: HandlerPort | undefined,
  system: CommandServices['system'],
  memory: MemoryService | undefined,
): Promise<{ gate: GateRequest | null; slots: unknown; handover?: Handover }> {
  const { gate, opens, launches, closes } = planned;
  if (gate === null) return { gate, slots: planned.slots };
  if (closes !== undefined) {
    const closing = await closingOf(closes, system);
    return {
      gate: {
        ...gate,
        target: {
          ...gate.target,
          ...(closing.kind === 'unknown'
            ? { appUnknown: true }
            : closing.programs.length === 0
              ? {}
              : { programs: closing.programs }),
        },
      },
      // What was not found, or could not be looked for, is nothing that was checked: no process is closed for the name
      // unless it was.
      slots: {
        ...(planned.slots as object),
        only: closing.kind === 'processes' ? closing.processes : [],
      },
    };
  }
  const appAsked = launches === undefined ? undefined : browserNamed(launches, memory);
  const launchedAs = appAsked?.name;
  const launch =
    launchedAs === undefined ? undefined : await launchOf(launchedAs, system, appAsked?.remembered);
  const slots =
    launch === undefined
      ? planned.slots
      : {
          ...(planned.slots as object),
          // "my browser" is checked, and opened, as the browser that the memory says, and only as an app that is that browser.
          ...(appAsked?.remembered === true ? { query: launchedAs, remembered: true } : {}),
          // When it says none, what it said is kept with the step: the command says it, and opens nothing.
          ...(appAsked?.said === undefined ? {} : { said: appAsked.said }),
          // An app that could not be looked for is no app that was checked: none is opened for the name unless it was.
          expect: launch.kind === 'app' ? launch.key : null,
          // What was checked is that app (the shortcut file, the packaged app), and not another one of the same name.
          ...(launch.kind === 'app' ? { expectTarget: launch.target } : {}),
          // A shortcut is opened only while it leads to the program that was checked, and starts what it is told only if
          // it did.
          ...(launch.kind === 'app' && launch.program !== undefined
            ? { expectProgram: launch.program, expectOpaque: launch.opaque === true }
            : {}),
        };
  if (launch?.kind === 'app') {
    // A shortcut is called what it likes, so it is held to the program that it leads to as well as to its name; one whose
    // program cannot be told is asked about, as any program that cannot be told is. So is one that leads to a program that
    // starts whatever its arguments say (the arguments are not read), which is still held to the rules for that program,
    // and so is a packaged app, whose program is not read.
    const leads =
      launch.program === undefined
        ? {}
        : launch.program === null
          ? { appUnknown: true }
          : launch.opaque === true
            ? { program: launch.program, appUnknown: true }
            : { program: launch.program };
    return {
      gate: { ...gate, target: { ...gate.target, handler: launch.name, ...leads } },
      slots,
    };
  }
  // A list of apps that cannot be had is an answer that is not known; the step asks about it, and the site of the same
  // name is still held to the rules for the browser that opens it.
  const asked =
    launch?.kind === 'unknown' ? { ...gate, target: { ...gate.target, appUnknown: true } } : gate;
  if (opens === undefined) return { gate: asked, slots };
  const program = await programOf(handlers, opens);
  // A step that names an app as well (one that may open that app, or the site of that name) is held to the rules for both.
  const named = gate.target?.app !== undefined;
  const target = {
    ...asked.target,
    ...(program === null ? { appUnknown: true } : named ? { handler: program } : { app: program }),
  };
  return { gate: { ...asked, target }, slots, handover: { opens, program } };
}

export function createToolRunner(deps: ExecutorDeps): ToolRunner {
  const step = stepRunner(deps);
  return async (call, task) => {
    // A step of a tool whose answer is not kept for long carries the test of that on whatever came of it (done, declined, not allowed, did not work): the words of any of them may say what was found.
    let forgetting: (() => Forget) | undefined;
    const done = await step(call, task, (found) => {
      forgetting = found;
    });
    return forgetting === undefined ? done : { ...done, forget: forgetting() };
  };
}

/** One step: the call, checked, planned and put through Guardian. A tool whose answer is not kept for long is told of to `keeps` as soon as the step is planned. */
function stepRunner(
  deps: ExecutorDeps,
): (
  call: ToolCall,
  task: GuardTask,
  keeps: (forgetting: () => Forget) => void,
) => Promise<StepOutcome> {
  const now = (): Date => deps.now?.() ?? new Date();

  return async (call, task, keeps) => {
    const name = call.name;
    const scope = scopeOf(task);
    // Where the step begins is what a receipt of it is held to, whatever has become of the private session by the time that it is done.
    const origin = deps.rollback?.origin();
    const tool = deps.toolbox.get(name, scope);
    if (tool === undefined) {
      return outcome(
        clip(name),
        'refused',
        `Unknown tool "${clip(name)}"`,
        `There is no tool called "${clip(name)}". The tools are: ${deps.toolbox.names(scope).join(', ')}.`,
      );
    }

    const raw = parseArguments(call.arguments);
    if (!raw.ok) {
      return outcome(
        name,
        'refused',
        `${name}: bad arguments`,
        'The arguments were not valid JSON.',
      );
    }
    const parsed = tool.args.safeParse(raw.value);
    if (!parsed.success) {
      return outcome(name, 'refused', `${name}: bad arguments`, describeArgsProblem(parsed.error));
    }
    // A look that is not yet answering (a module of Windows that loads) is not waited for once the task is stopped.
    const ready = tool.ready;
    if (ready !== undefined && (await untilStopped(() => ready(), task.signal)) === STOPPED) {
      return outcome(name, 'stopped', `${name}: stopped`, 'The user stopped the task.');
    }
    const planned = tool.plan(parsed.data, {
      now: now(),
      taskId: task.taskId,
      isPrivate: () => task.tree.isPrivate,
    });
    if (!planned.ok)
      return outcome(name, 'refused', `${name}: ${planned.message}`, planned.message);
    if (planned.forgetting !== undefined) keeps(planned.forgetting);

    const module = deps.modules.find((candidate) => candidate.id === planned.command);
    if (module === undefined) {
      deps.logger.error(
        `Tool "${name}" names the command "${planned.command}", which does not exist`,
      );
      return outcome(name, 'failed', `${name} is not available`, 'This tool is not available.');
    }

    const asked: ConfirmRequest[] = [];
    const services: CommandServices = {
      ...deps.services(),
      confirm: {
        request(request): ConfirmCard {
          asked.push(request);
          return {
            kind: 'confirm',
            id: deps.newId(),
            createdAt: now().getTime(),
            confirmId: deps.newId(),
            action: request.action,
            title: request.title,
            confirmLabel: request.confirmLabel,
            danger: request.danger,
            ...(request.detail === undefined ? {} : { detail: request.detail }),
          };
        },
      },
    };
    // Read-only mode is held again at each call of the step that changes something: the step was allowed while the mode
    // was off, and it can wait (the apps are looked for again) until the mode is on.
    const readOnly = watchReadOnly(services, deps.readOnly);
    // What Guardian is asked, and what the command is told, are settled before anything else: the program that a
    // step starts is looked for first, and it is that one that the command is told to open. A stop does not wait for it.
    const prepared = await untilStopped(async () => {
      const { system, memory } = deps.services();
      const settled = await gateOf(planned, deps.handlers, system, memory);
      // What the step is about to change is read before the question is put (see `ToolUndo`), so that the question says that the step can be undone only when it can be.
      const before =
        deps.rollback === undefined || settled.gate === null
          ? null
          : await readBefore(planned.undo, deps.services(), task.signal);
      return { ...settled, before };
    }, task.signal);
    if (prepared === STOPPED) {
      return outcome(
        name,
        'stopped',
        `${planned.gate?.summary ?? name}: stopped`,
        'The user stopped the task.',
      );
    }
    const { slots, handover, before } = prepared;
    const gate: GateRequest | null =
      prepared.gate !== null && before !== null
        ? { ...prepared.gate, undoable: true }
        : prepared.gate;
    // What was allowed is the thing opened in the program that Windows had chosen for it when Guardian was asked. The user
    // may have been deciding for a while, and the command awaits more (the apps are looked for again, the file is looked
    // at): Windows is asked again before the command starts and as the last thing before it hands anything over, and
    // nothing is handed over if it chose another program since.
    let changed = false;
    const stillTheSame: BeforeHandoff = async () => {
      if (handover === undefined) return true;
      if ((await programOf(deps.handlers, handover.opens)) === handover.program) return true;
      changed = true;
      return false;
    };
    // The step's last word, asked as the last thing before it hands a file or a draft to Windows, or does something on the
    // screen: the program is still the one that was allowed, and read-only mode is still off. The mode is looked at after
    // the answer of Windows, so that a switch that came while it was awaited is in time, and nothing is awaited after it.
    const lastWord: BeforeHandoff = async () => (await stillTheSame()) && readOnly.holds();
    // A tool that makes its receipt from what its own call did (the note that it wrote or took away) is given the services with that noted (`ToolUndo.watch`), on top of the guards, so that
    // only a call that went through them and returned is told. A step that is not asked about as undoable (nothing was read before it) is told of nothing.
    let baseline = before;
    const watched = (given: CommandServices): CommandServices =>
      baseline === null ? given : (planned.undo?.watch?.(baseline.value, given) ?? given);
    const work = async (signal: AbortSignal): Promise<CommandResult> => {
      const notWhatWasAllowed = (): CommandResult => ({
        cards: [
          {
            kind: 'status',
            id: deps.newId(),
            createdAt: now().getTime(),
            tone: 'warning',
            icon: 'warning',
            title: 'Windows chose another program for this since it was checked',
            detail:
              'Nothing was opened, as the program that was allowed is not the one that would have opened it. Ask again to have it checked again.',
          },
        ],
        failed: true,
      });
      if (!(await stillTheSame())) return notWhatWasAllowed();
      if (baseline !== null && planned.undo?.rereadAtStart === true) {
        baseline = await readBefore(planned.undo, deps.services(), signal);
      }
      const ctx: RunContext = {
        now: now(),
        turns: deps.turns(),
        settings: deps.settings(),
        services: watched(
          guardServices(
            readOnly.services,
            signal,
            handover === undefined ? undefined : stillTheSame,
          ),
        ),
        logger: deps.logger,
        signal,
        beforeHandoff: lastWord,
        holdEffect: (own) => readOnly.hold(own),
        newId: deps.newId,
      };
      const result = await runIntent({ command: module, slots, score: 1, input: NO_INPUT }, ctx);
      // The command says that it could not open it (a page that did not open, a file that was not): when that is because
      // the program had changed, it is that which is said, and not that the browser could not be started.
      return changed ? notWhatWasAllowed() : result;
    };

    const summary = gate?.summary ?? `${name}`;
    // A call of the step that changes something was refused because the mode was switched on while the step ran, and
    // nothing had been changed before that: nothing was done, and that is what the model is told, as it is for a step
    // that Guardian did not allow. A command that failed for another reason, or after it changed something, is told
    // as the command says it.
    const notAllowedNow = (): StepOutcome | null =>
      readOnly.refused() && !readOnly.changed()
        ? outcome(
            name,
            'denied',
            `${summary}: not allowed`,
            'Not allowed: Read-only mode is on. Nothing was changed.',
          )
        : null;
    // What it takes to put the step back is read from the state as it is after the step, and kept in the register of what can be undone. It is a read of what
    // changed, so a step that reported that it did not work, after it had changed something, leaves what it did change, and one that changed nothing leaves nothing.
    const leaveReceipt = async (): Promise<void> => {
      if (
        baseline === null ||
        deps.rollback === undefined ||
        origin === undefined ||
        planned.undo === undefined ||
        task.signal.aborted
      ) {
        return;
      }
      // A stop does not wait for a slow reading: what the step changed is kept all the same, when the reading comes.
      const rollback = deps.rollback;
      const undo = planned.undo;
      const kept = baseline.value;
      await untilStopped(
        () =>
          keepReceipt({
            undo,
            before: kept,
            services: deps.services(),
            taskId: task.taskId,
            isPrivate: task.tree.isPrivate,
            origin,
            signal: task.signal,
            rollback,
            logger: deps.logger,
          }),
        task.signal,
      );
    };
    let result: CommandResult;
    if (gate !== null) {
      const ran = await task.run(gate, work, (value) => value.failed === true);
      if (ran.status === 'failed') {
        return outcome(
          name,
          'failed',
          `${summary}: it did not work`,
          'The step failed. Try something else or say so.',
        );
      }
      if (ran.status !== 'done') return notRun(name, summary, ran, readOnly.changed());
      result = ran.value;
    } else {
      if (task.signal.aborted) {
        return outcome(name, 'stopped', `${name}: stopped`, 'The user stopped the task.');
      }
      result = await work(task.signal);
      if (asked.length === 0) {
        // A command with no gate step of its own must only ever ask: anything else ran without being allowed.
        deps.logger.error(
          `Tool "${name}" has no gate step and the command did not ask for confirmation`,
        );
        return outcome(name, 'failed', `${name} did not ask first`, 'This tool is not available.');
      }
    }

    const notAllowed = notAllowedNow();
    if (notAllowed !== null) return notAllowed;
    await leaveReceipt();
    const lines: string[] = [];
    const cards = result.cards.filter((card) => card.kind !== 'confirm');
    let status: StepStatus = result.failed === true ? 'failed' : 'done';
    let lastSummary = summary;
    for (const request of asked) {
      const kind = planned.confirmations?.[request.action];
      if (kind === undefined) {
        lines.push(
          `The command asked something this tool may not ask (${clip(request.title)}), so it was not done.`,
        );
        status = 'refused';
        continue;
      }
      const question: GateRequest = {
        kind,
        summary: request.title,
        ...(request.detail === undefined ? {} : { detail: request.detail }),
        // The question is about the same app as the step it came from.
        ...(gate?.target === undefined ? {} : { target: gate.target }),
      };
      lastSummary = request.title;
      const ran = await task.run(question, (signal) => request.run(signal));
      if (ran.status === 'done') {
        lines.push(`Done: ${request.title}.`);
      } else if (ran.status === 'failed') {
        lines.push(`${request.title} did not work.`);
        status = 'failed';
      } else {
        const refused = notRun(name, request.title, ran);
        lines.push(refused.observation);
        status = refused.status;
        lastSummary = refused.summary;
      }
    }

    // The cards tell the user which browser the memory said (the one that was opened, the ones that it keeps when it keeps more than one); a model is told what
    // came of the step, and not which.
    const text = browserFromTheMemory(slots, status) ?? observationOf({ ...result, cards });
    const pictures = result.pictures ?? [];
    // Pictures that were handed over without their words read are as good as ones that said something: the task
    // does not go on unasked.
    if (result.unscanned === true) {
      task.taint(
        'A picture reached the model without its words having been read, so it was not checked.',
      );
    }
    if (result.sensitive !== undefined) task.taintRead(result.sensitive);
    const data =
      text === '' || text === 'Done.'
        ? ''
        : task.observe(text, {
            // What a picture came with is text from the screen: the scan treats it as such. What a tool says that it read from the web or from a file is of that kind.
            source: pictures.length > 0 ? 'screen' : (planned.reads ?? 'tool'),
            label: name,
            maxChars: Math.min(
              planned.observationChars ?? MAX_OBSERVATION_CHARS,
              MAX_LARGE_OBSERVATION_CHARS,
            ),
          }).text;
    // Words that were read from outside and are not shown (what was hidden in a name) are only checked: a finding taints. All of them are, however long.
    if (result.scanText !== undefined && result.scanText !== '') {
      for (const piece of scanPieces(result.scanText)) {
        task.observe(piece, { source: planned.reads ?? 'screen', label: name, maxChars: 0 });
      }
    }
    const observation = [...lines, data].filter((part) => part !== '').join('\n');
    const finished = outcome(
      name,
      status,
      status === 'done' && result.stepNote !== undefined
        ? `${lastSummary}: ${result.stepNote}`
        : lastSummary,
      observation === '' ? 'Done.' : observation,
      cards,
    );
    return {
      ...finished,
      ...(pictures.length === 0 ? {} : { pictures }),
      ...(result.mayHaveActed === true ? { mayHaveActed: true } : {}),
    };
  };
}
