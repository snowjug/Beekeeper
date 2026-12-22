/**
 * What the doctor looks for in the System log of Windows (DO-05): a closed table of the (provider, event id) pairs that say something about the health of a PC, and nothing else.
 * Nothing is read that this table does not name: a record of any other provider, or of another id, is never read, told or judged, so that a log full of other people's entries
 * cannot fill the check and nothing in it can make the check say a thing that is not in the table. The words that are told of a pair are written here (the doctor never says the
 * words of a record), and the log is evidence and no proof: anything that may write to the System log can write one of these records. Which provider writes which id is Windows'
 * to say, and this table is held against a real Windows by the owner (see DO-05 in `docs/WINDOWS-VERIFICATION.md`).
 */

/** The levels of a record that are taken: Windows has them as 1 (critical), 2 (error) and 3 (warning); information and verbose records are never read. */
export const EVENT_LEVELS = ['critical', 'error', 'warning'] as const;
export type EventLevel = (typeof EVENT_LEVELS)[number];

/** What a record is about, in the words of the rules. */
export const EVENT_AREAS = [
  'shutdown',
  'bugcheck',
  'disk',
  'retries',
  'hardware',
  'display',
  'memory',
  'throttle',
  'update',
] as const;
export type EventArea = (typeof EVENT_AREAS)[number];

export interface WatchedEvent {
  readonly id: number;
  readonly area: EventArea;
  /** The levels at which this pair is taken: a record of another level is not this pair (a Kernel-Power 41 that is no critical one is no unexpected shutdown). */
  readonly levels: readonly EventLevel[];
  /** The record carries the stop code of a blue screen as its first value, and only the hex code of it is read. */
  readonly stopCode?: true;
}

export interface WatchedProvider {
  /** The name of the provider as Windows writes it. A record is matched to it without regard to case. */
  readonly provider: string;
  readonly events: readonly WatchedEvent[];
}

const ALL: readonly EventLevel[] = ['critical', 'error', 'warning'];
const FAILURE: readonly EventLevel[] = ['warning', 'error'];

/**
 * The providers that are read, in this order, the log being asked once for each id of a provider (a provider that is noisy fills its own share of records, and an id that is noisy fills
 * its own and no other id's: a week of one id of a provider must not hide an older, rarer id of the same provider). The words that a pair is told in are in `eventlog.ts`.
 */
export const WATCHED_PROVIDERS: readonly WatchedProvider[] = [
  {
    provider: 'Microsoft-Windows-Kernel-Power',
    events: [{ id: 41, area: 'shutdown', levels: ['critical'] }],
  },
  {
    provider: 'EventLog',
    events: [{ id: 6008, area: 'shutdown', levels: ['error'] }],
  },
  {
    provider: 'Microsoft-Windows-WER-SystemErrorReporting',
    events: [{ id: 1001, area: 'bugcheck', levels: ['error'], stopCode: true }],
  },
  {
    provider: 'disk',
    // 7 is a bad block, 11 a controller error, 52 a failure that the drive predicts and 51 an error during a PAGING operation (Windows could not read or write the paging file, which is what
    // a failing drive or a cable does): the signs of a failing drive. 153 is a retry. Not 15: "the device is not ready for access yet" is a boot, a card reader or an optical drive, no retry.
    events: [
      { id: 7, area: 'disk', levels: FAILURE },
      { id: 11, area: 'disk', levels: FAILURE },
      { id: 52, area: 'disk', levels: FAILURE },
      { id: 51, area: 'disk', levels: FAILURE },
      { id: 153, area: 'retries', levels: FAILURE },
    ],
  },
  {
    provider: 'Ntfs',
    events: [{ id: 55, area: 'disk', levels: FAILURE }],
  },
  {
    provider: 'storahci',
    events: [{ id: 129, area: 'retries', levels: FAILURE }],
  },
  {
    provider: 'stornvme',
    events: [{ id: 129, area: 'retries', levels: FAILURE }],
  },
  {
    provider: 'Microsoft-Windows-WHEA-Logger',
    // The level says whether it was corrected: a warning is an error that the hardware corrected, an error or a critical one is one that it could not.
    events: [17, 18, 19, 47].map((id) => ({ id, area: 'hardware', levels: ALL })),
  },
  {
    provider: 'Display',
    events: [{ id: 4101, area: 'display', levels: FAILURE }],
  },
  {
    provider: 'Microsoft-Windows-Resource-Exhaustion-Detector',
    events: [{ id: 2004, area: 'memory', levels: FAILURE }],
  },
  {
    provider: 'Microsoft-Windows-Kernel-Processor-Power',
    events: [{ id: 37, area: 'throttle', levels: FAILURE }],
  },
  {
    provider: 'Microsoft-Windows-WindowsUpdateClient',
    events: [
      { id: 20, area: 'update', levels: FAILURE },
      { id: 31, area: 'update', levels: FAILURE },
    ],
  },
];

/** The shape of the name of a provider that is told or kept: a name from the table always has it, and anything that a reply says that does not is not one. */
export const PROVIDER_SHAPE = /^[A-Za-z0-9][A-Za-z0-9 ._()-]{0,63}$/;

const byName = new Map<string, WatchedProvider>(
  WATCHED_PROVIDERS.map((watched) => [watched.provider.toLowerCase(), watched] as const),
);

/** The provider of the table that this name is, whatever its case, or nothing when it is not one of them. */
export function watchedProvider(name: unknown): WatchedProvider | undefined {
  return typeof name === 'string' ? byName.get(name.toLowerCase()) : undefined;
}

/** The pair of the table that this provider and id are, or nothing when they are not one of them. */
export function watchedEvent(provider: unknown, id: unknown): WatchedEvent | undefined {
  return watchedProvider(provider)?.events.find((event) => event.id === id);
}

/** Whether a record of this level is taken for this pair. */
export function takesLevel(event: WatchedEvent, level: unknown): level is EventLevel {
  return (
    (EVENT_LEVELS as readonly unknown[]).includes(level) &&
    event.levels.includes(level as EventLevel)
  );
}

/** Every (provider, id) pair of the table, for the tests and the docs. */
export function watchedPairs(): ReadonlyArray<{ provider: string; id: number; area: EventArea }> {
  return WATCHED_PROVIDERS.flatMap((watched) =>
    watched.events.map((event) => ({
      provider: watched.provider,
      id: event.id,
      area: event.area,
    })),
  );
}
