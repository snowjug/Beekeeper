/**
 * A family of tools that is put together somewhere else and handed to the Queen: its tools, the hidden command modules
 * that they run, and whether each of them is offered right now. The Queen adds the families to the tools she has and
 * holds them to the same executor, the same gate and the same stop; a family never reaches past its own ports.
 */
import type { AnyCommandModule } from '../../commands/types';
import type { ToolScope } from './toolbox';
import type { HiveTool } from './types';

export interface ToolFamily {
  /** Names the family in messages (a clash of two names says which families made it). */
  readonly id: string;
  readonly tools: readonly HiveTool[];
  /** The command modules that the tools run: hidden ones (nobody can say them), whose ids no other module has. */
  readonly modules: readonly AnyCommandModule[];
  /**
   * Whether a tool of the family is offered right now, to the task that asks: asked at every look-up, so that a switch in
   * Settings takes effect on the very next call. A tool that is not offered is neither shown to a model nor found when a
   * model calls it. Without it every tool of the family is offered.
   */
  readonly visible?: (tool: HiveTool, scope: ToolScope) => boolean;
  /**
   * Whether a request is one that the tools of this family are for, though it does not start with a verb of action (a complaint, a question about the PC): the router of the Queen asks
   * it besides her own list, so that such a request is taken as a task. Asked at every request, and so a switch in Settings takes effect at once: a family whose tools are not offered
   * says no. Without it the family takes nothing that the list of the Queen does not.
   */
  readonly takes?: (text: string) => boolean;
  /**
   * Whether a request that a command of the assistant is sure of (a command that only knows the figures: `system-info`) is, all the same, one that the tools of this family are for
   * (a question of which program uses them, which the command cannot answer): asked of the family at every such request, with the id of the command, and so a switch in Settings takes
   * effect at once. A family that does not say yes leaves the request to the command, as it always was.
   */
  readonly claims?: (text: string, commandId: string) => boolean;
}
