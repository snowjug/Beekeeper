/**
 * What Beekeeper learns, as the application puts it together: the sealed document over its own folder of the user data, the service over it, the recorder of how tasks end and the
 * channels of the page of the settings. It is off until the user turns "Learn from how I use Beekeeper" on, and nothing is read or written for a user who did not: the files are read
 * when the page first asks, or when something is first recorded, and a folder is made only when there is something to keep.
 */
import { randomBytes } from 'node:crypto';
import type { LearnedFile } from '@shared/hive/extras/learned';
import { emptyLearned } from '@shared/hive/extras/learned';
import type { Logger } from '@shared/logger';
import type { IpcRouter } from '../../../ipc/router';
import { createMemoryCipher } from '../../../memory/cipher';
import { createDiskMemoryFiles } from '../../../memory/diskFiles';
import type { MemoryFiles } from '../../../memory/ports';
import type { SecretCipher } from '../../../services/secureKeys';
import type { TaskViewInfo } from '../../queen/manager';
import { SealedFile } from '../sealed/file';
import { SealedStore } from '../sealed/store';
import { learnedCodec } from './codec';
import { DailyTidy, SYSTEM_TIMERS, type Timers } from './daily';
import { registerLearnedHandlers } from './handlers';
import { registerSuggestHandlers } from '../suggest/handlers';
import { SuggestService, type SuggestDeps } from '../suggest/service';
import { OutcomeRecorder } from './recorder';
import { LearnedService, type BrowserMemory } from './service';
import type { UsageService } from '../usage/ports';
import { PrivateTasks } from '../usage/privateTasks';
import { UsageCounters, type NamedFolder } from '../usage/service';
import type { TaskView } from '@shared/hive/task';

export interface LearnedDeps {
  /** The folder of what was learned, inside the folder of the user data. */
  dir: string;
  /** The cipher of the machine (`safeStorage` of Electron): it seals the key for the user of Windows who is signed in. */
  secret: SecretCipher;
  /** The switch "Learn from how I use Beekeeper". */
  enabled: () => boolean;
  /** A private session is on. */
  isPrivate: () => boolean;
  /**
   * The page of the settings is told that what was learned changed (and nothing more: it asks again, if it is open). No view is made for it, for a view reads the memory for the browser and
   * what was learned changes when nobody asked. What this does or throws is of no concern to the change.
   */
  changed: () => void;
  /** The names of the tools that the Queen's toolbox knows now. */
  toolNames: () => readonly string[];
  /** The places where the user keeps their documents, with their names, as Windows says where they are now: a folder is counted only below one of them. */
  places: () => readonly NamedFolder[];
  /** The memory's browser, for the preference of a browser (ME-07): none, and none is suggested. */
  browser?: BrowserMemory;
  /** What the pointing out in the bar that Beekeeper noticed something about how apps are opened (ME-14) needs of the rest of the program: its switch, read-only mode, whether a task runs, and the page to open. */
  suggestions: Omit<SuggestDeps, 'learned'>;
  logger: Logger;
  /** The files that it is kept in, where a test puts its own in place of the folder `dir` of the disk. */
  files?: MemoryFiles;
  /** Where the bytes of the nonces and of the key come from, where a test needs to know them. The default cannot be guessed. */
  random?: (bytes: number) => Uint8Array;
  now?: () => number;
  /** The timers of the daily tidying, where a test fires its own. The default ones do not keep the program alive. */
  timers?: Timers;
}

export interface Learned {
  service: LearnedService;
  /** The pointing out in the bar (ME-14): the bar asks it, and nothing else does. */
  suggest: SuggestService;
  /** What the commands and the file port count with and put choices in order by. */
  usage: UsageService;
  /** Starts to watch the tasks of the Queen: `TaskManager.onChange` is the one that is given. */
  watch: (source: {
    onChange: (listener: (view: TaskView, info: TaskViewInfo) => void) => unknown;
  }) => void;
  /** The switch or the private session changed (told by whoever changes it): what was begun before is not recorded, and the daily tidying has its timer while learning is on, and none while it is off. */
  modeChanged: () => void;
  /** Begins the daily tidying (a timer that exists only while learning is on). */
  start: () => void;
  /** Ends it, for the end of the program. */
  stop: () => void;
  /** Answers the channels of the page of the settings and those of the bar. */
  handle: (router: Pick<IpcRouter, 'handle'>) => void;
  /** Something that was asked for is not over: the end of the program waits for `idle` for a moment. */
  busy: () => boolean;
  idle: () => Promise<void>;
}

export function createLearned(deps: LearnedDeps): Learned {
  const file = new SealedFile<LearnedFile>({
    codec: learnedCodec,
    files: deps.files ?? createDiskMemoryFiles(deps.dir),
    cipher: createMemoryCipher(deps.secret),
    random: deps.random ?? ((bytes) => randomBytes(bytes)),
  });
  const store: SealedStore<LearnedFile> = new SealedStore({
    file,
    empty: emptyLearned,
    enabled: deps.enabled,
    isPrivate: deps.isPrivate,
    changed: () => deps.changed(),
    // What the disk would not keep is said in the log, in words that are written here and say nothing of what it was: the program's own bookkeeping runs unasked.
    failed: () => deps.logger.warn('What was learned could not be written to the disk'),
  });
  const service = new LearnedService(store, {
    ...(deps.now === undefined ? {} : { now: deps.now }),
    ...(deps.browser === undefined ? {} : { browser: deps.browser }),
  });
  const suggest = new SuggestService({ learned: service, ...deps.suggestions });
  const privateTasks = new PrivateTasks();
  const usage = new UsageCounters({
    store,
    places: deps.places,
    logger: deps.logger,
    privateTask: () => privateTasks.active(),
    ...(deps.now === undefined ? {} : { now: deps.now }),
  });
  const recorder = new OutcomeRecorder({
    record: (outcome, ticket) => service.recordOutcome(outcome, ticket),
    ticket: () => service.ticket(),
    toolNames: deps.toolNames,
    logger: deps.logger,
    ...(deps.now === undefined ? {} : { now: deps.now }),
  });
  const daily = new DailyTidy({
    enabled: deps.enabled,
    due: () => service.tidyDue(),
    run: () => service.tidy({ scheduled: true }),
    timers: deps.timers ?? SYSTEM_TIMERS,
    logger: deps.logger,
  });
  return {
    service,
    suggest,
    usage,
    watch: (source) => {
      source.onChange(recorder.onTask);
      source.onChange(privateTasks.onTask);
    },
    modeChanged: () => {
      service.modeChanged();
      daily.modeChanged();
    },
    start: () => daily.start(),
    stop: () => daily.stop(),
    handle: (router) => {
      registerLearnedHandlers({ router, service });
      registerSuggestHandlers({ router, service: suggest });
    },
    busy: () => service.busy,
    idle: () => service.idle(),
  };
}
