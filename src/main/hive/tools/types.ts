/**
 * What a tool is: a name and a description a model can read, the arguments it must send (checked before anything
 * runs), and a plan that turns valid arguments into the step Guardian is asked about and the work a command does.
 * Pure data and functions: a tool never touches the computer itself, the executor does that through the gate.
 */
import { z } from 'zod';
import type { ConfirmAction } from '@shared/cards';
import type { ActionKind } from '@shared/guardian/actions';
import type { GateRequest } from '../../guardian/gate';
import type { ToolSpec as ChatToolSpec } from '../../ai/chat';
import type { HandedOver } from './ports';

export interface ToolContext {
  /** The moment the task runs in: tools that take a time check it against this, never against the clock. */
  now: Date;
  /** The task the call belongs to, for the tools that must remember something from one call to the next. */
  taskId?: string;
}

export type ToolPlan =
  | {
      ok: true;
      /** The command module that does the work. */
      command: string;
      /** What the command expects, built from the arguments and nothing else. */
      slots: unknown;
      /**
       * What Guardian is asked before the command runs, or null when the command asks for confirmation itself:
       * `confirmations` then says which kind of step each of its questions is when it is put to Guardian.
       */
      gate: GateRequest | null;
      confirmations?: Readonly<Partial<Record<ConfirmAction, ActionKind>>>;
      /**
       * What the command hands to Windows to be opened in a program that the user chose (a web address, a file, a mail
       * draft). That program, and not the tool, is what Guardian's rules for apps are held to: the executor asks for it
       * and adds it to the step before Guardian is asked.
       */
      opens?: HandedOver;
      /**
       * The name of an app that the command starts, by looking for the app that the name comes closest to: the app that
       * opens, and not the name that was said, is what Guardian's rules for apps are held to. The executor looks for it
       * as the command will, adds its program to the step, and lets the command open that app and no other.
       */
      launches?: string;
      /**
       * The name of an app that the command closes, by the processes that the name comes to (a prefix of the name of a
       * password manager, or the end of the title of a window of a shell, is a request to close that program): those
       * programs, and not the name that was said, are what Guardian's rules for apps are held to. The executor finds
       * them as the command will, adds them to the step, and lets the command close those processes and no others.
       */
      closes?: string;
      /**
       * How much of what the command read the model is shown, in characters, when the usual short stretch is not enough
       * (a window with its controls, a page of words): never more than a bound that the executor keeps, whatever is asked.
       */
      observationChars?: number;
    }
  | { ok: false; message: string };

export interface HiveTool<A = unknown> {
  /** What the model calls: lower-case letters, digits and "_", at most 40 characters. */
  readonly name: string;
  /** What it does and when to use it, for the model. */
  readonly description: string;
  /** The arguments the model must send. An object that is `.strict()`: anything else is refused. */
  readonly args: z.ZodType<A>;
  plan(args: A, ctx: ToolContext): ToolPlan;
}

export function defineTool<A>(tool: {
  name: string;
  description: string;
  args: z.ZodType<A>;
  plan: (args: A, ctx: ToolContext) => ToolPlan;
}): HiveTool<A> {
  return tool;
}

/** A tool as a model is shown it: the name, the description and the JSON Schema of the arguments. */
export function toolDefinition(tool: HiveTool): ChatToolSpec {
  const schema = z.toJSONSchema(tool.args, { target: 'draft-7', io: 'input' }) as Record<
    string,
    unknown
  >;
  delete schema['$schema'];
  return { name: tool.name, description: tool.description, parameters: schema };
}

/** Why a model's arguments were refused, in one line a model can act on. Never echoes what was sent. */
export function describeArgsProblem(error: z.ZodError): string {
  const issues = error.issues.slice(0, 3).map((issue) => {
    const where = issue.path.length === 0 ? 'the arguments' : `"${issue.path.join('.')}"`;
    return `${where}: ${issue.message}`;
  });
  return `The arguments were not accepted (${issues.join('; ')}).`;
}
