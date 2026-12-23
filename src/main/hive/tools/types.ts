/**
 * What a tool is: a name and a description a model can read, the arguments it must send (checked before anything
 * runs), and a plan that turns valid arguments into the step Guardian is asked about and the work a command does.
 * Pure data and functions: a tool never touches the computer itself, the executor does that through the gate.
 */
import { z } from 'zod';
import type { ConfirmAction } from '@shared/cards';
import type { ActionKind } from '@shared/guardian/actions';
import type { RollbackDataByKind, RollbackKind } from '@shared/guardian/rollback';
import type { CommandServices } from '../../commands/types';
import type { GateRequest } from '../../guardian/gate';
import type { UntrustedSource } from '../../guardian/untrusted';
import type { ToolSpec as ChatToolSpec } from '../../ai/chat';
import type { HandedOver } from './ports';

export interface ToolContext {
  /** The moment the task runs in: tools that take a time check it against this, never against the clock. */
  now: Date;
  /** The task the call belongs to, for the tools that must remember something from one call to the next. */
  taskId?: string;
  /** Whether the task is private, asked when it matters and not only when the call is planned: it began in a private session, or was told something in one, and stays so when the session ends. */
  isPrivate?: () => boolean;
}

/** What a step that was done leaves for the register of what can be undone: one kind of it, and the data that the kind takes to put the thing back. */
export type Receipt = {
  [K in RollbackKind]: { kind: K; data: RollbackDataByKind[K] };
}[RollbackKind];

/**
 * How a step is put back (see `RollbackRegistry`). The state that the step is about to change is read BEFORE the step, and before the user is asked: the question says
 * that the step can be undone only when that was read, so the sentence is a promise that the tool can keep. The receipt is read AFTER the step, from the state as it is then,
 * and is what the register keeps. Both are reads: they change nothing, they take the services as the commands do, and a failure of either only means that there is no undo.
 */
export interface ToolUndo<B = unknown> {
  /** What the step will change, as it is now, or null when it cannot be read or there is nothing for the step to change. */
  before(services: CommandServices, signal: AbortSignal): Promise<B | null>;
  /**
   * The state is read again as the step begins, and that reading is what Undo puts back: what was read before the question may be out of date by then (the user changed it while it
   * waited). For an undo whose `before` is a reading of the state, not one that the step's own calls fill (`watch`).
   */
  readonly rereadAtStart?: boolean;
  /**
   * The services as the step is given them, for a receipt that must be what the step itself did and not what is found afterwards: the note that its own call wrote or took away is the
   * one that the call returned, whatever other notes came or went while the question waited and the step ran. What is seen is put in `before` (the object that `receipt` is given), and
   * the services are otherwise as they were.
   */
  watch?(before: B, services: CommandServices): CommandServices;
  /** The receipt of the step that was done, or null when it cannot be told (it changed nothing, or what it changed cannot be told apart from what else changed). */
  receipt(before: B, services: CommandServices, signal: AbortSignal): Promise<Receipt | null>;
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
      /**
       * Where what the command reads comes from, when it is not the screen: a page of the web (`web`) or a file (`file`). The text is then put in a block of that kind, and the words
       * that are only checked (`CommandResult.scanText`) are read as from there. Without it a text is of a tool, and the words that are only checked are from the screen.
       */
      reads?: UntrustedSource;
      /**
       * How the step is put back, for a step that changes something that Beekeeper can undo: see `ToolUndo`. A tool that has it is asked to read what the step changes
       * before the question is put, and the question says that the step can be undone only when that was read.
       */
      undo?: ToolUndo;
      /**
       * For a step whose answer is forgotten after a while: called when the step is done, and what it gives says, before every request to a model, whether what the step told one is to be
       * forgotten now (the planner then takes it out of the conversation, see `Forget`).
       */
      forgetting?: () => Forget;
    }
  | { ok: false; message: string };

/** Whether what was told to a model is to be forgotten now: asked again before every request, and once it says so it goes on saying so. */
export type Forget = () => boolean;

export interface HiveTool<A = unknown> {
  /** What the model calls: lower-case letters, digits and "_", at most 40 characters. */
  readonly name: string;
  /** What it does and when to use it, for the model. */
  readonly description: string;
  /** The arguments the model must send. An object that is `.strict()`: anything else is refused. */
  readonly args: z.ZodType<A>;
  /** Waited for before the call is planned, for what `plan` cannot wait for itself (a module of Windows that loads at the first look). Never rejects. */
  ready?: () => Promise<void>;
  plan(args: A, ctx: ToolContext): ToolPlan;
}

export function defineTool<A>(tool: {
  name: string;
  description: string;
  args: z.ZodType<A>;
  ready?: () => Promise<void>;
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
