import type { ToolSpec as ChatToolSpec } from '../../ai/chat';
import type { GuardTask } from '../../guardian/gate';
import { COMMAND_TOOLS } from './commandTools';
import { toolDefinition, type HiveTool } from './types';

const NAME = /^[a-z][a-z0-9_]{0,39}$/;

/** Who is asking: what a task is offered may depend on what that task has done so far. */
export interface ToolScope {
  taskId?: string;
  /** What the user said to the request (see `TaskTree.said`), for a tool that is offered only for some requests. */
  said?: readonly string[];
  /** The request runs a workflow that the user approved as a whole. */
  replay?: boolean;
  /** Whether the request is private now: it began in a private session, or was told something in one. A getter: it can turn private after the look. */
  isPrivate?: () => boolean;
}

export function scopeOf(task: Pick<GuardTask, 'taskId' | 'tree'>): ToolScope {
  return {
    taskId: task.taskId,
    said: task.tree.said,
    replay: task.tree.isReplay,
    isPrivate: () => task.tree.isPrivate,
  };
}

export interface ToolboxOptions {
  /**
   * Whether a tool is offered right now, to the task that asks. Asked at every look-up, so that a switch in Settings
   * or a step of the task takes effect on the very next call; a tool that is not offered is neither shown to a model
   * nor found when a model calls it.
   */
  visible?: (tool: HiveTool, scope: ToolScope) => boolean;
}

/** The tools a task may use: looked up by the name a model calls, and shown to the model as definitions. */
export class Toolbox {
  private readonly byName = new Map<string, HiveTool>();
  private readonly visible: (tool: HiveTool, scope: ToolScope) => boolean;

  constructor(tools: readonly HiveTool[], options: ToolboxOptions = {}) {
    this.visible = options.visible ?? (() => true);
    for (const tool of tools) {
      if (!NAME.test(tool.name)) throw new Error(`"${tool.name}" is not a name a model can call`);
      if (this.byName.has(tool.name)) throw new Error(`Two tools are called "${tool.name}"`);
      this.byName.set(tool.name, tool);
    }
  }

  private offered(scope: ToolScope): HiveTool[] {
    return [...this.byName.values()].filter((tool) => this.visible(tool, scope));
  }

  get(name: string, scope: ToolScope = {}): HiveTool | undefined {
    const tool = this.byName.get(name);
    return tool !== undefined && this.visible(tool, scope) ? tool : undefined;
  }

  names(scope: ToolScope = {}): string[] {
    return this.offered(scope).map((tool) => tool.name);
  }

  /**
   * The name of every tool that the toolbox has, offered now or not: a family that is switched off, the tools of the screen when no task has asked for them, a tool that only a bee is offered
   * (the Queen's box holds it, hidden, while the bees help). What was done by a step that was taken is found among them long after the tool was put away; what a model may call is `names`.
   */
  registered(): string[] {
    return [...this.byName.keys()];
  }

  definitions(scope: ToolScope = {}): ChatToolSpec[] {
    return this.offered(scope).map((tool) => toolDefinition(tool));
  }
}

/** Every command as a tool. The planner adds its own tools to these. */
export function commandToolbox(): Toolbox {
  return new Toolbox(COMMAND_TOOLS);
}
