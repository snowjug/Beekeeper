/**
 * The rules for the services of Windows (DO-09): pure functions over what the doctor read of the services of a closed table (`shared/hive/doctor/services.ts`) and of what the Service Control
 * Manager wrote of them in the System log. Every finding cites the records of the services that it is about and says in the words of the table what each is for and what is lost without it:
 * never a word that the PC wrote. What Windows says is kept apart from what is wrong. A service that is stopped is told as stopped and one that is set to Disabled as set to Disabled (the
 * two are not the same thing, and a disabled one can still be running), most services start when they are needed and are no fault when they are stopped, and a record of the log is told as
 * what Windows recorded in the past and never as what is failing now. Nothing is offered: the doctor starts, stops and changes no service. A part that was not read is never taken for one
 * that is fine, and what is counted of the log is a lower bound ("at least") when the log was not read in full.
 */
import type { EvidenceBook } from '@shared/hive/doctor/evidence';
import type { Finding, Severity } from '@shared/hive/doctor/findings';
import type {
  ServiceFailure,
  ServiceItem,
  ServiceStart,
  ServiceState,
  ServicesReading,
} from '@shared/hive/doctor/readings';
import {
  ALWAYS_SERVICES,
  SERVICE_FAILURES,
  failureOf,
  serviceNamed,
  servicesOf,
  type KnownService,
  type ServiceTopic,
} from '@shared/hive/doctor/services';
import { formatAgo } from '@shared/hive/doctor/text';
import { THRESHOLDS } from '@shared/hive/doctor/thresholds';
import type { RuleOutput } from './analyze';

export interface ServicesInput {
  /** What was read of the services and of the log, or null when it could not be read at all. */
  services: ServicesReading | null;
  /** The part of Windows that was asked about, or all of them: the services of it are recorded and judged. */
  topic: ServiceTopic | 'all';
  book: EvidenceBook;
}

const STATE_WORDS: Readonly<Record<ServiceState, string>> = {
  running: 'running',
  stopped: 'stopped',
  pending: 'starting or stopping',
  paused: 'paused',
  unknown: 'state not known',
};

const START_WORDS: Readonly<Record<ServiceStart, string>> = {
  auto: 'starts by itself',
  delayed: 'starts a little after startup',
  manual: 'starts when it is needed',
  disabled: 'set to Disabled',
  unknown: 'start type not known',
};

/** How many services a finding tells one by one: the others are counted, and are in its evidence. */
const SHOWN = 3;

/** How many kinds of report of one service are told: the ones that came most often. */
const SHOWN_KINDS = 3;
/** How many services beyond the ones that are told have a record of their reports of their own (a test holds the longest answer to what a model is given). */
const DETAILED = 10;

/** What an administrator does to change a start that is set to Disabled: the doctor changes no service. */
const CHANGE_START =
  'To change a start that is set to Disabled you need an administrator: open Services (type services in the Start menu), double-click the service and choose another Startup type.';

/** How a paused service is made to work again. */
const RESUME =
  'A paused service does no work until it is resumed: in the Services app, right-click it and choose Resume (you need an administrator).';

/** Where the details of what Windows recorded are. */
const WHERE_LOGGED =
  'The details are in Event Viewer (Windows Logs, System: the records of the Service Control Manager).';

const LOG_ID = 'sv.log';

function listOf(words: readonly string[]): string {
  if (words.length <= 1) return words.join('');
  return `${words.slice(0, -1).join(', ')} and ${words[words.length - 1] ?? ''}`;
}

/** The names that are told: up to the first few, and how many more. */
function namesOf(labels: readonly string[]): string {
  const shown = labels.slice(0, SHOWN);
  const more = labels.length - shown.length;
  return more === 0 ? listOf(shown) : `${shown.join(', ')} and ${more.toString()} more`;
}

/** What a voice is told of a name: no abbreviation in brackets to spell out. */
const spoken = (label: string): string => label.replace(/\s*\([^)]*\)/g, '');

const reports = (count: number): string =>
  `${count.toString()} ${count === 1 ? 'report' : 'reports'}`;

const days = (count: number): string => `${count.toString()} ${count === 1 ? 'day' : 'days'}`;

interface Found {
  known: KnownService;
  item: ServiceItem;
}

/** What a service is doing and how it is set, in words that tell the two apart: a paused service is paused, not stopped (c-adv 100525 F9, c-cor 094732 F6). */
function conditionOf(item: ServiceItem): string {
  if (item.start !== 'disabled') return item.state === 'paused' ? 'paused' : 'stopped';
  if (item.state === 'running') return 'set to Disabled, and it is still running now';
  return item.state === 'stopped' ? 'stopped and set to Disabled' : 'set to Disabled';
}

/** What a service is for, how it is, and what is lost without it: the words of the table, and the state that was read. */
const aboutOf = ({ known, item }: Found): string =>
  `${known.label} ${known.purpose} It is ${conditionOf(item)}. ${known.matters}`;

/** One finding made of a list of the services that it is about. */
function sentencesOf(found: readonly Found[]): string {
  const lines = found.slice(0, SHOWN).map(aboutOf);
  const more = found.length - SHOWN;
  if (more > 0) {
    lines.push(
      `${more.toString()} more ${more === 1 ? 'is' : 'are'} the same: ${more === 1 ? 'it is' : 'they are'} in the evidence.`,
    );
  }
  return lines.join(' ');
}

/** The reports of one service, put together over the kinds of report. */
interface Trouble {
  known: KnownService;
  /** On how many days of the window Windows recorded something: a day counts once whatever the kinds of report that were written on it. */
  days: number;
  /** How many reports of each way of saying it, the most first. The two kinds that say the same are one. */
  parts: Array<{ words: string; count: number }>;
  /** All the reports of the parts together: only to put the services in order, and never told as a number of failures. */
  total: number;
  lastAt: number;
}

function troubleOf(known: KnownService, rows: readonly ServiceFailure[]): Trouble {
  const seen = new Set<number>();
  const counts = new Map<string, number>();
  let lastAt = 0;
  for (const row of rows) {
    for (const day of row.days) seen.add(day);
    const words = failureOf(row.id)?.words;
    if (words !== undefined) counts.set(words, (counts.get(words) ?? 0) + row.count);
    lastAt = Math.max(lastAt, row.lastAt);
  }
  const order = [...counts.keys()];
  const parts = [...counts]
    .map(([words, count]) => ({ words, count }))
    .sort((a, b) => b.count - a.count || order.indexOf(a.words) - order.indexOf(b.words));
  // A record always has a day: a list that is empty is a record whose day was not told, and it was written on a day.
  return {
    known,
    days: Math.max(1, seen.size),
    parts,
    total: parts.reduce((sum, part) => sum + part.count, 0),
    lastAt,
  };
}

/**
 * What was read, with the gap of a log that was read only in part when an id of it reached the limit of records: the ids are of every service of the log, so what was cut off of one may be
 * what was to be told of another, and a check that found nothing must not say that there was nothing.
 */
export function withCutLog(services: ServicesReading): ServicesReading {
  if (!services.ids.some((one) => one.cut)) return services;
  if (services.gaps.some((gap) => gap.part === 'system-log')) return services;
  return { ...services, gaps: [...services.gaps, { part: 'system-log', code: 'partial' }] };
}

/**
 * The findings for what was read of the services of the table. The records of the services that were asked about are made whether or not anything is wrong, so that "as Windows usually has
 * them" can say what it looked at, and the record of the log is made whenever it was read, so that "nothing recorded" can say so. A service that this PC does not have is told as one
 * that it does not have, and is no fault; a service that could not be read has no record and no finding.
 */
export function analyzeServices(input: ServicesInput): RuleOutput[] {
  const { services, topic, book } = input;
  if (services === null) return [];
  const at = services.at;
  const items = new Map(services.services.map((one) => [one.name, one] as const));
  const absent = new Set(services.absent);
  const scope = servicesOf(topic);
  const ids = new Map<string, string>();

  /** The record of a service, made when it is first cited: null for a service that was not read, which is neither running nor absent as far as is known. */
  function cite(known: KnownService): string | null {
    const made = ids.get(known.name);
    if (made !== undefined) return made;
    const item = items.get(known.name);
    let value: string;
    if (item !== undefined) value = `${STATE_WORDS[item.state]}; ${START_WORDS[item.start]}`;
    else if (absent.has(known.name)) value = 'not on this PC';
    else return null;
    const id = book.cite({
      id: `sv.${known.name.toLowerCase()}`,
      kind: 'service',
      label: known.label,
      value,
      at,
    });
    ids.set(known.name, id);
    return id;
  }
  const cited = (...known: readonly KnownService[]): string[] => {
    const made: string[] = [];
    for (const one of known) {
      const id = cite(one);
      if (id !== null && !made.includes(id)) made.push(id);
    }
    return made;
  };
  for (const known of scope) cite(known);

  /** The services of a list that were read, with what was read of each. */
  const readOf = (list: readonly KnownService[]): Found[] =>
    list.flatMap((known) => {
      const item = items.get(known.name);
      return item === undefined ? [] : [{ known, item }];
    });

  const outputs: RuleOutput[] = [];
  const add = (finding: Omit<Finding, 'fixes'>): void => {
    outputs.push({ finding, drafts: [] });
  };

  // What should always be running, whatever was asked about: a part of Windows that is not running spoils what any of the others do. A paused one does no work either (c-win 042453 F1).
  const core = readOf(ALWAYS_SERVICES).filter(
    ({ item }) => item.start === 'disabled' || item.state === 'stopped' || item.state === 'paused',
  );
  if (core.length > 0) {
    const waits = core.some(({ item }) => item.start !== 'disabled');
    const disabled = core.some(({ item }) => item.start === 'disabled');
    const paused = core.some(({ item }) => item.state === 'paused');
    const names = namesOf(core.map(({ known }) => known.label));
    const one = core.length === 1;
    const parts = one ? 'A part' : 'Parts';
    const are = one ? 'is' : 'are';
    // A part that is set to Disabled and still runs is not a part that is down: it is what Windows will do at the next start.
    const down = core.filter(
      ({ item }) => item.state === 'stopped' || item.state === 'paused',
    ).length;
    const off =
      down === core.length
        ? `${are} not`
        : down === 0
          ? `${are} set to Disabled`
          : 'are not running or are set to Disabled';
    add({
      id: 'sv-core',
      rule: 'sv-core',
      severity: 'warning',
      title: `${parts} of Windows that should always be running ${off}`,
      summary: [
        `${parts} of Windows that should always be running ${off}: ${names}.`,
        sentencesOf(core),
        waits
          ? 'If this PC has only just started, wait a few minutes and ask again: some parts start a little after the rest. Restarting the PC starts the parts that are set to start by itself.'
          : '',
        disabled ? CHANGE_START : '',
        paused ? RESUME : '',
      ]
        .filter((part) => part !== '')
        .join(' '),
      spoken: `${parts} of Windows that should always be running ${off}: ${namesOf(core.map(({ known }) => spoken(known.label)))}. ${
        waits
          ? 'If the PC has only just started, wait a few minutes and ask me again.'
          : 'To change a start that is set to Disabled, you need an administrator.'
      }`,
      evidence: cited(...core.map(({ known }) => known)),
    });
  }

  // A service that needs another that is set to Disabled cannot start: told for the pairs of the table only, and with what was not looked at.
  const edges: Array<{ known: KnownService; needed: KnownService }> = [];
  for (const { known, item } of readOf(scope)) {
    if (item.start === 'disabled') continue;
    for (const name of item.needs) {
      const needed = serviceNamed(name);
      if (needed !== undefined && items.get(needed.name)?.start === 'disabled') {
        edges.push({ known, needed });
      }
    }
  }
  if (edges.length > 0) {
    const told = edges
      .slice(0, SHOWN)
      .map(({ known, needed }) => `${known.label} needs ${needed.label}, which is set to Disabled`);
    const more = edges.length - told.length;
    add({
      id: 'sv-dependency',
      rule: 'sv-dependency',
      severity: 'warning',
      title:
        edges.length === 1
          ? 'A service needs another that is set to Disabled'
          : 'Services need others that are set to Disabled',
      summary: `${told.join('; ')}${more > 0 ? `; and ${more.toString()} more` : ''}. A service cannot start while a service that it needs is set to Disabled. What a service needs that is not in my list was not looked at. ${CHANGE_START}`,
      spoken: `${spoken(edges[0]?.known.label ?? 'A service')} needs ${spoken(edges[0]?.needed.label ?? 'another service')}, which is set to Disabled, so it may not start.${
        edges.length > 1 ? ` ${(edges.length - 1).toString()} more are the same.` : ''
      }`,
      evidence: cited(...edges.flatMap(({ known, needed }) => [known, needed])),
    });
  }

  // What Windows wrote of the services of the table, in the System log.
  const partial =
    services.unread.includes('failures') ||
    services.ids.length < SERVICE_FAILURES.length ||
    services.ids.some((one) => one.cut);
  const rows = new Map<string, ServiceFailure[]>();
  let others = 0;
  let listed = 0;
  for (const row of services.failures) {
    if (row.service === null) {
      others += row.count;
      continue;
    }
    listed += row.count;
    rows.set(row.service, [...(rows.get(row.service) ?? []), row]);
  }
  const window = `in the last ${services.windowDays.toString()} days`;
  const least = partial ? 'at least ' : '';
  const logId =
    services.unread.includes('failures') && services.ids.length === 0
      ? null
      : book.cite({
          id: LOG_ID,
          kind: 'service',
          label: 'What Windows recorded of trouble with services',
          value:
            listed + others === 0
              ? `${partial ? 'none found in what was read' : 'none'} ${window}${partial ? '; not read in full, so there may be more' : ''}`
              : `${least}${reports(listed)} about services of my list and ${reports(others)} that I could not match to one, ${window}${partial ? '; not read in full' : ''}`,
          at,
        });
  const troubles = scope
    .flatMap((known) => {
      const own = rows.get(known.name);
      return own === undefined ? [] : [troubleOf(known, own)];
    })
    .sort((a, b) => b.days - a.days || b.total - a.total);
  if (troubles.length > 0) {
    const worst = Math.max(...troubles.map((one) => one.days));
    const severity: Severity = worst >= THRESHOLDS.services.problemDays ? 'problem' : 'warning';
    const lines = troubles.slice(0, SHOWN).map((one) => {
      const told = one.parts
        .slice(0, SHOWN_KINDS)
        .map((part, index) =>
          index === 0
            ? `${least}${reports(part.count)} that it ${part.words}`
            : `${part.count.toString()} that it ${part.words}`,
        );
      const others = one.parts.length - told.length;
      const kinds =
        others > 0
          ? `${told.join(', ')} and ${others.toString()} of ${others === 1 ? 'another kind' : 'other kinds'}`
          : listOf(told);
      return `${one.known.label}: ${kinds}, on ${least}${days(one.days)}; the last was ${formatAgo((at - one.lastAt) / 1000)}.`;
    });
    const more = troubles.length - lines.length;
    // What the summary does not tell one by one is in the evidence, one record for each service (c-adv 044324 F5), for at most this many: the others are counted.
    const detailed = troubles.slice(SHOWN, SHOWN + DETAILED).map((one) => {
      const kinds = one.parts
        .slice(0, 2)
        .map((part) => `${part.count.toString()} that it ${part.words}`)
        .join(', ');
      return book.cite({
        id: `sv.log.${one.known.name.toLowerCase()}`,
        kind: 'service',
        label: `${one.known.label}: what Windows recorded`,
        value: `${kinds}, on ${least}${days(one.days)}; the last ${formatAgo((at - one.lastAt) / 1000)}`,
        at,
      });
    });
    if (more > 0) {
      const unlisted = more - detailed.length;
      lines.push(
        `${more.toString()} more ${more === 1 ? 'service has' : 'services have'} reports as well: ${
          unlisted === 0
            ? `${more === 1 ? 'it is' : 'they are'} in the evidence.`
            : `${detailed.length.toString()} are in the evidence and ${unlisted.toString()} are not listed.`
        }`,
      );
    }
    const labels = troubles.map((one) => one.known.label);
    add({
      id: 'sv-failures',
      rule: 'sv-failures',
      severity,
      title:
        troubles.length === 1
          ? `Windows recorded trouble with ${labels[0] ?? 'a service'}`
          : `Windows recorded trouble with ${troubles.length.toString()} services`,
      summary: [
        `Windows recorded, ${window}, trouble with ${troubles.length === 1 ? 'a service' : `${troubles.length.toString()} services`} that I look at.`,
        ...lines,
        partial ? 'The log was not read in full, so there may be more.' : '',
        `These are what Windows wrote down in the past, not proof that a service is failing now: how it is now is in the evidence. ${WHERE_LOGGED}`,
      ]
        .filter((part) => part !== '')
        .join(' '),
      spoken: `Windows recorded trouble ${window} with ${namesOf(labels.map(spoken))}. That is a record of the past, and not proof that it is failing now.`,
      evidence: [
        ...cited(...troubles.map((one) => one.known)),
        ...detailed,
        ...(logId === null ? [] : [logId]),
      ],
    });
  }

  // The same for the names that no service of the table has: counted, and never named, and told when everything was asked about.
  if (topic === 'all' && others > 0 && logId !== null) {
    add({
      id: 'sv-failures-other',
      rule: 'sv-failures-other',
      severity: 'info',
      title: 'Windows recorded trouble with services that are not in my list',
      summary: `Windows recorded, ${window}, ${least}${reports(others)} of trouble with services that are not in my list, or whose name I could not match to one that is. I do not name them. ${WHERE_LOGGED}`,
      spoken: `Windows recorded trouble with services that I do not know, ${window}. The details are in Event Viewer.`,
      evidence: [logId],
    });
  }

  // A service that is set to Disabled: a warning where a part of everyday life stops working and a note where people do it on purpose.
  const disabled = readOf(scope).filter(
    ({ known, item }) => item.start === 'disabled' && !known.always && known.whenDisabled !== null,
  );
  if (disabled.length > 0) {
    const warned = disabled.filter(({ known }) => known.whenDisabled === 'warning');
    const noted = disabled.filter(({ known }) => known.whenDisabled === 'note');
    const ordered = [...warned, ...noted];
    add({
      id: 'sv-disabled',
      rule: 'sv-disabled',
      severity: warned.length > 0 ? 'warning' : 'info',
      title:
        disabled.length === 1
          ? 'A service of Windows is set to Disabled'
          : 'Services of Windows are set to Disabled',
      summary: [
        `Set to Disabled, which means that Windows does not start ${disabled.length === 1 ? 'it' : 'them'}: ${namesOf(ordered.map(({ known }) => known.label))}.`,
        sentencesOf(ordered),
        noted.length > 0
          ? `Some people set ${namesOf(noted.map(({ known }) => known.label))} to Disabled on purpose, so ${noted.length === 1 ? 'that' : 'those'} may be no fault.`
          : '',
        warned.length > 0 ? CHANGE_START : '',
      ]
        .filter((part) => part !== '')
        .join(' '),
      spoken: `${namesOf(ordered.map(({ known }) => spoken(known.label)))} ${disabled.length === 1 ? 'is' : 'are'} set to Disabled, so Windows does not start ${disabled.length === 1 ? 'it' : 'them'}.${
        noted.length === disabled.length ? ' That is often done on purpose.' : ''
      }`,
      evidence: cited(...ordered.map(({ known }) => known)),
    });
  }

  // A service that starts by itself (a little after startup too: c-win 042453 F2) and is not running, or one that is paused and does no work (F1). Not the ones that start when they are
  // needed, nor those that are stopped on purpose.
  const stopped = readOf(scope).filter(({ known, item }) => {
    if (known.always) return false;
    if (item.state === 'paused') return item.start !== 'disabled';
    const starts = item.start === 'auto' || item.start === 'delayed';
    return item.state === 'stopped' && starts && !known.stopOk;
  });
  if (stopped.length > 0) {
    const one = stopped.length === 1;
    const paused = stopped.filter(({ item }) => item.state === 'paused');
    const down = stopped.filter(({ item }) => item.state === 'stopped');
    const downNames = namesOf(down.map(({ known }) => known.label));
    const pausedNames = namesOf(paused.map(({ known }) => known.label));
    const them = one ? 'it' : 'them';
    add({
      id: 'sv-stopped',
      rule: 'sv-stopped',
      severity: 'warning',
      title:
        down.length === 0
          ? one
            ? 'A service is paused'
            : 'Services are paused'
          : one
            ? 'A service that starts by itself is not running'
            : 'Services that start by themselves are not running',
      summary: [
        down.length > 0 ? `Set to start by itself, and not running: ${downNames}.` : '',
        paused.length > 0 ? `Paused, so doing no work: ${pausedNames}.` : '',
        sentencesOf(stopped),
        down.length > 0
          ? `${down.length === 1 ? 'It' : 'They'} may still be starting, may have ended, or may have been stopped by someone. Restarting the PC starts ${down.length === 1 ? 'it' : 'them'} again; Event Viewer (Windows Logs, System) may say why ${down.length === 1 ? 'it' : 'they'} ended.`
          : '',
        paused.length > 0 ? RESUME : '',
      ]
        .filter((part) => part !== '')
        .join(' '),
      spoken:
        down.length === 0
          ? `${namesOf(paused.map(({ known }) => spoken(known.label)))} ${one ? 'is' : 'are'} paused, so ${one ? 'it does' : 'they do'} no work. You can resume ${them} in the Services app.`
          : `${namesOf(down.map(({ known }) => spoken(known.label)))} ${down.length === 1 ? 'starts' : 'start'} by itself, and ${down.length === 1 ? 'is' : 'are'} not running now. Restarting the PC starts ${down.length === 1 ? 'it' : 'them'} again.`,
      evidence: cited(...stopped.map(({ known }) => known)),
    });
  }

  return outputs;
}
