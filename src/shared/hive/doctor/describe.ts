/**
 * What the doctor says, in plain words: for a person (a card, the voice) and for the model that plans a task (which reads the same words, inside a block that is
 * marked as data). Everything is made of fixed words, numbers and the names of programs (which are plain names, or nothing: see `programName`).
 */
import type { EvidenceRecord } from './evidence';
import type { Diagnosis, Finding } from './findings';
import type { ApplyRefusal, ProposalStatus, ProposalView } from './fixes';
import type { Gap, GapCode, GapPart } from './readings';
import { SERVICES, type ServiceTopic } from './services';
import { THRESHOLDS } from './thresholds';
import { describeVerify, type AppliedFix } from './verify';

const GAP_PART_WORDS: Readonly<Record<GapPart, string>> = {
  health: 'how busy the PC is',
  cpu: 'the processor',
  memory: 'the memory',
  disks: 'the disks',
  programs: 'the programs that use the PC',
  network: 'the network',
  adapters: 'the network adapters',
  connectivity: 'what Windows says of the connection',
  proxy: 'the proxy settings',
  probes: 'the internet checks',
  'system-log': 'the system log',
  'application-log': 'the application log',
  startup: 'the programs that start with Windows',
  services: 'the services of Windows',
  background: 'where the programs in the background run from',
  activity: 'how busy the drives and the graphics processor are',
  'drive-activity': 'how busy the drives are',
  gpu: 'the graphics processor',
};

const GAP_CODE_WORDS: Readonly<Record<GapCode, string>> = {
  unsupported: 'this PC does not offer it',
  unavailable: 'it is not available on this PC',
  denied: 'Windows did not allow it',
  declined:
    'it is kept on another computer or drive, or reached through a link, so it was not looked at',
  timeout: 'it took too long',
  failed: 'it did not work',
  invalid: 'Windows gave an answer that could not be used',
  stopped: 'it was stopped',
  partial: 'only part of it could be read',
};

export function describeGap(gap: Gap): string {
  return `${GAP_PART_WORDS[gap.part]} (${GAP_CODE_WORDS[gap.code]})`;
}

export const SEVERITY_WORDS = { problem: 'Problem', warning: 'Warning', info: 'Note' } as const;

const count = (n: number, one: string, many: string): string =>
  `${n.toString()} ${n === 1 ? one : many}`;

/** "no problems", "1 problem", "2 warnings": what a check came to, in the words of its worst finding. A check of the log that found nothing says what it looked for and that it is the past. */
export function headlineOf(diagnosis: Diagnosis, subject: CheckSubject = 'pc'): string {
  const problems = diagnosis.findings.filter((finding) => finding.severity === 'problem').length;
  const others = diagnosis.findings.length - problems;
  if (diagnosis.findings.length === 0) {
    if (diagnosis.gaps.length > 0) return 'I could not read everything';
    return SUBJECTS[subject].clear;
  }
  const parts: string[] = [];
  if (problems > 0) parts.push(count(problems, 'problem', 'problems'));
  if (others > 0) parts.push(count(others, 'warning or note', 'warnings or notes'));
  return parts.join(' and ');
}

function fixLine(fix: ProposalView): string {
  return `- ${fix.id}: ${fix.title}. ${fix.preview.join(' ')}`;
}

function evidenceLine(record: EvidenceRecord): string {
  return `- ${record.id}: ${record.label}: ${record.value}`;
}

function findingLines(
  finding: Finding,
  fixes: ReadonlyMap<string, ProposalView>,
  index: number,
): string[] {
  const offered = finding.fixes.flatMap((id) => fixes.get(id) ?? []);
  const lines = [
    `${(index + 1).toString()}. ${SEVERITY_WORDS[finding.severity]}: ${finding.title}. ${finding.summary}`,
    `   Evidence: ${finding.evidence.join(', ')}.${
      offered.length === 0
        ? ''
        : ` Fix ${offered.map((fix) => fix.id).join(', ')}: ${offered.map((fix) => fix.title).join('; ')}.`
    }`,
  ];
  return lines;
}

/**
 * What a check is about: the words of its heading, which records are the figures that it looked at, how it speaks of what it looked at, and what it says when it found nothing
 * (`clear` for the headline and the line of the timeline, `quiet` for the voice). A check of the log is about the past, and a quiet log is no proof that the PC is fine: it says what
 * it looked for and not "nothing looks wrong".
 */
const SUBJECTS = {
  pc: {
    heading: 'PC check',
    figures: ['metric', 'program'],
    whole: 'this PC',
    clear: 'nothing looks wrong',
    quiet: 'Nothing looks wrong with this PC right now.',
  },
  network: {
    heading: 'Network check',
    figures: ['network', 'probe'],
    whole: 'the network',
    clear: 'nothing looks wrong',
    quiet: 'Nothing looks wrong with the network right now.',
  },
  internet: {
    heading: 'Internet check',
    figures: ['network', 'probe'],
    whole: 'the internet connection',
    clear: 'nothing looks wrong',
    quiet: 'Nothing looks wrong with the internet connection right now.',
  },
  log: {
    heading: 'System log check',
    figures: ['event'],
    whole: 'the system log',
    clear: `nothing that I recognise in the system log of the last ${THRESHOLDS.events.windowDays.toString()} days`,
    quiet: `I found nothing that I recognise in the system log of the last ${THRESHOLDS.events.windowDays.toString()} days. That is about the past, and I did not read the Application log.`,
  },
  crashes: {
    heading: 'Crash check',
    figures: ['crash'],
    whole: 'the programs that crashed',
    clear: 'no program that keeps crashing or freezing',
    quiet: `I found no program that keeps crashing or freezing in the last ${THRESHOLDS.crashes.windowDays.toString()} days. That is about the past, and only what Windows recorded in the Application log.`,
  },
  startup: {
    heading: 'Startup check',
    figures: ['startup'],
    whole: 'what starts with Windows',
    clear: 'nothing that I would suggest turning off',
    quiet:
      'I found nothing among what starts with Windows that I would suggest turning off. I read only the startup lists and the Startup folders.',
  },
  // The states of the services that were asked about are in the evidence, each once, and what could not be read comes first: an answer that stands on part of the services must say so before it says anything else.
  services: {
    heading: 'Services check',
    figures: [],
    whole: 'the services of Windows',
    clear: 'nothing wrong with the services that I look at',
    quiet: `I found nothing wrong with the services that I look at, now or in the last ${THRESHOLDS.services.windowDays.toString()} days. I look at only a short list of services of Windows.`,
    gapsFirst: true,
  },
  background: {
    heading: 'Background check',
    figures: ['program'],
    whole: 'what runs in the background',
    clear: 'nothing in the background that stands out',
    quiet:
      'I found nothing in the background that stands out. I looked at the programs without a window: how much they use, and whether they run from a Temp or Downloads folder.',
  },
} as const satisfies Record<
  string,
  {
    heading: string;
    figures: readonly EvidenceRecord['kind'][];
    whole: string;
    clear: string;
    quiet: string;
    gapsFirst?: boolean;
  }
>;

export type CheckSubject = keyof typeof SUBJECTS;

/**
 * The check, as words for a card and for a model: how many findings, each with what it stands on, the fixes that may be applied by their ids, what could not be
 * read, and the evidence. The ids are what the model gives back to apply a fix (it never names a program or a process). `note` is one line for the timeline of a
 * task, and `speech` is for the voice: the worst finding first, with no id and no abbreviation.
 */
export function describeDiagnosis(
  diagnosis: Diagnosis,
  subject: CheckSubject = 'pc',
): {
  text: string;
  note: string;
  speech: string;
} {
  const about = SUBJECTS[subject];
  const fixes = new Map(diagnosis.proposals.map((fix) => [fix.id, fix] as const));
  const lines: string[] = [`${about.heading}: ${headlineOf(diagnosis, subject)}.`];
  const unread =
    diagnosis.gaps.length > 0
      ? `Could not read: ${diagnosis.gaps.map(describeGap).join('; ')}.`
      : null;
  const gapsFirst = 'gapsFirst' in about && about.gapsFirst;
  if (unread !== null && gapsFirst) lines.push('', unread);
  if (diagnosis.findings.length > 0) {
    lines.push('');
    diagnosis.findings.forEach((finding, index) => {
      lines.push(...findingLines(finding, fixes, index));
    });
  } else {
    const figures = diagnosis.evidence.filter((record) =>
      (about.figures as readonly string[]).includes(record.kind),
    );
    if (figures.length > 0) {
      lines.push('', ...figures.map((record) => `${record.label}: ${record.value}.`));
    }
  }
  if (diagnosis.proposals.length > 0) {
    lines.push(
      '',
      'Fixes that may be applied (the user is asked first):',
      ...diagnosis.proposals.map(fixLine),
    );
  }
  if (unread !== null && !gapsFirst) lines.push('', unread);
  if (diagnosis.evidence.length > 0) {
    lines.push('', 'Evidence:', ...diagnosis.evidence.map(evidenceLine));
  }
  const worst = diagnosis.findings[0];
  const note =
    worst === undefined
      ? diagnosis.gaps.length > 0
        ? 'could not read everything'
        : about.clear
      : `${headlineOf(diagnosis, subject)}: ${worst.title.charAt(0).toLowerCase()}${worst.title.slice(1)}`;
  const speech =
    worst === undefined
      ? diagnosis.gaps.length > 0
        ? `I could not read everything about ${about.whole}.`
        : about.quiet
      : diagnosis.findings.length > 1
        ? `${worst.spoken} There ${diagnosis.findings.length === 2 ? 'is one more thing' : `are ${(diagnosis.findings.length - 1).toString()} more things`} to look at.`
        : worst.spoken;
  return { text: lines.join('\n'), note, speech };
}

/** Why a check could not be made. */
export function describeNoCheck(reason: 'off' | 'stopped' | 'internet-off'): string {
  switch (reason) {
    case 'off':
      return 'The PC doctor is switched off, so nothing was read. It can be switched on in Settings > Doctor.';
    case 'internet-off':
      return 'The internet checks are switched off, so nothing was sent and nothing was read. They can be switched on in Settings > Doctor.';
    case 'stopped':
      return 'The check was stopped before it was done, so nothing was read.';
  }
}

/**
 * What a check of the startup entries did not read, for the model that tells the user: the scheduled tasks and the services that start with Windows, the apps of the Microsoft Store that
 * start with it (the new Teams is one), the entries that a policy sets, and the entries of other accounts. Said at the end of the check, so that a model does not say that nothing starts
 * with Windows, or that a program cannot start, on what is a part of the places that Windows has.
 */
export function describeNotReadStartup(): string {
  return 'Not read by this check: scheduled tasks and services that start with Windows, apps of the Microsoft Store that start with it, entries that a policy sets, and the entries of other accounts. Only the startup lists of this account and of all accounts and the two Startup folders were read, and of each entry only its name, the program that it starts when that is certain, and whether it is on. A program that is not listed may still start in one of the ways that were not read.';
}

/**
 * What a check of the System log did not read, for the model that tells the user: the Application log (the crashes of programs), the Security log and the text of the records, which
 * it never reads. Said at the end of the check, so that a model does not say that nothing crashed, or that the PC is fine, on what is the past and a short list of events.
 */
export function describeNotRead(): string {
  return `Not read by this check: the Application log (the crashes of programs, which check_crashes looks at), the Security log, the text of the records, and anything older than ${THRESHOLDS.events.windowDays.toString()} days; only the counts and times of a short list of known events were read. The log is evidence of what happened in the past, not proof of what is wrong now.`;
}

/**
 * What a check of the crashes did not read, for the model that tells the user: everything of a record but the name of the program and the code, older records, and what never came to
 * the log. Said at the end of the check, so that a model does not say that a program is fine because nothing is here, or why one crashed on what a code says.
 */
export function describeNotReadCrashes(): string {
  return `Not read by this check: the text of the records, the paths, versions and modules of the programs, anything older than ${THRESHOLDS.crashes.windowDays.toString()} days, and a crash that Windows did not record. A code says what failed, not why. A record in the log is evidence of what happened in the past, not proof of what is wrong now.`;
}

/**
 * What a check of the services did not read, for the model that tells the user: every service that is not in its short list (none of those is read, counted or named), what a service
 * runs and the account that it runs as, and the Application log. And what a stopped service means: most start when they are needed. Said at the end of the check, so that a model does not
 * say that a service that is not in the list is fine, or that a service that is stopped is broken, or that nothing failed because the log has nothing in it (it is the past).
 */
export function describeNotReadServices(topic: ServiceTopic | 'all'): string {
  const only =
    topic === 'all'
      ? ''
      : ` Only the services of one part of Windows (${topic}) and the parts that should always be running were judged: ask again for another part, or for all of them, to judge the rest.`;
  return `Not read by this check: any service that is not in its list of ${SERVICES.length.toString()} services of Windows (none of those is read, counted or named), what a service runs and the account that it runs as, and the Application log. Only whether each service of the list runs, how it is set to start, which of the others it needs directly, and how many times in the last ${THRESHOLDS.services.windowDays.toString()} days Windows recorded that a service did not start or ended unexpectedly were read. Most services start when they are needed, so a service that is stopped is no fault by itself, and a record in the log is evidence of what happened in the past, not proof of what is wrong now.${only}`;
}

/**
 * What a check of the network did not look at, for the model that tells the user: the internet itself. When the user has the internet checks off, the way to have them is said;
 * when they are on, the tool that makes them is. Said at the end of the check, so that a model does not say that the internet works when it was not asked.
 */
export function describeNotTested(internetChecksOn: boolean): string {
  return internetChecksOn
    ? 'Not tested by this check: the internet itself. The tool test_internet tests it, when what the user says is about the connection.'
    : 'Not tested: the internet itself. The internet checks are switched off; the user can switch them on in Settings > Doctor, and then a check asks the router to answer, looks up the name of a Microsoft test address and fetches a small page of it. Nothing of the user is sent.';
}

/** Why no report was written, in words that say that nothing was saved. */
export function describeNoReport(
  why: 'off' | 'private' | 'empty' | 'forgotten' | 'failed',
): string {
  switch (why) {
    case 'off':
      return 'The PC doctor is switched off, so no report was written.';
    case 'private':
      return 'In a private session nothing is saved, so no report was written.';
    case 'empty':
      return 'Nothing has been checked for this request yet, so there is nothing to save. Make the checks first.';
    case 'forgotten':
      return 'What was found is forgotten now (it is kept for half an hour), so no report was written. Check again and save it then.';
    case 'failed':
      return 'The report could not be written.';
  }
}

/** A report that was not to be kept and that Windows would not let the doctor remove: said, never taken for nothing saved. */
export function describeReportStays(name: string): string {
  return `The report was not to be kept, but Windows would not let me remove it: delete "${name}" in Documents\\Beekeeper\\Reports yourself.`;
}

/** Why a fix was not carried out, in words that say that nothing was changed. */
export function describeRefusal(refusal: ApplyRefusal, status?: ProposalStatus): string {
  switch (refusal) {
    case 'off':
      return 'The PC doctor is switched off, so nothing was changed.';
    case 'unknown':
      return 'There is no such fix in this task. Check the PC again to see the fixes that may be applied.';
    case 'expired':
      return 'That fix is too old to be applied. Check the PC again.';
    case 'not-offered':
      return status === 'applied' || status === 'failed' || status === 'unknown'
        ? 'That fix was already tried, so it is not tried again. Check the PC again to see what is offered now.'
        : 'That fix is not offered any more, because the PC was checked again since. Check it again to see what is offered now.';
    case 'busy':
      return 'Another fix is being applied right now, so nothing was changed. Try again when it is done.';
    case 'not-allowed':
      return 'It is not allowed any more (read-only mode may be on), so nothing was changed.';
    case 'denied':
      return 'Windows did not let Beekeeper do that (the program may run with more rights than Beekeeper has), so nothing was changed.';
    case 'changed':
      return 'That entry is not what I looked at any more (it is gone, or it starts something else now), so nothing was changed. Check what starts with Windows again.';
    case 'stopped':
      return 'It was stopped before it began, so nothing was changed.';
  }
}

/** Where Windows has the switch of a startup entry: the two places that the words of a result name, so that the user can look at it, or turn it on or off. */
const STARTUP_SWITCH = 'Task Manager > Startup apps, or Settings > Apps > Startup';

/**
 * What came of turning off a startup entry. It says only what was verified: that the entry of this list is turned off (not that the program "no longer starts": another entry or another way of
 * starting may start it), that nothing that runs now was closed, and that what this does to the next sign-in was not measured. Nothing in it is a figure and nothing follows from it.
 */
function describeStartupApplied(fix: AppliedFix): { text: string; note: string } {
  const title = fix.proposal.title;
  if (fix.partly) {
    return {
      text: `${title}: it was cut off, or its end could not be read, so I do not know whether the entry was turned off. It was not tried again. Look in Task Manager > Startup apps, or in Settings > Apps > Startup, to see how it stands.`,
      note: 'cut off, not known whether it was turned off',
    };
  }
  switch (fix.completion) {
    case 'already':
      return {
        text: `${title}: that entry was already turned off, so there was nothing to do.`,
        note: 'it was already turned off',
      };
    case 'not-confirmed':
      return {
        text: `${title}: it did not work. I tried, but the entry still reads as on. Nothing was deleted. You can turn it off yourself: ${STARTUP_SWITCH}.`,
        note: 'it did not work, the entry still reads as on',
      };
    case 'confirmed':
      return {
        text: `${title}: done. That entry of your startup list is turned off, so Windows will not start it from there when you sign in. It does not close the program if it is open now, and nothing was deleted. Another entry or another way of starting may still start it, and I cannot measure what this does to the next sign-in. To turn it back on: ${STARTUP_SWITCH}.`,
        note: 'the entry is turned off',
      };
    case 'unknown':
      return {
        text: `${title}: I could not tell whether the entry was turned off. Look in ${STARTUP_SWITCH}.`,
        note: 'not known whether it was turned off',
      };
  }
}

/** What came of a fix that was taken up: whether it was done, what the figures did, and what may follow. */
export function describeApplied(fix: AppliedFix): { text: string; note: string } {
  if (fix.proposal.kind === 'disable-startup') return describeStartupApplied(fix);
  const title = fix.proposal.title;
  const lines: string[] = [];
  let note: string;
  if (fix.partly) {
    lines.push(
      `${title}: it was cut off, or its end could not be read, so it may have been done in part. It was not tried again. Look at how the PC stands before you ask for it again.`,
    );
    note = 'cut off: it may be done in part';
  } else if (fix.completion === 'not-confirmed') {
    if (fix.someEnded === true) {
      lines.push(`${title}: part of it closed, but it is still running.`);
      note = 'part of it closed, but it is still running';
    } else {
      lines.push(`${title}: it did not work. The program is still running.`);
      note = 'it did not work';
    }
  } else {
    const done =
      fix.completion === 'already'
        ? `${title}: it had already ended, so there was nothing to do.`
        : `${title}: done.`;
    lines.push(done);
    note = fix.completion === 'already' ? 'it had already ended' : 'done';
    if (fix.uncovered === true) {
      lines.push(
        'It has more processes than Beekeeper closes at once, so some of them may still be running.',
      );
    }
  }
  if (fix.verify !== null) {
    const said = describeVerify(fix.verify);
    lines.push(said);
    if (fix.completion === 'confirmed') note = `${note}. ${said}`;
  }
  if (fix.followUp !== null) {
    lines.push(
      `A fix is offered for it now: ${fix.followUp.id}: ${fix.followUp.title}. ${fix.followUp.preview.join(' ')} It is for the user to decide.`,
    );
  }
  return { text: lines.join('\n'), note };
}
