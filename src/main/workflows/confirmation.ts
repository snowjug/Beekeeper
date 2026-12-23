/**
 * The words of the native windows in which the user confirms what a workflow does: a run, the saving of a task as a workflow, and the changes that cannot be taken back (delete one,
 * delete all, repair the list, start it again); and the approval of a plug-in of agent tools (AG-17). The window is the operating system's, opened by the main process, and nothing that a page sends is in it but what this makes of data
 * that the main process holds (a review of a frozen workflow, a manifest that it read itself).
 *
 * Everything that a workflow, a page or a model wrote is DATA here: it is on lines of its own that begin with a marker (`| `), so that a value that has a line break in it, or that
 * looks like a heading or like the line that says Run, is plainly something that was written and not something that Beekeeper says. What Beekeeper says never begins with the marker.
 * What is not seen (the characters that hide or reorder text) is taken out, and a line is broken where a window would break it, so that what is counted is what is shown.
 *
 * Nothing is cut. A review that does not fit in a few windows one after the other (each says which page it is, and the one that does the thing is the last) is not confirmed: the answer
 * is that it is too long, and nothing is run or saved on a page that did not show all of it.
 */
import { asAsked } from '@shared/guardian/text';
import type { PluginManifest, PluginParam } from '@shared/hive/plugins/manifest';
import type { WorkflowReview } from '@shared/hive/workflowReview';

export const CONFIRMATION_LIMITS = {
  /** How many characters a line holds, the marker of a line of data included: a window wraps what is wider than itself, and a line that it wrapped is a line more than was counted. */
  columns: 64,
  /** How many lines a window holds. */
  pageLines: 16,
  /** How many windows come one after the other, at the most. */
  pages: 12,
} as const;

/** The mark that every line of data begins with. */
export const DATA_MARKER = '| ';
/** The mark of a line of data that goes on with the line above, which was too wide for one line: what comes after the mark is what comes next in the text, a blank included. */
export const CONTINUED_MARKER = '|+';

/** One window: its bold line, its body, and the button that goes on (in the last one it is the button that does the thing). */
export interface ConfirmPage {
  readonly message: string;
  readonly detail: string;
  readonly ok: string;
}

export type Confirmation =
  | { readonly ok: true; readonly pages: readonly ConfirmPage[] }
  | { readonly ok: false; readonly reason: 'too-long' | 'not-runnable' };

/** A line of the body, the step that it belongs to (0 for the lines that say what the window is for), and whether it is the line that opens the step. */
interface Line {
  readonly text: string;
  readonly step: number;
  readonly opens?: true;
  /** What the line quotes, said again at the top of a window that goes on with it. */
  readonly of?: string;
}

const LINE_BREAKS = /\r\n|[\n\r\u2028\u2029]/u;

/** Breaks a line into lines of at most `width` characters (by character, not by unit of UTF-16), after the last blank that there is in the width and else where it must be. */
function wrap(text: string, width: number): string[] {
  const characters = Array.from(text);
  const lines: string[] = [];
  let start = 0;
  while (characters.length - start > width) {
    let cut = -1;
    for (let at = start + width; at > start; at -= 1) {
      if (characters[at] === ' ') {
        cut = at;
        break;
      }
    }
    if (cut < 0) {
      lines.push(characters.slice(start, start + width).join(''));
      start += width;
    } else {
      lines.push(characters.slice(start, cut).join('').trimEnd());
      start = cut + 1;
    }
  }
  lines.push(characters.slice(start).join(''));
  return lines;
}

/** What Beekeeper says, in lines that fit. */
const said = (text: string): string[] => wrap(text, CONFIRMATION_LIMITS.columns);

/**
 * A line of data in lines of at most `width` characters with nothing left out, so that two texts are never the same lines: it is broken before the last run of blanks that begins within the width, which
 * then begins the next line, and else where it must be.
 */
function wrapWhole(text: string, width: number): string[] {
  const characters = Array.from(text);
  const lines: string[] = [];
  let start = 0;
  while (characters.length - start > width) {
    let cut = start + width;
    for (let at = cut; at > start; at -= 1) {
      if (characters[at] === ' ' && characters[at - 1] !== ' ') {
        cut = at;
        break;
      }
    }
    lines.push(characters.slice(start, cut).join(''));
    start = cut;
  }
  lines.push(characters.slice(start).join(''));
  return lines;
}

/**
 * A datum as lines: nothing that is not seen, no tab, one line for each break that the writer made (and more, marked as going on, for one that is too wide), none wider than a line of data holds, each of
 * them marked. What a reader sees by its effect stays (the joiners of an emoji of several, of Persian, Arabic and the scripts of India, and the selectors of a picture): it is the text that the gate lets
 * through and the step keeps, and taking it out would show a text that the step is not given (c-sec 192847 F1). The gate's own rule says which characters are not seen (`asAsked`).
 */
function dataLines(value: string): string[] {
  const width = CONFIRMATION_LIMITS.columns - DATA_MARKER.length;
  return asAsked(value)
    .replace(/\t/g, ' ')
    .split(LINE_BREAKS)
    .flatMap((written) =>
      wrapWhole(written.trim(), width).map((line, index) =>
        `${index === 0 ? DATA_MARKER : CONTINUED_MARKER}${line}`.trimEnd(),
      ),
    );
}

/** Said before a text that is written out, after the lines that show it. */
const WRITTEN_OUT = 'The same text, with its tabs and blanks written out:';

/** A run of blanks as long as this can be more than one line holds, and a line of blanks alone looks like nothing: it is written out as escapes. */
const LONG_BLANKS = 20;

/**
 * Whether lines show a text as another than it is: a tab is shown as a blank, the blanks at the ends of a line are not seen, and a long run of blanks can fill a line with nothing to see, so that
 * "name<tab>value" and "name value", or "note" and "  note", are one page and two notes (c-cor 201401 F3). A text that lines show as it is needs nothing more.
 */
function shownAsAnother(text: string): boolean {
  return (
    text.includes('\t') ||
    text.includes(' '.repeat(LONG_BLANKS)) ||
    text.split(LINE_BREAKS).some((line) => line !== line.trim())
  );
}

/**
 * A datum as lines, and, when lines would show it as another text, the same text written out after them: between quotes, with its tabs, its line breaks and its long runs of blanks as escapes, so that the
 * blanks at its ends can be seen and two texts that differ only in what a line loses are two pages. What is written out is the text as it is shown (without what is not seen).
 */
function datumLines(value: string): string[] {
  const seen = asAsked(value);
  const lines = dataLines(seen);
  if (!shownAsAnother(seen)) return lines;
  const escaped = JSON.stringify(seen).replace(new RegExp(` {${LONG_BLANKS},}`, 'g'), (run) =>
    '\\u0020'.repeat(run.length),
  );
  return [...lines, ...said(WRITTEN_OUT), ...dataLines(escaped)];
}

/**
 * Where the values that are to be checked came from: what Beekeeper read while it did a task, the file that a workflow was brought in from (nobody vouches for what a file says of itself), the model that
 * drafted it from what the user wrote (LE-05), or, for a workflow that was edited (LE-11), any of them.
 */
type Origin = 'read' | 'file' | 'draft' | 'edit';

/** What is said above the values of a step that are not the user's own, and in the line that counts them (a file says it of itself, so it is said of it in the present). */
const NOT_YOURS: Readonly<Record<Origin, { list: string; counted: (one: boolean) => string }>> = {
  read: {
    list: 'Copied from what Beekeeper read, not from your words:',
    counted: (one) => `${one ? 'value was' : 'values were'} copied from what Beekeeper read`,
  },
  file: {
    list: 'In the file, and not from your words:',
    counted: (one) => `${one ? 'value is' : 'values are'} in the file`,
  },
  draft: {
    list: 'Chosen by the model, not from your words:',
    counted: (one) => `${one ? 'value was' : 'values were'} chosen by the model`,
  },
  edit: {
    list: 'Not from your words:',
    counted: (one) => `${one ? 'value is' : 'values are'} not from your words`,
  },
};

/** The lines that a step is: what the tool says of it and what it carries, and what a model copied (to be checked one by one). */
function stepLines(
  step: WorkflowReview['steps'][number],
  count: number,
  origin: Origin,
): readonly Line[] {
  const lines: Line[] = [
    { text: `Step ${step.position} of ${count}:`, step: step.position, opens: true },
  ];
  const add = (texts: readonly string[]): void => {
    for (const text of texts) lines.push({ text, step: step.position });
  };
  add(datumLines(step.said));
  if (step.detail !== null) add(datumLines(step.detail));
  if (step.copied.length > 0) {
    add(said(NOT_YOURS[origin].list));
    for (const literal of step.copied) add(datumLines(`${literal.place}: ${literal.shown}`));
  }
  return lines;
}

/** Cuts the lines into windows. A window that goes on with a step says which, in its first line, so that no window shows a line without saying whose it is. */
function paged(
  lines: readonly Line[],
  heading: string,
  ok: string,
  unit: 'Step' | 'Tool' = 'Step',
): Confirmation {
  const pages: Line[][] = [];
  let current: Line[] = [];
  let before: Line | undefined;
  for (const line of lines) {
    if (current.length >= CONFIRMATION_LIMITS.pageLines) {
      pages.push(current);
      current = [];
    }
    if (current.length === 0 && before !== undefined && line.opens !== true) {
      if (line.step !== 0 && before.step === line.step) {
        current.push({ text: `${unit} ${line.step}, continued:`, step: line.step });
      } else if (line.of !== undefined && before.of === line.of) {
        current.push({ text: `${line.of}, continued:`, step: 0 });
      }
    }
    current.push(line);
    before = line;
  }
  if (current.length > 0) pages.push(current);
  if (pages.length === 0 || pages.length > CONFIRMATION_LIMITS.pages) {
    return { ok: false, reason: 'too-long' };
  }
  return {
    ok: true,
    pages: pages.map((page, index) => ({
      message: pages.length === 1 ? heading : `${heading} (page ${index + 1} of ${pages.length})`,
      detail: page.map((line) => line.text).join('\n'),
      ok: index === pages.length - 1 ? ok : 'Next',
    })),
  };
}

const plain = (texts: readonly string[]): Line[] => texts.map((text) => ({ text, step: 0 }));

/** Lines that quote `of` (what the user wrote, say), under their heading. */
const quotedAs = (of: string, lines: readonly string[]): Line[] =>
  [`${of}:`, ...lines].map((text) => ({ text, step: 0, of }));

/** What is said of the values that a model copied: how many, and that they are to be checked. */
function copiedNote(count: number, origin: Origin): string[] {
  if (count === 0) return [];
  return said(
    `${count} ${NOT_YOURS[origin].counted(count === 1)}: check ${count === 1 ? 'it' : 'them'}.`,
  );
}

function reviewed(
  review: WorkflowReview,
  intro: string,
  label: string,
  heading: string,
  ok: string,
  notes: readonly string[] = [],
  /** Lines that are laid out already, such as data that the user wrote, placed after the introduction. */
  quoted: readonly Line[] = [],
  /** Where the values to check came from, when the source of the workflow does not say. */
  from?: Origin,
): Confirmation {
  if (!review.runnable) return { ok: false, reason: 'not-runnable' };
  const count = review.steps.length;
  // What a workflow that was brought in from a file lists is every text and number in it, and it came from the file.
  const origin: Origin =
    from ??
    (review.source === 'imported' ? 'file' : review.source === 'drafted' ? 'draft' : 'read');
  return paged(
    [
      ...plain(said(intro)),
      ...quoted,
      ...plain([label, ...datumLines(review.name)]),
      ...plain(notes.flatMap(said)),
      ...plain(copiedNote(review.copiedCount, origin)),
      ...review.steps.flatMap((step) => stepLines(step, count, origin)),
    ],
    heading,
    ok,
  );
}

/** What the user is shown before a workflow runs: what each step does, as the tools say it, and what a model copied. The last window has the button that runs it. */
export function runConfirmation(review: WorkflowReview): Confirmation {
  return reviewed(
    review,
    'Beekeeper will do these steps one after the other. Guardian checks each step as it runs, and Esc stops it.',
    'Workflow:',
    'Run this workflow?',
    'Run workflow',
  );
}

/**
 * How many steps of a task are left out of the workflow that is kept, and why. A step that did not finish was never done, and may be done by a run that goes well; one that a workflow cannot hold (a step that looks at
 * the screen, that can be done once only, that is about the memory, or that is more than a workflow may have) never can be in one. The two are told apart, for the user may want to try the task again.
 */
export interface LeftOut {
  readonly notDone: number;
  readonly cannot: number;
}

const NONE_LEFT_OUT: LeftOut = { notDone: 0, cannot: 0 };

/** One line for a number of steps that were left out, and why. */
function leftOutLines(
  count: number,
  why: string,
  of: 'task' | 'draft' | 'recording' = 'task',
): string[] {
  if (count <= 0) return [];
  const steps = count === 1 ? `step of the ${of}` : `steps of the ${of}`;
  return [`${count} ${steps} ${why}, and ${count === 1 ? 'was' : 'were'} left out.`];
}

/**
 * What the user is shown before a workflow that a model drafted from their words is kept (LE-05): what they wrote, so that what is missing can be seen, each step, as the tools say it, the values that the model
 * chose and not the user, and how many steps of the draft are left out (a step that cannot be in a workflow). Nothing was run, and it runs only when they ask.
 */
export function draftConfirmation(
  review: WorkflowReview,
  written: string,
  cannot = 0,
): Confirmation {
  return reviewed(
    review,
    'Beekeeper drafted these steps from what you wrote. Nothing has been run. Check every step, and that none is missing: they are kept as a workflow only if you say so, and it runs only when you ask, and you are asked again then.',
    'Name:',
    'Save this drafted workflow?',
    'Save workflow',
    leftOutLines(cannot, 'cannot be in a workflow', 'draft'),
    quotedAs('You wrote', datumLines(written)),
  );
}

/**
 * What the user is shown before a task is kept as a workflow: the name that it will have and each step, as the tools say it, and how many of the steps of the task are left out and why (a step that did not finish, and
 * a step that cannot be in a workflow). Nothing is run, and it runs only when they ask.
 */
export function saveConfirmation(
  review: WorkflowReview,
  leftOut: LeftOut = NONE_LEFT_OUT,
): Confirmation {
  return reviewed(
    review,
    'These steps of the task will be kept as a workflow. It runs only when you ask, and you are asked again then.',
    'Name:',
    'Save this workflow?',
    'Save workflow',
    [
      ...leftOutLines(leftOut.notDone, 'did not finish'),
      ...leftOutLines(leftOut.cannot, 'cannot be in a workflow'),
    ],
  );
}

/** Said when a value is asked for when the workflow runs: what is shown for it is a stand-in that nobody chose. */
const STAND_INS_ASKED =
  ' A value that is asked for when the workflow runs is shown as a stand-in here: a text as <its question>, a number as its smallest value or 0, a switch as No, a choice as its first.';

/** Said when the file leaves a value for the run to ask for: what is shown for it is a stand-in that nobody chose. */
const STAND_INS =
  ' A value that the file leaves to be asked for when the workflow runs is shown as a stand-in here: a text as <its question>, a number as its smallest value or 0, a switch as No, a choice as its first.';

/**
 * What the user is shown before a workflow that comes from a file is kept: the name that it has and every step and every value that a step is given, which are the file's and not what the user said (nothing vouches for
 * what a file says of itself). Nothing is run, and it runs only when they ask. `standIns` says that a parameter of the workflow has no default, so that what is shown for it is a stand-in, and the window says so.
 */
export function importConfirmation(review: WorkflowReview, standIns = false): Confirmation {
  return reviewed(
    review,
    `This workflow comes from a file. It will be kept so that you can run it, and it runs only when you ask, and you are asked again then. Check every step and every value now.${standIns ? STAND_INS : ''}`,
    'Name:',
    'Keep this workflow from a file?',
    'Keep workflow',
  );
}

/** What a value of a plug-in's tool is, as the window says it. */
function paramText(name: string, param: PluginParam): string {
  const kind =
    param.type === 'string'
      ? `a text of up to ${param.maxLength} characters`
      : param.type === 'enum'
        ? `one of: ${param.values.join(', ')}`
        : param.type === 'number'
          ? 'a number'
          : 'true or false';
  return `{${name}}: ${kind}. ${param.description}`;
}

/**
 * What the user is shown before a plug-in of agent tools is approved (AG-17): what it is called and says of itself, the sites that it asks, and each of its tools with the values that a task gives it
 * and the whole address that they are put in. All of it was written by the plug-in's author, so it is all shown as data.
 */
export function pluginConfirmation(manifest: PluginManifest): Confirmation {
  const lines: Line[] = [
    ...plain(
      said(
        'A task may ask the sites of this plug-in for an answer, at the addresses below, with values that its language model fills in. No program of the plug-in runs, and you are asked about each request before it is sent. The lines marked with | are its author’s words.',
      ),
    ),
    ...plain(['Plug-in:', ...datumLines(`${manifest.name} (${manifest.id})`)]),
    ...plain(datumLines(manifest.description)),
    ...plain(['Sites:', ...manifest.hosts.flatMap(datumLines)]),
  ];
  manifest.tools.forEach((tool, index) => {
    const step = index + 1;
    lines.push({ text: `Tool ${step} of ${manifest.tools.length}:`, step, opens: true });
    for (const text of [
      ...datumLines(tool.name),
      ...datumLines(tool.description),
      ...Object.entries(tool.params).flatMap(([name, param]) => datumLines(paramText(name, param))),
      'Address:',
      ...datumLines(tool.url),
    ]) {
      lines.push({ text, step });
    }
  });
  return paged(lines, 'Let tasks use this plug-in?', 'Approve', 'Tool');
}

/**
 * What the user is shown before a workflow that they edited is kept in the place of the one that it was (LE-11): each step as it will be, the values that are not from their words, what they wrote for new
 * steps, and how many of the steps that a model drafted for it are left out. Nothing is run. `standIns` says that a value that a run asks for is shown as a stand-in.
 */
export function editConfirmation(
  review: WorkflowReview,
  added: string | null,
  cannot = 0,
  standIns = false,
): Confirmation {
  return reviewed(
    review,
    `These are the steps of the workflow as you changed them. Nothing has been run. It is changed only if you say so, and it runs only when you ask, and you are asked again then.${standIns ? STAND_INS_ASKED : ''}`,
    'Name:',
    'Save the changes to this workflow?',
    'Save changes',
    leftOutLines(cannot, 'cannot be in a workflow', 'draft'),
    added === null ? [] : quotedAs('For new steps you wrote', datumLines(added)),
    'edit',
  );
}

/** What is asked before anything is watched (LE-01, LE-02): what a recording notes, and what it does not. */
export const RECORDING_PERMISSION: ConfirmPage = {
  message: 'Record what you do?',
  detail: said(
    'Until you press Stop (10 minutes at most), Beekeeper notes which programs you open and how you change the volume, the brightness and dark mode. It does not record keys, clicks, screens, files or the titles of windows. Nothing is saved until you have checked the steps.',
  ).join('\n'),
  ok: 'Start recording',
};

/**
 * What the user is shown before what was recorded is kept as a workflow (LE-01, LE-02): each step, as the tools say it, and how many of the steps that were noticed are left out. Nothing is run.
 */
export function recordConfirmation(
  review: WorkflowReview,
  cannot = 0,
  unresolved = 0,
): Confirmation {
  const programs =
    unresolved === 1
      ? '1 program that you opened was'
      : `${unresolved} programs that you opened were`;
  return reviewed(
    review,
    'Beekeeper noticed these steps while you recorded. Nothing has been run. Check every step: they are kept as a workflow only if you say so, and it runs only when you ask, and you are asked again then.',
    'Name:',
    'Save what you did as a workflow?',
    'Save workflow',
    [
      ...leftOutLines(cannot, 'cannot be in a workflow', 'recording'),
      ...(unresolved > 0
        ? [
            `${programs} left out: no installed app was found for ${unresolved === 1 ? 'it' : 'them'}, and only installed apps can be in a workflow. To try again, Cancel and review the recording again.`,
          ]
        : []),
    ],
  );
}

/**
 * What the user is shown before a workflow is handed to Beekeeper to work out (LE-04, LE-09): the words of the task, whole, as data. It is a task as any other from the yes on.
 */
export function adaptConfirmation(instruction: string): Confirmation {
  return paged(
    [
      ...plain(
        said(
          'Beekeeper will carry out this task and choose its own steps, finding another way where something has changed. It asks before anything risky, as for any task, and Esc stops it.',
        ),
      ),
      ...plain(['The task:', ...datumLines(instruction)]),
    ],
    'Let Beekeeper work this out?',
    'Start task',
  );
}

/** How many lines the change of a file may show: more than the windows hold is not asked about. */
export const WRITE_PREVIEW_LINES = 150;

/** Said above a change that is shown with marks. */
const MARKS_SAID =
  'Here → stands for a tab, · for a blank at the end of a line, one of a long run of them or one of several in a name, and ‹U+…› for a character by its number.';
/** The marks themselves, where the text has them, and blanks that are neither a space nor a tab: written by their numbers, so that a mark is always one of ours. */
const WRITTEN_BY_NUMBER = /[‹→·]|[^\S \t\r\n]/g;
/** A run of blanks inside a line that can be more than a line of the window holds, whose pieces would be cut down to nothing: each blank of it is marked. */
const LONG_RUN = new RegExp(` {${LONG_BLANKS},}`, 'g');

const byNumber = (character: string): string =>
  `‹U+${(character.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}›`;

/**
 * A line of a change as it is shown, so that no two lines that differ look the same: the tabs, the blanks at its end, which a window does not show, and long runs of blanks, which would be lost where the
 * line is broken, are marks (c-win 155019 F5, c-sec 162204 F1, c-sec 172820 F1). Its first two characters, the mark of a line that is taken out or put in, are Beekeeper's.
 */
export function shownLine(line: string): string {
  const written = line.replace(WRITTEN_BY_NUMBER, byNumber);
  const content = written.slice(2);
  const body = content.replace(/[ \t]+$/, '');
  const end = content.slice(body.length).replace(/ /g, '·').replace(/\t/g, '→');
  const marked = body.replace(LONG_RUN, (run) => '·'.repeat(run.length)).replace(/\t/g, '→   ');
  return `${written.slice(0, 2)}${marked}${end}`;
}

/** A path as it is shown: a run of blanks in it is marked, so that two names never look the same (c-sec 162204 F4). */
export function shownPath(path: string): string {
  return path
    .replace(WRITTEN_BY_NUMBER, byNumber)
    .replace(/ {2,}/g, (run) => '·'.repeat(run.length));
}

/** How many lines of a window a preview takes, its long lines broken as they will be. */
export function previewWidth(preview: readonly string[]): number {
  const width = CONFIRMATION_LIMITS.columns - DATA_MARKER.length;
  return preview.reduce((count, line) => count + wrapWhole(shownLine(line), width).length, 0);
}

/**
 * What the user is shown before a step of a task writes lines of a file (AG-07b): the question of Guardian, the whole path of the file, what the tool said of the step, and every line that is taken out or
 * put in, as it is written. All of it is data but the words above it.
 */
export function writeConfirmation(
  title: string,
  detail: string,
  preview: readonly string[],
  ok: string,
  file?: string,
): Confirmation {
  const path = file === undefined ? undefined : shownPath(file);
  const lines = preview.map(shownLine);
  const marked = path !== file || lines.some((line, index) => line !== preview[index]);
  return paged(
    [
      ...plain(datumLines(title)),
      ...(path === undefined ? [] : plain([...said('The file:'), ...dataLines(path)])),
      ...(detail === '' ? [] : plain(datumLines(detail))),
      ...plain(
        said(
          'The lines that change: those that are removed begin with -, those that are added with +.',
        ),
      ),
      ...(marked ? plain(said(MARKS_SAID)) : []),
      ...plain(dataLines(lines.join('\n'))),
    ],
    'Let Beekeeper change a file?',
    ok,
  );
}

/**
 * What the user is shown before the command of their project is run for a task (AG-07c): the question of Guardian, what the tool said of it, the folder it runs in, the command as it is written, and the
 * files of the project that the task changed, which the command may run.
 */
export function commandConfirmation(
  title: string,
  detail: string,
  preview: readonly string[],
  ok: string,
  folder: string,
): Confirmation {
  const [command = '', ...changed] = preview;
  // A tab is run as it is written, so it is shown as a mark and not as a blank.
  const shown = [folder, command, ...changed].map((text) => shownPath(text).replace(/\t/g, '→'));
  const marked = shown.some((text, index) => text !== [folder, command, ...changed][index]);
  const [where = '', line = '', ...files] = shown;
  return paged(
    [
      ...plain(datumLines(title)),
      ...(detail === '' ? [] : plain(datumLines(detail))),
      ...plain([...said('It runs in:'), ...dataLines(where)]),
      ...(marked ? plain(said(MARKS_SAID)) : []),
      ...plain([...said('The command:'), ...dataLines(line)]),
      ...(files.length === 0
        ? []
        : plain([
            ...said('Files of the project that this task changed:'),
            ...dataLines(files.join('\n')),
          ])),
    ],
    'Let Beekeeper run a command?',
    ok,
  );
}

/** What is asked before a change that cannot be taken back. */
export type DestructiveChange =
  | { readonly kind: 'delete'; readonly name: string }
  | { readonly kind: 'clear'; readonly count: number; readonly dropped: number }
  | { readonly kind: 'repair'; readonly dropped: number }
  | { readonly kind: 'startFresh' }
  | { readonly kind: 'clearHistory'; readonly count: number; readonly dropped: number }
  | { readonly kind: 'startFreshHistory' }
  | { readonly kind: 'undoRun'; readonly name: string; readonly count: number };

/** Fixed words, and the name of one workflow as data. */
export function destructiveConfirmation(change: DestructiveChange): ConfirmPage {
  const plural = (count: number, one: string, many: string): string =>
    `${count} ${count === 1 ? one : many}`;
  switch (change.kind) {
    case 'delete':
      return {
        message: 'Delete this workflow?',
        detail: [
          ...said('It will be deleted from this PC, and this cannot be undone.'),
          'Workflow:',
          ...datumLines(change.name),
        ].join('\n'),
        ok: 'Delete workflow',
      };
    case 'clear':
      return {
        message: 'Delete all your workflows?',
        detail: [
          ...said(
            `${plural(change.count, 'workflow', 'workflows')} will be deleted from this PC, and this cannot be undone.`,
          ),
          // What could not be read goes with them, and the user is told of it and of the copy that is kept, as for a repair.
          ...(change.dropped === 0
            ? []
            : said(
                `The file also holds ${plural(change.dropped, 'record', 'records')} that could not be read: ${change.dropped === 1 ? 'it goes' : 'they go'} too, and a copy of the file as it is now is kept next to it.`,
              )),
        ].join('\n'),
        ok: 'Delete all',
      };
    case 'repair':
      return {
        message: 'Repair the list of workflows?',
        detail: said(
          `${plural(change.dropped, 'record', 'records')} in the file of your workflows could not be read. The list is written again without ${change.dropped === 1 ? 'it' : 'them'}, and a copy of the file as it is now is kept next to it.`,
        ).join('\n'),
        ok: 'Repair',
      };
    case 'startFresh':
      return {
        message: 'Start the workflows again?',
        detail: said(
          'The file of your workflows cannot be read. It is put aside, never deleted, and the list begins empty.',
        ).join('\n'),
        ok: 'Start again',
      };
    case 'clearHistory':
      return {
        message: 'Delete the history of the runs?',
        detail: [
          ...said(
            `${plural(change.count, 'run', 'runs')} will be deleted from this PC, and this cannot be undone. Your workflows are not deleted.`,
          ),
          // What could not be read goes with them, and no copy of it is kept.
          ...(change.dropped === 0
            ? []
            : said(
                `The file also holds ${plural(change.dropped, 'record', 'records')} that could not be read, which ${change.dropped === 1 ? 'goes' : 'go'} too.`,
              )),
        ].join('\n'),
        ok: 'Delete history',
      };
    case 'startFreshHistory':
      return {
        message: 'Start the history of the runs again?',
        detail: said(
          'The file of the history cannot be read. It is put aside, never deleted, and the history begins empty. Your workflows are not touched.',
        ).join('\n'),
        ok: 'Start again',
      };
    case 'undoRun':
      return {
        message: 'Put back what this run changed?',
        detail: [
          ...said(
            `${plural(change.count, 'change', 'changes')} that the last run of this workflow made can be put back, the last one first. A change that was changed again since is left as it is.`,
          ),
          'Workflow:',
          ...dataLines(change.name),
        ].join('\n'),
        ok: 'Put back',
      };
  }
}
