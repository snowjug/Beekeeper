/** The settings of the Queen, which sit in the AI section: each has a default, so older files still load. */
import { z } from 'zod';
import { REVIEW_MODES } from '../guardian/review';
import { CustomBeesSchema } from './agents/custom';
import { folderProblem } from './developer/paths';

/** The fewest and most steps (tool calls) one task may take, and what it takes when the user does not say. */
export const AGENT_STEPS = { min: 4, max: 40, fallback: 24 } as const;
/** The fewest and most minutes of work one task may take; a pause and waiting for an answer do not count. */
export const AGENT_MINUTES = { min: 1, max: 30, fallback: 10 } as const;
/** The longest test command of a project folder that can be kept (AG-07c). */
export const TEST_COMMAND_CHARS = 200;
/** A test command that can be kept: one line, not too long. */
export const TestCommandSchema = z
  .string()
  .max(TEST_COMMAND_CHARS)
  .regex(/^[^\r\n\0]*$/);

/**
 * How the Queen thinks about a task (AI-05): with the careful models first (what she always did, and the default), with the quick ones first, or automatically: quick for a short
 * request with one thing to do, and careful once the task goes badly (a step that failed or was refused again, a result that did not check out, a picture to look at).
 */
export const AGENT_MODES = ['deliberate', 'fast', 'auto'] as const;
export type AgentMode = (typeof AGENT_MODES)[number];

export const AGENT_MODE_LABELS: Readonly<Record<AgentMode, string>> = {
  deliberate: 'Careful',
  fast: 'Quick',
  auto: 'Automatic',
};

export const aiAgentShape = {
  /** The Queen plans requests that no command matches and carries them out step by step. Off until the user says so. */
  agentEnabled: z.boolean().default(false),
  /**
   * A task may look at the screen and work it (click, type, scroll), with the screen engine that has to be
   * downloaded first. Off until the user says so; every look and every step still goes through Guardian.
   */
  driveEnabled: z.boolean().default(false),
  /**
   * The model that plans a task is told which program was in front when the bar was opened (VI-12): its name from a list of common programs, such as "Notepad", and never a title or a word of a
   * window. It needs `driveEnabled` and Guardian's "Your screen" set to Always, and nothing is told in a private session. Off until the user says so; it goes to whichever model plans the task.
   */
  agentActiveContext: z.boolean().default(false),
  agentMaxSteps: z
    .number()
    .int()
    .min(AGENT_STEPS.min)
    .max(AGENT_STEPS.max)
    .default(AGENT_STEPS.fallback),
  agentMaxMinutes: z
    .number()
    .int()
    .min(AGENT_MINUTES.min)
    .max(AGENT_MINUTES.max)
    .default(AGENT_MINUTES.fallback),
  /**
   * Which kind of language model the Queen asks first for a task (see `AGENT_MODES`): the careful ones (the default, as it was), the quick ones, or automatically. It only chooses among the
   * models that the user set up, held to the same settings as the rest ("Keep questions on this PC", the spending limit); Guardian does not change with it. The bees keep the mode of their
   * role (quick) unless the Queen asks for a careful one for a part, and "Quick" holds every bee to it.
   */
  agentMode: z.enum(AGENT_MODES).default('deliberate'),
  /**
   * The Queen may hand a part of a task to another bee (the Worker Bee, the Scout Bee, the Memory Bee), which has only the tools of its role and is held by Guardian to the limits of
   * its role. It does nothing without `agentEnabled`. Off until the user says so; every step of every bee goes through Guardian as the Queen's own do, and the bees ask the user
   * one at a time.
   */
  agentTeamEnabled: z.boolean().default(false),
  /**
   * A task may read the words of a page of the web, at an address that a model gives it (the tool `fetch_page`: the Scout Bee has it while the bees help, the Queen herself when they do not). Off
   * until the user says so. Each page is asked about with the whole address in the question, only an https address of a site is read, and nothing is sent to the site but the request for the
   * page (see `src/main/net/pageFetch.ts`); once the user's memories were given to a model of the request no page is read.
   */
  agentReadPages: z.boolean().default(false),
  /**
   * A task may ask the plug-ins that the user approved for answers from sites (AG-17: the tool `use_plugin`). A plug-in is a manifest in the plug-ins folder of Beekeeper, and no code of it runs.
   * Off until the user says so; each call is asked about with the whole address.
   */
  agentPlugins: z.boolean().default(false),
  /**
   * A task may read the files of one folder of the user's (AG-07: the tools `project_list`, `project_read` and `project_search`; the Developer Bee has them while the bees help, the Queen herself
   * when they do not). Off until the user says so and chooses the folder. Nothing is changed or run; what is read goes to the model that does the task.
   */
  agentDeveloper: z.boolean().default(false),
  /** A task may change the files of that folder too (AG-07b: `project_edit` and `project_create`, the Queen's). Off; only with `agentDeveloper`. Each change is shown line by line and confirmed. */
  agentDeveloperEdits: z.boolean().default(false),
  /**
   * The command that tests that folder (AG-07c: `project_test`, the Queen's), typed by the user; '' for none, which is off. It is run as they would type it in a terminal there, and only after the question
   * that shows it.
   */
  developerTestCommand: TestCommandSchema.catch('').default(''),
  /** The folder that `agentDeveloper` reads, '' for none. It is chosen with a dialog of the main process; a window may only take it away. What may not be one (`folderProblem`) is read as none. */
  developerFolder: z
    .string()
    .refine((value) => value === '' || folderProblem(value) === null)
    .catch('')
    .default(''),
  /**
   * The Guardian Bee: a second look at a step before anyone is asked, by a quick language model that can only say no (see `src/main/guardian/review.ts`): off, the steps that change
   * something that matters, or every step. Off until the user says so: it asks a model about each step that it looks at, which takes a moment and goes to the same models as the rest.
   */
  guardianReview: z.enum(REVIEW_MODES).default('off'),
  /**
   * The Guardian Bee is required: when it cannot be had (no model, a failure, an answer that is not a verdict, no answer in time) a step that it was to look at is not done, instead of
   * going on as it would without it. Off until the user says so; it does nothing while `guardianReview` is off.
   */
  guardianReviewRequired: z.boolean().default(false),
  /**
   * The bees that the user made (AG-14; see `src/shared/hive/agents/custom.ts`): at most six, each with a name, what it is for, instructions in the user's words and the kits of tools that it may
   * use. What a bee may do is made from its kits in code, so what is written here can only narrow it. They are read one by one from the file (`parseStoredSettings`), and one that is not well formed
   * is left out. Only the settings window is given them. The words go to the language model that does the task, as the standing instructions do.
   */
  customBees: CustomBeesSchema.default([]),
};
