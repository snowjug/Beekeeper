/**
 * The tools of the Queen that change the files of the user, as the commands of the bar do: two that make a plan and change nothing (sorting the files of a folder, giving many files other
 * names), and one that applies a plan that was made, once, by the task that made it. They are tools and hidden command modules over the engine that changes files, which is the one place
 * that enforces the rules (the folders of the user, never a place that Guardian protects, nothing replaced or deleted, a record first, a way back): a task goes through the same
 * service as the user's own words do, and nothing here can apply anything but a plan that the engine made and kept.
 *
 * What a task asks is in the question of Guardian, which is written from the stored plan and from nothing that a model wrote.
 */
import { win32 } from 'node:path';
import { z } from 'zod';
import type { CommandResult } from '@shared/cards';
import { singleLine } from '@shared/guardian/text';
import {
  RenameRequestSchema,
  RenameSelectionSchema,
  type RenameRequest,
} from '@shared/hive/tools/fileRename';
import type { AnyCommandModule, RunContext } from '../../../commands/types';
import { statusCard } from '../../../commands/lib/status';
import { STRATEGIES, STRATEGY_WORDS, type Strategy } from './changes/organize';
import {
  appliedCard,
  heldCard,
  leftWords,
  planLines,
  planRefusalCard,
  renameLines,
  stepWords,
  taskQuestionWords,
} from './changes/present';
import type { FilePlan, PlanKind } from './changes/types';
import { hiddenModule } from '../hidden';
import type { UserFolder } from '../ports';
import type { FileChangesService } from '../services';
import { defineTool, type HiveTool, type ToolContext } from '../types';
import { asUserFolder, folderNamed } from '../userFolders';
import type { FileWorkTools } from './tools';

const FOLDERS = ['documents', 'desktop', 'downloads', 'pictures'] as const;
/** What a model is shown of a plan, in characters: counts, a sample of the names, and the id that applies it. */
const OBSERVATION_CHARS = 3000;
/** The owner of the plans of a call that does not say which task it is: none is made by one, since the executor always says. */
const NO_TASK = 'task';

/** What a model is told of a plan that takes only the first files: a sorting can be done again for the rest, a renaming done again would rename the same files twice. */
const CAPPED: Readonly<Record<PlanKind, string>> = {
  organize: 'This is only the first part of the folder: sort it again after this one for the rest.',
  rename:
    'This is only the first part of the files: doing the same steps again would change the names that this changes once more.',
};

/** The answer to a plan whose steps do not fit in the question that the user is asked. */
const TOO_LONG_TO_ASK =
  'The question that the user is asked shows every step of a renaming, and these steps do not fit in it. Use fewer steps or shorter words, or rename the files from the bar, where the preview shows all of them.';

const organizeArgs = z
  .object({
    folder: z.enum(FOLDERS),
    strategy: z.enum(STRATEGIES),
  })
  .strict();

const renameArgs = z
  .object({
    folder: z.enum(FOLDERS),
    selection: RenameSelectionSchema,
    steps: RenameRequestSchema.shape.steps,
  })
  .strict();

const applyArgs = z.object({ planId: z.string().min(1).max(100) }).strict();

/** What the commands that the tools run are given: the request, who owns the plan, and whether the task is private (asked when the command runs). */
interface PlanSlots<R> {
  request: R;
  owner: string;
  isPrivate: () => boolean;
}
interface ApplySlots {
  planId: string;
  owner: string;
  isPrivate: () => boolean;
}

/** A call that does not say whether its task is private is one of no private task. */
const privacyOf = (ctx: ToolContext): (() => boolean) => ctx.isPrivate ?? (() => false);

/** The plan as a model is told it: what it comes to, what it leaves, the id that applies it, and the first names. Nothing has been changed, and it says so. */
function planCards(ctx: RunContext, plan: FilePlan): CommandResult['cards'] {
  const rootName = win32.basename(plan.root);
  const left = leftWords(plan.skippedCount, plan.kind);
  if (plan.moves.length === 0) {
    const nothing =
      left === ''
        ? `No file in ${rootName} may be changed this way. Nothing was changed.`
        : `Left where they are: ${left}. Nothing was changed.`;
    return [
      statusCard(ctx, {
        tone: 'neutral',
        icon: 'check',
        title: plan.kind === 'rename' ? 'There is nothing to rename' : 'There is nothing to sort',
        detail:
          plan.kind === 'rename' && plan.capped
            ? `${rootName} has more files than one plan looks at, and none that was looked at may be changed: name a kind or an extension of file to look at fewer. Nothing was changed.`
            : nothing,
      }),
    ];
  }
  const what =
    plan.kind === 'rename'
      ? `A plan that gives ${String(plan.moves.length)} files in ${rootName} other names`
      : `A plan that moves ${String(plan.moves.length)} files into ${String(plan.folders.length)} folders of ${rootName} ${plan.strategy}`;
  const detail = [
    `Plan id: ${plan.id}. Nothing has been changed yet.`,
    left === '' ? '' : `Left where they are: ${left}.`,
    plan.capped ? CAPPED[plan.kind] : '',
    'To do it, call apply_file_plan with this plan id: the user is asked first, and sees what it comes to.',
  ]
    .filter((part) => part !== '')
    .join(' ');
  return [
    statusCard(ctx, { tone: 'neutral', icon: 'app', title: what, detail }),
    {
      kind: 'text',
      id: ctx.newId(),
      createdAt: ctx.now.getTime(),
      markdown: plan.kind === 'rename' ? renameLines(plan) : planLines(plan),
    },
  ];
}

export function createFileChangeTools(
  changes: FileChangesService | undefined,
  folders: () => readonly (string | UserFolder)[],
): FileWorkTools {
  const rootOf = (folder: string): string | undefined =>
    folderNamed(folders().map(asUserFolder), folder)?.path;

  const planOrganize = defineTool({
    name: 'plan_organize_files',
    description:
      'Make a plan that sorts the files that lie directly in one of the user\'s folders (documents, desktop, downloads, pictures) into folders of that folder: by kind of file ("kind"), by month of the day that they were last changed ("month"), both ("kind-and-month"), or by the rules that the user wrote for Downloads ("rules"). It changes nothing: it returns a plan id, how many files would go into which folders, a few of the names, and what would be left where it is. To do it, call apply_file_plan with the plan id: the user is asked first. Tell the user what the plan comes to.',
    args: organizeArgs,
    plan: (args, ctx) => {
      const where = rootOf(args.folder);
      return {
        ok: true,
        command: 'tools-plan-organize-files',
        slots: {
          request: { folder: args.folder, strategy: args.strategy },
          owner: ctx.taskId ?? NO_TASK,
          isPrivate: privacyOf(ctx),
        } satisfies PlanSlots<{ folder: string; strategy: Strategy }>,
        gate: {
          kind: 'file.list',
          summary: singleLine(
            `Look at the files of ${args.folder} to plan sorting them ${STRATEGY_WORDS[args.strategy]}`,
            280,
          ),
          audit: 'Plan the sorting of a folder',
          ...(where === undefined ? {} : { target: { path: where } }),
        },
        observationChars: OBSERVATION_CHARS,
      };
    },
  });

  const planRename = defineTool({
    name: 'plan_rename_files',
    description:
      'Make a plan that gives many files of one of the user\'s folders (documents, desktop, downloads, pictures) other names. "selection" says which: "kinds" (document, spreadsheet, presentation, image, video, audio, archive, installer), "extensions" (without the dot, in lower case) and "words" that a name holds; all three empty is every file. "steps" are done in the order that they are given: replace {find, with} (with "" takes the text out), prefix {text}, suffix {text} (before the extension), number {start, digits, name (or null), order: "name" or "date"} (at most one), case {to: "lower", "upper" or "title"}, spaces {to: "underscore", "hyphen" or "none"}, date {at: "start" or "end"}. The ending of a name (.pdf) never changes but in case, nothing is replaced, and what Windows keeps out of sight is left. It changes nothing: it returns a plan id, the first old and new names, and what would be left. To do it, call apply_file_plan with the plan id: the user is asked first.',
    args: renameArgs,
    plan: (args, ctx) => {
      const where = rootOf(args.folder);
      return {
        ok: true,
        command: 'tools-plan-rename-files',
        slots: {
          request: { folder: args.folder, selection: args.selection, steps: args.steps },
          owner: ctx.taskId ?? NO_TASK,
          isPrivate: privacyOf(ctx),
        } satisfies PlanSlots<RenameRequest>,
        gate: {
          kind: 'file.list',
          // The steps are the ones of the schema: the words that they carry are the user's to see in the question that comes with the plan, and the log has none of them.
          summary: singleLine(
            `Look at the files of ${args.folder} to plan giving them other names: ${args.steps
              .map((step) => stepWords(step, (text) => `"${text}"`))
              .join('; then ')}`,
            280,
          ),
          audit: 'Plan the renaming of files',
          ...(where === undefined ? {} : { target: { path: where } }),
        },
        observationChars: OBSERVATION_CHARS,
      };
    },
  });

  const applyPlan = defineTool({
    name: 'apply_file_plan',
    description:
      'Do a plan that plan_organize_files or plan_rename_files made, by its plan id, once. The user is asked first, with what the plan comes to written from the plan itself (not from anything you say), and can say no. It moves the files into folders, or gives them other names, and never replaces or deletes a file; saying "undo the sorting" or "undo the renaming" puts them back. A plan lasts ten minutes and is for the task that made it.',
    args: applyArgs,
    plan: (args, ctx) => {
      const owner = ctx.taskId ?? NO_TASK;
      const stored = changes?.peek(args.planId, owner) ?? null;
      if (stored === null) {
        return {
          ok: false,
          message:
            'There is no such plan: it was never made by this task, it was used already, or it is more than ten minutes old. Make the plan again.',
        };
      }
      const question = taskQuestionWords(stored);
      if (question === null) {
        return { ok: false, message: TOO_LONG_TO_ASK };
      }
      return {
        ok: true,
        command: 'tools-apply-file-plan',
        slots: { planId: args.planId, owner, isPrivate: privacyOf(ctx) } satisfies ApplySlots,
        gate: {
          kind: 'file.move',
          summary: question.summary,
          detail: question.detail,
          // The question shows all of the steps of a renaming, or the step is not asked about: a cut in the middle could hide one.
          detailIsWhole: true,
          audit: stored.kind === 'rename' ? 'Rename files in a folder' : 'Sort files into folders',
          target: { path: stored.root },
        },
      };
    },
  });

  const unavailable = (ctx: RunContext): CommandResult | null => {
    const service = ctx.services.tools?.changes;
    if (service === undefined) return { cards: [heldCard(ctx, 'off')], failed: true };
    const held = service.unavailable();
    return held === null ? null : { cards: [heldCard(ctx, held)], failed: true };
  };

  const modules: AnyCommandModule[] = [
    hiddenModule(
      'tools-plan-organize-files',
      121,
      'Plan the sorting of a folder',
      async (slots, ctx): Promise<CommandResult> => {
        const refused = unavailable(ctx);
        const service = ctx.services.tools?.changes;
        if (refused !== null || service === undefined) {
          return refused ?? { cards: [heldCard(ctx, 'off')], failed: true };
        }
        const { request, owner, isPrivate } = slots as PlanSlots<{
          folder: string;
          strategy: Strategy;
        }>;
        const planned = await service.plan(request, owner, ctx.signal, {
          privateTask: isPrivate(),
        });
        if (!planned.ok) {
          return { cards: [planRefusalCard(ctx, planned, service.folders())], failed: true };
        }
        return { cards: planCards(ctx, planned.plan) };
      },
    ),
    hiddenModule(
      'tools-plan-rename-files',
      122,
      'Plan the renaming of files',
      async (slots, ctx): Promise<CommandResult> => {
        const refused = unavailable(ctx);
        const service = ctx.services.tools?.changes;
        if (refused !== null || service === undefined) {
          return refused ?? { cards: [heldCard(ctx, 'off')], failed: true };
        }
        const { request, owner, isPrivate } = slots as PlanSlots<RenameRequest>;
        const planned = await service.planRename(request, owner, ctx.signal, {
          privateTask: isPrivate(),
        });
        if (!planned.ok) {
          return { cards: [planRefusalCard(ctx, planned, service.folders())], failed: true };
        }
        // A plan whose steps the user could not be shown whole is one that a task cannot do: it is said now, so that fewer or shorter steps are tried.
        if (taskQuestionWords(planned.plan) === null) {
          return {
            cards: [
              statusCard(ctx, {
                tone: 'warning',
                icon: 'warning',
                title: 'These steps are too long to ask about',
                detail: `${TOO_LONG_TO_ASK} Nothing was changed.`,
              }),
            ],
            failed: true,
          };
        }
        return { cards: planCards(ctx, planned.plan) };
      },
    ),
    hiddenModule(
      'tools-apply-file-plan',
      123,
      'Do a plan for changing files',
      async (slots, ctx): Promise<CommandResult> => {
        const refused = unavailable(ctx);
        const service = ctx.services.tools?.changes;
        if (refused !== null || service === undefined) {
          return refused ?? { cards: [heldCard(ctx, 'off')], failed: true };
        }
        const { planId, owner, isPrivate } = slots as ApplySlots;
        // What the plan is for is read before it is claimed: the claim takes it out of the store.
        const stored = service.peek(planId, owner);
        const outcome = await service.apply(planId, owner, ctx.signal, {
          privateTask: isPrivate(),
        });
        const card = appliedCard(
          ctx,
          outcome,
          stored?.moves.length ?? 0,
          stored?.kind ?? 'organize',
        );
        // A step that did not do all of it did not work: the task and the log do not call it done, and the task shows what the card says.
        const whole =
          outcome.ok &&
          outcome.moved > 0 &&
          outcome.failed === 0 &&
          outcome.shut === undefined &&
          outcome.stoppedBy === null;
        return { cards: [card], ...(whole ? {} : { failed: true }) };
      },
    ),
  ];

  return { tools: [planOrganize, planRename, applyPlan] as HiveTool[], modules };
}
