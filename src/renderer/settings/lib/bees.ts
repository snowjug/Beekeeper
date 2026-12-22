/**
 * The words and the choices of the page of the bees of the user (AG-14), as pure functions: what each tool is called and what it does, which tools may be together, and what is wrong with a bee that is
 * being written. What a bee may do is made from its tools in code (see `src/shared/hive/agents/custom.ts`), and the same check runs in the main process when the settings are saved, so the page only
 * says what is wrong before anything is sent; it grants nothing.
 */
import {
  CUSTOM_KITS,
  CustomBeeSchema,
  EGRESS_KITS,
  READER_KITS,
  type CustomBee,
  type CustomKit,
} from '@shared/hive/agents/custom';
import type { SelectOption } from '@renderer/components/forms';
import { looksSecret } from '@shared/looksSecret';
import { pluralize } from './format';

/** The most steps that a bee may be given (the schema says it too). */
const MAX_STEPS = 8;

/** What a tool does that a person should know before choosing it. */
export type KitMark = 'internet' | 'reads' | 'acts';

export interface KitInfo {
  title: string;
  /** What it does, in a sentence. */
  words: string;
  marks: readonly KitMark[];
}

export const KIT_INFO: Readonly<Record<CustomKit, KitInfo>> = {
  calc: {
    title: 'Sums, units and the time',
    words: 'Works out sums and percentages, converts units and tells the time.',
    marks: [],
  },
  'web-lookup': {
    title: 'Weather and dictionary',
    words:
      'Looks up the weather of a place and the meaning of a word. The place or the word is sent to a service on the internet.',
    marks: ['internet'],
  },
  web: {
    title: 'Web pages',
    words:
      'Reads the words of a web page at an address that you are shown whole and asked about each time.',
    marks: ['internet'],
  },
  launch: {
    title: 'Open apps, sites and files',
    words:
      'Opens apps, web sites, settings and files, and searches the web or YouTube in your browser. What it opens or searches for is handed to your browser or to the app.',
    marks: ['internet', 'acts'],
  },
  'local-info': {
    title: 'What is on this PC',
    words:
      'Reads your notes, your timers, the battery, the system and the names of your files and folders.',
    marks: ['reads'],
  },
  timers: {
    title: 'Timers, alarms and reminders',
    words:
      'Sets and cancels timers, alarms and reminders. When it cancels one, the bee is told what it was called.',
    marks: ['reads', 'acts'],
  },
  notes: {
    title: 'Notes',
    words:
      'Writes a note and deletes the latest one. When it deletes a note, the bee is told what the note said.',
    marks: ['reads', 'acts'],
  },
  settings: {
    title: 'Volume, brightness and dark mode',
    words: 'Changes the volume, the brightness and dark mode.',
    marks: ['acts'],
  },
  mail: {
    title: 'E-mail drafts',
    words:
      'Opens a draft of an e-mail in your mail app for you to look over. It never sends it. The draft is handed to whatever opens e-mail links on this PC: a web mail site does, in your browser.',
    marks: ['internet', 'acts'],
  },
};

const MARK_ORDER: readonly KitMark[] = ['internet', 'reads', 'acts'];

/** The words that go with a mark, where a bee or a tool is shown. */
export const MARK_WORDS: Readonly<Record<KitMark, string>> = {
  internet: 'Uses the internet, your browser or your mail app',
  reads: 'Reads this PC',
  acts: 'Does things on this PC',
};

/** The marks of all the tools of a bee, each once, in a fixed order. */
export function marksOf(kits: readonly CustomKit[]): KitMark[] {
  return MARK_ORDER.filter((mark) => kits.some((kit) => KIT_INFO[kit].marks.includes(mark)));
}

/** The titles of the tools of a bee, in the order that the tools are offered. */
export function toolsText(bee: Pick<CustomBee, 'kits'>): string {
  return CUSTOM_KITS.filter((kit) => bee.kits.includes(kit))
    .map((kit) => KIT_INFO[kit].title)
    .join(', ');
}

const READS_THE_PC =
  'A bee that reads this PC cannot also use the internet, your browser or your mail app, so that what it learns here cannot be carried out.';
const CARRIES_OUT =
  'A bee that uses the internet, your browser or your mail app cannot also read this PC, so that what it learns here cannot be carried out.';
const SECRET_WORDS =
  'This looks like a password or a key. Do not write secrets here: the words go to the language model that you chose.';

const among = (kits: readonly string[], list: readonly string[]): boolean =>
  kits.some((kit) => list.includes(kit));

/** Why a tool cannot be added to the tools that are chosen (the wall: reading this PC and carrying words out are never in one bee), or null when it can. */
export function kitBlocked(kits: readonly CustomKit[], kit: CustomKit): string | null {
  if ((EGRESS_KITS as readonly string[]).includes(kit) && among(kits, READER_KITS)) {
    return READS_THE_PC;
  }
  if ((READER_KITS as readonly string[]).includes(kit) && among(kits, EGRESS_KITS)) {
    return CARRIES_OUT;
  }
  return null;
}

/** The tools with one tool chosen or taken off, in the order that they are offered. A tool that is chosen can always be taken off, and one that is blocked is not added. */
export function toggleKit(kits: readonly CustomKit[], kit: CustomKit): CustomKit[] {
  if (kits.includes(kit)) return kits.filter((chosen) => chosen !== kit);
  if (kitBlocked(kits, kit) !== null) return [...kits];
  return CUSTOM_KITS.filter((candidate) => candidate === kit || kits.includes(candidate));
}

/** A bee as it is written on the page: the fields as text, before they are checked. */
export interface Draft {
  /** The id of the bee that is being changed, or null for a new one. */
  id: string | null;
  name: string;
  purpose: string;
  prompt: string;
  kits: CustomKit[];
  maxSteps: number;
  enabled: boolean;
}

export const DEFAULT_STEPS = 4;

export function blankDraft(): Draft {
  return {
    id: null,
    name: '',
    purpose: '',
    prompt: '',
    kits: [],
    maxSteps: DEFAULT_STEPS,
    enabled: true,
  };
}

export function draftOf(bee: CustomBee): Draft {
  return {
    id: bee.id,
    name: bee.name,
    purpose: bee.purpose,
    prompt: bee.prompt,
    kits: [...bee.kits],
    maxSteps: bee.maxSteps,
    enabled: bee.enabled,
  };
}

export interface Problems {
  name?: string;
  purpose?: string;
  prompt?: string;
  kits?: string;
}

/** The fields of the form that a problem is told of, in the order that they are on the page. */
export const PROBLEM_FIELDS = ['name', 'purpose', 'prompt', 'kits'] as const;

/** The text of a field as it is kept: the line breaks of Windows are line feeds, a tab is a blank, and the blanks at both ends are gone. */
const kept = (value: string): string => value.replace(/\r\n?/g, '\n').replace(/\t/g, ' ').trim();

/** How long the instructions are, as the check counts them (the most is 800). */
export const promptLength = (prompt: string): number => kept(prompt).length;

/** What is offered for the steps of a bee: one to eight, the usual number marked. */
export const stepChoices = (): SelectOption[] =>
  Array.from({ length: MAX_STEPS }, (_, at) => {
    const steps = at + 1;
    return {
      value: String(steps),
      label: `${pluralize(steps, 'step')}${steps === DEFAULT_STEPS ? ' (default)' : ''}`,
    };
  });

const FIELDS = CustomBeeSchema.shape;

/** What is wrong with the bee as it is written, in words, field by field. Nothing is wrong when it is `{}`. `others` are the bees that there are (the one that is being changed may be among them). */
export function problemsOf(draft: Draft, others: readonly CustomBee[]): Problems {
  const problems: Problems = {};
  const name = kept(draft.name);
  const purpose = kept(draft.purpose);
  const prompt = kept(draft.prompt);
  if (name === '') problems.name = 'Give the bee a name.';
  else if (looksSecret(name)) problems.name = SECRET_WORDS;
  else if (!FIELDS.name.safeParse(name).success) {
    problems.name = 'Use 2 to 24 letters, digits, spaces or hyphens.';
  } else if (
    others.some((one) => one.id !== draft.id && one.name.toLowerCase() === name.toLowerCase())
  ) {
    problems.name = 'You already have a bee called that.';
  }
  if (purpose === '') {
    problems.purpose = 'Say in one line what the bee is for: the Queen reads it to choose a bee.';
  } else if (purpose.length > 200) problems.purpose = 'Keep it to 200 characters.';
  else if (looksSecret(purpose)) problems.purpose = SECRET_WORDS;
  else if (!FIELDS.purpose.safeParse(purpose).success) {
    problems.purpose = 'Write it as one line of plain text.';
  }
  if (prompt.length > 800) problems.prompt = 'Keep the instructions to 800 characters.';
  else if (looksSecret(prompt)) problems.prompt = SECRET_WORDS;
  else if (!FIELDS.prompt.safeParse(prompt).success) {
    problems.prompt = 'Use plain text: no hidden or control characters.';
  }
  if (draft.kits.length === 0) problems.kits = 'Choose at least one tool.';
  else if (!FIELDS.kits.safeParse(draft.kits).success) {
    problems.kits = among(draft.kits, READER_KITS) ? READS_THE_PC : 'Choose each tool once.';
  }
  return problems;
}

/** The bee that the draft is, checked by the same schema as the main process uses, or null when it is not one. */
export function beeOf(draft: Draft, id: string): CustomBee | null {
  const parsed = CustomBeeSchema.safeParse({
    id,
    name: kept(draft.name),
    purpose: kept(draft.purpose),
    prompt: kept(draft.prompt),
    kits: draft.kits,
    maxSteps: draft.maxSteps,
    enabled: draft.enabled,
  });
  return parsed.success ? parsed.data : null;
}
