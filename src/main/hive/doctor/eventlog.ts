/**
 * The rules for the System log (DO-05): pure functions over the numbers that the doctor read of it, each giving a finding that cites the records that led to it and says in fixed
 * words what the user can do. Nothing here reads the PC, asks a model or says a word that a record of the log wrote: what is told is made of the table of what is watched
 * (`events.ts`), the table of stop codes, numbers and ages. The doctor changes nothing of the log or of what it is about, so no fix is offered. A log is evidence of what
 * happened and not proof of what is wrong now: an area that could not be read is never taken for one with nothing in it (what the other providers of the area counted is told as
 * "at least", with the one that was not read named), and a check that finds nothing says that it found nothing that it recognises, in the past.
 */
import type { EvidenceBook } from '@shared/hive/doctor/evidence';
import {
  WATCHED_PROVIDERS,
  takesLevel,
  watchedEvent,
  watchedProvider,
  type EventArea,
  type WatchedEvent,
} from '@shared/hive/doctor/events';
import type { Finding } from '@shared/hive/doctor/findings';
import type { EventGroup, EventsReading } from '@shared/hive/doctor/readings';
import { CAUSE_ADVICE, normalStopCode, stopCodeOf } from '@shared/hive/doctor/stopcodes';
import { formatAgo } from '@shared/hive/doctor/text';
import { THRESHOLDS } from '@shared/hive/doctor/thresholds';
import type { RuleOutput } from './analyze';

export interface EventsInput {
  /** What was read of the system log, or null when it could not be read at all. */
  events: EventsReading | null;
  book: EvidenceBook;
}

/** What a group is counted under: the areas of the table, except that the hardware errors are told apart by their level (a warning is one that the hardware corrected). */
const BINS = [
  'shutdown',
  'bugcheck',
  'disk',
  'retries',
  'hardware',
  'corrected',
  'display',
  'memory',
  'throttle',
  'update',
] as const;
type Bin = (typeof BINS)[number];

const BIN_LABELS: Readonly<Record<Bin, string>> = {
  shutdown: 'Unexpected shutdowns',
  bugcheck: 'Blue screens',
  disk: 'Drive errors in the system log',
  retries: 'Drive retries in the system log',
  hardware: 'Hardware errors that were not corrected',
  corrected: 'Hardware errors that were corrected',
  display: 'Resets of the graphics driver',
  memory: 'Windows running short of virtual memory',
  throttle: 'The processor held below full speed by the firmware',
  update: 'Windows updates that failed',
};

const BIN_NOUNS: Readonly<Record<Bin, readonly [string, string]>> = {
  shutdown: ['shutdown', 'shutdowns'],
  bugcheck: ['blue screen', 'blue screens'],
  disk: ['report', 'reports'],
  retries: ['report', 'reports'],
  hardware: ['report', 'reports'],
  corrected: ['report', 'reports'],
  display: ['reset', 'resets'],
  memory: ['report', 'reports'],
  throttle: ['report', 'reports'],
  update: ['report', 'reports'],
};

/** The areas of the table whose records feed a bin. */
const AREA_OF_BIN: Readonly<Record<Bin, EventArea>> = {
  shutdown: 'shutdown',
  bugcheck: 'bugcheck',
  disk: 'disk',
  retries: 'retries',
  hardware: 'hardware',
  corrected: 'hardware',
  display: 'display',
  memory: 'memory',
  throttle: 'throttle',
  update: 'update',
};

/** The providers of the table that a bin is read from, by the names that the table gives them: "none" can be said of a bin only when every one of them was read. */
function providersOf(bin: Bin): string[] {
  const area = AREA_OF_BIN[bin];
  return WATCHED_PROVIDERS.filter((watched) =>
    watched.events.some((event) => event.area === area),
  ).map((watched) => watched.provider);
}

/** The name of a provider as it is told ("Kernel-Power", "Ntfs"): the table's own, without the prefix that most of them have. */
const shown = (name: string): string => name.replace('Microsoft-Windows-', '');

interface Counted extends EventGroup {
  event: WatchedEvent;
}

interface Tally {
  groups: Counted[];
  count: number;
  /** The most days that any one of the groups has: with several groups the number of days is at least this. */
  days: number;
  /** When the newest record was written, or 0 when there is none. */
  lastAt: number;
  /** The count is at least this: any of the queries that made the groups reached its limit, or a provider of the area was not read. */
  cut: boolean;
}

const finite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

function tallyOf(groups: readonly Counted[], unreadPart: boolean): Tally {
  return {
    groups: [...groups],
    count: groups.reduce((sum, one) => sum + one.count, 0),
    days: groups.reduce((most, one) => Math.max(most, one.days), 0),
    lastAt: groups.reduce((latest, one) => Math.max(latest, one.lastAt), 0),
    cut: unreadPart || groups.some((one) => one.cut),
  };
}

/** Only what the table names, at a level that it takes, and with a number that is a number: nothing else is counted, told or judged. A stop code that is no hex code is no code. */
function countedOf(events: EventsReading): Counted[] {
  return events.groups.flatMap((one) => {
    const event = watchedEvent(one.provider, one.id);
    if (event === undefined || !takesLevel(event, one.level)) return [];
    if (!finite(one.count) || one.count <= 0 || !finite(one.lastAt)) return [];
    return [{ ...one, code: normalStopCode(one.code), event }];
  });
}

function binOf(one: Counted): Bin {
  if (one.event.area !== 'hardware') return one.event.area;
  return one.level === 'warning' ? 'corrected' : 'hardware';
}

/** "once", "twice", "5 times". */
function timesSpoken(count: number, cut: boolean): string {
  const times = count === 1 ? 'once' : count === 2 ? 'twice' : `${count.toString()} times`;
  return cut ? `at least ${times}` : times;
}

/** "1 time", "5 times", "at least 1000 times". */
function times(count: number, cut: boolean): string {
  return `${cut ? 'at least ' : ''}${count.toString()} time${count === 1 ? '' : 's'}`;
}

const cited = (...ids: Array<string | null>): string[] =>
  ids.flatMap((id) => (id === null ? [] : [id]));

/** When the newest of the records was written, as an age. */
const agoOf = (tally: Tally, at: number): string => formatAgo((at - tally.lastAt) / 1000);

/** How many shutdowns that were not asked for there were: the two series of records come in pairs for one shutdown, so the bigger of them is the count, and never their sum. */
function incidentsOf(shutdowns: Tally): number {
  const bySeries = new Map<string, number>();
  for (const one of shutdowns.groups) {
    bySeries.set(
      one.provider.toLowerCase(),
      (bySeries.get(one.provider.toLowerCase()) ?? 0) + one.count,
    );
  }
  return Math.max(0, ...bySeries.values());
}

/** The codes of the blue screens, the one that came most often first (and, of two that came as often, the newest), at most three. */
function codesOf(bugchecks: Tally): Array<{ code: string; count: number; lastAt: number }> {
  const byCode = new Map<string, { code: string; count: number; lastAt: number }>();
  for (const one of bugchecks.groups) {
    if (one.code === null) continue;
    const known = byCode.get(one.code);
    byCode.set(one.code, {
      code: one.code,
      count: (known?.count ?? 0) + one.count,
      lastAt: Math.max(known?.lastAt ?? 0, one.lastAt),
    });
  }
  return [...byCode.values()]
    .sort((a, b) => b.count - a.count || b.lastAt - a.lastAt || a.code.localeCompare(b.code))
    .slice(0, 3);
}

/** What the record of a bin says: none, or how many, when the last was, and the figures that tell it apart from another. `missing` are the providers of its area that were not read. */
function valueOf(
  bin: Bin,
  tally: Tally,
  input: { at: number; windowDays: number; missing: readonly string[] },
): string {
  const window = `in the last ${input.windowDays.toString()} days`;
  if (tally.count === 0) return `none ${window}`;
  const atLeast = tally.cut ? 'at least ' : '';
  const ago = agoOf(tally, input.at);
  const notRead =
    input.missing.length === 0 ? [] : [`not read: ${listOf(input.missing.map(shown))}`];
  const tail = (parts: readonly string[]): string => {
    const all = [...parts, ...notRead];
    return all.length === 0 ? '' : ` (${all.join('; ')})`;
  };
  if (bin === 'shutdown') {
    const series = new Map<string, number>();
    for (const one of tally.groups) {
      const name = `${watchedProvider(one.provider)?.provider ?? one.provider} ${one.id.toString()}`;
      series.set(
        name.replace('Microsoft-Windows-', ''),
        (series.get(name.replace('Microsoft-Windows-', '')) ?? 0) + one.count,
      );
    }
    const parts = [...series.entries()].map(([name, count]) => `${name}: ${count.toString()}`);
    return `${atLeast}${incidentsOf(tally).toString()} ${window}, the last ${ago}${tail([parts.join('; ')])}`;
  }
  const noun = BIN_NOUNS[bin][tally.count === 1 ? 0 : 1];
  const base = `${atLeast}${tally.count.toString()} ${noun} ${window}, the last ${ago}`;
  if (bin === 'bugcheck') {
    const codes = codesOf(tally).map((one) => one.code);
    return `${base}${tail(codes.length === 0 ? [] : [`stop code${codes.length === 1 ? '' : 's'} ${codes.join(', ')}`])}`;
  }
  if (bin === 'throttle') {
    return `${atLeast}${tally.count.toString()} ${noun} on ${tally.days.toString()} day${tally.days === 1 ? '' : 's'} ${window}, the last ${ago}${tail([])}`;
  }
  return `${base}${tail([])}`;
}

const SIGNS: Readonly<Record<number, string>> = {
  7: 'a bad block',
  11: 'a controller error',
  52: 'a failure that the drive predicts',
  51: 'an error while Windows read or wrote its paging file',
};

/** What the signs of a failing drive were, each once, in a fixed order. */
function failingSigns(disk: Tally): string[] {
  const signs: string[] = [];
  for (const one of disk.groups) {
    const sign = one.provider.toLowerCase() === 'ntfs' ? 'a damaged file system' : SIGNS[one.id];
    if (sign !== undefined && !signs.includes(sign)) signs.push(sign);
  }
  const order = [
    'a bad block',
    'a controller error',
    'a failure that the drive predicts',
    'an error while Windows read or wrote its paging file',
    'a damaged file system',
  ];
  return signs.sort((a, b) => order.indexOf(a) - order.indexOf(b));
}

/** "a, b and c". */
function listOf(words: readonly string[]): string {
  if (words.length <= 1) return words.join('');
  return `${words.slice(0, -1).join(', ')} and ${words[words.length - 1] ?? ''}`;
}

/** What a finding says when a provider of its area was not read: what was counted is a lower bound, and which provider it is (a name of the table, never a word of the log). */
function partWords(missing: readonly string[]): string {
  if (missing.length === 0) return '';
  return ` The records of ${listOf(missing.map(shown))} could not be read, so there may be more.`;
}

/** What the user is told of the blue screens: their number and the codes, with what is known of each code and the advice for the most common one. */
function bugcheckWords(tally: Tally): string {
  const codes = codesOf(tally);
  if (codes.length === 0)
    return 'No stop code was written for it, so what it came from is not known.';
  const lines: string[] = [];
  for (const one of codes) {
    const known = stopCodeOf(one.code);
    lines.push(
      known === null
        ? `I have no words for the stop code ${one.code}.`
        : `The stop code ${known.code} (${known.name}): ${known.words}`,
    );
  }
  const first = stopCodeOf(codes[0]?.code);
  if (first !== null) lines.push(CAUSE_ADVICE[first.cause]);
  return lines.join(' ');
}

/**
 * The findings for what was read of the System log. The records of what was looked at are made whether or not anything is wrong, so that "nothing that I recognise" can say what
 * it looked for: one for each area whose providers were all read. An area of which a provider was not read has a record only when something was counted of it (what the others
 * counted is told as "at least", and the provider that was not read is named): it never says "none" of what was not looked at, and never hides what was.
 */
export function analyzeEvents(input: EventsInput): RuleOutput[] {
  const { events, book } = input;
  if (events === null) return [];
  const at = events.at;
  const unread = new Set(events.unread.map((name) => name.toLowerCase()));
  const counted = countedOf(events);
  const missing = Object.fromEntries(
    BINS.map((bin) => [bin, providersOf(bin).filter((name) => unread.has(name.toLowerCase()))]),
  ) as Record<Bin, string[]>;
  const tallies = Object.fromEntries(
    BINS.map((bin) => [
      bin,
      tallyOf(
        counted.filter((one) => binOf(one) === bin),
        missing[bin].length > 0,
      ),
    ]),
  ) as Record<Bin, Tally>;

  const ids = Object.fromEntries(
    BINS.map((bin) => [
      bin,
      missing[bin].length === 0 || tallies[bin].count > 0
        ? book.cite({
            id: `ev.${bin}`,
            kind: 'event',
            label: BIN_LABELS[bin],
            value: valueOf(bin, tallies[bin], {
              at,
              windowDays: events.windowDays,
              missing: missing[bin],
            }),
            at,
          })
        : null,
    ]),
  ) as Record<Bin, string | null>;
  /** A bin that has a record is one that was read in full, or one that something was counted of. */
  const told = (bin: Bin): boolean => ids[bin] !== null;
  const rest = (bin: Bin): string => partWords(missing[bin]);

  const outputs: RuleOutput[] = [];
  const add = (finding: Omit<Finding, 'fixes'>): void => {
    outputs.push({ finding, drafts: [] });
  };
  const window = `in the last ${events.windowDays.toString()} days`;
  const week = events.windowDays === 7 ? 'this week' : window;
  const limits = THRESHOLDS.events;

  // The PC went off without being shut down.
  const shutdowns = tallies.shutdown;
  const incidents = incidentsOf(shutdowns);
  if (told('shutdown') && incidents >= limits.shutdown.warn) {
    add({
      id: 'ev-unexpected-shutdown',
      rule: 'ev-unexpected-shutdown',
      severity: incidents >= limits.shutdown.problem ? 'problem' : 'warning',
      title:
        incidents === 1
          ? 'The PC shut down without warning'
          : 'The PC shut down without warning several times',
      summary: `Windows recorded ${times(incidents, shutdowns.cut)} ${window} that the PC did not shut down properly (the last ${agoOf(shutdowns, at)}). That is what a power cut, a crash, a freeze that ended with the power button, or a blue screen leaves behind: the record does not say which. If it was not a power cut or the power button, look at the heat (clean the fans and vents), the power supply, the memory (the Windows Memory Diagnostic) and the updates of the drivers and of the BIOS.${rest('shutdown')}`,
      spoken: `The PC shut down without warning ${timesSpoken(incidents, shutdowns.cut)} ${week}.`,
      evidence: cited(ids.shutdown),
    });
  }

  // Windows stopped with a blue screen.
  const bugchecks = tallies.bugcheck;
  if (told('bugcheck') && bugchecks.count >= 1) {
    const n = bugchecks.count;
    add({
      id: 'ev-bugcheck',
      rule: 'ev-bugcheck',
      severity: 'problem',
      // A count that was cut off is told as "at least" here too: the title is what the timeline and the notes keep of the finding.
      title:
        n === 1 && !bugchecks.cut
          ? 'Windows stopped with a blue screen'
          : `Windows stopped with a blue screen ${times(n, bugchecks.cut)}`,
      summary: `Windows restarted after a blue screen ${times(n, bugchecks.cut)} ${window} (the last ${agoOf(bugchecks, at)}). ${bugcheckWords(bugchecks)}${rest('bugcheck')}`,
      spoken: `Windows stopped with a blue screen ${timesSpoken(n, bugchecks.cut)} ${week}.`,
      evidence: cited(ids.bugcheck),
    });
  }

  // A drive that says that it is failing.
  const disk = tallies.disk;
  if (told('disk') && disk.count >= 1) {
    add({
      id: 'ev-disk-failing',
      rule: 'ev-disk-failing',
      severity: 'problem',
      title: 'Windows logged errors that point to a failing drive',
      summary: `Windows wrote ${disk.cut ? 'at least ' : ''}${disk.count.toString()} report${disk.count === 1 ? '' : 's'} ${window} of ${listOf(failingSigns(disk))} (the last ${agoOf(disk, at)}). Back up your files now: a drive that logs these can fail without more warning. Then check the drive with the health tool of its maker, and check that its cable or slot is firm.${rest('disk')}`,
      spoken: 'Windows logged errors that point to a failing drive. Back up your files now.',
      evidence: cited(ids.disk),
    });
  }

  // A drive that had to retry or be reset.
  const retries = tallies.retries;
  if (told('retries') && retries.count >= limits.retries.note) {
    const bad =
      retries.days >= limits.retries.warnDays || retries.count >= limits.retries.warnCount;
    add({
      id: 'ev-disk-retries',
      rule: 'ev-disk-retries',
      severity: bad ? 'warning' : 'info',
      title: 'A drive had to retry reads or writes',
      summary: `Windows had to retry or reset reads or writes of a drive ${times(retries.count, retries.cut)} ${window} (the last ${agoOf(retries, at)}). A few are normal, after the PC sleeps or with a loose cable; many mean that the drive, its cable or the driver of its controller is struggling. Update the storage driver and the firmware of the drive, check the cable or slot, and back up your files if it goes on.${rest('retries')}`,
      spoken: `A drive had to retry reads or writes ${timesSpoken(retries.count, retries.cut)} ${week}.`,
      evidence: cited(ids.retries),
    });
  }

  // The hardware reported an error that it could not correct, and errors that it corrected itself.
  const hardware = tallies.hardware;
  if (told('hardware') && hardware.count >= 1) {
    add({
      id: 'ev-hardware-errors',
      rule: 'ev-hardware-errors',
      severity: 'problem',
      title: 'The hardware reported an error that it could not correct',
      summary: `Windows recorded ${hardware.cut ? 'at least ' : ''}${hardware.count.toString()} fatal hardware error report${hardware.count === 1 ? '' : 's'} ${window} (the last ${agoOf(hardware, at)}). The processor, the memory, a drive or the main board reported it. Overheating, an overclock and failing hardware are the usual causes: remove any overclock, clean the fans and vents, update the BIOS and test the memory.${rest('hardware')}`,
      spoken: 'The hardware reported an error that it could not correct.',
      evidence: cited(ids.hardware),
    });
  }
  const corrected = tallies.corrected;
  if (told('corrected') && corrected.count >= limits.corrected.note) {
    add({
      id: 'ev-hardware-corrected',
      rule: 'ev-hardware-corrected',
      severity: 'info',
      title: 'The hardware corrected errors by itself',
      summary: `Windows recorded ${corrected.cut ? 'at least ' : ''}${corrected.count.toString()} hardware error reports ${window} that the hardware corrected on its own. A few are normal. A steady stream can point to a device on the PCI Express bus, the memory or the processor working at its limit (a tuned or overclocked setting), and is worth a look if the PC also crashes.${rest('corrected')}`,
      spoken:
        'The hardware corrected a number of errors by itself, which is only worth a look if the PC also crashes.',
      evidence: cited(ids.corrected),
    });
  }

  // The graphics driver stopped answering and was reset.
  const display = tallies.display;
  if (told('display') && display.count >= limits.display.warn) {
    add({
      id: 'ev-display-reset',
      rule: 'ev-display-reset',
      severity: 'warning',
      title: 'The graphics driver stopped answering and recovered',
      summary: `The graphics driver stopped answering and was reset by Windows ${times(display.count, display.cut)} ${window} (the last ${agoOf(display, at)}): the screen goes dark for a moment when it happens. Install the latest driver from the maker of the graphics card (with the clean install option), and check that the card is not too hot.${rest('display')}`,
      spoken: `The graphics driver stopped answering and recovered ${timesSpoken(display.count, display.cut)} ${week}.`,
      evidence: cited(ids.display),
    });
  }

  // Windows warned that it was short of virtual memory.
  const memory = tallies.memory;
  if (told('memory') && memory.count >= 1) {
    add({
      id: 'ev-low-memory',
      rule: 'ev-low-memory',
      severity: 'warning',
      title: 'Windows ran short of memory',
      summary: `Windows warned ${times(memory.count, memory.cut)} ${window} that it was running out of virtual memory (the memory and the paging file together: what it may promise to programs), the last ${agoOf(memory, at)}. Close the programs that you do not use, restart the ones that grow (a browser with many tabs, for one) and make sure that the drive that holds the paging file has room.${rest('memory')}`,
      spoken: 'Windows ran short of memory this week. Close the programs that you do not use.',
      evidence: cited(ids.memory),
    });
  }

  // The firmware held the processor below its full speed.
  const throttle = tallies.throttle;
  if (told('throttle') && throttle.days >= limits.throttle.noteDays) {
    add({
      id: 'ev-cpu-limited',
      rule: 'ev-cpu-limited',
      severity: 'info',
      title: 'The firmware held the processor below its full speed',
      summary: `The firmware held the processor below its full speed on ${throttle.cut ? 'at least ' : ''}${throttle.days.toString()} days ${window} (the last ${agoOf(throttle, at)}). Heat, the power mode, a weak charger and a limit of power or current in the BIOS can cause it. Intel describes it as normal power management, so it matters only if the PC feels slow: check the power mode, clean the fans and vents, and use the charger that came with the PC.${rest('throttle')}`,
      spoken:
        'The firmware held the processor below its full speed on several days. It matters only if the PC feels slow.',
      evidence: cited(ids.throttle),
    });
  }

  // Windows updates that failed.
  const update = tallies.update;
  if (told('update') && update.count >= limits.update.note) {
    add({
      id: 'ev-update-failing',
      rule: 'ev-update-failing',
      severity: 'info',
      title: 'Windows updates failed',
      summary: `Windows recorded ${update.cut ? 'at least ' : ''}${update.count.toString()} reports ${window} of an update that failed to download or to install (the last ${agoOf(update, at)}). Restart the PC, run the Windows Update troubleshooter (Settings > System > Troubleshoot) and try again.${rest('update')}`,
      spoken: 'Windows updates failed this week. Restart the PC and try again.',
      evidence: cited(ids.update),
    });
  }

  return outputs;
}
