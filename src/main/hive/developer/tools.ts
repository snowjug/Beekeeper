/**
 * The tools of the project folder (AG-07): list it, read a file of it, look for words in it. The reading is `project.ts`, which holds to what may be read; these are what a model may ask for, what
 * Guardian is asked before it happens and how what was found is told. Nothing is changed or run. Each step is a look at files (`file.list`, `file.read`), which needs the permission to look at files,
 * and what was read is private: the request is asked about from then on (`CommandResult.sensitive`).
 *
 * A step is bound to the folder that was chosen when it was planned: a switch that is turned off or a folder that is changed while the step waits, or while it reads, ends it with nothing read.
 */
import { win32 } from 'node:path';
import { z } from 'zod';
import type { CommandResult, TextCard } from '@shared/cards';
import {
  CREATE_LIMITS,
  EDIT_LIMITS,
  canRunAsProgram,
  linesProblem,
  previewOf,
  textLines,
} from '@shared/hive/developer/edit';
import { parseRelative } from '@shared/hive/developer/paths';
import { singleLine, stripHidden } from '@shared/guardian/text';
import { sizeText } from '@shared/hive/tools/fileQuery';
import { statusCard } from '../../commands/lib/status';
import { maskQuotes } from '../../commands/lib/thisPc';
import type { AnyCommandModule, RunContext } from '../../commands/types';
import { hasHiddenLabel, hideLines, hideSensitive } from '../../guardian/mask';
import { previewWidth, WRITE_PREVIEW_LINES } from '../../workflows/confirmation';
import type { ToolFamily } from '../tools/family';
import { hiddenModule } from '../tools/hidden';
import { defineTool, type HiveTool, type ToolPlan } from '../tools/types';
import type {
  ChangeResult,
  LastLook,
  ListResult,
  ProjectReader,
  ProjectReason,
  ReadResult,
  SearchResult,
} from './project';
import {
  readable,
  RUN_KEPT_BYTES,
  RUN_SHOWN_CHARS,
  RUN_TIMEOUT_MS,
  tailOf,
  type CommandRunner,
  type RunResult,
} from './run';

export const PROJECT_TOOL_NAMES = ['project_list', 'project_read', 'project_search'] as const;
/** The tools that change a file of the project (AG-07b): the Queen's alone, and only while the user lets tasks change the folder. */
export const PROJECT_EDIT_TOOL_NAMES = ['project_edit', 'project_create'] as const;
/** The tool that runs the test command of the project (AG-07c): the Queen's alone, and only while the user gave one. */
export const PROJECT_TEST_TOOL = 'project_test';

export const NOT_ON_MESSAGE =
  'Reading a project folder is switched off. The user can switch it on and choose the folder in Settings > AI.';
export const NOT_EDITABLE_MESSAGE =
  'Changing files of the project is switched off. The user can switch it on in Settings > AI.';
export const NO_TEST_COMMAND_MESSAGE =
  'No test command is set for the project. The user can type one in Settings > AI, under the project folder.';
const CHANGED_MESSAGE =
  'The project folder was switched off or changed, or looking at files was switched off, while this step was waiting, so nothing was read.';
const CHANGE_OFF_MESSAGE =
  'The project folder, or changing files of it, was switched off or changed while this step was waiting, so nothing was changed.';
const RUN_OFF_MESSAGE =
  'The project folder or its test command was switched off or changed, or read-only mode was switched on, while this step was waiting, so nothing was run.';
const RUN_UNREAD_MESSAGE =
  'The test command ran, but reading the project was switched off (or the folder changed) meanwhile, so nothing of what it wrote is given.';
const RUN_ENDED_MESSAGE =
  'Read-only mode was switched on while the test command ran, so it was stopped. It may have done part of its work.';
const RUN_TAKEN_MESSAGE =
  'Reading the project, its folder or its test command was switched off or changed while the test command ran, so it was stopped. It may have done part of its work.';

/** The most lines of what a command wrote that are shown: each is looked at with the lines around it for a number that runs over them. */
const SHOWN_LINES = 500;

/** The end of what a command wrote, as it is told: with what is hidden from tasks hidden while the user asked for that, also where a number runs over lines. */
function shownOutput(output: string, hiding: boolean): { text: string; cut: boolean } {
  const lines = readable(output).split('\n').map(stripHidden);
  const from = Math.max(0, lines.length - SHOWN_LINES);
  const recent = hiding ? hideLines(lines, from) : lines.slice(from);
  const tail = tailOf(recent.join('\n'), RUN_SHOWN_CHARS);
  return { text: tail.text, cut: tail.cut || lines.length > SHOWN_LINES };
}

/** The most files that a question about a run lists, of those that its task changed. */
const LISTED_CHANGES = 90;
/** The tasks whose changes are remembered for that question: the last ones. */
const REMEMBERED_TASKS = 20;

/** What the model is shown of a list, a file or a search: the reader keeps its answer within this (see `ProjectLimits.chars`). */
const OBSERVATION_CHARS = 12_000;

/** A request that is about the project of the user, which the Queen takes as a task though it does not begin with a verb. */
const ABOUT_THE_PROJECT =
  /\b(?:my|the|this|our)\s+(?:project|repo(?:sitory)?|code\s?base|source\s+code)\b/i;
/** A request to run the tests, which the Queen takes while there is a test command. */
const RUNS_THE_TESTS =
  /\b(?:run|rerun|re-run|execute)\s+(?:(?:all|my|the|our|those|these)\s+)*(?:unit\s+)?tests\b/i;

/**
 * A file search that names the project as the place to look ("find files in my project", "search the repo for TODO", "my project files"). The command that finds files is sure of such words and
 * searches the folders of the user, so the Queen claims them while the project folder is read. A project that is not code (a "project plan") stays with the command.
 */
const SEARCHES_THE_PROJECT =
  /\b(?:in|inside|within|under|across|through|search|grep)\s+(?:my|the|this|our)\s+(?:project|repo(?:sitory)?|code\s?base|source\s+code)\b(?!\s+(?:management|manager|plan|planning|report|proposal|meeting|budget|timeline|deadline)\b)|\b(?:my|the|this|our)\s+(?:project|repo(?:sitory)?|code\s?base)(?:'s\b|\s+(?:files?|folders?|code|sources?)\b)/i;
/** A request that is said to be a search of the web (at its start, or "online" at its end), which stays the command's: a word such as "google" may also be what is looked for in the project. */
const SAYS_ONLINE =
  /^\W*(?:please\s+)?(?:google\b|bing\b|(?:search|look\s+up)\s+(?:on\s+)?(?:the\s+)?(?:web|internet|google|bing|online)\b)|\b(?:online|on\s+the\s+(?:web|internet))\W*$/i;
/** The commands that are sure of a search that names the project, and would look elsewhere: the folders of the user, or the web. */
const LOOKS_ELSEWHERE: ReadonlySet<string> = new Set(['search-files', 'web-search']);

export interface DeveloperToolsDeps {
  reader: ProjectReader;
  /** The switch of the settings, asked at every look-up. */
  enabled: () => boolean;
  /** The folder that the user chose, '' for none. */
  folder: () => string;
  /** The switch of Guardian: passwords and keys hidden from what a model reads. */
  hide: () => boolean;
  /** Whether Guardian still lets files be looked at, asked again before what a step read is given: the question of the step was answered before the read began. */
  permitted: () => boolean;
  /** The switch that lets tasks change files of the folder. */
  editable: () => boolean;
  /** Read-only mode of Guardian, asked again at the moment that a change is put in place. */
  readOnly: () => boolean;
  /** What runs the test command (AG-07c). Without it there is no `project_test`. */
  runner?: CommandRunner;
  /** The test command that the user wrote, '' for none. */
  testCommand?: () => string;
  /** Tells of every change of a setting, at once: what ends a run under way, though what was switched off is switched on again a moment later. */
  changes?: (listener: () => void) => () => void;
}

/** Why something was not read, in words of ours: nothing of what was found is in them. */
export function describeRefusal(reason: ProjectReason): string {
  switch (reason) {
    case 'folder-name':
    case 'too-broad':
      return 'The project folder cannot be used: choose a folder of your project, not a drive, a profile or a system folder.';
    case 'not-local':
      return 'The project folder is not on a drive of this PC.';
    case 'protected':
      return 'The project folder cannot be used: it is, holds or lies in a place that Beekeeper keeps agents out of.';
    case 'link':
      return 'That is reached through a link (a junction, a symbolic link or a substituted drive), which is not followed.';
    case 'missing':
      return 'There is nothing of that name in the project.';
    case 'not-a-folder':
      return 'That is not a folder.';
    case 'not-a-file':
      return 'That is not a file.';
    case 'secret':
      return 'That file is not read: by its name it holds passwords or keys.';
    case 'skipped':
      return 'That folder is not read: it holds what is installed, built or kept by a version control, or keys.';
    case 'hidden':
      return 'That is kept out of sight by Windows, so it is not read.';
    case 'not-here':
      return 'That file is not on this PC (it is kept in the cloud), so it is not read.';
    case 'hard-link':
      return 'That file has another name elsewhere, so it is not read.';
    case 'too-large':
      return 'That file is too large to be read (over 512 KB).';
    case 'binary':
      return 'That file is not text.';
    case 'changed':
      return 'That changed meanwhile, so nothing of it was given or changed. Ask again.';
    case 'unreadable':
      return 'That could not be read (it may be in use, or need more rights).';
    case 'stopped':
      return 'The task was stopped.';
    case 'timeout':
      return 'It took too long, so it was given up. Ask for a smaller part of the project.';
    case 'no-such-lines':
      return 'Those lines are not in the file as they are: read it again, and give whole lines exactly as they are written.';
    case 'many-places':
      return 'Those lines are in the file in more than one place: give more of the lines around them.';
    case 'exists':
      return 'There is a file of that name already: change it with project_edit.';
    case 'not-utf8':
      return 'That file is not UTF-8 text, so it is not changed.';
    case 'unwritable':
      return 'That could not be written: it may be read-only, or in use.';
    case 'stranded':
      return 'The file could not be changed, and Windows left it under another name beside it, which begins with .bk-old- and ends with .tmp: rename that file back, it holds the text as it was.';
    case 'conflict':
      return 'Another program wrote to that file while it was being changed, so the change was not made. What that program wrote is kept beside it, in a file whose name begins with .bk- and ends with .tmp: tell the user.';
    case 'unchecked':
      return 'A new file was made, but it could not be checked and could not be moved aside, so it may not hold what was asked. Tell the user to open it and see before using it.';
    case 'scratch':
      return 'That is a file that Beekeeper keeps while it changes another, so it is not read.';
    case 'not-allowed':
      return 'Changing the project was not allowed any more when it came to it (a switch, the folder or read-only mode), so nothing was changed.';
  }
}

const relative = z.string().max(240);

const listArgs = z
  .object({ path: relative.optional(), depth: z.number().int().min(1).max(4).optional() })
  .strict();
const readArgs = z
  .object({
    path: relative.min(1),
    from: z.number().int().min(1).max(1_000_000).optional(),
    lines: z.number().int().min(1).max(400).optional(),
  })
  .strict();
const searchArgs = z
  .object({ text: z.string().min(2).max(120), path: relative.optional() })
  .strict();
const editArgs = z
  .object({ path: relative.min(1), old: z.string().min(1).max(4_000), new: z.string().max(4_000) })
  .strict();
const createArgs = z.object({ path: relative.min(1), content: z.string().max(8_000) }).strict();

const At = z.object({ root: z.string().min(1), at: z.array(z.string()) });
const ListSlots = At.extend({ depth: z.number().int() }).strict();
const ReadSlots = At.extend({ from: z.number().int(), lines: z.number().int() }).strict();
const SearchSlots = At.extend({ words: z.string() }).strict();
const EditSlots = At.extend({
  removed: z.array(z.string()),
  added: z.array(z.string()),
  task: z.string(),
}).strict();
const CreateSlots = At.extend({ lines: z.array(z.string()), task: z.string() }).strict();
const TestSlots = z.object({ root: z.string().min(1), command: z.string().min(1) }).strict();

/** Why what a task wants written cannot be, in words for the model, or null: too long to show whole, a character that is not seen, or a label that stands for a hidden value. */
function writeProblem(
  removed: readonly string[],
  added: readonly string[],
  limits: { lines: number; chars: number },
): string | null {
  const problem = linesProblem(removed, limits) ?? linesProblem(added, limits);
  if (problem !== null) return problem;
  if (added.some(hasHiddenLabel)) {
    return 'The new lines hold a label that stands for a hidden value, which would be written in its place: leave those lines as they are.';
  }
  if (previewWidth(previewOf(removed, added)) > WRITE_PREVIEW_LINES) {
    return 'That is more than the question can show whole: make the change in smaller steps.';
  }
  return null;
}

function textOf(ctx: RunContext, markdown: string): TextCard {
  return { kind: 'text', id: ctx.newId(), createdAt: ctx.now.getTime(), markdown };
}

const nameOfProject = (root: string): string => win32.basename(root);

function renderList(root: string, at: string[], result: Extract<ListResult, { ok: true }>): string {
  const title = `Project ${nameOfProject(root)}${at.length === 0 ? '' : `, folder ${at.join('\\')}`}:`;
  const rows = result.entries.map((entry) =>
    entry.folder ? `${entry.path}\\` : `${entry.path} (${sizeText(entry.size)})`,
  );
  const more = result.more ? ['(There is more than is shown: ask for a folder of it.)'] : [];
  const left =
    result.left === 0
      ? []
      : [
          `(${result.left} item${result.left === 1 ? ' is' : 's are'} left out: secrets, links, what is installed or built, and what Windows keeps out of sight.)`,
        ];
  const body = rows.length === 0 ? ['There is nothing to read here.'] : rows;
  return [title, ...body, ...more, ...left].join('\n');
}

function renderRead(result: Extract<ReadResult, { ok: true }>): string {
  const { path, from, lines, total, more } = result;
  if (lines.length === 0) return `${path} has ${total} line${total === 1 ? '' : 's'}.`;
  const to = from + lines.length - 1;
  const rows = lines.map((line, at) => `${from + at}| ${line}`);
  const next = more ? [`(The file goes on: ask from line ${to + 1}.)`] : [];
  return [`${path}, lines ${from}-${to} of ${total}:`, ...rows, ...next].join('\n');
}

function renderSearch(
  root: string,
  words: string,
  result: Extract<SearchResult, { ok: true }>,
): string {
  const asked = singleLine(words, 120);
  const more = result.more ? ['(There is more: ask for a folder of it, or for other words.)'] : [];
  const unread =
    result.unread === 0
      ? []
      : [
          `(${result.unread} file${result.unread === 1 ? '' : 's'} could not be searched: ${result.unread === 1 ? 'it is' : 'they are'} too large, or in use, or ${result.unread === 1 ? 'it' : 'they'} changed.)`,
        ];
  if (result.matches.length === 0) {
    return [`Nothing in the project has "${asked}".`, ...more, ...unread].join('\n');
  }
  const rows = result.matches.map((match) => `${match.path}:${match.line}: ${match.text.trim()}`);
  return [`"${asked}" in project ${nameOfProject(root)}:`, ...rows, ...more, ...unread].join('\n');
}

/** Why a command that was to run did not, or was not heard of again. */
const NOT_RUN: Readonly<Record<'busy' | 'not-started' | 'stopped', string>> = {
  busy: 'A run of the test command is under way already.',
  'not-started':
    'The command could not be started so that everything it starts can be ended, so it was not run.',
  stopped: 'The run was stopped.',
};

type Ran = Extract<RunResult, { ok: true }>;

const ranAs = (result: Ran): string =>
  result.timedOut
    ? `ended after ${RUN_TIMEOUT_MS / 60_000} minutes`
    : result.code === 0
      ? 'passed'
      : `failed, exit status ${result.code ?? 'unknown'}`;

/** How a run ended and the end of what it wrote, between marks that nothing in it can close. */
function renderRun(command: string, result: Ran, written: string, cut: boolean): string {
  const ended = result.timedOut
    ? `did not end in ${RUN_TIMEOUT_MS / 60_000} minutes and was ended`
    : result.code === 0
      ? 'passed (exit status 0)'
      : `failed (exit status ${result.code ?? 'unknown'})`;
  const ticks = Math.max(2, ...[...written.matchAll(/`+/g)].map((run) => run[0].length)) + 1;
  const fence = '`'.repeat(ticks);
  return [
    `The test command "${singleLine(command, 200)}" ${ended}.`,
    ...(cut ? ['(The beginning of what it wrote is left out.)'] : []),
    written === '' ? 'It wrote nothing.' : [fence, written, fence].join('\n'),
  ].join('\n');
}

export function createDeveloperTools(deps: DeveloperToolsDeps): ToolFamily {
  const on = (): boolean => deps.enabled() && deps.folder() !== '';
  const testCommand = (): string => deps.testCommand?.().trim() ?? '';
  const testable = (): boolean => deps.runner !== undefined && testCommand() !== '';
  /** The files that each of the last tasks changed, so that the question about a run of theirs lists them. */
  const changedBy = new Map<string, Set<string>>();
  const remember = (task: string, path: string): void => {
    const files = changedBy.get(task) ?? new Set<string>();
    files.add(path);
    changedBy.delete(task);
    changedBy.set(task, files);
    const oldest = changedBy.keys().next();
    if (changedBy.size > REMEMBERED_TASKS && !oldest.done) changedBy.delete(oldest.value);
  };
  /** Whether the step may still be done: of the folder that was chosen when it was planned, with files still looked at. */
  const still = (root: string): boolean => on() && deps.folder() === root && deps.permitted();
  /**
   * What the text of a file is read and searched as, before it is cut into lines: what a reader does not see is taken out (it would hide a label from the masking, and let a search tell what the masking
   * hid), and passwords and keys are masked when the user asked for that. The line breaks stay, so that the numbers of the lines do.
   */
  const hide = (): ((text: string) => string) =>
    deps.hide()
      ? (text) => hideSensitive(stripHidden(text), { keepLines: true }).text
      : (text) => stripHidden(text);

  /** The plan of a step on what is at `path`: the question, in words that the code wrote, and the module that does it. */
  const planOf = (
    path: string,
    step: {
      command: string;
      kind: 'file.list' | 'file.read';
      summary: (project: string) => string;
      audit: string;
      slots: (root: string, at: string[]) => object;
    },
  ): ToolPlan => {
    const root = deps.folder();
    if (!on()) return { ok: false, message: NOT_ON_MESSAGE };
    const parsed = parseRelative(path);
    if (!parsed.ok) return { ok: false, message: parsed.message };
    const project = nameOfProject(root);
    const where = parsed.segments.join('\\');
    return {
      ok: true,
      command: step.command,
      slots: step.slots(root, parsed.segments),
      gate: {
        kind: step.kind,
        summary: singleLine(step.summary(project), 200),
        detail: where === '' ? `In ${project}` : `In ${project}: ${where}`,
        // The log says what kind of step it was: the names of the project and of its files are the user's and stay out of it.
        audit: step.audit,
        target: { path: win32.join(root, ...parsed.segments) },
      },
      observationChars: OBSERVATION_CHARS,
      reads: 'file',
    };
  };

  const list = defineTool({
    name: 'project_list',
    description:
      'List the files and folders of the project folder that the user chose (a path inside it, "" for all of it), with the size of each file. Folders of installed and built files, and files that hold keys or passwords, are left out.',
    args: listArgs,
    plan: ({ path = '', depth = 2 }) =>
      planOf(path, {
        command: 'developer-list',
        kind: 'file.list',
        summary: (project) => `List files of your project ${project}`,
        audit: 'List the files of the project',
        slots: (root, at) => ({ root, at, depth }),
      }),
  });

  const read = defineTool({
    name: 'project_read',
    description:
      'Read one text file of the project folder (its path inside the project, such as src\\main.ts), with the numbers of its lines. A long file is given in parts: say from which line.',
    args: readArgs,
    plan: ({ path, from = 1, lines = 400 }) =>
      planOf(path, {
        command: 'developer-read',
        kind: 'file.read',
        summary: (project) => `Read a file of your project ${project}`,
        audit: 'Read a file of the project',
        slots: (root, at) => ({ root, at, from, lines }),
      }),
  });

  const search = defineTool({
    name: 'project_search',
    description:
      'Find the lines of the project folder that hold some words (as written, not a pattern, in any capitals), with the file and the number of the line. Give a path inside the project to look only there.',
    args: searchArgs,
    plan: ({ text, path = '' }) =>
      planOf(path, {
        command: 'developer-search',
        kind: 'file.read',
        summary: (project) => `Search your project ${project}`,
        audit: 'Search the project',
        slots: (root, at) => ({ root, at, words: text }),
      }),
  });

  /**
   * The plan of a change of a file: the question shows every line that would be written, the file is named whole in it, and it says when the file is one that can run as a program. The lines
   * are the model's; what they replace is checked in the file when the step is done.
   */
  const changeOf = (
    path: string,
    step: {
      command: string;
      verb: 'Change' | 'Create';
      removed: readonly string[];
      added: readonly string[];
      limits: { lines: number; chars: number };
      slots: (root: string, at: string[]) => object;
    },
  ): ToolPlan => {
    const root = deps.folder();
    if (!on()) return { ok: false, message: NOT_ON_MESSAGE };
    if (!deps.editable()) return { ok: false, message: NOT_EDITABLE_MESSAGE };
    const parsed = parseRelative(path);
    if (!parsed.ok) return { ok: false, message: parsed.message };
    if (parsed.segments.length === 0) return { ok: false, message: describeRefusal('not-a-file') };
    const problem = writeProblem(step.removed, step.added, step.limits);
    if (problem !== null) return { ok: false, message: problem };
    const project = nameOfProject(root);
    const where = parsed.segments.join('\\');
    const preview = previewOf(step.removed, step.added);
    return {
      ok: true,
      command: step.command,
      slots: step.slots(root, parsed.segments),
      gate: {
        kind: 'file.write',
        summary: singleLine(`${step.verb} a file of your project ${project}: ${where}`, 200),
        detail: canRunAsProgram(where)
          ? 'This file can run as a program when the project is built or opened.'
          : `In ${project}: ${where}`,
        ...(preview.length === 0 ? {} : { preview }),
        audit: `${step.verb} a file of the project`,
        target: { path: win32.join(root, ...parsed.segments) },
      },
      observationChars: OBSERVATION_CHARS,
    };
  };

  const edit = defineTool({
    name: 'project_edit',
    description:
      'Change one text file of the project folder: replace the lines of "old", which must be whole lines of the file exactly as they are written (without the numbers) and be in it once, by the lines of "new" ("" takes them out). The user is shown every line and asked each time. At most 40 lines at a time.',
    args: editArgs,
    plan: ({ path, old, new: next }, ctx) => {
      const removed = textLines(old);
      const added = textLines(next);
      if (removed.join('\n') === added.join('\n')) {
        return { ok: false, message: 'Nothing would change: the new lines are the old ones.' };
      }
      return changeOf(path, {
        command: 'developer-edit',
        verb: 'Change',
        removed,
        added,
        limits: EDIT_LIMITS,
        slots: (root, at) => ({ root, at, removed, added, task: ctx.taskId ?? '' }),
      });
    },
  });

  const create = defineTool({
    name: 'project_create',
    description:
      'Make a new text file in a folder of the project folder that exists; a file that is there is never written over. The user is shown every line and asked. At most 80 lines.',
    args: createArgs,
    plan: ({ path, content }, ctx) => {
      const lines = textLines(content);
      if (lines.length === 0) return { ok: false, message: 'Give the lines of the new file.' };
      return changeOf(path, {
        command: 'developer-create',
        verb: 'Create',
        removed: [],
        added: lines,
        limits: CREATE_LIMITS,
        slots: (root, at) => ({ root, at, lines, task: ctx.taskId ?? '' }),
      });
    },
  });

  const test = defineTool({
    name: PROJECT_TEST_TOOL,
    description:
      'Run the command that the user set to test the project (it takes no arguments), and read how it ended and the end of what it wrote. The user is asked each time, and sees the command and the files of the project that this task changed.',
    args: z.object({}).strict(),
    plan: (_args, ctx) => {
      const root = deps.folder();
      if (!on()) return { ok: false, message: NOT_ON_MESSAGE };
      const command = testCommand();
      if (deps.runner === undefined || command === '') {
        return { ok: false, message: NO_TEST_COMMAND_MESSAGE };
      }
      const project = nameOfProject(root);
      const changed = [...(changedBy.get(ctx.taskId ?? '') ?? [])];
      const listed = changed.slice(0, LISTED_CHANGES).map((path) => path.slice(-200));
      return {
        ok: true,
        command: 'developer-test',
        slots: { root, command },
        gate: {
          kind: 'code.run',
          summary: singleLine(`Run the tests of your project ${project}`, 200),
          detail:
            changed.length === 0
              ? 'It runs the code of the project with your rights, as if you typed it in a terminal there.'
              : `This task changed ${changed.length} file${changed.length === 1 ? '' : 's'} of the project, which the command may run. It runs with your rights, as if you typed it in a terminal there.`,
          preview: [
            command,
            ...listed,
            ...(changed.length > listed.length
              ? [`and ${changed.length - listed.length} more`]
              : []),
          ],
          audit: 'Run the tests of the project',
          target: { path: root },
        },
        observationChars: OBSERVATION_CHARS,
        reads: 'file',
      };
    },
  });

  /**
   * One step of the reader: held to the folder that was chosen when it was planned, before the disk is looked at and before what was read is given; what it read is private, and the request is asked
   * about from then on.
   */
  async function step<R extends ListResult | ReadResult | SearchResult>(
    ctx: RunContext,
    root: string,
    work: () => Promise<R>,
    render: (result: Extract<R, { ok: true }>) => string,
    note: string,
  ): Promise<CommandResult> {
    const refused = (message: string): CommandResult => ({
      cards: [statusCard(ctx, { tone: 'warning', icon: 'warning', title: message })],
      failed: true,
    });
    if (!still(root)) return refused(CHANGED_MESSAGE);
    const result = await work();
    if (!still(root)) return refused(CHANGED_MESSAGE);
    if (!result.ok) return refused(describeRefusal(result.reason));
    return {
      cards: [textOf(ctx, render(result as Extract<R, { ok: true }>))],
      sensitive: 'project-files',
      stepNote: note,
    };
  }

  /** One change of a file: done only while the folder, the switches and the permission are still as they were when it was asked about. What was written is told as it was done. */
  async function changeStep(
    ctx: RunContext,
    root: string,
    task: string,
    work: (look: LastLook) => Promise<ChangeResult>,
    done: (path: string) => string,
  ): Promise<CommandResult> {
    const refused = (message: string): CommandResult => ({
      cards: [statusCard(ctx, { tone: 'warning', icon: 'warning', title: message })],
      failed: true,
    });
    if (!still(root) || !deps.editable()) return refused(CHANGE_OFF_MESSAGE);
    const result = await work({
      ...(ctx.beforeHandoff === undefined ? {} : { lastWord: ctx.beforeHandoff }),
      allowed: () => still(root) && deps.editable() && !deps.readOnly(),
    });
    if (!result.ok) return refused(describeRefusal(result.reason));
    remember(task, result.path);
    const left =
      result.left === undefined
        ? ''
        : ` The file from before is still beside it as ${result.left}: it could not be removed, or another program has it open and may still save into it. Tell the user to look at it before deleting it.`;
    return {
      cards: [textOf(ctx, `${done(result.path)}${left}`)],
      sensitive: 'project-files',
      stepNote: result.path,
    };
  }

  /** The test command of the project, run once the user allowed it, while nothing of what they saw changed. What it wrote is data of the project, however it ended. */
  async function testStep(ctx: RunContext, root: string, command: string): Promise<CommandResult> {
    const refused = (message: string): CommandResult => ({
      cards: [statusCard(ctx, { tone: 'warning', icon: 'warning', title: message })],
      failed: true,
    });
    const allowed = (): boolean => still(root) && testCommand() === command && !deps.readOnly();
    const runner = deps.runner;
    if (runner === undefined || !allowed()) return refused(RUN_OFF_MESSAGE);
    const folder = await deps.reader.check(root, ctx.signal);
    if (!folder.ok) return refused(describeRefusal(folder.reason));
    if (ctx.beforeHandoff !== undefined && !(await ctx.beforeHandoff())) {
      return refused(RUN_OFF_MESSAGE);
    }
    // Read-only mode ends the run, as a stop does: the command can change files for as long as it runs. So does taking the project or its command away. Every change of a setting is
    // heard, so that what was taken away and given back a moment later ends it all the same.
    const held = ctx.holdEffect?.(ctx.signal);
    const taken = new AbortController();
    const ended: { by: 'mode' | 'project' | null } = { by: null };
    const unwatch = deps.changes?.(() => {
      if (!still(root) || testCommand() !== command) ended.by = 'project';
      else if (deps.readOnly()) ended.by ??= 'mode';
      if (ended.by !== null) taken.abort();
    });
    let result: RunResult;
    try {
      result = await runner.run({
        command,
        cwd: root,
        signal: AbortSignal.any([held?.signal ?? ctx.signal, taken.signal]),
        timeoutMs: RUN_TIMEOUT_MS,
        maxBytes: RUN_KEPT_BYTES,
        proceed: () => ended.by === null && allowed() && deps.reader.inPlace(root),
      });
    } finally {
      unwatch?.();
      held?.release();
    }
    if (!result.ok) {
      if (result.reason === 'stopped') {
        if (held?.endedByMode() === true || ended.by === 'mode') return refused(RUN_ENDED_MESSAGE);
        if (ended.by === 'project') return refused(RUN_TAKEN_MESSAGE);
      }
      return refused(result.reason === 'held' ? RUN_OFF_MESSAGE : NOT_RUN[result.reason]);
    }
    // What it wrote is of the project: it goes to the model only while the project may still be read.
    if (!still(root) || ended.by === 'project') return refused(RUN_UNREAD_MESSAGE);
    const written = shownOutput(result.output, deps.hide());
    return {
      cards: [textOf(ctx, renderRun(command, result, written.text, written.cut || result.cut))],
      sensitive: 'project-files',
      stepNote: ranAs(result),
    };
  }

  const modules: AnyCommandModule[] = [
    hiddenModule('developer-list', 750, 'List the files of the project', (slots, ctx) => {
      const { root, at, depth } = ListSlots.parse(slots);
      return step(
        ctx,
        root,
        () => deps.reader.list(root, at, depth, ctx.signal),
        (result) => renderList(root, at, result),
        at.join('\\') || nameOfProject(root),
      );
    }),
    hiddenModule('developer-read', 751, 'Read a file of the project', (slots, ctx) => {
      const { root, at, from, lines } = ReadSlots.parse(slots);
      return step(
        ctx,
        root,
        () => deps.reader.read(root, at, from, lines, ctx.signal, hide()),
        renderRead,
        at.join('\\'),
      );
    }),
    hiddenModule('developer-search', 752, 'Search the project', (slots, ctx) => {
      const { root, at, words } = SearchSlots.parse(slots);
      return step(
        ctx,
        root,
        () => deps.reader.search(root, at, words, 40, ctx.signal, hide()),
        (result) => renderSearch(root, words, result),
        at.join('\\') || nameOfProject(root),
      );
    }),
    hiddenModule('developer-edit', 753, 'Change a file of the project', (slots, ctx) => {
      const { root, at, removed, added, task } = EditSlots.parse(slots);
      return changeStep(
        ctx,
        root,
        task,
        (look) => deps.reader.edit(root, at, removed, added, ctx.signal, look),
        (path) => `Changed ${path}: ${removed.length} line(s) out, ${added.length} in.`,
      );
    }),
    hiddenModule('developer-create', 754, 'Create a file of the project', (slots, ctx) => {
      const { root, at, lines, task } = CreateSlots.parse(slots);
      return changeStep(
        ctx,
        root,
        task,
        (look) => deps.reader.create(root, at, lines, ctx.signal, look),
        (path) => `Created ${path} with ${lines.length} line(s).`,
      );
    }),
    hiddenModule('developer-test', 755, 'Run the tests of the project', (slots, ctx) => {
      const { root, command } = TestSlots.parse(slots);
      return testStep(ctx, root, command);
    }),
  ];

  const changing = new Set<string>(PROJECT_EDIT_TOOL_NAMES);

  return {
    id: 'developer',
    tools: [list, read, search, edit, create, test] as HiveTool[],
    modules,
    visible: (tool) =>
      on() &&
      (!changing.has(tool.name) || deps.editable()) &&
      (tool.name !== PROJECT_TEST_TOOL || testable()),
    takes: (text) =>
      on() && (ABOUT_THE_PROJECT.test(text) || (testable() && RUNS_THE_TESTS.test(text))),
    claims: (text, commandId) =>
      on() &&
      ((LOOKS_ELSEWHERE.has(commandId) &&
        // What is in quotes is what is looked for, not where: "search my project for “online”" is not a search of the web.
        !SAYS_ONLINE.test(maskQuotes(text)) &&
        SEARCHES_THE_PROJECT.test(text)) ||
        // "run the tests" is no app to open.
        (testable() && commandId === 'open-app' && RUNS_THE_TESTS.test(text))),
  };
}
