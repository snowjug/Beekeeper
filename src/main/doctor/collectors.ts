/**
 * The readers of the doctor on Windows: a helper script of PowerShell for each, run with the signal of the work that asked, and its reply held to a strict shape
 * (see `replies.ts`). A reader never throws what the PC said: whatever goes wrong comes back as a gap, told by one word of a closed list.
 */
import type { DoctorCollectors } from '../hive/doctor/ports';
import {
  MAX_STARTUP_PER_SOURCE,
  type Gap,
  type GapCode,
  type GapPart,
  type Reading,
} from '@shared/hive/doctor/readings';
import { THRESHOLDS } from '@shared/hive/doctor/thresholds';
import type { PowerShellRunner, PowerShellScript, ScriptArgs } from '../system/powershell';
import { SystemError } from '../system/types';
import {
  parseActivity,
  parseCrashes,
  parseEvents,
  parseHealth,
  parseNetwork,
  parseBackground,
  parsePrograms,
  parseServices,
  parseStartup,
} from './replies';

/** How long the processors and the processes are watched: long enough that a percentage means something, short enough to be waited for. */
export const SAMPLE_MS = 1000;
/**
 * The longest that a helper may take (PowerShell takes a while to start, and the first use of a helper compiles what it uses): one that takes longer is stuck. A check is asked for
 * when the PC is slow, where Windows PowerShell alone can take tens of seconds to start.
 */
const HEALTH_TIMEOUT_MS = 45_000;
const PROGRAMS_TIMEOUT_MS = 45_000;
const NETWORK_TIMEOUT_MS = 25_000;
/** The internet checks take longer: the router is asked four times, a name is looked up for up to five seconds and a page is fetched for up to as long. */
const INTERNET_TIMEOUT_MS = 45_000;
/** The system log is read one provider at a time, and a big log takes its time: the helper gives up on the providers that it has not come to after 40 seconds (and says so), so this is the time of PowerShell as well. */
const EVENTS_TIMEOUT_MS = 55_000;
/** The helper of the services reads about thirty services one by one and the log once for eight ids; it gives up on the ids that it has not come to after 25 seconds (and says so). */
const SERVICES_TIMEOUT_MS = 40_000;
/** Two queries of the Application log, and PowerShell takes a while to start; the helper gives up on what it has not read after 30 seconds (and says so). */
const CRASHES_TIMEOUT_MS = 45_000;
/** A list of the processes, their windows and their files; PowerShell takes a while to start. */
const BACKGROUND_TIMEOUT_MS = 30_000;
/** Two looks at the counters of the drives and of the engines of the graphics processor (hundreds of them on a busy PC); PowerShell takes a while to start. */
const ACTIVITY_TIMEOUT_MS = 20_000;

/** The registry and two folders are read in well under a second; the helper gives up on the sources that it has not come to after 10 seconds, and PowerShell takes a while to start. */
const STARTUP_TIMEOUT_MS = 25_000;

export interface CollectorOptions {
  runner: PowerShellRunner;
  now: () => number;
  /** The process id of this program: the programs that are read leave out what started the helper. */
  selfPid: number;
}

const gapOf = (part: GapPart, code: GapCode): { status: 'gap'; gap: Gap } => ({
  status: 'gap',
  gap: { part, code },
});

/** What a failed run of a helper means, in the closed list of why a reading could not be made. */
export function gapCodeOf(error: unknown): GapCode {
  if (!(error instanceof SystemError)) return 'failed';
  switch (error.code) {
    case 'unsupported':
      return 'unsupported';
    case 'timeout':
      return 'timeout';
    case 'not-found':
      return 'unavailable';
    case 'failed':
    case 'invalid-argument':
      return 'failed';
  }
}

export function createCollectors(options: CollectorOptions): DoctorCollectors {
  const { runner, now, selfPid } = options;

  async function read<T>(
    part: GapPart,
    script: PowerShellScript,
    args: ScriptArgs,
    timeoutMs: number,
    parse: (data: unknown, at: number) => Reading<T>,
    signal: AbortSignal,
  ): Promise<Reading<T>> {
    if (signal.aborted) return gapOf(part, 'stopped');
    try {
      const data = await runner.run(script, args, { signal, timeoutMs });
      return parse(data, now());
    } catch (error) {
      return gapOf(part, signal.aborted ? 'stopped' : gapCodeOf(error));
    }
  }

  return {
    health: (signal) =>
      read(
        'health',
        'doctor-health',
        { SampleMs: SAMPLE_MS },
        HEALTH_TIMEOUT_MS,
        parseHealth,
        signal,
      ),
    programs: (signal, pick) =>
      read(
        'programs',
        'doctor-programs',
        { SampleMs: SAMPLE_MS, SkipPid: selfPid },
        PROGRAMS_TIMEOUT_MS,
        (data, at) => parsePrograms(data, at, pick),
        signal,
      ),
    network: (signal, options) =>
      read(
        'network',
        'doctor-network',
        // The internet checks are asked for by name and by number, and never by default: the helper makes them only when it is told to.
        { Probe: options.probes ? 1 : 0 },
        options.probes ? INTERNET_TIMEOUT_MS : NETWORK_TIMEOUT_MS,
        (data, at) => parseNetwork(data, at, { probes: options.probes }),
        signal,
      ),
    events: (signal) =>
      read(
        'system-log',
        'doctor-events',
        // What is read and how far back are the doctor's own numbers, and are never asked of anyone else: the helper takes them as parameters so that its tests can ask for less.
        { Days: THRESHOLDS.events.windowDays, MaxPerId: THRESHOLDS.events.maxPerId },
        EVENTS_TIMEOUT_MS,
        (data, at) => parseEvents(data, at, { windowDays: THRESHOLDS.events.windowDays }),
        signal,
      ),
    startup: (signal) =>
      read(
        'startup',
        'doctor-startup',
        // How many entries of a source the helper tells is the doctor's own number: a reply with more than that is no reading.
        { MaxPerSource: MAX_STARTUP_PER_SOURCE },
        STARTUP_TIMEOUT_MS,
        parseStartup,
        signal,
      ),
    services: (signal) =>
      read(
        'services',
        'doctor-services',
        // How far back the log is read and how many records of each id are the doctor's own numbers: the helper takes them as parameters so that its tests can ask for less, and a reply for
        // another window is no reading.
        { Days: THRESHOLDS.services.windowDays, MaxPerId: THRESHOLDS.services.maxPerId },
        SERVICES_TIMEOUT_MS,
        (data, at) => parseServices(data, at, { windowDays: THRESHOLDS.services.windowDays }),
        signal,
      ),
    crashes: (signal) =>
      read(
        'application-log',
        'doctor-crashes',
        { Days: THRESHOLDS.crashes.windowDays, MaxPerId: THRESHOLDS.crashes.maxPerId },
        CRASHES_TIMEOUT_MS,
        (data, at) => parseCrashes(data, at, { windowDays: THRESHOLDS.crashes.windowDays }),
        signal,
      ),
    background: (signal) =>
      read(
        'background',
        'doctor-background',
        { SkipPid: selfPid },
        BACKGROUND_TIMEOUT_MS,
        parseBackground,
        signal,
      ),
    activity: (signal) =>
      read(
        'activity',
        'doctor-activity',
        { SampleMs: SAMPLE_MS },
        ACTIVITY_TIMEOUT_MS,
        parseActivity,
        signal,
      ),
  };
}
