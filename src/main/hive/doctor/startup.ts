/**
 * The rules for what starts with Windows (DO-08, the part that reads): pure functions over the entries that the doctor read of the startup lists and folders, each giving a finding that
 * cites the records that led to it and says in fixed words what the user can do (turn an entry off in Task Manager or in Settings, where Windows keeps the same switch). Nothing here
 * offers a fix: an offer comes with the part that can carry it out. Nothing here reads the PC, asks a model or says a word that an entry said of itself: what is told is the table of
 * programs that are optional (`startup.ts`), plain names that passed the filter, and numbers. A source that could not be read has no count and is never taken for one that is empty,
 * and an entry whose program is not known is counted and never suggested.
 */
import { MAX_VALUE_CHARS, type EvidenceBook } from '@shared/hive/doctor/evidence';
import type { Finding } from '@shared/hive/doctor/findings';
import type { StartupItem, StartupReading } from '@shared/hive/doctor/readings';
import { knownStartup, SOURCE_NAMES, type KnownStartup } from '@shared/hive/doctor/startup';
import { THRESHOLDS } from '@shared/hive/doctor/thresholds';
import type { RuleOutput } from './analyze';

export interface StartupInput {
  /** What was read of the entries that start with Windows, or null when it could not be read at all. */
  startup: StartupReading | null;
  book: EvidenceBook;
}

/** What an entry is called in the words of the doctor: the program that it starts, else the name that it has (without the ending of a shortcut), else that it has none that can be told. */
function labelOf(item: StartupItem): string {
  if (item.program !== null) return item.program;
  if (item.name !== null) return item.name.replace(/\.(?:lnk|url)$/i, '');
  return 'an entry that I cannot name';
}

/** The names that fit in the words of one record: as many as there is room for, in order, and how many more for the rest. */
function fitted(names: readonly string[]): string {
  const all = names.join(', ');
  if (all.length <= MAX_VALUE_CHARS) return all;
  const kept: string[] = [];
  let used = 0;
  for (const name of names) {
    const cost = name.length + (kept.length === 0 ? 0 : 2);
    if (used + cost > MAX_VALUE_CHARS - 16) break;
    kept.push(name);
    used += cost;
  }
  return kept.length === 0
    ? `${names.length.toString()} ${names.length === 1 ? 'entry' : 'entries'}`
    : `${kept.join(', ')} and ${(names.length - kept.length).toString()} more`;
}

function listOf(words: readonly string[]): string {
  if (words.length <= 1) return words.join('');
  return `${words.slice(0, -1).join(', ')} and ${words[words.length - 1] ?? ''}`;
}

const cited = (...ids: Array<string | null>): string[] =>
  ids.flatMap((id) => (id === null ? [] : [id]));

/**
 * The findings for what was read of the programs that start with Windows. The records of what was read are made whether or not anything is wrong, so that "nothing that I would suggest
 * turning off" can say what it looked at.
 */
export function analyzeStartup(input: StartupInput): RuleOutput[] {
  const { startup, book } = input;
  if (startup === null) return [];
  const at = startup.at;
  const items = startup.items;
  const on = items.filter((item) => item.state === 'on');
  const off = items.filter((item) => item.state === 'off');
  const unknown = items.filter((item) => item.state === 'unknown');
  const blind = on.filter((item) => item.program === null);
  const cut = startup.cut.length > 0;

  const states = [
    `${on.length.toString()} on${blind.length > 0 ? ` (the program of ${blind.length.toString()} is not known)` : ''}`,
    `${off.length.toString()} off`,
    ...(unknown.length > 0 ? [`${unknown.length.toString()} not known`] : []),
  ];
  const countId = book.cite({
    id: 'su.count',
    kind: 'startup',
    label: 'Programs that start with Windows',
    value:
      items.length === 0
        ? 'none found in the places that I read'
        : `${items.length.toString()} ${items.length === 1 ? 'entry' : 'entries'}: ${states.join(', ')}`,
    at,
  });

  // The places that were not read in full are told in a record of their own, so that what is said of the rest cannot be taken for all of it.
  const places = [
    ...(startup.unread.length > 0
      ? [`not read: ${listOf(startup.unread.map((source) => SOURCE_NAMES[source]))}`]
      : []),
    ...(cut
      ? [`more than I read in ${listOf(startup.cut.map((source) => SOURCE_NAMES[source]))}`]
      : []),
  ];
  const placesId =
    places.length === 0
      ? null
      : book.cite({
          id: 'su.places',
          kind: 'startup',
          label: 'Places that I did not read in full',
          value: places.join('; '),
          at,
        });

  const told = on.map(labelOf);
  const onId =
    on.length === 0
      ? null
      : book.cite({
          id: 'su.on',
          kind: 'startup',
          label: 'What starts with Windows now',
          value: fitted(told),
          at,
        });

  // The programs of the table that are on: each once, in the order that they were read.
  const optional: KnownStartup[] = [];
  for (const item of on) {
    const known = knownStartup(item.program);
    if (known !== undefined && !optional.includes(known)) optional.push(known);
  }
  const optionalId =
    optional.length === 0
      ? null
      : book.cite({
          id: 'su.optional',
          kind: 'startup',
          label: 'Of those, programs that you can open yourself when you want them',
          value: fitted(optional.map((known) => known.label)),
          at,
        });

  const outputs: RuleOutput[] = [];
  const add = (finding: Omit<Finding, 'fixes'>): void => {
    outputs.push({ finding, drafts: [] });
  };
  const limits = THRESHOLDS.startup;

  // A PC that starts a score of programs when you sign in.
  if (on.length >= limits.note) {
    const many = `${cut ? 'at least ' : ''}${on.length.toString()}`;
    add({
      id: 'startup-many',
      rule: 'startup-many',
      severity: on.length >= limits.warn ? 'warning' : 'info',
      title: 'Many programs start with Windows',
      summary: `${many} programs start when you sign in. Each one makes signing in take a little longer and keeps some memory while it runs. You can turn off the ones that you do not need in Task Manager (the Startup apps tab) or in Settings > Apps > Startup, and turn them on again the same way: leave alone drivers, security software and the programs of the maker of the PC, and when you do not know what an entry is, look its name up before you turn it off.`,
      spoken: `${many} programs start with Windows, which is a lot. You can turn off the ones that you do not need in Task Manager.`,
      evidence: cited(countId, onId, placesId),
    });
  }

  // What is on that nothing needs: from the table, by the program that the entry starts and never by what it is called.
  if (optional.length > 0) {
    const lines = optional.map((known) => `${known.label} (${known.what}): ${known.costs}`);
    add({
      id: 'startup-optional',
      rule: 'startup-optional',
      severity: 'info',
      title:
        optional.length === 1
          ? `${optional[0]?.label ?? 'A program'} starts with Windows and does not need to`
          : 'Some of what starts with Windows does not need to',
      summary: `You can stop ${optional.length === 1 ? 'this program' : 'these programs'} from starting with Windows, and open ${optional.length === 1 ? 'it' : 'them'} when you want ${optional.length === 1 ? 'it' : 'them'}: ${lines.join(' ')} The switch is in Task Manager (the Startup apps tab: right-click and choose Disable) and in Settings > Apps > Startup, and it turns the program back on the same way. Nothing is deleted.`,
      spoken:
        optional.length === 1
          ? `${optional[0]?.label ?? 'A program'} starts with Windows and does not need to. You can turn that off in Task Manager.`
          : `${optional[0]?.label ?? 'A program'} and ${(optional.length - 1).toString()} more start with Windows and do not need to. You can turn that off in Task Manager.`,
      evidence: cited(optionalId, countId, placesId),
    });
  }

  return outputs;
}
