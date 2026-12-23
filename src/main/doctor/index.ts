/**
 * The PC doctor as the app puts it together: the readers and the fixes of Windows (helper scripts of PowerShell), the rules for what may be done to a program, the
 * service that judges and carries out, and the family of tools that hands it to the Queen. Everything that touches the PC is injectable, so that the whole is
 * tried against fakes; `app.ts` hands in what is the app's own (the folder of the scripts, the settings, the process ids of this program).
 */
import { win32 } from 'node:path';
import type { Logger } from '@shared/logger';
import type { TrendReader } from '../hive/doctor/ports';
import type { HistoryStore } from '../hive/doctor/recurrence';
import { createDoctorService, type DoctorService } from '../hive/doctor/service';
import { createDoctorTools } from '../hive/doctor/tools';
import type { ToolFamily } from '../hive/tools/family';
import type { DrivePort } from '../system/drives';
import { defaultExecFile, getEnv, resolveSystemPaths, type ExecFileFn } from '../system/exec';
import { createPowerShellRunner, type PowerShellRunner } from '../system/powershell';
import { createCollectors, DOCUMENTS_TIMEOUT_MS } from './collectors';
import { createFixPorts } from './fixes';
import { createProgramPolicy } from './policy';
import { parseDocuments } from './replies';
import { createReportStore } from './reportStore';

export interface DoctorOptions {
  /** The folder that holds `scripts/`: the resources of the app when it is packaged, the folder `resources` of the project when it is not. */
  resourcesDir: string;
  logger: Logger;
  /** Whether the doctor is switched on (Settings > Doctor), asked at every use. */
  enabled: () => boolean;
  /** Whether the user switched on the internet checks (Settings > Doctor), asked at every use: a ping of the router, the lookup of a Microsoft test name and a small page of it. Off when not given. */
  internetChecks?: () => boolean;
  /** The process ids of this program (its main process and its helpers): never counted, never closed. */
  selfPids: () => readonly number[];
  /** The process id of the main process: the programs that are read leave out what started the helpers. Default: this process. */
  selfPid?: number;
  /** The name of this program's own file without ".exe". */
  selfName: string;
  newId: () => string;
  exec?: ExecFileFn;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  /** Waits, and ends at once with the reason of the stop when it is stopped. Default: really waits. */
  sleep?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
  /** Runs something once after a while, and gives the way to call it off. Default: a timer that does not keep the program alive. */
  later?: (milliseconds: number, run: () => void) => () => void;
  /** The folder of the user's documents, where a saved report goes; without it no report is offered. */
  documents?: () => string;
  /** What kind of drive a root is, for a report whose folder is on a mapped network drive. */
  drives?: DrivePort;
  /** A private session is on now: no report is saved in one. */
  privateNow?: () => boolean;
  /** Guardian lets a step change something now (neither read-only mode nor "Suggest only"): asked again while a report is written. */
  mayChange?: () => boolean;
  /** A notice of the PC, for what no answer can say (a report that stays after a stop). */
  notify?: (notice: { title: string; body: string }) => void;
  /** Where what the doctor remembers of the tasks is kept (DO-16); without it nothing is remembered. */
  history?: HistoryStore;
  /** The history of how busy this PC is (DO-11), told with a check of the PC. */
  trends?: TrendReader;
  /** The runner of the helper scripts, when the caller has one that it wants to use. */
  runner?: PowerShellRunner;
}

export interface Doctor {
  service: DoctorService;
  /** The tools for the Queen: pass it to `createQueen({ families })`. */
  family: ToolFamily;
}

/** Waits for a time; a stop ends the wait with the reason of the stop, and a wait that was stopped before it began is not begun. */
function waitFor(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason as Error);
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(signal.reason as Error);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, milliseconds);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** Runs something once after a while. The timer does not keep the program alive, and the way that is given calls it off. */
function runLater(milliseconds: number, run: () => void): () => void {
  const timer = setTimeout(run, milliseconds);
  timer.unref();
  return () => {
    clearTimeout(timer);
  };
}

function cacheDirOf(env: NodeJS.ProcessEnv): string | undefined {
  const localAppData = getEnv(env, 'LOCALAPPDATA');
  return localAppData === undefined || localAppData === ''
    ? undefined
    : win32.join(localAppData, 'Beekeeper', 'cache');
}

/** The user's Documents folder as Windows has it now, or null when it cannot be told. A check waits for this beside its readings, and it is stopped with the check. */
async function documentsNow(
  runner: PowerShellRunner,
  signal: AbortSignal | undefined,
): Promise<string | null> {
  try {
    const options = {
      timeoutMs: DOCUMENTS_TIMEOUT_MS,
      ...(signal === undefined ? {} : { signal }),
    };
    return parseDocuments(await runner.run('doctor-documents', {}, options));
  } catch {
    return null;
  }
}

export function createDoctor(options: DoctorOptions): Doctor {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const now = options.now ?? Date.now;
  const runner =
    options.runner ??
    createPowerShellRunner({
      exec: options.exec ?? defaultExecFile,
      powershellPath: resolveSystemPaths(env).powershell,
      scriptsDir: win32.join(options.resourcesDir, 'scripts'),
      cacheDir: cacheDirOf(env),
      platform,
      logger: options.logger,
      now,
    });
  const policy = createProgramPolicy({
    selfPids: options.selfPids,
    selfName: options.selfName,
  });
  const internetChecks = options.internetChecks ?? ((): boolean => false);
  const service = createDoctorService({
    collectors: createCollectors({ runner, now, selfPid: options.selfPid ?? process.pid }),
    fixes: createFixPorts({ runner, policy, logger: options.logger }),
    policy,
    enabled: options.enabled,
    internetChecks,
    now,
    sleep: options.sleep ?? waitFor,
    later: options.later ?? runLater,
    newId: options.newId,
    logger: options.logger,
    ...(options.history === undefined ? {} : { history: options.history }),
    ...(options.trends === undefined ? {} : { trends: options.trends }),
  });
  return {
    service,
    family: createDoctorTools({
      service,
      enabled: options.enabled,
      internetChecks,
      ...(options.privateNow === undefined ? {} : { privateNow: options.privateNow }),
      ...(options.mayChange === undefined ? {} : { mayChange: options.mayChange }),
      ...(options.notify === undefined ? {} : { notify: options.notify }),
      ...(options.documents === undefined
        ? {}
        : {
            reports: createReportStore({
              documents: options.documents,
              current: (signal) => documentsNow(runner, signal),
              ...(options.drives === undefined ? {} : { drives: options.drives }),
            }),
          }),
    }),
  };
}
