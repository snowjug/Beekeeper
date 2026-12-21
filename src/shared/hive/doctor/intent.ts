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

const USING =
  '(?:using|uses?|eating|hogging|taking up|using up|slowing(?: down)?|clogging)(?: up)?';
const PROGRAMS = 'program|programs|app|apps|application|applications|process|processes|software';

/**
 * What is asked of which program, or which processes, use the memory, the processor or the room: the questions that a command which knows the figure of the whole PC
 * (`system-info`) cannot answer. "what is using my memory", "which program is eating my ram".
 */
const ATTRIBUTION: readonly RegExp[] = [
  new RegExp(
    `\\bwhat(?:'s| is| are| has been)? (?:is |are )?${USING} (?:all |most of |so much |too much )?(?:of )?(?:my |the )?(?:${RESOURCES}|disk space|space|resources|${MACHINES})\\b`,
  ),
  new RegExp(
    `\\b(?:which|what) (?:${PROGRAMS}) (?:is |are |has been )?${USING} (?:all |most of |so much |too much |the most )?(?:of )?(?:my |the )?(?:${RESOURCES}|disk space|space|resources|${MACHINES})\\b`,
  ),
  new RegExp(
    `\\b(?:which|what) (?:${PROGRAMS}) (?:is |are |has been )?${USING} (?:the most|most|a lot)\\b`,
  ),
];

/** What is asked outright: to check, to diagnose, to find what uses the PC, to speed it up. */
const ASKS: readonly RegExp[] = [
  new RegExp(
    `\\b(?:check|test|scan|diagnose|inspect|analy[sz]e|examine) (?:up on )?(?:(?:my|the|this|our) )?(?:whole )?(?:${MACHINES})\\b`,
  ),
  new RegExp(`\\b(?:${MACHINES}|system|windows) health\\b`),
  /\bhealth ?check(?:up)?\b/,
  /\b(?:run|do|start|give me|perform) (?:a |an |the )?(?:pc |computer |system |performance )?(?:diagnostics?|diagnosis|performance check|health check|health report|checkup|check up)\b/,
  ...ATTRIBUTION,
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

/** What a person calls the connection that is slow or down. */
const NETWORK_SUBJECTS: ReadonlySet<string> = new Set([
  'internet',
  'wifi',
  'wireless',
  'network',
  'ethernet',
  'broadband',
  'connection',
]);

/** How a connection is said to be doing badly, in the words that come after it: "is really slow", "keeps dropping", "is not working", "won't connect". */
const NETWORK_TROUBLE =
  /\b(?:slow|slower|slowly|sluggish|laggy|lagging|lags?|dropping|drops|dropped|disconnecting|disconnects|disconnected|cutting out|cuts out|going down|goes down|went down|unstable|flaky|spotty|unreliable|intermittent|choppy|crawling|weak|terrible|awful|useless|broken|down|dead|not working|(?:isn't|aren't|wasn't) working|stopped working|(?:doesn't|does not|won't|will not) work|(?:won't|will not) (?:connect|load)|not connecting)\b/;

/** The same, said before the connection: "slow internet", "I have terrible wifi". */
const NETWORK_TROUBLE_BEFORE =
  /\b(?:slow|slower|sluggish|laggy|unstable|flaky|spotty|unreliable|weak|terrible|awful|useless|bad|poor|crappy)\b/;

/** Things that carry the word of a connection and are not the connection: a browser, a bank, a drive on the network, the password of a Wi-Fi. */
const NOT_THE_CONNECTION =
  /\b(?:internet (?:explorer|banking|provider|bill|plan|company|cafe|archive|security|service provider)|network (?:drive|drives|folder|folders|share|shares|printer|printers|security|key|administrator)|wifi (?:password|key|name|passwords)|(?:social|neural) networks?)\b/g;

/** Another device than this PC is the one that is meant. */
const ANOTHER_DEVICE =
  /\b(?:phone|iphone|android|tablet|ipad|tv|television|printer|xbox|playstation|ps5|kindle|alexa)\b/;

/** What is asked of the connection outright: to check it, to fix it, whether it works, whether the PC is on it. */
const NETWORK_THINGS = 'internet|wifi|wireless|network|ethernet|broadband|connection';
const NETWORK_ASKS: readonly RegExp[] = [
  new RegExp(
    `\\b(?:check|test|diagnose|troubleshoot|fix|scan|inspect|analy[sz]e|examine|repair) (?:up on )?(?:(?:my|the|this|our) )?(?:${NETWORK_THINGS})\\b`,
  ),
  new RegExp(
    `\\bis (?:my|the|this|our) (?:${NETWORK_THINGS})(?: connection)? (?:working|down|up|ok|okay|fine|alright|all right|connected|online|stable)\\b`,
  ),
  /\bam i (?:connected|online|offline)\b/,
  new RegExp(`\\b(?:no|lost|lose|losing) (?:the |my |our )?(?:${NETWORK_THINGS})\\b`),
  /\b(?:can't|cant|cannot|can not|couldn't|unable to|not able to) (?:get|go) (?:back )?online\b/,
  new RegExp(
    `\\b(?:can't|cant|cannot|can not|couldn't|unable to|not able to|won't|wont) (?:connect|get connected)(?: to| onto)? (?:the |my |any |our )?(?:${NETWORK_THINGS}|web)\\b`,
  ),
  /\b(?:can't|cant|cannot|can not|couldn't) (?:get|go) (?:on|onto) (?:the )?(?:internet|web|wifi|network)\b/,
];

/** A measure of how fast the connection is, which the doctor does not make: it is no request for it. */
const SPEED_TEST =
  /\b(?:speed ?test|(?:check|test|measure|run) (?:my |the )?(?:internet|wifi|network|download|upload|connection) speed)\b/;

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
  return troubleOf(spoken) || networkTroubleOf(flat);
}

/**
 * Whether the request asks which program, or which processes, use the memory, the processor or the room ("what is using my memory", "which program uses the most"): the question
 * that a command which knows only the figure of the whole PC cannot answer, and that is for the doctor's tools when they are on. A question of a figure ("how much RAM do I have",
 * "what is my cpu usage") is not one of these.
 */
export function asksWhatUses(text: string): boolean {
  const spoken = words(text);
  if (spoken.length === 0 || spoken.length > MAX_WORDS) return false;
  if (spoken.some((word) => ANOTHER_JOB.has(word))) return false;
  const flat = spoken.join(' ');
  return ATTRIBUTION.some((pattern) => pattern.test(flat));
}

/**
 * Whether the request is about the connection of this PC: the internet, the Wi-Fi, the network said to be slow, down or dropping, or asked about outright. A request about
 * another device (a phone, a TV), about a measure of speed (that is no check of the doctor), or about what only has the word in its name (a browser, a bank) is not.
 */
function networkTroubleOf(flat: string): boolean {
  // "Wi-Fi" and "wi fi" are one word.
  const said = flat.replace(/\bwi fi\b/g, 'wifi').replace(NOT_THE_CONNECTION, ' ');
  if (SPEED_TEST.test(said) || ANOTHER_DEVICE.test(said)) return false;
  if (NETWORK_ASKS.some((pattern) => pattern.test(said))) return true;
  const spoken = said.split(/\s+/).filter((word) => word !== '');
  return spoken.some((subject, at) => {
    if (!NETWORK_SUBJECTS.has(subject)) return false;
    const after = spoken.slice(at + 1, at + 1 + MAX_WORDS_AFTER).join(' ');
    const before = spoken.slice(Math.max(0, at - MAX_WORDS_BEFORE), at).join(' ');
    return NETWORK_TROUBLE.test(after) || NETWORK_TROUBLE_BEFORE.test(before);
  });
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
