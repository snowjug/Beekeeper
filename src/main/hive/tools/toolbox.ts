import type { ToolSpec as ChatToolSpec } from '../../ai/chat';
import { COMMAND_TOOLS } from './commandTools';
import { toolDefinition, type HiveTool } from './types';

const NAME = /^[a-z][a-z0-9_]{0,39}$/;

/** The tools a task may use: looked up by the name a model calls, and shown to the model as definitions. */
export class Toolbox {
  private readonly byName = new Map<string, HiveTool>();

  constructor(tools: readonly HiveTool[]) {
    for (const tool of tools) {
      if (!NAME.test(tool.name)) throw new Error(`"${tool.name}" is not a name a model can call`);
      if (this.byName.has(tool.name)) throw new Error(`Two tools are called "${tool.name}"`);
      this.byName.set(tool.name, tool);
    }
  }

  get(name: string): HiveTool | undefined {
    return this.byName.get(name);
  }

  names(): string[] {
    return [...this.byName.keys()];
  }

  definitions(): ChatToolSpec[] {
    return [...this.byName.values()].map((tool) => toolDefinition(tool));
  }
}

/** Every command as a tool. The planner adds its own tools to these. */
export function commandToolbox(): Toolbox {
  return new Toolbox(COMMAND_TOOLS);
}
