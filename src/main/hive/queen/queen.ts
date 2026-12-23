/**
 * The Queen, put together: the tools she may call (every command, files, mail, a question to the user), the planner
 * that uses them under Guardian, and the manager that runs one task at a time. The parts that touch the computer
 * (files, the mail app, the commands' services) are handed in by `app.ts`; nothing here reaches past a port.
 */
import type { ConversationTurn } from '@shared/cards';
import { failureForLog } from '@shared/failure';
import { isGuideOnly, isOffLimits } from '@shared/guardian/policy';
import type { EngineState } from '@shared/hive/drive';
import { wantsAction } from '@shared/hive/intent';
import { isTaskFinished, type TaskView } from '@shared/hive/task';
import {
  BUILTIN_ROLES,
  mayRunBeside,
  toolNamesOf,
  type AgentRole,
} from '@shared/hive/agents/roles';
import { customRolesOf } from '@shared/hive/agents/custom';
import { BEE_FIRST_TOOLS, KITS } from '@shared/hive/agents/kits';
import type { Workflow } from '@shared/hive/workflow';
import type { RunInput } from '@shared/hive/workflowHistory';
import type { Logger } from '@shared/logger';
import type { Settings } from '@shared/settings';
import { earlierRequests } from '../../ai/prompt';
import type { ChatRunner } from '../../ai/chatRunner';
import { allCommands } from '../../commands';
import type { CommandServices, CommandSettings } from '../../commands/types';
import type { DesktopPort, EngineStart, PictureCover, ScreenTextPort } from '../drive/ports';
import type { WindowProbe } from '../drive/windows';
import type { WindowReader } from '../ui/reader';
import { sleep } from '../drive/sleep';
import { DELEGATE, DELEGATE_MANY, delegateManyTool, delegateTool } from '../agents/delegate';
import { AgentRuntime } from '../agents/runtime';
import { rootTaskId } from '../../guardian/tree';
import { IdleRelease } from '../drive/idle';
import { TakeoverWatch } from '../drive/takeover';
import { createDriveTools } from '../drive/tools';
import { askUserTool } from '../tools/askUser';
import { COMMAND_TOOLS } from '../tools/commandTools';
import { createToolRunner } from '../tools/executor';
import type { ToolFamily } from '../tools/family';
import { createFileTools } from '../tools/fileTools';
import type { HiveTool } from '../tools/types';
import type { FilePort, HandlerPort, MailPort } from '../tools/ports';
import { Toolbox, type ToolScope } from '../tools/toolbox';
import { budgetFromSettings } from './budget';
import { StillTakenOver, TaskManager, type StartResult, type TaskGate } from './manager';
import type { RollbackRegistry } from '../../guardian/rollback';
import { PLAN_OPTIONS, type PlanHint } from './planner';
import { plannerPrompt } from './prompt';

export interface QueenDeps {
  /** Guardian: every task begins here, and every step is asked of it. */
  guardian: TaskGate;
  chat: Pick<ChatRunner, 'run' | 'isAvailable'>;
  settings: () => Settings;
  files: FilePort;
  mail: MailPort;
  /**
   * Which program Windows starts for a web address, a file or a mail draft that a task opens: the rules for apps are
   * held to that program. Without it no such step can say which program it is about, and each of them asks.
   */
  handlers?: HandlerPort;
  /** The programs that the name in a rule stands for, so that the rules are held to what may be looked at, as Guardian holds them (GU-05). */
  programsOf?: (app: string) => readonly string[];
  /**
   * The screen engine, when there is one: with it, and while `enabled` says the user allows it, a task has tools to
   * look at the screen and work it (each asked of Guardian like every other step). Without it, it has none.
   */
  drive?: {
    desktop: DesktopPort;
    /**
     * Which window is where, as the operating system tells it: a step is asked about, and checked right before it is
     * done, as the window that is really under the pointer. Without it nothing is done on the screen.
     */
    windows?: WindowProbe;
    /**
     * Reads the words on a picture of the screen, on this PC: every picture that goes to the model has its words read
     * first, so that Guardian can scan them. A picture whose words cannot be read goes as unchecked.
     */
    screenText: ScreenTextPort;
    /** Paints over a picture of the screen what its words show of passwords and card numbers, while they are hidden from what tasks read (GU-07). Without it such a picture goes to no model. */
    cover?: PictureCover;
    /**
     * Reads what is in a window (its controls and the words in view) through the operating system, for the tools that read
     * a window, point at one of its controls and wait for it to change. They are shown with the other screen tools, once the
     * task asked to use the screen. Without it, or without `windows`, a task has none of them.
     */
    windowReader?: WindowReader;
    /** Asked whenever the tools are looked up, so that a switch in Settings takes effect at once. */
    enabled: () => boolean;
    /** The user stopped the engine (a double Escape): everything that is being done for them stops. */
    stopAll?: () => void;
    /** How long between two questions to the engine about whether the user took over. Default 250 ms. */
    pollMs?: number;
    /** How long the engine is kept after the last task that worked the screen. Default a minute. */
    idleMs?: number;
    /** Waits, for the screen tools (the screen needs a moment to show what a step did). Default: really waits. */
    sleep?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
  };
  /**
   * The register of what can be undone (GU-18): the steps whose tools say how they are put back (the volume, the brightness, notes, timers) read what they change before the
   * question is put and leave a receipt in it, and the questions say that such a step can be undone. Without it nothing of that is done.
   */
  rollback?: Pick<RollbackRegistry, 'record' | 'origin'>;
  /** What the commands run on (the system, notes, timers), as they are right now. */
  services: () => CommandServices;
  /**
   * Families of tools that are put together elsewhere (each with its own ports) and that the Queen holds to the same executor,
   * gate and stop as her own: their tools join hers, their modules join the commands that a step may run, and each family says
   * which of its tools are offered right now.
   */
  families?: readonly ToolFamily[];
  commandSettings: () => CommandSettings;
  /** The earlier requests of this conversation, for the planner to know what "it" is. */
  turns: () => readonly ConversationTurn[];
  /**
   * The memories of the user that match the words of a task, as the block that a model is given (`memoryBlock`), or nothing: the memory that
   * is off, locked, or holds nothing that matches gives none. It is asked before every turn of a task, so that what the user forgot, or switched
   * off, meanwhile is not given again. Without it no task is given any memory. Whether a provider may have them is for the runner (the cloud
   * switch of the settings), and a task whose model was given them is tainted: see `PlanInput.memory`.
   */
  memory?: (request: string) => string | undefined | Promise<string | undefined>;
  /**
   * What the model of a task of the Queen is to be told about the PC (VI-12, the program that was in front when the bar was opened, when the user switched that on): see `TaskManagerDeps.hint`. Without it
   * nothing is told.
   */
  hint?: (signal: AbortSignal) => Promise<PlanHint | null>;
  /**
   * The workflows, when they are wired. Without it nothing that a task did is kept for the draft of a workflow and no workflow runs. With it: `enabled` is the switch of the settings (what a task
   * did is kept only while it is on, see `TaskManagerDeps.capture`), `digestOf` is the SHA-256 of the canonical text of a workflow, which a run works out again, and `recording` is asked when
   * a run begins and gives what the history is handed when it is over (see `TaskManagerDeps.workflows`).
   */
  workflows?: {
    enabled: () => boolean;
    digestOf: (workflow: Workflow) => string;
    recording?: () => ((run: RunInput) => void) | null;
  };
  /**
   * The history of the tasks (AG-16), when it is wired: `recording` is asked when a task is admitted and gives what is handed the last view of the task when it is over, or nothing when the task
   * is not to be kept (see `TaskManagerDeps.activity`).
   */
  activity?: {
    recording: () => ((view: TaskView) => void) | null;
  };
  isPrivate: () => boolean;
  logger: Logger;
  newId: () => string;
  now?: () => Date;
}

export interface Queen {
  manager: TaskManager;
  /** The tools that a task may call: what a step of a workflow would do is what the plan of its tool says (`toolboxDescriber`), and what a step may be given is what its schema reads. */
  toolbox: Toolbox;
  /** What the assistant asks: does she take this request, and start it. */
  port: {
    takes(text: string): boolean;
    /**
     * Whether a request that a command is sure of is, all the same, one for the tools of a family (a question of which program uses the memory, which `system-info` answers with a
     * figure of the whole PC): she is switched on, a model can plan, and a family says yes for that command.
     */
    claims(text: string, commandId: string): boolean;
    start(text: string): StartResult;
    /** A task runs, is paused, or waits for the user: what a request to stop is meant for, before anything else that its words could mean. */
    active(): boolean;
  };
}

/** The tools for the screen that a bee may have, by name: what the kits that look at it hold. None of them moves the pointer or types. */
const BEE_SCREEN_TOOLS: ReadonlySet<string> = new Set([...KITS.look.tools, ...KITS.window.tools]);

/**
 * The stop or takeover of the engine's session that is to be gone on from: the one that it is in as far as it was told,
 * for a resume that undoes that one and no other. Undefined for an engine that cannot say (a resume is then not bound to a
 * pause), and a failure for one that can and does not: what cannot be told is not undone.
 */
function pauseOf(desktop: DesktopPort): string | undefined {
  if (desktop.interruptions === undefined) return undefined;
  const mark = desktop.interruptions();
  if (mark === null) throw new Error('The screen engine could not say which pause it is in.');
  return mark;
}

/** Whether a press of Resume has a pause to go on from: the engine says which pause it is in, or has no marks at all. */
function tellsItsPause(desktop: DesktopPort): boolean {
  try {
    pauseOf(desktop);
    return true;
  } catch {
    return false;
  }
}

export function createQueen(deps: QueenDeps): Queen {
  const clock = (): Date => deps.now?.() ?? new Date();
  const fileTools = createFileTools({ files: deps.files, mail: deps.mail });

  // While a task works the screen the engine is asked, a few times a second, whether the user took over: the engine
  // pauses itself at the first touch of the mouse or keyboard, and stops itself on a double Escape.
  const desktop = deps.drive?.desktop;
  const watch =
    desktop?.peek === undefined
      ? null
      : new TakeoverWatch({
          peek: (signal) => desktop.peek?.(signal) ?? Promise.resolve(null),
          react: (taskId, what) => {
            if (what === 'paused') {
              // What the task saw may have changed while the user had the mouse: it must look again.
              screen?.interrupted(taskId);
              // A user who does the steps themselves (a guided task) is expected to touch the mouse and the keyboard: the
              // task is not held for it, and the engine that paused itself at the touch goes on at once.
              if (guided()) goOnForGuide(taskId);
              else manager.pauseForTakeover(taskId);
            } else {
              deps.drive?.stopAll?.();
            }
          },
          logger: deps.logger,
          ...(deps.drive?.pollMs === undefined ? {} : { intervalMs: deps.drive.pollMs }),
        });

  // A while after the last task that worked the screen is over, the engine's program is ended: it is started again
  // at the next look. It is not ended while a task works the screen.
  const idle =
    desktop?.release === undefined
      ? null
      : new IdleRelease({
          release: () => desktop.release?.(),
          logger: deps.logger,
          ...(deps.drive?.idleMs === undefined ? {} : { afterMs: deps.drive.idleMs }),
        });

  // Which tasks worked the screen and are not over: the finished view no longer says so.
  const worked = new Set<string>();
  // The clean-up of a held step that a task which is over left on the screen. What the task that comes next asks of the
  // engine comes after it: the step is the last task's, and the next one must neither meet it nor leave it confirmable.
  let cleaning: Promise<void> = Promise.resolve();
  // What the engine was in when each task began (asked without starting it): an engine that the user stopped or took
  // over before the task goes on for it, in that very stop; one that they stopped or took over during it does not.
  const stateAtStart = new Map<string, Promise<EngineStart | null>>();
  const screenAllowed = (): boolean =>
    deps.drive?.enabled() === true && deps.settings().guardian.screenAccess !== 'deny';
  // Whether some model could run the task once a picture is in it: the planner asks for one that is shown pictures as soon as
  // a picture comes, and a task whose only model for tools cannot be shown one would fail after the screen was used.
  const canSee = (): boolean =>
    deps.chat.isAvailable({ ...PLAN_OPTIONS, needs: [...(PLAN_OPTIONS.needs ?? []), 'vision'] });
  // A user who chose to do the steps themselves (Suggest only, or read-only mode) gets no hands to work the screen
  // with: Guardian would refuse every one of them, so the model is not shown them, and is told to show and not act.
  const guided = (): boolean => isGuideOnly(deps.settings().guardian);
  const screen =
    deps.drive === undefined
      ? null
      : createDriveTools({
          desktop: deps.drive.desktop,
          ...(deps.drive.windows === undefined ? {} : { windows: deps.drive.windows }),
          screenText: deps.drive.screenText,
          ...(deps.drive.windowReader === undefined
            ? {}
            : { ui: { reader: deps.drive.windowReader } }),
          // The programs that are never touched are not looked at either: a picture of one is never shown.
          mayLookAt: (window) =>
            !isOffLimits(
              deps.settings().guardian,
              {
                app: window.app ?? undefined,
                title: window.title,
                titleCut: window.titleCut,
              },
              deps.programsOf,
            ),
          sleep: deps.drive.sleep ?? sleep,
          // While passwords and card numbers are hidden from what tasks read, they are painted over on the pictures too (GU-07).
          hideSecrets: () => deps.settings().guardian.hideSecrets,
          ...(deps.drive.cover === undefined ? {} : { cover: deps.drive.cover }),
          // The screen may be taken only while the user allows it: Settings' switch and "Your screen" in Guardian. It
          // is asked again inside every step, because a task that was allowed once goes on after the user took it back.
          mayCapture: screenAllowed,
          canSee,
          // A bee is told of its own tools when it opens the screen, and not of hers: it has no hands.
          offeredTo: (taskId) => (rootTaskId(taskId) === taskId ? null : BEE_SCREEN_TOOLS),
          // That user touches the mouse and the keyboard as is expected: it is no takeover of what the tools read of a window.
          userDrives: guided,
          engineAtStart: (taskId) => stateAtStart.get(taskId) ?? Promise.resolve(null),
          // The task owns the engine from its first ask on, whatever that comes to: it is watched for a takeover and
          // kept from the idle release, so a first look that fails does not leave the program running for good.
          onEngaged: async (taskId) => {
            // The engine is free for the task once what the task before it left on the screen is put right.
            await cleaning;
            // The task may have been cancelled while it waited, or another one may have begun: only the task that runs is
            // taken up. The end of one that is over was told to the watch and the release before this, so taking it up now
            // would keep it for good, and a watch that is asked about it takes the stop of its own request for the user's
            // and stops everything.
            if (manager.current()?.id !== taskId) return;
            worked.add(taskId);
            watch?.begin(taskId);
            idle?.begin(taskId);
          },
          onWorking: (taskId) => {
            manager.screenInUse(taskId);
          },
          onTakeover: (taskId, what) => watch?.seen(taskId, what),
        });
  const screenTools = new Set<string>((screen?.tools ?? []).map((tool) => tool.name));
  const handTools = new Set<string>(screen?.hands ?? []);
  const families = deps.families ?? [];
  // A tool of a family is offered as its family says; the family of a tool is found by the name of the tool.
  const familyOfTool = new Map<string, ToolFamily>(
    families.flatMap((family) =>
      family.tools.map((tool): [string, ToolFamily] => [tool.name, family]),
    ),
  );
  // The tools that a bee may be given: the commands, the file tools, what the families bring and the tools for the screen. Which of them a bee has is what its kits name, and nothing else.
  const beeTools = [
    ...COMMAND_TOOLS,
    ...fileTools.tools,
    ...families.flatMap((family) => family.tools),
    ...(screen?.tools ?? []),
  ];
  // Whether a tool for the screen is there for a task. The way in is shown until it has been taken, and the tools that it opens only after that.
  const screenOffers = (name: string, scope: ToolScope): boolean => {
    if (screen === null || !screenAllowed()) return false;
    const open = screen.unlocked(scope.taskId);
    if (name === screen.gateway) return !open;
    // A model that cannot be shown a picture has no tool that brings or needs one: only what reads a window and waits.
    if (screen.seeing.includes(name) && !canSee()) return false;
    return open && !(handTools.has(name) && guided());
  };
  // Whether a tool is offered right now: as its family says, or the screen's rules, to the Queen and to a bee alike, so that a switch in Settings takes effect on the very next call.
  const offered = (tool: HiveTool, scope: ToolScope): boolean =>
    screenTools.has(tool.name)
      ? screenOffers(tool.name, scope)
      : (familyOfTool.get(tool.name)?.visible?.(tool, scope) ?? true);
  // The built-in bees that she may hand a part of a task to: every role that has tools to work with (or none to need: the Memory Bee, and only where there is a memory to read).
  const builtinBees = BUILTIN_ROLES.filter((role) => {
    if (role.id === 'memory') return deps.memory !== undefined;
    const names = toolNamesOf(role);
    return names.length === 0 || names.some((name) => beeTools.some((tool) => tool.name === name));
  });
  // Every bee that there can be: the built-in ones, and the bees that the user made and switched on (AG-14), as the settings say it at this moment. A bee of the user is made again from its record
  // each time that the bees are asked for (see `compileCustomBee`), so a bee that was added, changed, switched off or taken away is so for the very next call, and nothing of an old one is kept.
  const beeRoles = (): AgentRole[] => [
    ...builtinBees,
    ...customRolesOf(deps.settings().ai.customBees),
  ];
  // A bee that looks at the screen needs a model that can be shown a picture: without one it is not to be had.
  const canBe = (role: AgentRole): boolean => !role.kits.includes('look') || canSee();
  // The bees that can be asked for at this moment: one whose tools are all switched off is not told to her, and is refused when she asks for it all the same.
  const beesNow = (): AgentRole[] =>
    beeRoles().filter((role) => {
      const names = toolNamesOf(role);
      return (
        canBe(role) &&
        (names.length === 0 ||
          beeTools.some((tool) => names.includes(tool.name) && offered(tool, {})))
      );
    });
  // The bees that delegate names: the one that looks at the screen only while it can be had, so that she is not led to ask for it in vain.
  const askable = (): AgentRole[] =>
    beeRoles().filter((role) => !role.kits.includes('look') || (screenAllowed() && canSee()));
  const team = delegateTool(askable);
  // Two or three parts at the same time, for the bees that look and change nothing: the tool is shown only while there is such a bee.
  const alongside = (): AgentRole[] => beeRoles().filter(mayRunBeside);
  const teamAtOnce = delegateManyTool(alongside);
  // She hands parts over only while she plans tasks and the user let the bees help: asked at every look-up, so that the switch takes effect on the very next call.
  const teamOn = (): boolean => {
    const { ai } = deps.settings();
    return ai.agentEnabled && ai.agentTeamEnabled;
  };
  // What is read from the internet is read by a bee while bees help (see `BEE_FIRST_TOOLS`): the planner has the tool when no bee that is asked for has it.
  const beeHasIt = (name: string): boolean =>
    teamOn() && beesNow().some((role) => toolNamesOf(role).includes(name));
  // Whether a tool of a bee is there at this moment (its family says so), for what the planner tells of the bees.
  const toolIsThere = (name: string): boolean =>
    beeTools.some((tool) => tool.name === name && offered(tool, {}));
  const toolbox = new Toolbox(
    [
      ...COMMAND_TOOLS,
      ...fileTools.tools,
      ...(screen?.tools ?? []),
      askUserTool,
      team,
      teamAtOnce,
      ...families.flatMap((family) => family.tools),
    ],
    {
      // The tools for the screen are the way out when no other tool can do a step: they are not even shown until
      // the task has asked for them (use_screen) and the user allowed it.
      visible: (tool, scope) => {
        if (tool.name === DELEGATE) return teamOn() && beeRoles().length > 0;
        if (tool.name === DELEGATE_MANY) return teamOn() && alongside().length > 0;
        if (familyOfTool.has(tool.name)) {
          if (BEE_FIRST_TOOLS.includes(tool.name) && beeHasIt(tool.name)) return false;
          return offered(tool, scope);
        }
        return !screenTools.has(tool.name) || screenOffers(tool.name, scope);
      },
    },
  );
  const modules = [
    ...allCommands,
    ...fileTools.modules,
    ...(screen?.modules ?? []),
    ...families.flatMap((family) => family.modules),
  ];
  // A command is found by its id, the first one wins: a module that has the id of another would never run.
  const ids = new Set<string>();
  for (const module of modules) {
    if (ids.has(module.id)) throw new Error(`Two command modules are called "${module.id}"`);
    ids.add(module.id);
  }

  const runnerFor = (bag: Toolbox) =>
    createToolRunner({
      toolbox: bag,
      modules,
      services: deps.services,
      settings: deps.commandSettings,
      // Read-only mode is held at each call of a step that changes something, and is asked of the same settings as the gate.
      readOnly: () => deps.settings().guardian.readOnly,
      turns: deps.turns,
      logger: deps.logger,
      newId: deps.newId,
      now: clock,
      ...(deps.handlers === undefined ? {} : { handlers: deps.handlers }),
      ...(deps.rollback === undefined ? {} : { rollback: deps.rollback }),
    });
  const runTool = runnerFor(toolbox);

  // A bee has the tools of its role and a runner of its own over them: the executor holds the toolbox that it was made with, so a bee that was only shown fewer tools could still call the
  // others. The tools of a bee are what its kits name, and the screen's rules hold for it as for the Queen (with a screen of its own, see the drive tools).
  const agents = new AgentRuntime({
    gate: deps.guardian,
    model: deps.chat,
    kit: (role) => {
      const names = new Set(toolNamesOf(role));
      const tools = beeTools.filter((tool) => names.has(tool.name));
      // A role whose tools are not there, or are all switched off now, cannot be had.
      if (names.size > 0 && (!canBe(role) || !tools.some((tool) => offered(tool, {})))) return null;
      const bag = new Toolbox(tools, { visible: offered });
      return { toolbox: bag, runTool: runnerFor(bag) };
    },
    roles: beeRoles,
    enabled: teamOn,
    thinking: () => deps.settings().ai.agentMode,
    newId: deps.newId,
    now: clock,
    logger: deps.logger,
  });

  const manager = new TaskManager({
    gate: deps.guardian,
    planner: {
      model: deps.chat,
      toolbox,
      runTool,
      newId: deps.newId,
      ...(screen === null ? {} : { checked: new Set(screen.acting) }),
    },
    logger: deps.logger,
    prompt: () => {
      const { ai } = deps.settings();
      return plannerPrompt({
        now: clock(),
        style: { personality: ai.personality, instructions: ai.instructions },
        context: earlierRequests(deps.turns()),
        screen: screenAllowed(),
        guide: guided(),
        reading: screenTools.has('read_window'),
        team: teamOn() ? beesNow() : [],
        // The bee that looks things up can read a page of the web only while the user allowed it: only then is the planner told so.
        pages: BEE_FIRST_TOOLS.some((name) => beeHasIt(name) && toolIsThere(name)),
      });
    },
    budget: () => budgetFromSettings(deps.settings().ai),
    thinking: () => deps.settings().ai.agentMode,
    now: () => clock().getTime(),
    isPrivate: deps.isPrivate,
    ...(deps.memory === undefined ? {} : { memory: deps.memory }),
    ...(deps.hint === undefined ? {} : { hint: deps.hint }),
    agents,
    ...(deps.activity === undefined ? {} : { activity: deps.activity }),
    ...(deps.workflows === undefined
      ? {}
      : {
          capture: deps.workflows.enabled,
          workflows: {
            digestOf: deps.workflows.digestOf,
            ...(deps.workflows.recording === undefined
              ? {}
              : { recording: deps.workflows.recording }),
          },
        }),
    resumeScreen: async (taskId, signal) => {
      // The user let the task go on after they took over: the engine that paused itself goes on first, and the task after
      // it. It goes on only from the pause that the user saw: a stop or a double Escape that came since (and that the
      // program has not told yet) is theirs, and is not undone; and when it cannot be told which pause that is, nothing is
      // resumed.
      if (desktop === undefined) return;
      // The screen was switched off (or its program removed) while the task was held: no program is asked to go on, and
      // none is started for the task, which the engine would refuse. The task goes on without the screen, whose tools are not
      // shown any more, and what it saw of it is forgotten, so that a screen that is switched on again is looked at afresh.
      if (!screenAllowed()) {
        screen?.forget(taskId);
        return;
      }
      let from: string | undefined;
      try {
        from = pauseOf(desktop);
      } catch {
        // Nothing is known of the session any more (the program ended while the task was held): asking it starts it afresh.
        // A program that was just started is not in the pause that the user saw, so it is gone on from only if it is free: a
        // stop (a double Escape) or a touch of the user that came since is theirs, and the answer that says so is not taken
        // for the pause that was seen. A stop is carried out, as the watch would, and nothing is resumed. If it still cannot
        // be told which pause it is in, it fails.
        const fresh = await desktop.state(signal);
        if (fresh === 'stopped') {
          deps.drive?.stopAll?.();
          throw new Error('The screen engine was stopped by the user.');
        }
        if (fresh !== 'ready') {
          // The user has the mouse or keyboard: the task stays held and says so, and the next press of Resume, which they
          // were told about, goes on from the pause that the program is in. A program that cannot say which pause that is
          // is no better for a second press, and the notice says that it could not be let go on.
          throw fresh === 'paused' && tellsItsPause(desktop)
            ? new StillTakenOver('The screen engine is paused by the user.')
            : new Error('The screen engine is not free to go on.');
        }
        from = pauseOf(desktop);
      }
      await desktop.resume(signal, from);
      watch?.resumed(taskId);
    },
  });
  // The engine paused itself at the touch of a user who does the steps themselves: it goes on at once, from that very pause
  // (a stop that came after it is not undone), and nothing is held.
  function goOnForGuide(taskId: string): void {
    const signal = manager.signalOf(taskId);
    if (signal === null || desktop === undefined) return;
    let from: string | undefined;
    try {
      from = pauseOf(desktop);
    } catch (error) {
      deps.logger.warn('The screen engine could not be let go on', failureForLog(error));
      return;
    }
    void desktop
      .resume(signal, from)
      .then(() => watch?.resumed(taskId))
      .catch((error: unknown) => {
        deps.logger.warn('The screen engine could not be let go on', failureForLog(error));
      });
  }
  manager.onChange((view) => {
    if (!isTaskFinished(view.state)) return;
    watch?.end(view.id);
    idle?.end(view.id);
    // What the task saw of the screen, and the words read from it, are kept only while the task goes on.
    screen?.forget(view.id);
    deps.drive?.screenText.release?.();
    if (worked.delete(view.id)) {
      cleaning = cleaning.then(dropHeldStep).catch((error: unknown) => {
        deps.logger.warn(
          'The screen engine could not be cleaned up after a task',
          failureForLog(error),
        );
      });
    }
    stateAtStart.delete(view.id);
  });

  /**
   * A step that the engine still holds for the user to confirm must not outlive the task that asked for it: the task
   * has said it is over, and confirming the step later would make it happen unseen. What the engine says about itself
   * is only a help: an engine that does not answer, or answers garbled, may still be holding the step, so it is
   * stopped all the same (stopping never starts a program, and ends one that does not confirm it). Only an engine
   * that says it holds nothing is left as it is. One task runs at a time and the next one asks nothing of the engine
   * until this is over (`cleaning`), so nothing else works the screen meanwhile: whatever is held is this task's.
   */
  async function dropHeldStep(): Promise<void> {
    if (desktop === undefined) return;
    let state: EngineState | null = null;
    try {
      state = (await desktop.peek?.(new AbortController().signal)) ?? null;
    } catch {
      // An engine that cannot be asked is treated like one that does not answer.
    }
    if (state !== null && state !== 'reviewing') return;
    try {
      await desktop.stop();
    } catch (error) {
      deps.logger.warn(
        'A step that the screen engine held could not be dropped',
        failureForLog(error),
      );
    }
  }

  /**
   * Asks the engine what state it is in, without starting it, as a task begins: before the task does anything, and after
   * the clean-up of what the task before it left, which may stop the engine.
   */
  function rememberEngineState(taskId: string): void {
    if (desktop?.peek === undefined) return;
    // Which stop that is is read as the answer comes in, so that it is the one that the state was told for.
    const ask = async (): Promise<EngineStart | null> => {
      const state = (await desktop.peek?.(new AbortController().signal)) ?? null;
      return state === null ? null : { state, interruptions: desktop.interruptions?.() ?? null };
    };
    stateAtStart.set(
      taskId,
      cleaning.then(ask).catch(() => null),
    );
  }

  return {
    manager,
    toolbox,
    port: {
      // She is off until the user turns her on, and she needs a model that can call tools: without one the
      // request keeps going the way it always did (a streamed answer, or a web search).
      takes: (text) =>
        deps.settings().ai.agentEnabled &&
        (wantsAction(text) || families.some((family) => family.takes?.(text) === true)) &&
        deps.chat.isAvailable(PLAN_OPTIONS),
      claims: (text, commandId) =>
        deps.settings().ai.agentEnabled &&
        families.some((family) => family.claims?.(text, commandId) === true) &&
        deps.chat.isAvailable(PLAN_OPTIONS),
      start: (text) => {
        const result = manager.start(text);
        if (result.ok) rememberEngineState(result.view.id);
        return result;
      },
      active: () => manager.current() !== null,
    },
  };
}
