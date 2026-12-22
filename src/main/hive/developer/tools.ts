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
import { parseRelative } from '@shared/hive/developer/paths';
import { singleLine, stripHidden } from '@shared/guardian/text';
import { sizeText } from '@shared/hive/tools/fileQuery';
import { statusCard } from '../../commands/lib/status';
import type { AnyCommandModule, RunContext } from '../../commands/types';
import { hideSensitive } from '../../guardian/mask';
import type { ToolFamily } from '../tools/family';
import { hiddenModule } from '../tools/hidden';
import { defineTool, type HiveTool, type ToolPlan } from '../tools/types';
import type { ListResult, ProjectReader, ProjectReason, ReadResult, SearchResult } from './project';

export const PROJECT_TOOL_NAMES = ['project_list', 'project_read', 'project_search'] as const;

export const NOT_ON_MESSAGE =
  'Reading a project folder is switched off. The user can switch it on and choose the folder in Settings > AI.';
const CHANGED_MESSAGE =
  'The project folder was switched off or changed, or looking at files was switched off, while this step was waiting, so nothing was read.';

/** What the model is shown of a list, a file or a search: the reader keeps its answer within this (see `ProjectLimits.chars`). */
const OBSERVATION_CHARS = 12_000;

/** A request that is about the project of the user, which the Queen takes as a task though it does not begin with a verb. */
const ABOUT_THE_PROJECT =
  /\b(?:my|the|this|our)\s+(?:project|repo(?:sitory)?|code\s?base|source\s+code)\b/i;

/**
 * A file search that names the project as the place to look ("find files in my project", "search the repo for TODO", "my project files"). The command that finds files is sure of such words and
 * searches the folders of the user, so the Queen claims them while the project folder is read. A project that is not code (a "project plan") stays with the command.
 */
const SEARCHES_THE_PROJECT =
  /\b(?:in|inside|within|under|across|through|search|grep)\s+(?:my|the|this|our)\s+(?:project|repo(?:sitory)?|code\s?base|source\s+code)\b(?!\s+(?:management|manager|plan|planning|report|proposal|meeting|budget|timeline|deadline)\b)|\b(?:my|the|this|our)\s+(?:project|repo(?:sitory)?|code\s?base)(?:'s\b|\s+(?:files?|folders?|code|sources?)\b)/i;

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
      return 'That changed while it was read, so nothing of it was given. Ask again.';
    case 'unreadable':
      return 'That could not be read (it may be in use, or need more rights).';
    case 'stopped':
      return 'The task was stopped.';
    case 'timeout':
      return 'It took too long, so it was given up. Ask for a smaller part of the project.';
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

const At = z.object({ root: z.string().min(1), at: z.array(z.string()) });
const ListSlots = At.extend({ depth: z.number().int() }).strict();
const ReadSlots = At.extend({ from: z.number().int(), lines: z.number().int() }).strict();
const SearchSlots = At.extend({ words: z.string() }).strict();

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

export function createDeveloperTools(deps: DeveloperToolsDeps): ToolFamily {
  const on = (): boolean => deps.enabled() && deps.folder() !== '';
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
  ];

  return {
    id: 'developer',
    tools: [list, read, search] as HiveTool[],
    modules,
    visible: on,
    takes: (text) => on() && ABOUT_THE_PROJECT.test(text),
    claims: (text, commandId) =>
      on() && commandId === 'search-files' && SEARCHES_THE_PROJECT.test(text),
  };
}
