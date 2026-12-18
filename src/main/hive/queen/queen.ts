/**
 * The Queen, put together: the tools she may call (every command, files, mail, a question to the user), the planner
 * that uses them under Guardian, and the manager that runs one task at a time. The parts that touch the computer
 * (files, the mail app, the commands' services) are handed in by `app.ts`; nothing here reaches past a port.
 */
import type { ConversationTurn } from '@shared/cards';
import { wantsAction } from '@shared/hive/intent';
import type { Logger } from '@shared/logger';
import type { Settings } from '@shared/settings';
import { earlierRequests } from '../../ai/prompt';
import type { ChatRunner } from '../../ai/chatRunner';
import { allCommands } from '../../commands';
import type { CommandServices, CommandSettings } from '../../commands/types';
import type { DesktopPort, ScreenTextPort } from '../drive/ports';
import { sleep } from '../drive/sleep';
import { createDriveTools } from '../drive/tools';
import { askUserTool } from '../tools/askUser';
import { COMMAND_TOOLS } from '../tools/commandTools';
import { createToolRunner } from '../tools/executor';
import { createFileTools } from '../tools/fileTools';
import type { FilePort, MailPort } from '../tools/ports';
import { Toolbox } from '../tools/toolbox';
import { budgetFromSettings } from './budget';
import { TaskManager, type StartResult, type TaskGate } from './manager';
import { PLAN_OPTIONS } from './planner';
import { plannerPrompt } from './prompt';

export interface QueenDeps {
  /** Guardian: every task begins here, and every step is asked of it. */
  guardian: TaskGate;
  chat: Pick<ChatRunner, 'run' | 'isAvailable'>;
  settings: () => Settings;
  files: FilePort;
  mail: MailPort;
  /**
   * The screen engine, when there is one: with it, and while `enabled` says the user allows it, a task has tools to
   * look at the screen and work it (each asked of Guardian like every other step). Without it, it has none.
   */
  drive?: {
    desktop: DesktopPort;
    /** Reads the words on a picture of the screen, so that Guardian can scan them. Optional: a look works without. */
    screenText?: ScreenTextPort;
    /** Asked whenever the tools are looked up, so that a switch in Settings takes effect at once. */
    enabled: () => boolean;
  };
  /** What the commands run on (the system, notes, timers), as they are right now. */
  services: () => CommandServices;
  commandSettings: () => CommandSettings;
  /** The earlier requests of this conversation, for the planner to know what "it" is. */
  turns: () => readonly ConversationTurn[];
  isPrivate: () => boolean;
  logger: Logger;
  newId: () => string;
  now?: () => Date;
}

export interface Queen {
  manager: TaskManager;
  /** What the assistant asks: does she take this request, and start it. */
  port: {
    takes(text: string): boolean;
    start(text: string): StartResult;
  };
}

export function createQueen(deps: QueenDeps): Queen {
  const clock = (): Date => deps.now?.() ?? new Date();
  const fileTools = createFileTools({ files: deps.files, mail: deps.mail });
  const screen =
    deps.drive === undefined
      ? null
      : createDriveTools({
          desktop: deps.drive.desktop,
          ...(deps.drive.screenText === undefined ? {} : { screenText: deps.drive.screenText }),
          sleep,
        });
  const screenTools = new Set<string>((screen?.tools ?? []).map((tool) => tool.name));
  const toolbox = new Toolbox(
    [...COMMAND_TOOLS, ...fileTools.tools, ...(screen?.tools ?? []), askUserTool],
    {
      // The tools for the screen are the way out when no other tool can do a step: they are not even shown until
      // the task has asked for them (use_screen) and the user allowed it.
      visible: (tool, scope) => {
        if (screen === null || !screenTools.has(tool.name)) return true;
        if (deps.drive?.enabled() !== true) return false;
        // The way in is shown until it has been taken, and the tools it opens only after that.
        const open = screen.unlocked(scope.taskId);
        return tool.name === screen.gateway ? !open : open;
      },
    },
  );

  const runTool = createToolRunner({
    toolbox,
    modules: [...allCommands, ...fileTools.modules, ...(screen?.modules ?? [])],
    services: deps.services,
    settings: deps.commandSettings,
    turns: deps.turns,
    logger: deps.logger,
    newId: deps.newId,
    now: clock,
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
        screen: deps.drive?.enabled() === true,
      });
    },
    budget: () => budgetFromSettings(deps.settings().ai),
    now: () => clock().getTime(),
    isPrivate: deps.isPrivate,
  });

  return {
    manager,
    port: {
      // She is off until the user turns her on, and she needs a model that can call tools: without one the
      // request keeps going the way it always did (a streamed answer, or a web search).
      takes: (text) =>
        deps.settings().ai.agentEnabled && wantsAction(text) && deps.chat.isAvailable(PLAN_OPTIONS),
      start: (text) => manager.start(text),
    },
  };
}
