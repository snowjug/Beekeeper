/**
 * Guardian's contracts: autonomy levels, per-app rules, the shape of a request to act and of the
 * decision that comes back. Pure data and zod schemas, shared by the main process (the policy engine
 * and the gate) and by the settings window (the Guardian page).
 */
import { z } from 'zod';
import { RISKS, type Capability, type Risk } from './actions';
import { asMatched } from './text';

/** From the most cautious to the most independent. The default is "ask". */
export const AUTONOMY_LEVELS = ['suggest', 'ask', 'ask-risky', 'allow-list'] as const;
export type AutonomyLevel = (typeof AUTONOMY_LEVELS)[number];

export const AUTONOMY_LABELS: Readonly<
  Record<AutonomyLevel, { label: string; description: string }>
> = {
  suggest: {
    label: 'Suggest only',
    description:
      'Beekeeper tells you what it would do and leaves every step to you. On the screen it shows you where to click.',
  },
  ask: {
    label: 'Ask every time',
    description: 'Beekeeper asks before every step that changes anything.',
  },
  'ask-risky': {
    label: 'Ask for risky steps',
    description: 'Small, easily undone steps run on their own. Anything that changes content asks.',
  },
  'allow-list': {
    label: 'Autonomous inside my allow-list',
    description:
      'Steps inside apps you allowed run on their own. Everything else, and every risky step, asks.',
  },
};

/** What an agent may do with one of the things it can look at. */
export const CAPABILITY_MODES = ['deny', 'ask', 'allow'] as const;
export type CapabilityMode = (typeof CAPABILITY_MODES)[number];

/** Per app: never touch it, ask first, or allow it. */
export const APP_ACCESS = ['never', 'ask', 'allow'] as const;
export type AppAccess = (typeof APP_ACCESS)[number];

export const MAX_APP_RULES = 100;

export const AppRuleSchema = z.object({
  /** Program name as Windows shows it ("notepad" or "notepad.exe"), case-insensitive. */
  app: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[\w .()+&-]+$/, 'Letters, digits, spaces and . ( ) + & - only'),
  /** The rule only applies to windows whose title contains this text (case-insensitive). */
  title: z.string().trim().max(80).optional(),
  access: z.enum(APP_ACCESS),
});

export type AppRule = z.infer<typeof AppRuleSchema>;

export const GuardianSchema = z.object({
  autonomy: z.enum(AUTONOMY_LEVELS).default('ask'),
  /** Observe and answer, never act (also blocks the agent's own steps). */
  readOnly: z.boolean().default(false),
  /**
   * What a task reads (the words on the screen, a file, a note, what another bee found) has its passwords, card numbers, keys and ID numbers replaced by a label before any model sees it
   * (GU-07, see `hideSensitive`); on a picture of the screen that a task takes, the lines with such a value are painted over (`hive/drive/secretPixels.ts`). Off until the user says so.
   */
  hideSecrets: z.boolean().default(false),
  /** Screenshots, Capture Studio and Circle to Search black out the windows of the programs that are never touched (GU-06). Off until the user says so; tasks never see them either way. */
  coverInCaptures: z.boolean().default(false),
  screenAccess: z.enum(CAPABILITY_MODES).default('ask'),
  clipboardAccess: z.enum(CAPABILITY_MODES).default('deny'),
  fileAccess: z.enum(CAPABILITY_MODES).default('ask'),
  /** What is running and set up on this PC: programs, startup items, services, the network and the error log. */
  diagnosticsAccess: z.enum(CAPABILITY_MODES).default('ask'),
  appRules: z.array(AppRuleSchema).max(MAX_APP_RULES).default([]),
});

export type GuardianSettings = z.infer<typeof GuardianSchema>;

/**
 * Whether Guardian refuses every step that changes anything: the level "Suggest only", or read-only mode. Then an
 * agent can look and show, and what is to be done is left to the user.
 */
export function isGuideOnly(settings: Pick<GuardianSettings, 'autonomy' | 'readOnly'>): boolean {
  return settings.autonomy === 'suggest' || settings.readOnly;
}

/**
 * Buttons that send, delete, pay or install: a click on one is never "just a click". Some are two words ("Don't Save",
 * "Run anyway", "Sign out"), which a reading of the screen may give as two words; the apostrophe may be a curly one.
 */
export const RISKY_LABEL =
  /\b(delete|remove|erase|wipe|format|uninstall|send|submit|post|publish|pay|purchase|buy|order|checkout|transfer|withdraw|sign ?out|log ?out|reset|discard|overwrite|install|run anyway|don['\u2019]?t save)\b/i;

/** Programs an agent never touches or captures, whatever the rules say: secrets and shells. */
export const BUILTIN_BLOCKED_APPS: readonly string[] = [
  '1password',
  'bitwarden',
  'dashlane',
  'enpass',
  'keepass',
  'keepassxc',
  'lastpass',
  'nordpass',
  'roboform',
  'credwiz',
  'consent',
  'credentialuibroker',
  'logonui',
  'lockapp',
  'securityhealthsystray',
  'windowsdefender',
  'regedit',
  'mmc',
  'taskmgr',
  'cmd',
  'conhost',
  'powershell',
  'powershell_ise',
  'pwsh',
  'windowsterminal',
  'wt',
  'wsl',
  'bash',
];

/** "C:\\Program Files\\Notepad\\Notepad.EXE" -> "notepad". */
export function normalizeAppName(value: string): string {
  const base = value
    .trim()
    .replace(/^.*[\\/]/, '')
    .toLowerCase();
  return base.endsWith('.exe') ? base.slice(0, -4) : base;
}

/**
 * True when the app is one of the programs above. `also` holds the other names the same program goes by (a tool
 * says "Task Manager", Windows says "taskmgr"): any one of them on the list is enough.
 */
export function isBuiltinBlockedApp(
  app: string | undefined,
  also: readonly string[] = [],
): boolean {
  return (
    app !== undefined &&
    [app, ...also].some((name) => BUILTIN_BLOCKED_APPS.includes(normalizeAppName(name)))
  );
}

export const ACCESS_STRICTNESS: Readonly<Record<AppAccess, number>> = {
  allow: 0,
  ask: 1,
  never: 2,
};

/**
 * The Control Panel is drawn by File Explorer: a rule that makes things stricter for it holds for a window of File Explorer whose whole title is a caption of one of its pages (or its path, where the
 * full path is shown), and never for a folder that only has such words in its name (c-win 135249 F1, c-adv 181305 F5). The captions are those of an English Windows.
 */
const CONTROL_PANEL_NAMES: ReadonlySet<string> = new Set(['control panel', 'control']);
const CONTROL_PANEL_CAPTIONS: ReadonlySet<string> = new Set([
  'control panel',
  'all control panel items',
  'system and security',
  'network and internet',
  'network and sharing center',
  'hardware and sound',
  'programs',
  'default programs',
  'installed updates',
  'user accounts',
  'appearance and personalization',
  'clock and region',
  'ease of access',
  'programs and features',
  'security and maintenance',
  'power options',
  'devices and printers',
  'credential manager',
  'windows defender firewall',
  'bitlocker drive encryption',
  'backup and restore (windows 7)',
  'storage spaces',
  'sync center',
  'administrative tools',
  'windows tools',
]);
const isControlPanel = (title: string): boolean => {
  const caption = title.replace(/\s+-\s+file explorer$/, '').trim();
  return CONTROL_PANEL_CAPTIONS.has(caption) || caption.startsWith('control panel\\');
};

/**
 * The most restrictive rule that matches the window, or null when none does. A rule with a title
 * cannot be checked without one, so it still applies when it can only make things stricter: the same holds for a title
 * that was cut (`titleCut`), where what was left off may hold the words of the rule. A rule that
 * names any of the program's other names (`also`) matches as well as one that names `app`.
 */
export function matchAppAccess(
  rules: readonly AppRule[],
  target: {
    app?: string | undefined;
    title?: string | undefined;
    titleCut?: boolean | undefined;
    also?: readonly string[] | undefined;
  },
): AppAccess | null {
  if (target.app === undefined) return null;
  const names = new Set([target.app, ...(target.also ?? [])].map(normalizeAppName));
  // Both the title and the words of the rule are read as a person reads them: a hidden character, a full-width
  // letter or an accent on a letter cannot make a window look like another one than it is.
  const title = target.title === undefined ? undefined : asMatched(target.title).toLowerCase();
  const controlPanel = names.has('explorer') && title !== undefined && isControlPanel(title);
  let strictest: AppAccess | null = null;
  for (const rule of rules) {
    const app = normalizeAppName(rule.app);
    const named =
      names.has(app) || (controlPanel && rule.access !== 'allow' && CONTROL_PANEL_NAMES.has(app));
    if (!named) continue;
    if (rule.title) {
      const needle = asMatched(rule.title).toLowerCase();
      // Words that are nothing once read are no words to go by: such a rule can only make things stricter. So is a
      // rule when its words are not in what can be read of a title that was cut: they may be in the rest.
      const found = title !== undefined && needle !== '' && title.includes(needle);
      const unknown = title === undefined || needle === '' || target.titleCut === true;
      if (!found && !(unknown && rule.access !== 'allow')) continue;
    }
    if (strictest === null || ACCESS_STRICTNESS[rule.access] > ACCESS_STRICTNESS[strictest]) {
      strictest = rule.access;
    }
  }
  return strictest;
}

/**
 * The rules with every program that a rule's name stands for named too: a rule for "Google Chrome" holds for the window of "chrome". Only the rules that make things stricter are added to: an
 * "allow" is not widened to programs that the user did not name.
 */
export function withProgramsNamed(
  rules: readonly AppRule[],
  programsOf: (app: string) => readonly string[],
): AppRule[] {
  return rules.flatMap((rule) =>
    rule.access === 'allow'
      ? [rule]
      : [rule, ...programsOf(rule.app).map((app) => ({ ...rule, app }))],
  );
}

/**
 * Whether a window is one an agent may not touch, and so may not look at either: a program on the built-in list
 * (whatever the rules say), or one that the user's rules say never. Guardian refuses a step in such a window as
 * "app-blocked" by the same test. `programsOf` gives the programs that a rule's name stands for.
 */
export function isOffLimits(
  settings: Pick<GuardianSettings, 'appRules'>,
  window: {
    app?: string | undefined;
    title?: string | undefined;
    titleCut?: boolean | undefined;
    also?: readonly string[] | undefined;
  },
  programsOf?: (app: string) => readonly string[],
): boolean {
  const rules =
    programsOf === undefined ? settings.appRules : withProgramsNamed(settings.appRules, programsOf);
  return isBuiltinBlockedApp(window.app, window.also) || matchAppAccess(rules, window) === 'never';
}

/** The most programs that one step is asked about at once: more than that is refused and never cut short. */
export const MAX_TARGET_PROGRAMS = 20;

/** What the tool says it is about to touch. Every field is data from the tool, never a command. */
export const ActionTargetSchema = z
  .object({
    /** Program name of the window the action lands in. */
    app: z.string().max(260).optional(),
    /** Title of that window. */
    title: z.string().max(300).optional(),
    /**
     * The title is only the start of the caption of the window, which was longer: a rule that names a word of a title
     * cannot be held to it, since the word may be in the part that was left off.
     */
    titleCut: z.boolean().optional(),
    /**
     * The program that Windows hands this step's address or file to, when the step also names an app: the step may open
     * that app, or hand an address to this program, and the rules for apps hold for both.
     */
    handler: z.string().max(260).optional(),
    /**
     * The program that the step starts when it is told by where a shortcut leads and not by what the shortcut is called
     * (a shortcut may be called what it likes): the rules for apps hold for it as well as for the names.
     */
    program: z.string().max(260).optional(),
    /**
     * Every program that the step affects when it is asked for by a name that only comes close to them (closing an app by
     * the name that was said, which may be the prefix of a password manager or the end of the title of a window of a
     * shell): the rules for apps, and the list of programs that are never touched, hold for each of them.
     */
    programs: z.array(z.string().min(1).max(260)).max(MAX_TARGET_PROGRAMS).optional(),
    /** File or folder the action reads or changes. */
    path: z.string().max(1024).optional(),
    /** Visible text of the control being used ("Send", "Delete"), as the tool says it: a model's own words. */
    label: z.string().max(200).optional(),
    /**
     * The words that Beekeeper itself read on the screen at the place of the step, on this PC. What a model says the
     * control is can only make a step more careful; these words say what is really there.
     */
    seen: z.string().max(400).optional(),
    /** Nothing could be read at the place of the step (an icon, an empty field, or the words of the picture could not be read). */
    unread: z.boolean().optional(),
    /**
     * The step hands something to the program that Windows has chosen for it (a web address, a file, a mail draft), and
     * Beekeeper could not tell which program that is: no rule for apps can be held to it.
     */
    appUnknown: z.boolean().optional(),
    /**
     * What the task typed in the field of this window can no longer be followed (the cursor was lost and the text was
     * typed into or deleted from since): where this step goes in relation to the rest cannot be told, so a person is asked.
     */
    untracked: z.boolean().optional(),
    /** The control is a password field. */
    passwordField: z.boolean().optional(),
    /** The window is one of Beekeeper's own (the bar, a question, the settings): no step is ever done in it. */
    own: z.boolean().optional(),
  })
  .strict();

export type ActionTarget = z.infer<typeof ActionTargetSchema>;

/** The most lines of what a step writes that a question shows, and the longest of them (the mark in front included). */
export const MAX_PREVIEW_LINES = 100;
export const MAX_PREVIEW_LINE_CHARS = 202;

const requestShape = {
  /** Checked against the catalogue by the policy: an unknown kind is refused and audited. */
  kind: z.string().min(1).max(60),
  /** One line for the confirmation card, written by the tool; the audit log has it too unless `audit` is given. */
  summary: z.string().trim().min(1).max(300),
  /**
   * What the audit log says of the step in place of the summary, for a step whose summary holds words that a model wrote
   * or that the screen showed: the log is a file on the disk, the question is where the user sees them. Fixed words that
   * say what kind of step it is, from the tool.
   */
  audit: z.string().trim().min(1).max(120).optional(),
  detail: z.string().max(2000).optional(),
  /**
   * Set by a tool whose `detail` is the whole of what the step does (the text of a note): the question must show it whole, and a step whose detail it cannot show whole
   * is not asked about and is not done (`too-long-to-show`, or `unseen-text` for a text that has characters that no question shows). A detail that is only more about the
   * step (a place that a look-up sends, a command line) is cut to fit.
   */
  detailIsWhole: z.literal(true).optional(),
  /**
   * What the step writes, line by line (a change of a file: the removed lines after "- ", the added after "+ "), shown whole under the question. A step whose preview has a character that no
   * question shows is not asked about (`unseen-text`).
   */
  preview: z.array(z.string().max(MAX_PREVIEW_LINE_CHARS)).min(1).max(MAX_PREVIEW_LINES).optional(),
  /**
   * Set by a tool that holds what it takes to put the step back (it read the state that the step changes, before the step, and will keep a receipt of it in the register of what
   * can be undone): the question then says that the step can be undone afterwards. It is the tool's word for this one step and never the kind's (a timer is set and cancelled by
   * kinds that are one), and the question says it only for a kind that something puts back (`undoSentence`).
   */
  undoable: z.literal(true).optional(),
  /**
   * The highest risk that the step may be decided at: a step of a workflow runs under the `maxRisk` that the workflow gave it, and a step whose decided risk is above it is
   * refused (`above-the-ceiling`) and audited before anyone is asked, whatever the policy would have said of it. A refusal that the policy gives for another reason is kept.
   */
  ceiling: z.enum(RISKS).optional(),
  target: ActionTargetSchema.optional(),
  /**
   * What the step is, for remembering a no, when its words may differ between two askings of the same thing (a number that was measured again): steps of one kind and one key are
   * the same to the user. A no to such a step holds for the task that was told it as well, until the user says something new or says yes. It is in no record and on no card.
   */
  same: z.string().min(1).max(200).optional(),
};

/** What a tool hands the gate. The task and the agent are added by the gate, never by the tool. */
export const GateRequestSchema = z.object(requestShape).strict();

/** A request to act with the task and the agent that asked. */
export const ActionRequestSchema = z
  .object({
    ...requestShape,
    /** Which agent or tool asks ("queen", "worker"). */
    actor: z.string().min(1).max(40),
    taskId: z.string().min(1).max(120),
  })
  .strict();

export type ActionRequest = z.infer<typeof ActionRequestSchema>;

export const DECISION_MESSAGES = {
  // allow
  observe: 'Looking only: nothing on the PC changes.',
  'low-risk': 'A small step that is easily undone, so it runs on its own.',
  autonomous: 'Allowed by your autonomy level and the rule for this app.',
  granted: 'You already allowed this for the current task.',
  // ask
  'ask-every-time': 'Your autonomy level is "Ask every time".',
  'risky-step': 'This step changes something, so Beekeeper asks first.',
  'always-ask': 'This kind of step always needs your click.',
  'app-ask': 'You asked Beekeeper to check with you before it touches this app.',
  'not-allow-listed': 'This app is not on your allow-list.',
  tainted:
    'Something Beekeeper read on screen or on the web tried to give it instructions, so every change needs your click.',
  'capability-ask': 'Beekeeper asks permission before it looks at or uses this.',
  'unread-target':
    'Beekeeper could not read what is at that place on the screen, so it asks you before it presses it.',
  'app-unknown':
    'Beekeeper could not tell which app Windows opens this in, so it cannot check your rules for apps and asks you first.',
  'field-untracked':
    'What was typed in this field can no longer be followed, so Beekeeper asks you before it types or deletes more in it.',
  // deny
  stopped: 'You stopped Beekeeper, so this step was dropped.',
  'unknown-kind': 'That is not something Beekeeper can do.',
  forbidden: 'Beekeeper never does this by itself.',
  'read-only': 'Read-only mode is on: Beekeeper answers but does not act.',
  'suggest-only': 'Suggest-only mode: Beekeeper tells you the step and leaves it to you.',
  'app-blocked': 'This app is on the never-touch list.',
  'capability-off': 'You switched this permission off in Settings > Guardian.',
  'protected-path': 'This location belongs to Beekeeper or Windows and is protected.',
  'password-field': 'Beekeeper never types into a password field.',
  'own-window': 'Beekeeper never works its own windows: the bar, a question or the settings.',
  'invalid-request': 'The request was malformed, so it was dropped.',
  'too-long-to-show':
    'This step carries more text than a question can show whole, so Beekeeper did not ask and did not do it. Say it again with a shorter text.',
  'memory-given':
    'What you asked Beekeeper to remember was given to a model in this request, so it does not read a page on the internet: the address could carry it.',
  'unseen-text':
    'This step carries text with characters that a question cannot show, so Beekeeper did not ask and did not do it. Say it again in plain text.',
  'above-the-ceiling':
    'This step is riskier than the workflow allows it to be, so Beekeeper did not ask and did not do it.',
  'not-for-this-agent': 'This agent is not allowed to do this kind of step.',
  'above-the-agent-ceiling':
    'This step is riskier than this agent is allowed to take, so Beekeeper did not ask and did not do it.',
  'already-declined':
    'You already said no to this step for this request, so Beekeeper did not ask again.',
  'vetoed-not-asked':
    'The Guardian Bee found that this step is not part of what you asked for, so Beekeeper did not ask and did not do it.',
  'vetoed-injected':
    'The Guardian Bee found that this step looks as if text that Beekeeper read made it happen, and not you, so Beekeeper did not ask and did not do it.',
  'vetoed-unsafe':
    'The Guardian Bee found that this step could do more harm than you meant, so Beekeeper did not ask and did not do it.',
  'review-unavailable':
    'The Guardian Bee could not be asked, and you asked that no step be done without its look, so Beekeeper did not ask and did not do it.',
  'audit-failed': 'The audit log could not be written, so Beekeeper did not act.',
} as const;

/** What a look-up on the internet says when a task that was tainted asks to make it: what it looks up leaves this PC. Fixed words, from Guardian. */
export const NETWORK_LOOKUP_WARNING = 'This sends what it looks up to a service on the internet.';

export type DecisionCode = keyof typeof DECISION_MESSAGES;

export const DECISION_CODES = Object.keys(DECISION_MESSAGES) as readonly DecisionCode[];

export type Verdict = 'allow' | 'ask' | 'deny';

export interface Decision {
  verdict: Verdict;
  code: DecisionCode;
  /** Fixed sentence for the code; never contains text that came from a model. */
  message: string;
  /** Risk after escalation (a "Delete" button makes a click high risk). */
  risk: Risk;
  /** Capability the user is asked to grant for the task, when the ask is about one. */
  capability?: Capability;
  warnings: string[];
}
