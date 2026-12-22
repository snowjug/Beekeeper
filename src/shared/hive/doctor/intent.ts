/**
 * Does a request ask Beekeeper to look at how the PC is doing? A complaint ("my computer is slow", "I am running out of memory") or a question ("why is my PC so
 * slow", "what is using all my memory") is no order, so the router of the Queen does not take it for one; with the doctor on, it is a request for the doctor's tools all
 * the same. A plain list and no model, English only, like `wantsAction`: a wrong guess costs little (the task finds nothing wrong, or answers in words). It is only asked
 * while the doctor is on, and it never decides anything that is done: what is read is asked of Guardian, and what is closed is asked of the user.
 */
import { parseErrorQuery } from './errors';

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
/** The most words of a request that may still be about the connection (see `wantsNetwork`): a long complaint is a request, and a page that was pasted is not. */
const MAX_WORDS_ABOUT_THE_CONNECTION = 120;
/** Where one thing that is said ends and the next begins. */
const CLAUSE_ENDS = /[.!?;,\n]+|\b(?:although|and|because|but|though|whereas)\b/i;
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

/** The words before a "connection" that make it that of this PC. */
const OWN_CONNECTION =
  'my|our|the|this|internet|wifi|wireless|network|ethernet|broadband|wired|lan|home|office|hotspot|no|lost|lose|losing|slow|bad|poor|unstable|flaky|spotty|unreliable|weak|terrible|awful|crappy|useless';
/** A "connection" that is not this PC's internet connection: of something else by the word before it (a database, a Bluetooth device), or to something else (a meeting, a server). */
const ELSEWHERE_CONNECTION = new RegExp(
  // With the word of a connection before it ("the network connection to the server"), or it would still be read as one of this PC (c-sec 055526 F1).
  `(?<!(?:^| )(?:${OWN_CONNECTION}) )(?<!^)\\bconnections?\\b|(?:\\b(?:network|wifi|wireless|ethernet|broadband) )?\\bconnections? (?:to|with|between) (?!(?:(?:my|the|our|this) )?(?:internet|web|wifi|wireless|network|router|modem)\\b)`,
  'g',
);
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

/** What a PC that goes off or stops by itself is said to do: "restarted", "keeps rebooting", "shut itself down", "turns off", "crashed". */
const STOPS =
  '(?:restart(?:s|ed|ing)?|reboot(?:s|ed|ing)?|shut(?:s|ting)? (?:itself )?down|turn(?:s|ed|ing)? (?:itself )?off|power(?:s|ed|ing)? (?:itself )?off|crash(?:es|ed|ing)?|blue ?screen(?:s|ed|ing)?)';
const MACHINE_OR_WINDOWS = `(?:${MACHINES}|windows)`;

/**
 * What the machine itself is said to do ("my pc restarted", "my computer keeps crashing", "why did my laptop blue screen"): a complaint about this PC, whatever it was doing at the time
 * ("when I play a game", "during a video call", "while playing music"). An order to do it ("restart my pc") is no such request: its verb comes first, and the machine comes before the verb
 * only in what a PC did.
 */
const MACHINE_STOPS: readonly RegExp[] = [
  new RegExp(
    `\\b${MACHINE_OR_WINDOWS} (?:(?:keeps|kept|just|suddenly|randomly|always|sometimes|often|again|constantly|is|was|has been|has|had) )*${STOPS}\\b`,
  ),
  new RegExp(
    `\\bwhy (?:did|does|do|is|has|was) (?:my|the|this|our) ${MACHINE_OR_WINDOWS} (?:(?:keep|just|suddenly|randomly) )*${STOPS}\\b`,
  ),
];

/**
 * What else is asked of the record that Windows keeps of the past (DO-05): a blue screen said outright, the event log or the error log asked about, and the errors that the PC has had.
 * Said with no machine that does something, these are for the doctor only when nothing in the words makes them a title or a topic of something else (see `eventsTroubleOf`).
 */
const EVENT_ASKS: readonly RegExp[] = [
  /\b(?:blue ?screen|bsod|stop code|bug ?check)\b/,
  /\b(?:check|show|open|read|view|see|find|scan|look at|looking at|look in|go through|what(?:'s| is) in|what(?:'s| is) on) (?:me )?(?:the |my |this |our )?(?:windows |pc |computer )?(?:event (?:log|logs|viewer)|error (?:log|logs)|system (?:log|logs)|crash (?:log|logs|reports?))\b/,
  new RegExp(
    `\\b(?:what|which) (?:errors|crashes) (?:does|did|has|have|is|are|were|was) (?:my |the |this |our )?${MACHINE_OR_WINDOWS}\\b`,
  ),
  new RegExp(
    `\\b(?:any|are there|is there|were there|show me|list|check for|find) (?:(?:any|the|recent|my) )*(?:errors?|crashes|crash reports?) (?:in|on|of|from) (?:my |the |this |our )?${MACHINE_OR_WINDOWS}\\b`,
  ),
];

/** What makes a "blue screen" or a "crash" something else than a fault of this PC, whatever else is said: a colour, a wallpaper, a course, a shirt. */
const NOT_A_FAULT =
  /\b(?:wallpaper|background|saver|colou?r|paint|theme|shirt|dress|course|lesson|tutorial)\b/;

/** What a PC may be doing when it crashes, and what a title is made of: a song, a film, a game. It says nothing of a fault until the words say whose it is. */
const MEDIA = /\b(?:play|song|songs|album|music|movie|video|game)\b/;

/** An order to play, watch or listen to something: what a "blue screen" or a "crash" in it is the title of ("play the song blue screen"), and no fault of this PC. */
const MEDIA_ORDER =
  /^(?:(?:please|hey|ok|okay|just|can you|could you|would you|will you|i want you to|i would like you to) )*(?:play|queue|put on|watch|listen to|stream|search for)\b/;

const STARTING_WITH = '(?:start(?:s|ing)?|launch(?:es|ing)?|open(?:s|ing)?|load(?:s|ing)?)(?: up)?';
const STARTING_AT =
  '(?:start(?:s|ing)?|launch(?:es|ing)?|open(?:s|ing)?|load(?:s|ing)?|run(?:s|ning)?)(?: up)?';
/** The moments in the life of a PC that things are said to start at. */
const AT_BOOT = `(?:(?:at|on|during) (?:startup|start up|boot|boot up|login|log in|logon|sign in)|when windows (?:starts|boots|loads)|when (?:i|you|we) (?:log|sign) in|when (?:i|you|we) (?:start|turn on|boot|power on|switch on) (?:up )?(?:my|the|this|our) (?:${MACHINES}))`;
const SLOW_WORDS =
  '(?:forever|ages|an eternity|a long time|so long|too long|long|slow|slower|slowly|sluggish|terrible|awful|painful|painfully slow|\\d+ (?:minutes?|mins?)|a few minutes|several minutes)';
const VERY = '(?:(?:very|really|so|too|way|extremely|incredibly|painfully) )*';

/**
 * What is asked of what starts with Windows (DO-08): the programs that start up with the PC, the startup apps or items, a PC that takes long to start or to boot, a slow startup. Each
 * pattern holds a cue that is about the PC starting (Windows, the PC, startup, boot, signing in): a program that is slow to start ("photoshop takes forever to start"), a business that is a
 * "startup", and a program that is asked to start ("start Notepad", "start my pc") are not such requests.
 */
const STARTUP_ASKS: readonly RegExp[] = [
  /\b(?:startup|start up|boot|login|log in|logon|sign in) (?:programs?|apps?|applications?|items?|entries|software|list)\b/,
  // "what starts with windows", "programs that run at startup", "stop spotify from opening at boot".
  new RegExp(`\\b\\w+ (?:(?:that|which|from) )?${STARTING_WITH} with windows\\b`),
  new RegExp(`\\b\\w+ (?:(?:that|which|from) )?${STARTING_AT} ${AT_BOOT}`),
  new RegExp(
    `\\b(?:programs?|apps?|applications?|software) (?:from )?(?:start(?:ing)?|launch(?:ing)?|open(?:ing)?|run(?:ning)?|load(?:ing)?) automatically\\b`,
  ),
  // "my pc takes forever to start", "windows is slow to boot", "my laptop takes 5 minutes to start up".
  new RegExp(
    `\\b(?:${MACHINES}|windows) (?:(?:is|are|has been|was|gets|got|takes|take|taking|seems to take|started taking|has started taking|keeps taking) )?(?:about |almost |over |nearly )?${VERY}${SLOW_WORDS}(?: to| at| when| while| for)? (?:start|boot|start up|boot up|starting|booting|starting up|booting up|turn on|turning on|log in|sign in|come on|wake up)\\b`,
  ),
  new RegExp(
    `\\b(?:${MACHINES}|windows) (?:boots|starts|starts up|boots up|loads) ${VERY}(?:slow|slowly|forever|late)\\b`,
  ),
  // "slow startup", "my boot time is long", "slow at startup".
  /\b(?:slow|slower|sluggish|long|terrible|awful|bad|poor) (?:startup|start up|boot|boot up|boot time|startup time|start up time)\b/,
  new RegExp(
    `\\b(?:startup|start up|boot|boot up|boot time|startup time|start up time) (?:is|are|was|takes|seems|has become|got|gets) ${VERY}${SLOW_WORDS}\\b`,
  ),
  /\b(?:slow|slower|sluggish|laggy) (?:at|on|during|when) (?:startup|start up|boot|boot up|login|logon|sign in)\b/,
];

function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[\u2019\u2018]/g, "'")
    .replace(/[^a-z0-9%' ]+/g, ' ')
    .split(/\s+/)
    .filter((word) => word !== '');
}

/** The words of a request that the doctor may be asked, or nothing for one that is empty or long (a long text that has a word of the trouble in it is most likely about something else) or that is another job. */
function askedOf(text: string): { spoken: string[]; flat: string } | null {
  const spoken = words(text);
  if (spoken.length === 0 || spoken.length > MAX_WORDS) return null;
  if (spoken.some((word) => ANOTHER_JOB.has(word))) return null;
  return { spoken, flat: spoken.join(' ') };
}

/** Whether the request is about how this PC is doing, and so for the doctor's tools. */
export function wantsDoctor(text: string): boolean {
  const asked = askedOf(text);
  if (asked === null) return false;
  const { spoken, flat } = asked;
  if (ASKS.some((pattern) => pattern.test(flat))) return true;
  if (RESOURCE_COMPLAINTS.some((pattern) => pattern.test(flat))) return true;
  return (
    troubleOf(spoken) ||
    // As the tools are found for a task (c-adv 062706 F4): a phone in one clause does not take back the PC's trouble in another.
    connectionTroubleIn(text) ||
    eventsTroubleOf(flat) ||
    startupTroubleOf(flat) ||
    servicesTroubleOf(flat) ||
    crashTroubleOf(flat) ||
    backgroundAskOf(flat) ||
    reportAskOf(flat)
  );
}

/**
 * Whether the request asks which program, or which processes, use the memory, the processor or the room ("what is using my memory", "which program uses the most"): the question
 * that a command which knows only the figure of the whole PC cannot answer, and that is for the doctor's tools when they are on. A question of a figure ("how much RAM do I have",
 * "what is my cpu usage") is not one of these.
 */
export function asksWhatUses(text: string): boolean {
  const asked = askedOf(text);
  return asked !== null && ATTRIBUTION.some((pattern) => pattern.test(asked.flat));
}

/**
 * Whether the request is about what the PC did that nobody asked it to (it restarted, shut down or crashed by itself, a blue screen) or about the log of Windows asked about outright,
 * which is what the check of the system log is for (DO-05). A request about another device, and one that only has the words in a song, a game or a course, is not.
 */
export function wantsEvents(text: string): boolean {
  const asked = askedOf(text);
  return asked !== null && eventsTroubleOf(asked.flat);
}

function eventsTroubleOf(flat: string): boolean {
  if (ANOTHER_DEVICE.test(flat) || NOT_A_FAULT.test(flat) || MEDIA_ORDER.test(flat)) return false;
  // What the PC itself does is a complaint, whatever it was doing at the time (a game, a video call, music).
  if (MACHINE_STOPS.some((pattern) => pattern.test(flat))) return true;
  if (MEDIA.test(flat)) return false;
  return EVENT_ASKS.some((pattern) => pattern.test(flat));
}

/**
 * Whether the request is about the connection of this PC (the internet, the Wi-Fi or the network said to be slow, down or dropping, or asked about): what the internet checks are for. It is
 * asked of the words of a task that is under way, which may be longer than a request that the router takes, and it is true when it is so as a whole or in one of its clauses: what is said of
 * a phone in one does not take back what is said of this PC in another.
 */
export function wantsNetwork(text: string): boolean {
  const spoken = words(text);
  if (spoken.length === 0 || spoken.length > MAX_WORDS_ABOUT_THE_CONNECTION) return false;
  if (spoken.some((word) => ANOTHER_JOB.has(word))) return false;
  return connectionTroubleIn(text);
}

/** A trouble of the connection in the words as a whole or in one of their clauses. */
function connectionTroubleIn(text: string): boolean {
  return [text, ...text.split(CLAUSE_ENDS)].some((part) => networkTroubleOf(words(part).join(' ')));
}

/**
 * Whether the request is about what starts with Windows or about a PC that takes long to start: what the check of the startup entries is for (DO-08). A request about another device (a
 * phone that is slow to start) is not.
 */
export function wantsStartup(text: string): boolean {
  const asked = askedOf(text);
  return asked !== null && startupTroubleOf(asked.flat);
}

function startupTroubleOf(flat: string): boolean {
  if (ANOTHER_DEVICE.test(flat)) return false;
  return STARTUP_ASKS.some((pattern) => pattern.test(flat));
}

/**
 * The other device is meant, for the requests of the services: the list of `ANOTHER_DEVICE` without the printer, which a PC prints to and whose queue (the Print Spooler) is on this PC.
 */
const OTHER_DEVICE =
  /\b(?:phone|iphone|android|tablet|ipad|tv|television|xbox|playstation|ps5|kindle|alexa)\b/;

/** An order to do something with a service or a program ("restart the print spooler", "open services") is no complaint: its verb comes first, and the router of the Queen has it. */
const SERVICE_ORDER =
  /^(?:(?:please|hey|ok|okay|just|can you|could you|would you|will you|i want you to|i would like you to|beekeeper) )*(?:open|launch|start|run|restart|stop|kill|disable|enable|turn|set|configure|install|uninstall|play|go to|reset)\b/;

/** How a service, or what it does, is said to be doing badly. */
const SERVICE_TROUBLE =
  "stopped|stops|stopping|failed|fails|failing|crashed|crashes|crashing|disabled|not running|(?:isn't|aren't|wasn't|weren't) running|broken|stuck|hung|hanging|frozen|missing|terminated|unexpectedly|not starting|not working|(?:isn't|aren't|wasn't) working|(?:won't|wont|will not|doesn't|does not|didn't|did not|can't|cant|cannot|can not|couldn't) (?:start|run|work|install|update|connect|print)";

/** What a person asks of a service that is not a trouble: whether it runs. */
const SERVICE_STATE = `${SERVICE_TROUBLE}|running|started|enabled`;

/** The services that people name, by what Windows calls them or by what they do. A name that is also a word of everyday speech ("bits") is not here. */
const SERVICE_NAMES =
  'print spooler|spooler|windows update service|windows audio|audio service|audio endpoint builder|wlan autoconfig|wlan service|dns client|dhcp client|background intelligent transfer|windows installer service|windows search|windows firewall service|windows time service|windows defender service|bluetooth support service|security center|sysmain|superfetch|workstation service|network location awareness';

/**
 * The words that fit a part of Windows that a service runs: after the subject ("windows update is stuck") or, for a few words, before it ("no sound"). The window is the same as for a
 * connection that is said to be slow: a trouble that is said far from its subject is about something else.
 */
function near(subject: string, trouble: string): RegExp {
  return new RegExp(
    `\\b(?:${subject})\\b(?: \\S+){0,${MAX_WORDS_AFTER.toString()}} (?:${trouble})(?![\\w'])|\\b(?:${trouble})(?![\\w'])(?: \\S+){0,${MAX_WORDS_BEFORE.toString()}} (?:${subject})\\b`,
  );
}

/** What is asked of the services outright, and what is said of the parts of Windows that run on them: printing, updates, sound, Bluetooth and the clock of this PC. */
const SERVICE_ASKS: readonly RegExp[] = [
  /\b(?:check|list|show|find|scan|look at|looking at|diagnose|inspect|analy[sz]e|review) (?:me )?(?:(?:all|any|my|the|this|our|windows|pc|computer|system|stopped|failed|disabled|running|which|what) ){0,3}services\b/,
  near('services?', SERVICE_STATE),
  near(SERVICE_NAMES, SERVICE_STATE),
  near(
    'printer|printing|print jobs?|print queue',
    "stuck|hung|frozen|hanging|offline|not responding|not working|(?:isn't|aren't|wasn't) working|(?:won't|wont|will not|doesn't|does not|can't|cant|cannot|can not) work|errors?",
  ),
  /\b(?:won't|wont|will not|can't|cant|cannot|can not|couldn't|unable to|doesn't|does not|didn't|isn't)(?: \S+){0,2} (?:print|printing|printed)\b|\bnot (?:printing|printed)\b/,
  near(
    'windows updates?|updating windows',
    `${SERVICE_TROUBLE}|keeps|error|errors|loop|looping|forever|0%`,
  ),
  /\b(?:no|lost|lose|losing) (?:the |my |any )?(?:sound|audio)\b/,
  near(
    'sound|audio|speakers?|headphones?|microphone|mic',
    "not working|stopped working|isn't working|aren't working|doesn't work|won't work|gone|dead|cut out",
  ),
  /\b(?:can't|cant|cannot|can not|couldn't) hear (?:anything|any sound|a thing)\b/,
  near(
    'bluetooth',
    `${SERVICE_TROUBLE}|disconnecting|disconnects|disappeared|gone|greyed out|grayed out|not showing|not connecting|not found`,
  ),
  /\b(?:pc|computer|laptop|windows|system) (?:clock|time)(?: \S+){0,3} (?:wrong|off|incorrect|not (?:right|correct|syncing|updating)|drifting)\b/,
];

/**
 * Whether the request is about the services of Windows (DO-09): which have failed or stopped, whether one runs, or a part of Windows that runs on one and does not work (a printer that does
 * not print, Windows Update that is stuck, no sound, Bluetooth that does not connect). A request about another device (a phone's Bluetooth, the sound of a TV), an order (restart the print
 * spooler, open services) and a text that only has the word in some other use are not.
 */
export function wantsServices(text: string): boolean {
  const asked = askedOf(text);
  return asked !== null && servicesTroubleOf(asked.flat);
}

function servicesTroubleOf(flat: string): boolean {
  if (OTHER_DEVICE.test(flat) || SERVICE_ORDER.test(flat)) return false;
  return SERVICE_ASKS.some((pattern) => pattern.test(flat));
}

/** The programs that people name, and the words for one that is not named. */
const PROGRAM_SUBJECTS =
  'apps?|applications?|programs?|software|games?|browsers?|chrome|edge|firefox|word|excel|outlook|powerpoint|onenote|teams|zoom|skype|spotify|steam|discord|slack|whatsapp|photoshop|premiere|vlc|file explorer|explorer|onedrive|vs code|visual studio|obs';
/** How a program is said to crash or to freeze. */
const CRASHING =
  "(?:crash(?:es|ed|ing)?|freez(?:es|ing)|froze|frozen|(?:stops?|stopped|not|isn't) responding|hangs|hanging|hung|(?:keeps?|kept) closing|clos(?:es|ing) (?:by itself|on its own|suddenly|randomly|unexpectedly))";
/** What only a program does, for one that is named by no word of the list. */
const HARD_CRASH = '(?:crash(?:es|ing)?|freez(?:es|ing)|(?:stops?|stopping|not) responding)';
/** A word that may be a word of a program's name: not the machine, a part of it, another device, a possessive, or a thing that is no program. */
const NOT_A_PROGRAM = `${MACHINES}|windows|system|screen|monitor|mouse|keyboard|display|audio|sound|camera|webcam|microphone|phone|iphone|android|tablet|ipad|tv|television|printer|car|bus|train|plane|bike|motorcycle|truck|drone|boat|ship|market|economy|server|website|site|page|internet|wifi|network|router|modem|connection|it|this|that|he|she|they|you|we|our|your|his|her|their|everything|something|anything|friend|brother|sister|dad|mom|mum|guest|roommate|flatmate|cousin|kid|kids|baby|dog|cat|weather|lake|river|ground|water|room|meeting`;
/** The name of a program that no list holds: up to three words ("Adobe Acrobat Reader", "Paint.NET" heard as two), and ".exe". */
const ANY_PROGRAM = `(?!(?:${NOT_A_PROGRAM})\\b)[a-z][a-z0-9]{2,30}(?: (?!(?:${NOT_A_PROGRAM})\\b)[a-z0-9]{1,30}){0,2}(?: exe)?`;
const CRASH_ASKS: readonly RegExp[] = [
  // "chrome keeps crashing", "my games are freezing", "word is not responding".
  new RegExp(
    `\\b(?:${PROGRAM_SUBJECTS}) (?:(?:keeps?|kept|is|are|has|have|was|just|always|constantly|randomly|suddenly|sometimes|still|again|really) )*${CRASHING}\\b`,
  ),
  // "why does chrome keep closing", "why is my browser freezing".
  new RegExp(
    `\\bwhy (?:does|do|is|are|did|has|have) (?:(?:my|the|this) )?(?:${PROGRAM_SUBJECTS}) (?:keep )?(?:${CRASHING}|closing)\\b`,
  ),
  // A program that is named by no word of the list ("notepad keeps crashing", "why does rundll32 keep freezing"): only what a program does, and only with "keeps" or "why".
  new RegExp(`^(?:(?:my|the|this) )?${ANY_PROGRAM} (?:keeps?|kept) (?:on )?${HARD_CRASH}\\b`),
  new RegExp(
    `\\bwhy (?:does|do|did|has|is) (?:(?:my|the|this) )?${ANY_PROGRAM} (?:keep|keeps|always|constantly) (?:on )?${HARD_CRASH}\\b`,
  ),
  // "which programs crashed", "what apps keep crashing".
  new RegExp(
    `\\b(?:which|what) (?:of my )?(?:programs?|apps?|applications?) (?:(?:have|has|keeps?|are|is) )?${CRASHING}\\b`,
  ),
  /\b(?:crashed|crashing|frozen|hung) (?:programs?|apps?|applications?)\b/,
];

/**
 * Whether the request is about programs that crash or freeze (DO-05): what the check of the crashes is for. The PC that crashes or restarts by itself is a matter of the System log
 * (see `wantsEvents`), and a program on another device is none of this PC's.
 */
export function wantsCrashes(text: string): boolean {
  const asked = askedOf(text);
  return asked !== null && crashTroubleOf(asked.flat);
}

function crashTroubleOf(flat: string): boolean {
  if (ANOTHER_DEVICE.test(flat)) return false;
  return CRASH_ASKS.some((pattern) => pattern.test(flat));
}

/** A request about what runs in the background (DO-07): which programs run without a window, or whether something odd is running. */
const BACKGROUND_ASKS: readonly RegExp[] = [
  // "what is running in the background", "which programs are running in the background", "what's going on in the background".
  /\b(?:what(?:'s| is| are)?|which|show me|list|any) (?:(?:programs?|apps?|applications?|processes|tasks|things?|stuff|else) )?(?:(?:is|are) )?(?:running|going on) in the background\b/,
  /\b(?:show|list|check|what are) (?:me )?(?:(?:my|the|all) )?background (?:processes|programs|apps|tasks)\b/,
  /\bbackground (?:processes|programs|apps|tasks) (?:are )?(?:using|slowing|eating|taking)\b/,
  // "is something odd running", "is anything suspicious running on my pc".
  /\b(?:something|anything) (?:odd|weird|strange|suspicious|unusual|fishy|dodgy) (?:is )?running\b/,
  /\bis (?:there )?(?:something|anything) (?:running|going on) (?:in the background|on (?:my|this) (?:pc|computer|laptop))\b/,
];

export function wantsBackground(text: string): boolean {
  const asked = askedOf(text);
  return asked !== null && backgroundAskOf(asked.flat);
}

function backgroundAskOf(flat: string): boolean {
  if (ANOTHER_DEVICE.test(flat)) return false;
  return BACKGROUND_ASKS.some((pattern) => pattern.test(flat));
}

/** A request to save what the doctor found (DO-15): "save a diagnostic report", "write a report of what you found". */
const REPORT_ASKS: readonly RegExp[] = [
  /\b(?:save|make|write|create|export|generate) (?:me )?(?:a |the )?(?:diagnostic|diagnostics|diagnosis|pc|computer|health|troubleshooting) report\b/,
  /\b(?:save|make|write|create) (?:me )?(?:a |the )?report (?:of|on|about) (?:what you (?:found|checked)|the (?:check|checks|diagnosis)|my (?:pc|computer))\b/,
  /\bsave (?:what you (?:found|checked)|the diagnosis|the results of the checks?)\b/,
];

export function wantsReport(text: string): boolean {
  const asked = askedOf(text);
  return asked !== null && reportAskOf(asked.flat);
}

function reportAskOf(flat: string): boolean {
  if (ANOTHER_DEVICE.test(flat)) return false;
  return REPORT_ASKS.some((pattern) => pattern.test(flat));
}

/**
 * Whether the request is about the connection of this PC: the internet, the Wi-Fi, the network said to be slow, down or dropping, or asked about outright. A request about
 * another device (a phone, a TV), about a measure of speed (that is no check of the doctor), or about what only has the word in its name (a browser, a bank) is not.
 */
function networkTroubleOf(flat: string): boolean {
  // "Wi-Fi" and "wi fi" are one word.
  const said = flat
    .replace(/\bwi fi\b/g, 'wifi')
    .replace(NOT_THE_CONNECTION, ' ')
    .replace(ELSEWHERE_CONNECTION, ' ');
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

/** What is asked of an error: what it means, what it is, how to fix it, why it came. */
const ERROR_ASKS =
  /\b(?:mean|means|meaning|explain|what(?:'s| is| are| does)|why (?:am i getting|do i get|did i get|is it saying)|how (?:do i|can i|to) fix|fix|help|error|errors|code|failed|failure|bsod|bug check|stop code)\b/;
/** What makes a number a sum or a conversion and no error code ("what is 0x1000 plus 0x20", "what is 0x80070005 in decimal"): not a word that only happens to be there ("it happened three times"). */
const ARITHMETIC =
  /\b(?:convert|calculate|multiply|sum of|difference of)\b|\b(?:in|to|into|as) (?:decimal|binary|octal|hex|hexadecimal)\b|\b(?:decimal|binary|octal) (?:value|form|number|equivalent)\b|\b(?:0x[0-9a-f]+|\d+) (?:plus|minus|times|divided by|multiplied by) (?:0x[0-9a-f]+|\d+)\b/;
/** The same, written with a sign: the signs are not words, so they are looked for in the text as it is. */
const SIGNED_SUM = /(?:0x[0-9a-f]+|\b\d+)\s*[+*\u00d7]\s*(?:0x[0-9a-f]+|\d+)\b/i;
/** The name of an error, as it is pasted: the words in it ("virus" in ERROR_VIRUS_INFECTED) say nothing of what is asked about. */
const ERROR_NAME = /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g;
/** A name with ERROR_ or STATUS_ in front is a name however it is typed, as the table finds it: other words joined by "_" are read as one only in capitals. */
const PREFIXED_ERROR_NAME = /\b(?:error|status)(?:_[a-z0-9]+)+\b/gi;
/** A word that says that the number is an error. */
const ERRORISH = /\b(?:error|errors|code|errno|errorlevel|status|bsod|bug check|blue screen)\b/;

/**
 * Whether the request is to be told what a code that Windows showed means (DO-10): a code that the user pastes (0x80070005, error 1603, the name of an error, the stop code of a blue
 * screen, an event of the log) and a question about it. A small number in hex or a number in decimal is an error only when the words say so ("what is 0xff" is not), a sum or a
 * conversion is not, and neither is a code on another device.
 */
export function wantsErrorExplained(text: string): boolean {
  const asked = askedOf(text.replace(ERROR_NAME, 'error').replace(PREFIXED_ERROR_NAME, 'error'));
  if (asked === null) return false;
  const { flat } = asked;
  if (ARITHMETIC.test(flat) || SIGNED_SUM.test(text) || ANOTHER_DEVICE.test(flat)) return false;
  if (!ERROR_ASKS.test(flat)) return false;
  const query = parseErrorQuery(text);
  if (query === null) return false;
  if (query.kind === 'value' && query.value < 0x80000000) {
    // A number below the codes that fail (a failure has the highest bit set) is an error only when the words say so: "what is 0xff" and "what is 0x10000" are not asking about one.
    return ERRORISH.test(flat);
  }
  return true;
}
