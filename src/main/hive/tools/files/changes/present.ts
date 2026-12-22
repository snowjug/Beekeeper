/**
 * What the user is told about changing files: what would be done (before anything is), what was done, and why nothing was. The words are written here from the plan and the
 * answers of the engine, never from what a task or a page said; a name of a file is shown as a code span, as the search shows it, so that it cannot become a link or a heading.
 */
import type { Card, CardAction, TextCard } from '@shared/cards';
import { RULES_GROUP_TITLE } from '@shared/hive/tools/downloadRules';
import type { RenameStep } from '@shared/hive/tools/fileRename';
import { WAITING_PREFIX } from '@shared/hive/tools/waitingName';
import { statusCard } from '../../../../commands/lib/status';
import type { RunContext } from '../../../../commands/types';
import { codeSpan, shownText } from '../present';
import type { ApplyOutcome, HoldReason, PlanOutcome, UndoOutcome } from './engine';
import { STRATEGY_WORDS, type Strategy } from './organize';
import type { Suggestion } from './suggest';
import type { FolderSurvey, WaySummary } from './survey';
import type { FilePlan, PlanKind, SkipReason } from './types';

const plural = (count: number, one: string, many = `${one}s`): string =>
  `${String(count)} ${count === 1 ? one : many}`;

/** What is not done, and what to do about it, when something holds changes back. */
export function heldCard(ctx: RunContext, held: HoldReason): Card {
  switch (held) {
    case 'off':
      return statusCard(ctx, {
        tone: 'neutral',
        icon: 'settings',
        title: 'Organizing files is off',
        detail:
          'Turn it on in Settings > Tools. It sorts the files of one of your folders into folders of it, or gives them other names, after it has shown you what it would do and you said yes.',
      });
    case 'denied':
      return statusCard(ctx, {
        tone: 'warning',
        icon: 'lock',
        title: 'Using your files is off',
        detail: "You turned off Beekeeper's permission to use files in Settings > Guardian.",
      });
    case 'read-only':
      return statusCard(ctx, {
        tone: 'warning',
        icon: 'lock',
        title: 'Read-only mode is on',
        detail:
          'Nothing is changed while it is on, so no file was moved. You can turn it off in Settings > Guardian.',
      });
  }
}

/** Why there is no plan. `folders` are the names of the folders that can be sorted. */
export function planRefusalCard(
  ctx: RunContext,
  outcome: Extract<PlanOutcome, { ok: false }>,
  folders: readonly string[],
): Card {
  switch (outcome.reason) {
    case 'held':
      return heldCard(ctx, outcome.held ?? 'off');
    case 'bad-request':
      return statusCard(ctx, {
        tone: 'warning',
        icon: 'warning',
        title: 'I could not make sense of that',
        detail:
          'Something in what to change is not a part of a name that Windows takes, or there is too much of it. Nothing was changed.',
      });
    case 'no-such-folder':
      return statusCard(ctx, {
        tone: 'neutral',
        icon: 'search',
        title: "I don't sort that folder",
        detail: `I sort ${folders.length > 0 ? folders.join(', ') : 'the folders of your documents'}.`,
      });
    case 'no-rules':
      return statusCard(ctx, {
        tone: 'neutral',
        icon: 'settings',
        title: 'You have no rules yet',
        detail: `They sort your Downloads folder. Add them in Settings > Tools > ${RULES_GROUP_TITLE}: a folder, and the kinds of file or the words in a name that go to it.`,
      });
    case 'rules-elsewhere':
      return statusCard(ctx, {
        tone: 'neutral',
        icon: 'info',
        title: 'Your rules are for Downloads',
        detail:
          'The rules that you wrote sort your Downloads folder. Say "organize my downloads by my rules".',
      });
    case 'protected':
      return statusCard(ctx, {
        tone: 'warning',
        icon: 'lock',
        title: 'That folder is protected',
        detail: 'Beekeeper keeps its hands off it (Settings > Guardian).',
      });
    case 'not-local':
      return statusCard(ctx, {
        tone: 'warning',
        icon: 'warning',
        title: 'That folder is not on this PC',
        detail: 'It is on a network drive. I only change the files of folders on this PC.',
      });
    case 'session-ended':
      return statusCard(ctx, {
        tone: 'neutral',
        icon: 'lock',
        title: 'The private session ended',
        detail:
          'What you asked for in it was not kept, and nothing was changed. Ask again if you still want it.',
      });
    case 'stopped':
      return statusCard(ctx, {
        tone: 'neutral',
        icon: 'stop',
        title: 'Stopped',
        detail: 'Nothing was changed.',
      });
    case 'unreadable':
      return statusCard(ctx, {
        tone: 'warning',
        icon: 'warning',
        title: 'I could not read that folder',
        detail: 'It may have moved, or Windows would not let me look in it. Nothing was changed.',
      });
  }
}

const SKIP_WORDS: Readonly<Record<SkipReason, readonly [string, string]>> = {
  folder: ['folder', 'folders'],
  link: ['link', 'links'],
  hidden: ['hidden file', 'hidden files'],
  placeholder: ['file that is only in the cloud', 'files that are only in the cloud'],
  downloading: ['file that is still downloading', 'files that are still downloading'],
  recent: ['file changed a moment ago', 'files changed a moment ago'],
  linked: ['file with more than one name', 'files with more than one name'],
  name: ['file whose name Windows would refuse', 'files whose names Windows would refuse'],
  place: [
    'file whose folder is taken by something else',
    'files whose folder is taken by something else',
  ],
  'hidden-place': [
    'file whose folder is hidden or only in the cloud',
    'files whose folders are hidden or only in the cloud',
  ],
  unreadable: ['thing that could not be read', 'things that could not be read'],
  unchanged: ['file that the steps leave as it is', 'files that the steps leave as they are'],
  done: ['file that was renamed so already', 'files that were renamed so already'],
  taken: ['file whose new name is taken', 'files whose new names are taken'],
  extension: ['file whose extension would change', 'files whose extensions would change'],
};

/** What is said differently when files are renamed: the name that Windows would refuse is the new one. */
const RENAME_WORDS: Partial<Record<SkipReason, readonly [string, string]>> = {
  name: ['file whose new name Windows would refuse', 'files whose new names Windows would refuse'],
};

/** What is left where it is, in words: "3 folders, 2 hidden files". */
export function leftWords(counts: FilePlan['skippedCount'], kind: PlanKind = 'organize'): string {
  const parts = (Object.keys(SKIP_WORDS) as SkipReason[]).flatMap((reason) => {
    const count = counts[reason] ?? 0;
    const [one, many] =
      (kind === 'rename' ? RENAME_WORDS[reason] : undefined) ?? SKIP_WORDS[reason];
    return count === 0 ? [] : [`${String(count)} ${count === 1 ? one : many}`];
  });
  return parts.join(', ');
}

/** The names that a line of the preview lists of one folder, and how many more there are. */
const NAMES_PER_FOLDER = 4;
const MAX_FOLDER_LINES = 14;

function nameOf(path: string): string {
  return shownText(path.split(/[\\/]/).at(-1) ?? path, 60);
}

/** What a folder name may be made of to be set in bold: letters, digits, spaces, hyphens and brackets, which is what the engine makes (kinds, months, "Downloads (sorted)"). */
const PLAIN_FOLDER = /^[\p{L}\p{N} ()-]+$/u;

/**
 * A folder name as it is shown. The names that the engine makes are set in bold; any other (the name of a folder of a rule is whatever the user typed, `![](x)` and `[Invoices](Tax)` are
 * names that Windows takes) is a code span, so that it can be neither an image that is dropped nor a link nor formatting, and what is shown is the folder that is authorized.
 */
function folderText(name: string): string {
  const shown = shownText(name, 60);
  return PLAIN_FOLDER.test(name) ? `**${shown}**` : codeSpan(shown);
}

/** What would be done, as the user reads it: a line for each folder that files would go to, with a few of the names. */
export function planLines(plan: FilePlan): string {
  const byFolder = new Map<string, string[]>();
  for (const move of plan.moves)
    byFolder.set(move.folder, [...(byFolder.get(move.folder) ?? []), nameOf(move.from)]);
  const ordered = [...plan.folders].sort(
    (a, b) => b.count - a.count || a.name.localeCompare(b.name),
  );
  const lines = ordered.slice(0, MAX_FOLDER_LINES).map((folder) => {
    const names = byFolder.get(folder.name) ?? [];
    const shown = names.slice(0, NAMES_PER_FOLDER).map((name) => codeSpan(name));
    const more = names.length - shown.length;
    const list = more > 0 ? `${shown.join(', ')} and ${String(more)} more` : shown.join(', ');
    return `- ${folderText(folder.name)} \u00b7 ${plural(folder.count, 'file')}${folder.exists ? '' : ' \u00b7 new folder'}: ${list}`;
  });
  const hidden = ordered.length - MAX_FOLDER_LINES;
  if (hidden > 0) lines.push(`- and ${plural(hidden, 'more folder')}`);
  return lines.join('\n');
}

/** The cards that show a plan before anything is done: what it comes to, and what each folder would get (or, when files are renamed, what each name would become). */
export function previewCards(ctx: RunContext, plan: FilePlan): Card[] {
  if (plan.kind === 'rename') return renamePreviewCards(ctx, plan);
  const rootName = shownText(plan.root.split(/[\\/]/).at(-1) ?? plan.root, 60);
  const left = leftWords(plan.skippedCount);
  const detail = [
    `${plural(plan.moves.length, 'file')} into ${plural(plan.folders.length, 'folder')}.`,
    left === '' ? '' : `Left where they are: ${left}.`,
    plan.capped ? 'This is the first part of the folder: ask again for the rest.' : '',
  ]
    .filter((part) => part !== '')
    .join(' ');
  const list: TextCard = {
    kind: 'text',
    id: ctx.newId(),
    createdAt: ctx.now.getTime(),
    markdown: planLines(plan),
  };
  return [
    statusCard(ctx, {
      tone: 'neutral',
      icon: 'app',
      title: `Sort ${rootName} ${plan.strategy}`,
      detail,
    }),
    list,
  ];
}

/** A step as the user reads it: what it does, with the words that the user wrote in code spans (they are whatever they typed, and are never markup). `show` sets the words that were typed apart. */
export function stepWords(step: RenameStep, show: (text: string) => string = codeSpan): string {
  switch (step.op) {
    case 'replace':
      return step.with === ''
        ? `take out ${show(step.find)}`
        : `replace ${show(step.find)} with ${show(step.with)}`;
    case 'prefix':
      return `put ${show(step.text)} at the start`;
    case 'suffix':
      return `put ${show(step.text)} at the end, before the extension`;
    case 'number': {
      const from = `from ${String(step.start)}, with at least ${plural(step.digits, 'digit')}`;
      const order = step.order === 'date' ? 'the oldest first' : 'in the order of the names';
      return step.name === null
        ? `put a number at the end of each name (${from}; ${order})`
        : `name each file ${show(step.name)} and a number (${from}; ${order})`;
    }
    case 'case':
      return step.to === 'lower'
        ? 'make the letters small'
        : step.to === 'upper'
          ? 'make the letters capital'
          : 'give each word a capital letter';
    case 'spaces':
      return step.to === 'none'
        ? 'take out the spaces'
        : `replace the spaces with ${step.to === 'underscore' ? 'underscores' : 'hyphens'}`;
    case 'date':
      return `put the day that the file was last changed at the ${step.at === 'start' ? 'start' : 'end'}`;
  }
}

/** The names that a preview of renaming lists, and how many more there are: the first of them show what the steps make, and the count says the rest. */
const MAX_RENAME_LINES = 12;

/** What cannot be seen in a name: characters that format text, control it, or are left out of what is drawn. */
const UNSEEN = /[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Cc}]/gu;

/** The code of a character, as a preview writes one that cannot be seen. */
function codeOf(character: string): string {
  return `\\u{${(character.codePointAt(0) ?? 0).toString(16).toUpperCase()}}`;
}

/**
 * A text as it is, whole: each character that cannot be seen is written as its code (`\u{200B}`) and nothing is cut, so that what is shown is the name that the file has and the name that it
 * is given, and not one that looks like it. (A name that is given is never one that holds such a character: the engine leaves it out.)
 */
export function visibleText(text: string): string {
  return text.replace(UNSEEN, codeOf);
}

/** The name of a file, as it is. */
function baseName(path: string): string {
  return path.split(/[\\/]/).at(-1) ?? path;
}

/** The name of a file, as `visibleText` writes it. */
function fileName(path: string): string {
  return visibleText(baseName(path));
}

/** What would be done, as the user reads it: the steps, then the old name and the new name of the first files. */
export function renameLines(plan: FilePlan): string {
  const steps = (plan.steps ?? []).map((step) => stepWords(step)).join('; then ');
  const lines = plan.moves
    .slice(0, MAX_RENAME_LINES)
    .map((move) => `- ${codeSpan(fileName(move.from))} \u2192 ${codeSpan(fileName(move.to))}`);
  const more = plan.moves.length - lines.length;
  if (more > 0) lines.push(`- and ${plural(more, 'more file')}`);
  return [`Steps: ${steps}.`, '', ...lines].join('\n');
}

function renamePreviewCards(ctx: RunContext, plan: FilePlan): Card[] {
  const rootName = shownText(plan.root.split(/[\\/]/).at(-1) ?? plan.root, 60);
  const left = leftWords(plan.skippedCount, 'rename');
  const detail = [
    `${plural(plan.moves.length, 'file')} would get another name.`,
    left === '' ? '' : `Left as they are: ${left}.`,
    plan.capped
      ? 'This is only the first part of the files: when this is done, ask for the same again for the rest (what is renamed by then is left as it is).'
      : '',
  ]
    .filter((part) => part !== '')
    .join(' ');
  const list: TextCard = {
    kind: 'text',
    id: ctx.newId(),
    createdAt: ctx.now.getTime(),
    markdown: renameLines(plan),
  };
  return [
    statusCard(ctx, {
      tone: 'neutral',
      icon: 'app',
      title: `Rename files in ${rootName}`,
      detail,
    }),
    list,
  ];
}

/** What the buttons of a suggestion say and type, by the way of sorting: the words are those that the command of sorting reads. */
export const WAY_BUTTONS: Readonly<Record<Strategy, { label: string; say: string }>> = {
  kind: { label: 'Sort by kind', say: 'by type' },
  month: { label: 'Sort by month', say: 'by month' },
  'kind-and-month': { label: 'Sort by kind and month', say: 'by type and month' },
  rules: { label: 'Sort by my rules', say: 'by my rules' },
};

/** The folders of a way of sorting that a line of the suggestion names, with how many files go into each. */
const SUGGESTED_FOLDERS = 4;

function reasonWords(suggestion: Suggestion, files: number): string {
  switch (suggestion.why) {
    case 'rules':
      return `Your rules for Downloads place ${String(suggestion.placed)} of the ${plural(files, 'file')}, and the rest go by their kind.`;
    case 'one-place':
      return `The ${plural(files, 'file')} are of one kind and of one month, so every way of sorting would put them into one folder.`;
    case 'one-kind':
      return `All ${plural(files, 'file')} are of one kind (${suggestion.folder}), from ${String(suggestion.months)} months: a folder for each month tells them apart.`;
    case 'mostly-one-kind':
      return `${String(suggestion.count)} of the ${plural(files, 'file')} are of one kind (${suggestion.folder}), and they span ${String(suggestion.months)} months, so months tell them apart better than kinds.`;
    case 'many':
      return `There are ${plural(files, 'file')} of ${String(suggestion.kinds)} kinds from ${String(suggestion.months)} months: a folder for each kind, with one for each month inside it, keeps them easy to find.`;
    case 'kinds':
      return `The ${plural(files, 'file')} are of ${String(suggestion.kinds)} kinds, so a folder for each keeps like with like.`;
  }
}

/** The ways that there are to sort a folder, as the user reads them: for each, how many folders and the fullest of them. */
function wayLines(ways: readonly WaySummary[]): string {
  return ways
    .map(({ strategy, folders }) => {
      const shown = folders
        .slice(0, SUGGESTED_FOLDERS)
        .map((folder) => `${folderText(folder.name)} ${String(folder.count)}`);
      const more = folders.length - shown.length;
      if (more > 0) shown.push(`and ${String(more)} more`);
      const title = STRATEGY_WORDS[strategy];
      return `- ${title.charAt(0).toUpperCase()}${title.slice(1)} \u00b7 ${plural(folders.length, 'folder')}: ${shown.join(', ')}`;
    })
    .join('\n');
}

/**
 * What a look at a folder comes to: the way of sorting that is suggested and why, the ways that there are, and a button for each that asks the bar to sort by it (the preview and the yes of any
 * sorting come after). `folder` is the word that the user said for it, which the words of the buttons use.
 */
export function suggestionCards(
  ctx: RunContext,
  survey: FolderSurvey,
  suggestion: Suggestion,
  folder: string,
): Card[] {
  const rootName = shownText(survey.root.split(/[\\/]/).at(-1) ?? survey.root, 60);
  const left = leftWords(survey.left);
  const leftSentence = left === '' ? '' : `Left where they are: ${left}.`;
  if (survey.files === 0) {
    return [
      statusCard(ctx, {
        tone: 'neutral',
        icon: 'check',
        title: 'There is nothing to sort',
        detail: [`No file in ${rootName} may be moved.`, leftSentence].filter(Boolean).join(' '),
      }),
    ];
  }
  const detail = [
    reasonWords(suggestion, survey.files),
    survey.capped
      ? `One sorting moves at most ${String(survey.moveCap)} files: sort again for the rest.`
      : '',
    leftSentence,
    'Nothing was changed.',
  ]
    .filter(Boolean)
    .join(' ');
  // The suggested way first, then the others as the survey has them.
  const ways = [...survey.ways].sort(
    (a, b) =>
      Number(b.strategy === suggestion.strategy) - Number(a.strategy === suggestion.strategy),
  );
  const status = statusCard(ctx, {
    tone: 'neutral',
    icon: 'app',
    title:
      suggestion.strategy === null
        ? `Sorting would not tell the files of ${rootName} apart`
        : `Suggested for ${rootName}: sort ${STRATEGY_WORDS[suggestion.strategy]}`,
    detail,
    ...(suggestion.strategy === null
      ? {}
      : {
          actions: ways.map(({ strategy }): CardAction => ({
            type: 'command',
            label: WAY_BUTTONS[strategy].label,
            text: `organize my ${folder} ${WAY_BUTTONS[strategy].say}`,
          })),
        }),
  });
  return suggestion.strategy === null
    ? [status]
    : [
        status,
        { kind: 'text', id: ctx.newId(), createdAt: ctx.now.getTime(), markdown: wayLines(ways) },
      ];
}

/** The title and the words of the question that asks whether to do it. */
export function questionWords(plan: FilePlan): { title: string; detail: string } {
  const rootName = shownText(plan.root.split(/[\\/]/).at(-1) ?? plan.root, 60);
  if (plan.kind === 'rename') {
    return {
      title: `Rename ${plural(plan.moves.length, 'file')} in ${rootName}?`,
      detail:
        'The ends of the names (.pdf) stay as they are, and nothing is replaced or deleted. Say "undo" afterwards to put the old names back.',
    };
  }
  return {
    title: `Move ${plural(plan.moves.length, 'file')} into ${plural(plan.folders.length, 'folder')} in ${rootName}?`,
    detail: 'Nothing is replaced or deleted. Say "undo" afterwards to put them back.',
  };
}

/** The folders that a question names, and the names of files that it gives as examples: no more than fit in a question. */
const QUESTION_FOLDERS = 8;
const QUESTION_RENAMES = 8;
/** The line of a question is at most 300 characters (as the schema counts them: units of two bytes); a letter that is written in two units is never cut in two. */
const QUESTION_LINE = 290;
/** How much of its line the title of a question shows: what is longer is cut at its end. */
const TITLE_ROOM = 140;
/**
 * The room that the question of Guardian has for what a tool says of a step, at its smallest: it shows at most 600 characters, its own words first (that this kind of step needs a click and,
 * for a task that has read orders, that it has), and what does not fit is cut out of the middle. A question about files is asked whole or not at all (`detailIsWhole`): what is put in it is held
 * to this room, in characters.
 */
const QUESTION_ROOM = 440;

function clip(text: string): string {
  let kept = '';
  for (const character of text) {
    if (kept.length + character.length > QUESTION_LINE) break;
    kept += character;
  }
  return kept;
}

/** Blanks other than a space, which a question would write as a space. */
const OTHER_BLANKS = /[\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]/g;

/**
 * A word or a name as a question shows it, between quotation marks: what cannot be seen and other blanks as their codes, a run of spaces (which a question writes as one) as a sign for each,
 * and a quotation mark as its code, so that the word cannot end the quotation and add words of its own to the question.
 */
function quoted(text: string): string {
  const shown = visibleText(text)
    .replace(OTHER_BLANKS, codeOf)
    .replace(/["\uff02]/g, codeOf)
    .replace(/ {2,}/g, (blanks) => '\u2423'.repeat(blanks.length));
  return `"${shown}"`;
}

/** How many characters of the room the lines take. */
const lengthOf = (lines: readonly string[]): number => Array.from(lines.join('\n')).length;
const fits = (lines: readonly string[]): boolean => lengthOf(lines) <= QUESTION_ROOM;

/**
 * What the question that a task puts to the user about a plan says: a line, and what is under it. It is written from the plan that is stored and from nothing that a model wrote (the steps are
 * the ones that the plan has, which were held to a schema), in plain words with no markup, and where it names a folder or a file it names it whole. The steps of a renaming are all in it, or
 * there is no question (`null`): the names are examples, as many as fit.
 */
export function taskQuestionWords(plan: FilePlan): { summary: string; detail: string } | null {
  const root = visibleText(plan.root.split(/[\\/]/).at(-1) ?? plan.root);
  const left = leftWords(plan.skippedCount, plan.kind);
  const leftLine = left === '' ? [] : [`Left where they are: ${left}.`];
  if (plan.kind === 'rename') {
    const steps = (plan.steps ?? []).map((step) => stepWords(step, quoted)).join('; then ');
    const stepsLine = `Steps: ${steps}.`;
    const hint = 'Nothing is replaced or deleted; "undo the renaming" puts the old names back.';
    if (!fits([stepsLine, hint])) return null;
    const kept = fits([stepsLine, ...leftLine, hint]) ? leftLine : [];
    const names = plan.moves
      .slice(0, QUESTION_RENAMES)
      .map((move) => `${quoted(baseName(move.from))} -> ${quoted(baseName(move.to))}`);
    const examples = (count: number): string => {
      const more = plan.moves.length - count;
      return `For example: ${names.slice(0, count).join('; ')}${more > 0 ? ` (and ${plural(more, 'more file')})` : ''}.`;
    };
    let count = names.length;
    while (count > 0 && !fits([stepsLine, examples(count), ...kept, hint])) count -= 1;
    const title = `Rename ${plural(plan.moves.length, 'file')} in ${root}`;
    return {
      // The steps are in the title when they fit in it whole: a title that is cut would show some of them as if they were all.
      summary: clip(lengthOf([`${title}: ${steps}`]) <= TITLE_ROOM ? `${title}: ${steps}` : title),
      detail: [stepsLine, ...(count > 0 ? [examples(count)] : []), ...kept, hint].join('\n'),
    };
  }
  const byFolder = new Map<string, string[]>();
  for (const move of plan.moves) {
    byFolder.set(move.folder, [...(byFolder.get(move.folder) ?? []), baseName(move.from)]);
  }
  const ordered = [...plan.folders].sort(
    (a, b) => b.count - a.count || a.name.localeCompare(b.name),
  );
  const hint = 'Nothing is replaced or deleted; "undo the sorting" puts them back.';
  const listed = (entries: readonly string[]): string => {
    const hidden = ordered.length - entries.length;
    return `${[...entries, ...(hidden > 0 ? [`and ${plural(hidden, 'more folder')}`] : [])].join('; ')}.`;
  };
  const kept = fits([listed([]), ...leftLine, hint]) ? leftLine : [];
  const holds = (entries: readonly string[]): boolean => fits([listed(entries), ...kept, hint]);
  const bare = ordered.slice(0, QUESTION_FOLDERS).map((folder) => ({
    name: folder.name,
    line: `${visibleText(folder.name)}${folder.exists ? '' : ' (new folder)'}: ${plural(folder.count, 'file')}`,
  }));
  // As many folders as fit are named first, and then two names of the files of each, the biggest folder first, where they fit as well.
  let named = bare.length;
  while (named > 0 && !holds(bare.slice(0, named).map((folder) => folder.line))) named -= 1;
  const entries = bare.slice(0, named).map((folder) => folder.line);
  for (const [at, folder] of bare.slice(0, named).entries()) {
    const examples = (byFolder.get(folder.name) ?? []).slice(0, 2).map(quoted).join(', ');
    const withNames = entries.map((line, other) => (other === at ? `${line} (${examples})` : line));
    if (holds(withNames)) entries[at] = `${folder.line} (${examples})`;
  }
  const detail = [listed(entries), ...kept, hint];
  if (!fits(detail)) return null;
  return {
    summary: clip(
      `Move ${plural(plan.moves.length, 'file')} into ${plural(plan.folders.length, 'folder')} of ${root} ${plan.strategy}`,
    ),
    detail: detail.join('\n'),
  };
}

/**
 * The button that puts a change back says which change: a bare "undo" goes to what was done last (a window that was arranged since, for one, and nothing at all after a question), and a card is
 * on the screen while other things are asked, so the words of the button are those that only the undo of this kind of change takes.
 */
const UNDO: Readonly<Record<PlanKind, CardAction>> = {
  organize: { type: 'command', label: 'Undo', text: 'undo the sorting' },
  rename: { type: 'command', label: 'Undo', text: 'undo the renaming' },
};

/** What is said of a change in the words of what it did: files that were moved into folders, or files that were given other names. */
interface DoneWords {
  nothingDone: string;
  noFile: string;
  done: (count: number) => string;
  undoHint: string;
  /** What is said when the change was made and there is nothing to put it back with: the record was dropped, because a private session ended while the files were changed. */
  noUndo: string;
  stayed: (count: number) => string;
  /** Files that stayed because something else has the name that they would get. */
  taken: (count: number) => string;
  couldNot: (count: number) => string;
  someDone: string;
}

const DONE_WORDS: Readonly<Record<PlanKind, DoneWords>> = {
  organize: {
    nothingDone: 'Nothing was moved.',
    noFile: 'No file was moved',
    done: (count) => `Moved ${plural(count, 'file')}`,
    undoHint: 'Say "undo" to put them back.',
    noUndo:
      'The private session ended while they were being moved, so nothing was kept to put them back: they cannot be undone.',
    stayed: (count) =>
      `${plural(count, 'file')} changed since the preview and stayed where ${count === 1 ? 'it was' : 'they were'}.`,
    taken: (count) =>
      `${plural(count, 'file')} stayed where ${count === 1 ? 'it was' : 'they were'}: something in the folder that ${count === 1 ? 'it' : 'they'} would go to has ${count === 1 ? 'its name' : 'their names'} now.`,
    couldNot: (count) =>
      `${plural(count, 'file')} could not be moved (a program has ${count === 1 ? 'it' : 'them'} open, perhaps).`,
    someDone: 'Some files may have been moved: say "undo" to put back what was.',
  },
  rename: {
    nothingDone: 'Nothing was renamed.',
    noFile: 'No file was renamed',
    done: (count) => `Renamed ${plural(count, 'file')}`,
    undoHint: 'Say "undo" to put the old names back.',
    noUndo:
      'The private session ended while they were being renamed, so nothing was kept to put the old names back: they cannot be undone.',
    stayed: (count) =>
      `${plural(count, 'file')} changed since the preview and kept ${count === 1 ? 'its' : 'their'} ${count === 1 ? 'name' : 'names'}.`,
    taken: (count) =>
      `${plural(count, 'file')} kept ${count === 1 ? 'its name' : 'their names'}: the new ${count === 1 ? 'name is' : 'names are'} taken now.`,
    couldNot: (count) =>
      `${plural(count, 'file')} could not be renamed (a program has ${count === 1 ? 'it' : 'them'} open, perhaps).`,
    someDone: 'Some files may have been renamed: say "undo" to put back what was.',
  },
};

/** Files that a rename of the letters left in their folder under the name that they wait under (`waitingPathOf`): neither at their old name nor at their new one. */
function underTheName(count: number): string {
  return `${plural(count, 'file')} ${count === 1 ? 'is' : 'are'} left in ${count === 1 ? 'its' : 'their'} folder under a temporary name that begins with ${WAITING_PREFIX}`;
}

/** What was done, or why nothing was. */
export function appliedCard(
  ctx: RunContext,
  outcome: ApplyOutcome,
  total: number,
  kind: PlanKind = 'organize',
): Card {
  const words = DONE_WORDS[kind];
  if (!outcome.ok) {
    switch (outcome.reason) {
      case 'held':
        return heldCard(ctx, outcome.held ?? 'off');
      case 'missing':
      case 'expired':
      case 'not-yours':
        return statusCard(ctx, {
          tone: 'warning',
          icon: 'info',
          title: 'That plan is out of date',
          detail: 'Ask me again and I will look at the folder as it is now. Nothing was changed.',
        });
      case 'no-record':
        return statusCard(ctx, {
          tone: 'error',
          icon: 'error',
          title: 'I changed nothing',
          detail:
            'I could not write down what I was going to do: the record that lets you undo it, and the log of what Beekeeper does. Try again in a moment.',
        });
      case 'session-ended':
        return statusCard(ctx, {
          tone: 'neutral',
          icon: 'lock',
          title: 'The private session ended',
          detail:
            'What was asked for in it may not change files any more, since it would be written down as the change of no session. Nothing was changed.',
        });
      case 'stopped':
        return statusCard(ctx, {
          tone: 'neutral',
          icon: 'stop',
          title: 'Stopped',
          detail: words.nothingDone,
        });
      case 'protected':
      case 'not-local':
      case 'not-a-folder':
      case 'moved':
        return statusCard(ctx, {
          tone: 'warning',
          icon: 'warning',
          title: 'That folder is not as it was',
          detail:
            'It is protected now, not on this PC, or not where it was when I made the plan. Nothing was changed.',
        });
      case 'failed':
        return statusCard(ctx, {
          tone: 'error',
          icon: 'error',
          title: 'Something went wrong',
          detail: words.someDone,
          actions: [UNDO[kind]],
        });
    }
  }
  const { moved, skipped, failed, stoppedBy, undoable } = outcome;
  const stranded = outcome.stranded ?? 0;
  const unmade = outcome.unmade ?? 0;
  const shut = outcome.shut ?? 0;
  const taken = outcome.taken ?? 0;
  const changed = skipped - shut - taken;
  const stopped =
    stoppedBy === null
      ? ''
      : stoppedBy === 'stop'
        ? `I was stopped after ${String(moved)} of ${String(total)}.`
        : `Changes were turned off, so I stopped after ${String(moved)} of ${String(total)}.`;
  const rest = [
    changed > 0 && stoppedBy === null ? words.stayed(changed) : '',
    taken > 0 ? words.taken(taken) : '',
    failed - stranded - unmade > 0 ? words.couldNot(failed - stranded - unmade) : '',
    unmade > 0
      ? `${plural(unmade, 'file')} could not be moved: ${unmade === 1 ? 'its folder' : 'their folders'} could not be made.`
      : '',
    shut > 0
      ? `${plural(shut, 'file')} stayed: ${shut === 1 ? 'its folder' : 'their folders'} cannot take files now (hidden, only in the cloud, a link, protected or gone).`
      : '',
    stranded > 0
      ? `${underTheName(stranded)}: ${undoable ? `say "undo" to put ${stranded === 1 ? 'its old name' : 'their old names'} back` : `rename ${stranded === 1 ? 'it' : 'them'} back by hand (the ending of the name is kept)`}.`
      : '',
  ];
  const detail = [moved > 0 ? (undoable ? words.undoHint : words.noUndo) : '', ...rest, stopped]
    .filter((part) => part !== '')
    .join(' ');
  return statusCard(ctx, {
    tone: moved === 0 || !undoable || stranded > 0 ? 'warning' : 'success',
    icon: 'check',
    title: moved === 0 ? words.noFile : words.done(moved),
    ...(detail === '' ? {} : { detail }),
    ...((moved > 0 || stranded > 0) && undoable ? { actions: [UNDO[kind]] } : {}),
  });
}

/**
 * What is known of the folders that the sorting made after an undo, when there is something to say of them: some are still to be taken away (`left`), or the undo was only for them and none is
 * (`cleared`).
 */
export type UndoFolders = 'left' | 'cleared';

/** What taking the last change back came to. */
export function undoneCard(ctx: RunContext, outcome: UndoOutcome, folders?: UndoFolders): Card {
  if (!outcome.ok) {
    switch (outcome.reason) {
      case 'nothing':
        return statusCard(ctx, {
          tone: 'neutral',
          icon: 'info',
          title: 'There is nothing to undo',
        });
      case 'not-the-last':
        return statusCard(ctx, {
          tone: 'warning',
          icon: 'info',
          title: 'That is not the last change any more',
          detail:
            'Another change was made, or this one was put back, since you were asked. Nothing was put back: say "undo" to see the last change.',
        });
      case 'held':
        return heldCard(ctx, outcome.held ?? 'off');
      case 'stopped':
        return statusCard(ctx, {
          tone: 'neutral',
          icon: 'stop',
          title: 'Stopped',
          detail: 'Nothing was moved.',
        });
      case 'no-record':
        return statusCard(ctx, {
          tone: 'error',
          icon: 'error',
          title: 'I changed nothing',
          detail:
            'I could not write down that I was going to put the files back, in the log of what Beekeeper does. Try again in a moment.',
        });
      case 'failed':
        return statusCard(ctx, {
          tone: 'error',
          icon: 'error',
          title: 'Something went wrong',
          detail: 'Some files may have been put back. Say "undo" again to go on.',
        });
      default:
        return statusCard(ctx, {
          tone: 'warning',
          icon: 'warning',
          title: 'That folder is not as it was',
          detail: 'It is protected now, not on this PC, or not where it was. Nothing was moved.',
        });
    }
  }
  const { restored, left, stoppedBy } = outcome;
  const stranded = outcome.stranded ?? 0;
  const kept = outcome.kept ?? 0;
  const stayed = left - stranded - kept;
  const detail = [
    stayed > 0
      ? `${plural(stayed, 'file')} stayed where ${stayed === 1 ? 'it is' : 'they are'}: changed since, or not there any more.`
      : '',
    kept > 0
      ? `${plural(kept, 'file')} stayed where ${kept === 1 ? 'it is' : 'they are'} for now: I could not read or move ${kept === 1 ? 'it' : 'them'}, or the old place is taken. Say "undo" again to try once more.`
      : '',
    stranded > 0
      ? `${underTheName(stranded)}: say "undo" again to put ${stranded === 1 ? 'it' : 'them'} back.`
      : '',
    stoppedBy === null ? '' : 'I stopped early: say "undo" again to put back the rest.',
    folders === 'left' && stoppedBy === null && restored + left > 0
      ? 'Some empty folders that the sorting made are still there: say "undo" again to remove them.'
      : '',
  ]
    .filter((part) => part !== '')
    .join(' ');
  // Every file was where it was already (a putting back that was cut off had done it): there was nothing to move, and nothing is wrong.
  if (restored === 0 && left === 0 && stoppedBy === null) {
    if (folders === 'left') {
      return statusCard(ctx, {
        tone: 'neutral',
        icon: 'info',
        title: 'Some empty folders are still there',
        detail: 'Say "undo" again to remove the folders that the sorting made.',
      });
    }
    return statusCard(ctx, {
      tone: 'neutral',
      icon: 'check',
      title: folders === 'cleared' ? 'Nothing more to put back' : 'The files are where they were',
      detail:
        folders === 'cleared'
          ? 'The folders that the sorting made, and that were empty, were removed.'
          : 'Nothing needed to be moved.',
    });
  }
  return statusCard(ctx, {
    tone: restored === 0 ? 'warning' : 'success',
    icon: 'check',
    title: restored === 0 ? 'No file was put back' : `Put back ${plural(restored, 'file')}`,
    ...(detail === '' ? {} : { detail }),
  });
}
