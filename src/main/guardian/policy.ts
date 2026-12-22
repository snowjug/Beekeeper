/**
 * Guardian's policy engine: one pure function that turns "an agent wants to do X to Y" into allow,
 * ask or deny. It never calls a model, never touches the disk and reads the clock from nobody, so
 * every rule is a table row in a test. Order matters and is part of the contract: a stop beats
 * everything, the hard limits (forbidden kinds, protected places, read-only mode, never-touch apps)
 * come next, and only then do the permissions and the autonomy level decide who gets asked.
 */
import { win32 } from 'node:path';
import {
  actsInApp,
  isActionKind,
  maxRisk,
  riskAtLeast,
  riskRank,
  specOf,
  type ActionKind,
  type Capability,
  type Risk,
} from '@shared/guardian/actions';
import {
  DECISION_MESSAGES,
  isBuiltinBlockedApp,
  matchAppAccess,
  NETWORK_LOOKUP_WARNING,
  normalizeAppName,
  RISKY_LABEL,
  withProgramsNamed,
  type ActionTarget,
  type AppAccess,
  type Decision,
  type DecisionCode,
  type GuardianSettings,
  type Verdict,
} from '@shared/guardian/policy';
import { asMatched } from '@shared/guardian/text';

export interface PolicyInput {
  /** Checked against the catalogue here: anything else is refused. */
  kind: string;
  target?: ActionTarget | undefined;
}

export interface PolicyContext {
  settings: GuardianSettings;
  /** The task started before the last emergency stop, so nothing more may run for it. */
  stopped?: boolean;
  /** Untrusted content that tried to give instructions was read during this task. */
  tainted?: boolean;
  /** What the user asked Beekeeper to remember was given to a model of this request (see `TaskTree`): a step that sends an address to the internet is then dropped. */
  memoryGiven?: boolean;
  /** Permissions the user already granted for this task. */
  granted?: ReadonlySet<Capability>;
  /** Places an agent may neither read nor change (Beekeeper's data, Windows, credentials). */
  protectedPaths?: readonly string[];
  /**
   * The programs an app name stands for, as Windows names them: a tool says "Task Manager", the list of programs
   * that are never touched says "taskmgr". Every name is held to the list and to the user's rules as well.
   */
  programsOf?: (app: string) => readonly string[];
}

const CAPABILITY_SETTING = {
  screen: 'screenAccess',
  clipboard: 'clipboardAccess',
  files: 'fileAccess',
  diagnostics: 'diagnosticsAccess',
} as const satisfies Record<Capability, keyof GuardianSettings>;

const TYPING_KINDS: ReadonlySet<ActionKind> = new Set([
  'input.type',
  'input.key',
  'clipboard.paste',
]);
/** The steps that type into a field or delete from it, which the text of the field is followed through. */
const FIELD_KINDS: ReadonlySet<ActionKind> = new Set(['input.type', 'input.key']);
/** A control's visible label says what pressing it does. */
const LABELLED_KINDS: ReadonlySet<ActionKind> = new Set([
  'input.click',
  'input.drag',
  'input.key',
  'clipboard.paste',
]);
const WINDOW_INPUT_KINDS: ReadonlySet<ActionKind> = new Set([
  'input.click',
  'input.drag',
  'input.type',
  'input.key',
  'clipboard.paste',
]);

/**
 * The steps that press something at a place of the screen: they ask when nothing could be read there. A paste is one
 * of them when it is a click (the model calls a click "Paste"): the tools only say a place is unread for a step that has
 * one, so a keystroke paste is never asked about for it.
 */
const UNREAD_KINDS: ReadonlySet<ActionKind> = new Set([
  'input.click',
  'input.drag',
  'clipboard.paste',
]);
/** The steps that press something at a place of the screen: in a launcher they start programs as well. */
const PRESSING_KINDS: ReadonlySet<ActionKind> = new Set(['input.click', 'input.drag']);

/**
 * Programs that start other programs. What is typed or pressed in one can run anything (a command in the address bar
 * of File Explorer, a name in the box of the Start menu, the Run dialog), and a click or a drag in one starts programs
 * as well (a double-click on a file in File Explorer runs it, and the same program is the desktop and the taskbar), so a
 * step there is never "just typing" or "just a click", whatever the rules and the level say.
 */
const LAUNCHER_PROGRAMS: ReadonlySet<string> = new Set([
  'explorer',
  'searchhost',
  'searchapp',
  'searchui',
  'startmenuexperiencehost',
  'shellexperiencehost',
]);

/** Windows where a keystroke or click can sign in, pay or reveal a secret. */
const SENSITIVE_TITLE =
  /\b(password|passcode|sign ?in|log ?in|payment|checkout|banking|bank|credit card|wallet|seed phrase|recovery key|two-factor|authenticator)\b/i;

export type PathCheck = 'ok' | 'protected' | 'invalid';

function isInside(root: string, target: string): boolean {
  const rel = win32.relative(win32.resolve(root), target);
  return rel === '' || (rel !== '..' && !rel.startsWith('..\\') && !win32.isAbsolute(rel));
}

/**
 * Windows paths only (Beekeeper runs there, and the answer must not depend on the host running the
 * tests). Paths that cannot be compared with a prefix are refused rather than guessed at: relative
 * paths, device paths, alternate data streams and 8.3 short names. Tools canonicalise paths first.
 */
export function checkPath(path: string, protectedRoots: readonly string[]): PathCheck {
  if (!win32.isAbsolute(path)) return 'invalid';
  if (/^\\\\[?.]\\/.test(path)) return 'invalid';
  if ([...path].some((char) => char.charCodeAt(0) < 32)) return 'invalid';
  if (path.slice(2).includes(':')) return 'invalid';
  if (/~\d/.test(path)) return 'invalid';
  const target = win32.resolve(path);
  return protectedRoots.some((root) => isInside(root, target)) ? 'protected' : 'ok';
}

function escalate(
  kind: ActionKind,
  base: Risk,
  target: ActionTarget | undefined,
  programs: readonly string[],
): { risk: Risk; warnings: string[] } {
  let risk = base;
  const warnings: string[] = [];
  // What a model says the control is, and what Beekeeper itself read at the place: either one is enough to be careful,
  // and neither can make a step less so.
  if (
    LABELLED_KINDS.has(kind) &&
    [target?.label, target?.seen].some(
      (words) => words !== undefined && RISKY_LABEL.test(asMatched(words)),
    )
  ) {
    risk = maxRisk(risk, 'high');
    warnings.push('This looks like a button that sends, deletes, pays or installs.');
  }
  const names = programs.map(normalizeAppName);
  if (
    (TYPING_KINDS.has(kind) || PRESSING_KINDS.has(kind)) &&
    names.some((name) => LAUNCHER_PROGRAMS.has(name))
  ) {
    risk = maxRisk(risk, 'high');
    warnings.push(
      'This window can start programs, so a step like this one always needs your click.',
    );
  }
  if (
    target?.title !== undefined &&
    WINDOW_INPUT_KINDS.has(kind) &&
    SENSITIVE_TITLE.test(asMatched(target.title))
  ) {
    risk = maxRisk(risk, 'high');
    warnings.push('This window looks like a sign-in, payment or banking page.');
  } else if (target?.titleCut === true && WINDOW_INPUT_KINDS.has(kind)) {
    // A title that was cut cannot be read for a sign-in or a payment either: what is left off may be what says so.
    risk = maxRisk(risk, 'high');
    warnings.push(
      'The title of this window is too long to be read whole, so it cannot be told what it is.',
    );
  }
  return { risk, warnings };
}

function decision(
  verdict: Verdict,
  code: DecisionCode,
  risk: Risk,
  extra: { capability?: Capability; warnings?: string[] } = {},
): Decision {
  return {
    verdict,
    code,
    message: DECISION_MESSAGES[code],
    risk,
    ...(extra.capability === undefined ? {} : { capability: extra.capability }),
    warnings: extra.warnings ?? [],
  };
}

/** A program that a step is about, with the other names it goes by. */
interface StepProgram {
  app: string;
  also: readonly string[];
  title?: string;
  titleCut?: boolean;
}

/**
 * The programs a step is about: the app that it names, in the window that it names, the program that Windows hands its
 * address or file to, the program that a shortcut it starts leads to, and every program that a name that only comes close
 * to them was found to mean (the processes that closing an app by a name would close). The others have no window yet, so
 * no title can be known for them.
 */
function programsOfStep(target: ActionTarget | undefined, ctx: PolicyContext): StepProgram[] {
  const programs: StepProgram[] = [];
  if (target?.app !== undefined) {
    programs.push({
      app: target.app,
      also: ctx.programsOf?.(target.app) ?? [],
      ...(target.title === undefined ? {} : { title: target.title }),
      ...(target.titleCut === true ? { titleCut: true } : {}),
    });
  }
  if (target?.handler !== undefined) {
    programs.push({ app: target.handler, also: ctx.programsOf?.(target.handler) ?? [] });
  }
  if (target?.program !== undefined) {
    programs.push({ app: target.program, also: ctx.programsOf?.(target.program) ?? [] });
  }
  for (const program of target?.programs ?? []) {
    programs.push({ app: program, also: ctx.programsOf?.(program) ?? [] });
  }
  return programs;
}

/**
 * What the rules say of all the programs of a step: never when any one is never touched, ask when any one is to be asked
 * about, and allow only when every one of them is allowed, since one that is allowed does not make another so.
 */
function combineAccess(accesses: readonly (AppAccess | null)[]): AppAccess | null {
  if (accesses.includes('never')) return 'never';
  if (accesses.includes('ask')) return 'ask';
  return accesses.length > 0 && accesses.every((access) => access === 'allow') ? 'allow' : null;
}

export function decide(input: PolicyInput, ctx: PolicyContext): Decision {
  const { settings } = ctx;
  const target = input.target;

  if (!isActionKind(input.kind)) {
    return decision('deny', ctx.stopped ? 'stopped' : 'unknown-kind', 'forbidden');
  }
  const kind = input.kind;
  const spec = specOf(kind);
  if (ctx.stopped) return decision('deny', 'stopped', spec.risk);
  if (spec.risk === 'forbidden') return decision('deny', 'forbidden', spec.risk);

  if (target?.passwordField === true && TYPING_KINDS.has(kind)) {
    return decision('deny', 'password-field', spec.risk);
  }

  // A step in a window of Beekeeper itself could answer its own question, or change its own settings: never.
  if (target?.own === true && spec.risk !== 'observe') {
    return decision('deny', 'own-window', spec.risk);
  }

  const isFileKind = kind.startsWith('file.');
  if (target?.path !== undefined) {
    const check = checkPath(target.path, ctx.protectedPaths ?? []);
    if (check === 'invalid') return decision('deny', 'invalid-request', spec.risk);
    if (check === 'protected') return decision('deny', 'protected-path', spec.risk);
  } else if (isFileKind) {
    return decision('deny', 'invalid-request', spec.risk);
  }

  if (spec.risk !== 'observe' && settings.readOnly) return decision('deny', 'read-only', spec.risk);

  // What a model of the request was told of the user's memories could be in the address of a page, which is sent to a site: no page is read then, whatever is asked.
  if (spec.network === true && spec.risk !== 'observe' && ctx.memoryGiven === true) {
    return decision('deny', 'memory-given', spec.risk);
  }

  const programs = programsOfStep(target, ctx);
  // A rule holds for the program that its name stands for, however the user wrote it.
  const rules =
    ctx.programsOf === undefined
      ? settings.appRules
      : withProgramsNamed(settings.appRules, ctx.programsOf);
  const appAccess = combineAccess(programs.map((program) => matchAppAccess(rules, program)));
  if (
    programs.some((program) => isBuiltinBlockedApp(program.app, program.also)) ||
    appAccess === 'never'
  ) {
    return decision('deny', 'app-blocked', spec.risk);
  }

  // A step that changes something and also uses what the user keeps on the clipboard (a paste) needs the same
  // permission as reading it: off is off, whatever the autonomy level and the program's rule say.
  const needs = spec.risk === 'observe' ? undefined : spec.capability;
  const needsMode = needs === undefined ? undefined : settings[CAPABILITY_SETTING[needs]];
  if (needsMode === 'deny') return decision('deny', 'capability-off', spec.risk);

  if (spec.risk === 'observe') {
    // A look is never asked about, but one that sends words that were written for it to a service on the internet is a way to hand out what the
    // task has read: once the task is tainted it asks, at every level, and the question says that what it looks up leaves this PC.
    if (spec.network === true && ctx.tainted === true) {
      return decision('ask', 'tainted', spec.risk, { warnings: [NETWORK_LOOKUP_WARNING] });
    }
    if (spec.capability === undefined) return decision('allow', 'observe', spec.risk);
    const mode = settings[CAPABILITY_SETTING[spec.capability]];
    if (mode === 'deny') return decision('deny', 'capability-off', spec.risk);
    if (mode === 'allow') return decision('allow', 'observe', spec.risk);
    if (ctx.granted?.has(spec.capability)) return decision('allow', 'granted', spec.risk);
    return decision('ask', 'capability-ask', spec.risk, { capability: spec.capability });
  }

  if (settings.autonomy === 'suggest') return decision('deny', 'suggest-only', spec.risk);

  const { risk, warnings } = escalate(
    kind,
    spec.risk,
    target,
    programs.flatMap((program) => [program.app, ...program.also]),
  );
  const inApp = actsInApp(kind);
  const rule = inApp ? appAccess : null;
  const result = (verdict: Verdict, code: DecisionCode): Decision =>
    decision(verdict, code, risk, { warnings });

  let outcome: Decision;
  if (riskAtLeast(risk, 'high')) {
    outcome = result('ask', 'always-ask');
  } else if (rule === 'ask') {
    outcome = result('ask', 'app-ask');
  } else if (settings.autonomy === 'ask') {
    outcome = result('ask', 'ask-every-time');
  } else if (settings.autonomy === 'ask-risky') {
    const ceiling: Risk = rule === 'allow' ? 'medium' : 'low';
    outcome =
      riskRank(risk) <= riskRank(ceiling)
        ? result('allow', rule === 'allow' ? 'autonomous' : 'low-risk')
        : result('ask', 'risky-step');
  } else {
    const onTheList = inApp ? rule === 'allow' : risk === 'low';
    outcome = onTheList ? result('allow', 'autonomous') : result('ask', 'not-allow-listed');
  }

  const needsGrant = needs !== undefined && needsMode === 'ask' && !ctx.granted?.has(needs);

  // Why a step is asked about besides what the level, the rule and the risk say: the reason that a step that would run on
  // its own is asked about instead, and what else there is to say for a step that asks anyway. All of them are said in the
  // one question, and a question about one is no answer to another: the click that allows the clipboard is not the answer
  // to the orders that were read. The first of them leads, in the order in which they have always been put first; what was
  // read leads when something was.
  const reasons: { code: DecisionCode; warning?: string }[] = [];
  // A press at a place where nothing could be read is a press of something that is not known: a model's word for it
  // is not a reason to let it run on its own. It asks, whatever the level and the rule for the app say.
  if (target?.unread === true && UNREAD_KINDS.has(kind)) {
    reasons.push({
      code: 'unread-target',
      warning:
        'Beekeeper could not read what is at that place, so it cannot tell what pressing it does.',
    });
  }
  // A step that hands something to a program that Windows chose, when Beekeeper could not tell which one: no rule for
  // apps can be held to a program that is not known, so it asks, whatever the level and the rules say.
  if (target?.appUnknown === true) {
    reasons.push({
      code: 'app-unknown',
      warning:
        'Beekeeper could not tell which app this opens in, so your rules for apps could not be checked.',
    });
  }
  // Typing or deleting in a field whose text can no longer be followed cannot be held against what it really holds: it
  // asks, whatever the level and the rule for the app say.
  if (target?.untracked === true && FIELD_KINDS.has(kind)) {
    reasons.push({
      code: 'field-untracked',
      warning:
        'Beekeeper can no longer follow what was typed in this field, so it cannot tell what this step would make of it.',
    });
  }
  if (ctx.tainted) reasons.push({ code: 'tainted' });

  if (outcome.verdict !== 'allow') {
    // One question for the step, the permission and what else there is to say: a step that asked anyway keeps its reason
    // and gains the permission, and the orders that were read lead what is said besides, then what could not be read,
    // then what the step itself looks like. Without it the card of the default level, or of a step that always asks, would
    // not say that the task had read orders, and a click on it would be taken for a click on a question that said so.
    const said = [
      ...(ctx.tainted ? [DECISION_MESSAGES.tainted] : []),
      ...reasons.flatMap((reason) => reason.warning ?? []),
    ];
    return {
      ...outcome,
      warnings: [...said, ...outcome.warnings],
      ...(needsGrant ? { capability: needs } : {}),
    };
  }

  if (reasons.length === 0 && !needsGrant) return outcome;
  const lead = reasons.find((reason) => reason.code === 'tainted') ?? reasons[0];
  return decision('ask', lead?.code ?? 'capability-ask', risk, {
    warnings: [...warnings, ...reasons.flatMap((reason) => reason.warning ?? [])],
    ...(needsGrant ? { capability: needs } : {}),
  });
}
