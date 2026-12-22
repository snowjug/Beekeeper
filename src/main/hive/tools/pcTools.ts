/**
 * The tools of the Queen for windows, focus mode and workspaces (TO-10, TO-11, TO-16): what the words of the bar can do, through the same services, so that the switches, read-only mode and the stop hold for
 * a task as they do for the person. A task may look at focus and start it, list the workspaces and arrange the windows of programs that it names by their files. It does not end focus or cut a running one
 * short (the words, the tray and the chip of the bar end it), start a workspace (the apps that it opens are found after the question, so Guardian's rules for apps would see none of them), put windows back
 * or move "this window". A step that changes something is asked about with the programs that it is about, which Guardian's rules for apps are held to.
 */
import { z } from 'zod';
import type { Card, CommandResult, TextCard } from '@shared/cards';
import { singleLine } from '@shared/guardian/text';
import { DEFAULT_FOCUS_MS, leftWords, MAX_FOCUS_MS } from '@shared/hive/tools/focus/model';
import { programIdentity, ProgramNameSchema } from '@shared/hive/tools/windows/program';
import {
  SNAPS,
  TILES,
  type ArrangeRequest,
  type MonitorTarget,
  type Operation,
} from '@shared/hive/tools/windows/types';
import { PLACE_WORDS, TILE_WORDS } from '@shared/hive/tools/windows/words';
import { describeItem, MAX_NAME, type Workspace } from '@shared/hive/tools/workspaces/model';
import { statusCard } from '../../commands/lib/status';
import type { AnyCommandModule, RunContext } from '../../commands/types';
import { codeSpan, shownText } from './files/present';
import {
  notOnCard,
  refusalCard,
  startedCard,
  startFailureCard,
  statusOfCard,
} from './focus/present';
import { hiddenModule } from './hidden';
import { defineTool, type HiveTool } from './types';
import {
  arrangedCard,
  arrangedTold,
  failureCard,
  refusalCard as arrangeRefusalCard,
} from './windows/present';
import { lockedCard, refusalCard as workspaceRefusalCard } from './workspaces/present';
import type { MayTouch } from './windows/service';

/** What the model is shown of the list of workspaces, in characters: twenty of them, eight things each. */
const LIST_CHARS = 4000;
/** How many tasks' groups of moves are remembered: the moves of one task are put back by one "put my windows back". */
const MAX_GROUPS = 50;

const MONITORS = [
  'next',
  'previous',
  'left',
  'right',
  'second',
  'last',
] as const satisfies readonly MonitorTarget[];
const ACTIONS = ['snap', 'maximize', 'minimize', 'restore', 'move_to_monitor', 'tile'] as const;

export interface PcToolsDeps {
  /** Whether focus mode is on: a task does not start it again, which would cut a running one short. */
  focusActive: () => boolean;
  /** The programs that focus keeps minimized now (none while arranging windows is off): the question names them, and they are started for no others. */
  focusPrograms: () => readonly string[];
  /** What a task may change now, by Guardian's rules for apps: the question held the programs to them, and this holds each window to them as they stand when it is changed. */
  mayTouch: MayTouch;
}

const arrangeArgs = z
  .object({
    action: z.enum(ACTIONS),
    programs: z.array(ProgramNameSchema).min(1).max(8),
    where: z.enum(SNAPS).optional(),
    monitor: z.enum(MONITORS).optional(),
    layout: z.enum(TILES).optional(),
  })
  .strict()
  .superRefine((args, ctx) => {
    const needs = (field: 'where' | 'monitor' | 'layout', action: (typeof ACTIONS)[number]) => {
      if (args.action === action && args[field] === undefined) {
        ctx.addIssue({
          code: 'custom',
          message: `"${field}" is needed to ${action}`,
          path: [field],
        });
      }
    };
    needs('where', 'snap');
    needs('monitor', 'move_to_monitor');
    needs('layout', 'tile');
  });

type ArrangeArgs = z.infer<typeof arrangeArgs>;

/** What the arguments ask of the windows, and the words that say it to the person. */
function operationOf(args: ArrangeArgs): { operation: Operation; verb: string; to: string } {
  switch (args.action) {
    case 'snap':
      // The schema says that a snap has its place.
      return {
        operation: { kind: 'snap', where: args.where as (typeof SNAPS)[number] },
        verb: 'Snap',
        to: ` to ${PLACE_WORDS[args.where as (typeof SNAPS)[number]]}`,
      };
    case 'move_to_monitor':
      return {
        operation: { kind: 'monitor', to: args.monitor as MonitorTarget },
        verb: 'Move',
        to: ` to the ${args.monitor as MonitorTarget} monitor`,
      };
    case 'tile': {
      const how = args.layout as (typeof TILES)[number];
      return { operation: { kind: 'tile', how }, verb: 'Arrange', to: ` ${TILE_WORDS[how]}` };
    }
    default:
      return {
        operation: { kind: 'state', state: args.action },
        verb: `${args.action.charAt(0).toUpperCase()}${args.action.slice(1)}`,
        to: '',
      };
  }
}

/** Each program once, as it was named first: "slack", "SLACK" and "slack.exe" are one program, and one window of it is arranged. */
function uniquePrograms(names: readonly string[]): string[] {
  const named = new Map<string, string>();
  for (const name of names) {
    const identity = programIdentity(name);
    if (!named.has(identity)) named.set(identity, name);
  }
  return [...named.values()];
}

interface ArrangeSlots {
  request: ArrangeRequest;
  group: symbol;
}
interface FocusSlots {
  durationMs: number;
  programs: readonly string[];
}

const sameList = (one: readonly string[], other: readonly string[]): boolean =>
  one.length === other.length && one.every((name, index) => name === other[index]);

function alreadyOnCard(ctx: RunContext): Card {
  return statusCard(ctx, {
    tone: 'neutral',
    icon: 'moon',
    title: 'Focus is on already',
    detail: 'It was not started again, which could cut it short.',
  });
}

function programsChangedCard(ctx: RunContext): Card {
  return statusCard(ctx, {
    tone: 'warning',
    icon: 'info',
    title: 'That changed after you were asked',
    detail:
      'The programs that focus keeps minimized are not the ones that you were asked about, so it was not started.',
  });
}

/** The workspaces as a task is told them: the names, and of each thing the program, the name of the file or the site of the page, never a full path or an address. */
function workspaceCards(ctx: RunContext, workspaces: readonly Workspace[]): Card[] {
  const count = `${String(workspaces.length)} ${workspaces.length === 1 ? 'workspace' : 'workspaces'}`;
  const head = statusCard(ctx, {
    tone: 'neutral',
    icon: 'app',
    title: workspaces.length === 0 ? 'You have no workspaces yet' : `You have ${count}`,
  });
  if (workspaces.length === 0) return [head];
  const list: TextCard = {
    kind: 'text',
    id: ctx.newId(),
    createdAt: ctx.now.getTime(),
    markdown: workspaces
      .map((workspace, index) => {
        const things = workspace.items
          .map((item) => describeItem(item, (name) => codeSpan(name)))
          .join('; ');
        return `${String(index + 1)}. ${codeSpan(shownText(workspace.name, MAX_NAME))}: ${things}`;
      })
      .join('\n'),
    announce: `Your workspaces, ${String(workspaces.length)}.`,
  };
  return [head, list];
}

export function createPcTools(deps: PcToolsDeps): {
  tools: readonly HiveTool[];
  modules: readonly AnyCommandModule[];
} {
  /** The group of the moves of a task, so that one "put my windows back" puts back all of them. */
  const groups = new Map<string, symbol>();
  const groupOf = (taskId: string): symbol => {
    const known = groups.get(taskId);
    if (known !== undefined) return known;
    const group = Symbol(taskId);
    groups.set(taskId, group);
    const [oldest] = groups.keys();
    if (groups.size > MAX_GROUPS && oldest !== undefined) groups.delete(oldest);
    return group;
  };

  const focusStatus = defineTool({
    name: 'focus_status',
    description:
      'Say whether focus mode is on, how long is left and when it ends. It changes nothing.',
    args: z.object({}).strict(),
    plan: () => ({
      ok: true,
      command: 'tools-focus-status',
      slots: {},
      gate: { kind: 'info.query', summary: 'Look at focus mode' },
    }),
  });

  const focusStart = defineTool({
    name: 'focus_start',
    description:
      'Start focus mode for a number of minutes (25 when left out, 480 at the most): Beekeeper holds back its own notices and, while arranging windows is on, keeps the windows of the programs that the user named in Settings minimized. It ends by itself, and only the user can end it sooner. It is refused while focus is on.',
    args: z
      .object({
        minutes: z
          .number()
          .int()
          .min(1)
          .max(MAX_FOCUS_MS / 60_000)
          .optional(),
      })
      .strict(),
    plan: ({ minutes }) => {
      if (deps.focusActive()) {
        return {
          ok: false,
          message: 'Focus mode is on already. It is not started again, which could cut it short.',
        };
      }
      const programs = [...deps.focusPrograms()];
      const durationMs = minutes === undefined ? DEFAULT_FOCUS_MS : minutes * 60_000;
      const kept = programs.length === 0 ? '' : `, keeping ${programs.join(', ')} minimized`;
      return {
        ok: true,
        command: 'tools-focus-start',
        slots: { durationMs, programs } satisfies FocusSlots,
        gate: {
          kind: 'window.arrange',
          summary: singleLine(`Start focus mode for ${leftWords(durationMs)}${kept}`, 280),
          ...(programs.length === 0
            ? {}
            : {
                detail: `Kept minimized: ${programs.join(', ')}.`,
                detailIsWhole: true,
                target: { programs },
              }),
          audit: 'Start focus mode',
        },
      };
    },
  });

  const listWorkspaces = defineTool({
    name: 'list_workspaces',
    description:
      'List the workspaces that the user saved (a name for a few programs, files and pages that open together), and what each holds. It changes nothing, and it does not open one: the user opens a workspace by saying "start my <name> workspace".',
    args: z.object({}).strict(),
    plan: () => ({
      ok: true,
      command: 'tools-list-workspaces',
      slots: {},
      gate: { kind: 'info.query', summary: 'List the saved workspaces' },
      observationChars: LIST_CHARS,
    }),
  });

  const arrangeWindows = defineTool({
    name: 'arrange_windows',
    description:
      'Arrange the windows of programs, the top window of each: "snap" to a half, a third, a quarter or the center ("where"), "maximize", "minimize", "restore", "move_to_monitor" ("monitor") or "tile" them ("layout"). Programs are named by their files, without .exe: chrome, msedge (Edge), winword (Word), code (VS Code), notepad, explorer (File Explorer). The user can put every window back by saying "put my windows back".',
    args: arrangeArgs,
    plan: (args, ctx) => {
      const programs = uniquePrograms(args.programs);
      const { operation, verb, to } = operationOf(args);
      return {
        ok: true,
        command: 'tools-arrange-windows',
        slots: {
          request: { operation, subject: { kind: 'apps', names: programs, byProgram: true } },
          group: groupOf(ctx.taskId ?? 'task'),
        } satisfies ArrangeSlots,
        gate: {
          kind: 'window.arrange',
          summary: singleLine(`${verb} ${programs.join(', ')}${to}`, 280),
          detail: `Programs: ${programs.join(', ')}.`,
          detailIsWhole: true,
          audit: 'Arrange windows',
          target: { programs },
        },
      };
    },
  });

  const modules: AnyCommandModule[] = [
    hiddenModule('tools-focus-status', 140, 'Look at focus mode', (_slots, ctx): CommandResult => {
      const focus = ctx.services.tools?.focus;
      if (focus === undefined || focus.unavailable() === 'off') {
        return { cards: [refusalCard(ctx, 'off')], failed: true };
      }
      const status = focus.status();
      return {
        cards: [
          status.active
            ? statusOfCard(ctx, status, ctx.now.getTime())
            : notOnCard(ctx, { doNotDisturb: false }),
        ],
      };
    }),
    hiddenModule('tools-focus-start', 141, 'Start focus mode', (slots, ctx): CommandResult => {
      const focus = ctx.services.tools?.focus;
      if (focus === undefined) return { cards: [refusalCard(ctx, 'off')], failed: true };
      const { durationMs, programs } = slots as FocusSlots;
      if (focus.status().active) return { cards: [alreadyOnCard(ctx)], failed: true };
      // What is kept out of the way is what the question named: a list that changed since is not started.
      if (!sameList(programs, deps.focusPrograms())) {
        return { cards: [programsChangedCard(ctx)], failed: true };
      }
      const held = ctx.holdEffect?.(ctx.signal);
      // The programs that were asked about, and no others: none while arranging windows is off, whatever is switched on later.
      const outcome = focus.start({ durationMs, apps: programs, mayTouch: deps.mayTouch });
      held?.release();
      if (!outcome.ok) return { cards: [startFailureCard(ctx, outcome.reason)], failed: true };
      return { cards: [startedCard(ctx, outcome.status, { restarted: false })] };
    }),
    hiddenModule(
      'tools-list-workspaces',
      142,
      'List the workspaces',
      (_slots, ctx): CommandResult => {
        const workspaces = ctx.services.tools?.workspaces;
        if (workspaces === undefined || workspaces.unavailable() === 'off') {
          return { cards: [workspaceRefusalCard(ctx, 'off')], failed: true };
        }
        // A file that cannot be read says nothing of what is kept: it is not an empty list.
        if (!workspaces.ready()) return { cards: [lockedCard(ctx)], failed: true };
        return { cards: workspaceCards(ctx, workspaces.list()) };
      },
    ),
    hiddenModule(
      'tools-arrange-windows',
      143,
      'Arrange windows',
      async (slots, ctx): Promise<CommandResult> => {
        const windows = ctx.services.tools?.windows;
        if (windows === undefined) return { cards: [arrangeRefusalCard(ctx, 'off')], failed: true };
        const { request, group } = slots as ArrangeSlots;
        // Windows that are moved are moved by no guarded service: the step is held, so that read-only mode ends it, and a stop finds that something may have moved.
        const held = ctx.holdEffect?.(ctx.signal);
        let outcome: Awaited<ReturnType<typeof windows.arrange>>;
        try {
          outcome = await windows.arrange(request, held?.signal ?? ctx.signal, {
            group,
            mayTouch: deps.mayTouch,
          });
        } finally {
          held?.release();
        }
        if (!outcome.ok) {
          return { cards: [failureCard(ctx, outcome.reason, request.operation)], failed: true };
        }
        return {
          cards: [arrangedCard(ctx, outcome)],
          ...(arrangedTold(outcome).failed ? { failed: true } : {}),
        };
      },
    ),
  ];

  return {
    tools: [focusStatus, focusStart, listWorkspaces, arrangeWindows] as HiveTool[],
    modules,
  };
}
