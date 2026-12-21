/**
 * Does a request ask Beekeeper to look at how the PC is doing? A complaint ("my computer is slow", "I am running out of memory") or a question ("why is my PC so
 * slow", "what is using all my memory") is no order, so the router of the Queen does not take it for one; with the doctor on, it is a request for the doctor's tools all
 * the same. A plain list and no model, English only, like `wantsAction`: a wrong guess costs little (the task finds nothing wrong, or answers in words). It is only asked
 * while the doctor is on, and it never decides anything that is done: what is read is asked of Guardian, and what is closed is asked of the user.
 */

/** What a person calls the machine that is slow. "system" and "desktop" are left out: they are also an operating system and the picture behind the windows. */
const SUBJECTS: ReadonlySet<string> = new Set([
  'computer',
  'computers',
  'pc',
  'laptop',
  'notebook',
  'machine',
  'windows',
]);

/** How a PC is said to be doing badly. */
const TROUBLES: ReadonlySet<string> = new Set([
  'slow',
  'slower',
  'slowly',
  'sluggish',
  'laggy',
  'lagging',
  'lags',
  'lag',
  'freezing',
  'freezes',
  'frozen',
  'hanging',
  'hangs',
  'crawling',
  'overheating',
  'unresponsive',
  'stuttering',
  'choppy',
]);

/** A request that is about a virus or malware is another job than this, whatever else it says. */
const ANOTHER_JOB: ReadonlySet<string> = new Set([
  'virus',
  'viruses',
  'malware',
  'antivirus',
  'spyware',
  'ransomware',
]);

const MACHINES = 'pc|computer|laptop|notebook|machine';
const RESOURCES =
  'memory|ram|cpu|processor|disk|drive|storage|hard drive|hard disk|c drive|d drive';

/** Complaints about a resource, said without saying whose it is: they are about this PC. */
const RESOURCE_COMPLAINTS: readonly RegExp[] = [
  /\b(?:out of|low on|short of|running out of|ran out of|not enough) (?:free |disk |drive |hard drive |hard disk |storage )?(?:memory|ram|space|storage)\b/,
  new RegExp(
    `\\b(?:${RESOURCES})(?: usage| use)? (?:is|are|keeps|stays|seems|gets|getting)(?: always| constantly| very| too| so| almost| nearly)* (?:full|high|maxed|maxed out|at 100%?|pegged|at the limit)\\b`,
  ),
  /\b(?:high|maxed out|full) (?:memory|ram|cpu|disk|processor)(?: usage| use)?\b/,
  /\b(?:100%|100 percent) (?:cpu|memory|ram|disk|processor)\b/,
  /\bno (?:disk |drive |storage )?space left\b/,
];

/** What is asked outright: to check, to diagnose, to find what uses the PC, to speed it up. */
const ASKS: readonly RegExp[] = [
  new RegExp(
    `\\b(?:check|test|scan|diagnose|inspect|analy[sz]e|examine) (?:up on )?(?:(?:my|the|this|our) )?(?:whole )?(?:${MACHINES})\\b`,
  ),
  new RegExp(`\\b(?:${MACHINES}|system|windows) health\\b`),
  /\bhealth ?check(?:up)?\b/,
  /\b(?:run|do|start|give me|perform) (?:a |an |the )?(?:pc |computer |system |performance )?(?:diagnostics?|diagnosis|performance check|health check|health report|checkup|check up)\b/,
  new RegExp(
    `\\bwhat(?:'s| is| are| has been)? (?:is |are )?(?:using|eating|hogging|taking up|using up|slowing(?: down)?|clogging)(?: up)? (?:all |most of |so much |too much )?(?:of )?(?:my |the )?(?:${RESOURCES}|disk space|space|resources|${MACHINES})\\b`,
  ),
  new RegExp(`\\bspeed up (?:my|the|this) (?:${MACHINES}|windows)\\b`),
  new RegExp(
    `\\bmake (?:my|the|this) (?:${MACHINES}|windows)(?: run)? (?:faster|quicker|snappier)\\b`,
  ),
  /\bfree up (?:some |more |a little |a bit of )?(?:memory|ram|disk space|space|storage)\b/,
  new RegExp(
    `\\bhow(?:'s| is| are) (?:my|the|this) (?:${MACHINES}|windows) (?:doing|running|performing)\\b`,
  ),
  new RegExp(`\\bis (?:my|the|this) (?:${MACHINES}) (?:ok|okay|healthy|fine|alright|all right)\\b`),
];

/** The most words that a request may have to be taken for a complaint: a long text that has "slow" in it is most likely about something else. */
const MAX_WORDS = 24;
/** How far after the machine its trouble may be said ("my computer has become really slow"), and how far before ("my really slow computer"). */
const MAX_WORDS_AFTER = 8;
const MAX_WORDS_BEFORE = 2;

function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[\u2019\u2018]/g, "'")
    .replace(/[^a-z0-9%' ]+/g, ' ')
    .split(/\s+/)
    .filter((word) => word !== '');
}

/** Whether the request is about how this PC is doing, and so for the doctor's tools. */
export function wantsDoctor(text: string): boolean {
  const spoken = words(text);
  if (spoken.length === 0 || spoken.length > MAX_WORDS) return false;
  if (spoken.some((word) => ANOTHER_JOB.has(word))) return false;
  const flat = spoken.join(' ');
  if (ASKS.some((pattern) => pattern.test(flat))) return true;
  if (RESOURCE_COMPLAINTS.some((pattern) => pattern.test(flat))) return true;
  return troubleOf(spoken);
}

/**
 * Whether the trouble is said of the machine: after it ("my computer is slow", "my pc keeps freezing", "everything on my pc is running slowly") or right before it ("my slow
 * computer"), and not a thing that happens to be near it ("play some slow music on my computer").
 */
function troubleOf(spoken: readonly string[]): boolean {
  return spoken.some((subject, at) => {
    if (!SUBJECTS.has(subject)) return false;
    return spoken.some((trouble, other) => {
      if (!TROUBLES.has(trouble)) return false;
      return other > at ? other - at <= MAX_WORDS_AFTER : at - other <= MAX_WORDS_BEFORE;
    });
  });
}
