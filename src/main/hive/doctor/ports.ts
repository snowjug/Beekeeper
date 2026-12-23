/**
 * What the doctor needs of the PC: ports, so that everything that decides is tested against fakes and the real ones are thin adapters over Windows (see
 * `src/main/doctor`). Nothing in `src/main/hive` imports an adapter. Every call takes the signal of the work that asked: a stop ends it wherever it is.
 */
import type {
  ActivityReading,
  BackgroundReading,
  CrashesReading,
  EventsReading,
  HealthReading,
  NetworkReading,
  ProgramReading,
  Reading,
  ServicesReading,
  StartupReading,
} from '@shared/hive/doctor/readings';
import type { TrendHistory } from '@shared/hive/doctor/trends';

export interface DoctorCollectors {
  /** How the PC is doing: the processors, the memory, the disks, how long it has been on. A part that cannot be read is null in the reading, and a reading that cannot be made is a gap. It never throws what the PC said. */
  health(signal: AbortSignal): Promise<Reading<HealthReading>>;
  /** Which programs use the PC, grouped by the file that they run from, the heaviest first. `windowless` chooses among those without a window only, so that the big ones with a window cannot push them out. The same promise as above. */
  programs(signal: AbortSignal, pick?: 'windowless'): Promise<Reading<ProgramReading>>;
  /**
   * How the PC is connected: which adapters are up and what each has, what Windows itself says that the PC reaches, and whether a proxy is set. What Windows already knows:
   * nothing is sent to anyone. With `probes` the reading also asks the router to answer, looks up the name of a Microsoft test address and fetches a small page of it: a
   * reading that was not asked to make them never does, and says none (`probes: null`). The same promise as above.
   */
  network(signal: AbortSignal, options: { probes: boolean }): Promise<Reading<NetworkReading>>;
  /**
   * What the System log of Windows holds of the pairs of provider and event id that the doctor watches (`events.ts`), for the last days: how many records, on how many days and
   * when the newest was written, never a word of a record. A provider that could not be read is named in the reading, and what it would have said is not known. The same promise
   * as above.
   */
  events(signal: AbortSignal): Promise<Reading<EventsReading>>;
  /**
   * What starts when the user signs in: the entries of the startup lists of the account and of all accounts, and the files of the two Startup folders, each with its name when that is
   * a plain name, the program that it starts when that is known for certain, and whether Windows has it on or off. Never a command, a path or an argument. A source that could not be
   * read is named in the reading, and what it holds is not known. The same promise as above.
   */
  startup(signal: AbortSignal): Promise<Reading<StartupReading>>;
  /**
   * The services of the closed table (`services.ts`): whether each is running, how it is set to start and which of the others it needs directly, and what the Service Control Manager
   * wrote in the System log of trouble with them. Only the services of the table are asked about, one by one; nothing is started, stopped or changed, WMI is not used, and nothing of a
   * service of another maker is read. A part that could not be read is named in the reading and is never taken for nothing. The same promise as above.
   */
  services(signal: AbortSignal): Promise<Reading<ServicesReading>>;
  /**
   * What the Application log holds of the programs that crashed or stopped responding in the last days (`crashes.ts`): for each program, how often, on how many days, when last and
   * for a crash the code of the exception; never a path, a version or a word of a record. The same promise as above.
   */
  crashes(signal: AbortSignal): Promise<Reading<CrashesReading>>;
  /**
   * The processes without a window that run from a Temp or Downloads folder: each by its name and which of the two it is, and whether the file has a signature inside it (no chain,
   * revocation or network); never a path. The processes whose file Windows does not name are counted. The same promise as above.
   */
  background(signal: AbortSignal): Promise<Reading<BackgroundReading>>;
  /**
   * How busy the physical drives and the graphics processor were over a moment (DO-02): the drives by their letters and the busiest engine of the graphics processor with the
   * programs that used it. The same promise as above.
   */
  activity(signal: AbortSignal): Promise<Reading<ActivityReading>>;
}

/** The history of how busy this PC is (DO-11), or null when nothing of it may be read now. */
export interface TrendReader {
  read(): TrendHistory | null;
  /** What kept happening is told out of the history: true from then on when it was forgotten, or the switch or the private session changed. */
  changed(): () => boolean;
}

/** Whether a report may still be written, asked while it is being written. */
export interface ReportGuard {
  /** Asked right before each file is made, and once more when it is written: a no leaves nothing behind. */
  mayWrite: () => Promise<boolean>;
  /** The stop of the step: a write that is under way ends, and nothing of it stays. */
  signal: AbortSignal;
}

/** A report that was not to be kept and that could not be removed: the file of this name is still in the folder of the reports. */
export class ReportStays extends Error {
  constructor(readonly file: string) {
    super('A report that was not to be kept could not be removed.');
    this.name = 'ReportStays';
  }
}

/** Where a saved diagnostic report goes (DO-15): a folder of the user, on the disk of this PC or wherever their documents are kept. */
export interface ReportStore {
  /** The folder of the reports, as a full path. */
  folder(): string;
  /** The folder is on a network drive (a letter that is mapped to a share) or a link leads it to one, as far as is known; 'unknown' when Windows cannot say what drive it is on. */
  remote?(): boolean | 'unknown';
  /** A link leads the folder into OneDrive, as far as is known. */
  synced?(): boolean;
  /**
   * Finds out where Documents is now and what kind of drive that is, for the question about a report: it is made at once, with no time to find out then, so a check
   * waits for this. `signal` gives it up. Never rejects.
   */
  look?(signal?: AbortSignal): Promise<void>;
  /**
   * Writes a new report with this name into `folder`, the one that the question about it named (or `folder()`), or with a number after it when there is one of that name already:
   * it never replaces a file. Returns the full path of what it wrote, or null when it was not allowed to write (the guard said no, or the step was stopped): nothing is left then.
   * Rejects with `ReportStays` when a file that was not to be kept could not be removed.
   */
  save(name: string, text: string, guard: ReportGuard, folder?: string): Promise<string | null>;
}

/** What the doctor will not do to a program: a part of Windows, of its security, or of Beekeeper. */
export interface ProgramPolicy {
  /** The program is never offered for closing and never closed: Windows itself, security, the shell, Beekeeper. */
  protectedName(name: string): boolean;
  /** The program may be asked to close but never ended by force: ending it takes the desktop down. */
  noForce(name: string): boolean;
  /** The process is one of Beekeeper's own. */
  isSelf(pid: number): boolean;
}

export type CloseMode = 'polite' | 'force';

export interface CloseRequest {
  /** The name that the processes were measured under: each process is held to it as well as to its time of start. */
  name: string;
  members: ReadonlyArray<{ readonly pid: number; readonly startedAt: number }>;
  mode: CloseMode;
}

/**
 * What came of a request to close. A process is the one that was named only while its id, its name and the time that it began are all as they were measured: one
 * that is not (the id was used again for another program) is no process of the request, and is left alone.
 */
export type CloseOutcome =
  /** Every process of the request that was still the one that was named has ended. */
  | { status: 'closed' }
  /** None of the processes of the request was running any more. Nothing was done. */
  | { status: 'not-running' }
  /**
   * Some were asked to close, or ended, and some are still running after the wait. `ended` says how many ended, when some did: a program that is partly closed is not one that
   * nothing was done to, and is told so (c-win F2).
   */
  | { status: 'still-running'; ended?: number }
  /** Windows did not let it (a program that runs with more rights than Beekeeper). Nothing was ended. */
  | { status: 'denied' }
  /** The work was cut off, or its answer could not be read: what was done is not known, and may be part of it. */
  | { status: 'unknown' };

export interface FixPorts {
  closePrograms(request: CloseRequest, signal: AbortSignal): Promise<CloseOutcome>;
  /** Turns off one entry of the user's own startup list: the one that the identity says, and no other. */
  disableStartup(request: StartupOffRequest, signal: AbortSignal): Promise<StartupOutcome>;
}

/**
 * What is asked of the change of a startup entry: the identity that the reading made of it (see `StartupTarget`), and nothing that the doctor said or a model or the page named. The entry
 * is the one that is called this, of this kind, that says a command with this fingerprint and that was approved as this: any other is not the one that was looked at.
 */
export interface StartupOffRequest {
  source: 'run-user';
  hexName: string;
  valueKind: 'string' | 'expand';
  fingerprint: string;
  prior: string;
}

/**
 * What came of a request to turn off a startup entry. The registry is not transactional: the entry is looked at again and then changed, which are two steps, and what is told is what the
 * second look found.
 */
export type StartupOutcome =
  /** The entry was on as it was looked at, was turned off, and it reads as off now. */
  | { status: 'turned-off' }
  /** The entry was off already when it was looked at again. Nothing was done. */
  | { status: 'already-off' }
  /** The entry is not what was looked at any more (it is gone, or its command or kind or approval is not as they were). Nothing was done. */
  | { status: 'changed' }
  /** Windows did not let it. Nothing was done. */
  | { status: 'denied' }
  /** The change was made and the entry does not read as off. */
  | { status: 'not-confirmed' }
  /** The work was cut off, or its answer could not be read: what was done is not known. */
  | { status: 'unknown' };
