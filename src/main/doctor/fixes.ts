/**
 * What the doctor does to the PC on Windows: asks the processes of one program to close, or ends them, through a helper script that holds each of them to what was
 * measured (its id, its name and the moment that it began); and turns off one entry of the user's own startup list, through a helper that holds it to the identity that a reading
 * made of it (its name, the kind and the fingerprint of its command, and how it was approved). The same refusals that keep a program from being offered are held again here,
 * whoever asks: what the doctor would not offer it does not do.
 */
import type { Logger } from '@shared/logger';
import { MAX_MEMBERS } from '@shared/hive/doctor/readings';
import type {
  CloseOutcome,
  CloseRequest,
  FixPorts,
  ProgramPolicy,
  StartupOutcome,
} from '../hive/doctor/ports';
import type { PowerShellRunner } from '../system/powershell';
import { SystemError } from '../system/types';
import { parseClose, parseStartupOff, startupTargetOf } from './replies';

/** How long a program is given to close itself when it is asked, and to end when it is told to. */
export const POLITE_WAIT_MS = 5000;
export const FORCE_WAIT_MS = 3000;
/** The helper compiles what it uses the first time, and PowerShell takes a while to start: this is on top of the wait. */
const HELPER_SLACK_MS = 25_000;
/** The helper that turns a startup entry off compiles nothing: PowerShell starts, it reads, writes and reads once. */
const STARTUP_OFF_MS = 25_000;

export interface FixPortOptions {
  runner: PowerShellRunner;
  policy: ProgramPolicy;
  logger: Logger;
}

/** The name as hexadecimal digits of its UTF-8: nothing in it can be read by PowerShell as a part of the command line. */
export const hexOf = (text: string): string => Buffer.from(text, 'utf8').toString('hex');

/** The targets of the helper: "id:start:name" for each process, apart by "|". */
export function targetsOf(request: CloseRequest): string {
  const name = hexOf(request.name);
  return request.members.map(({ pid, startedAt }) => `${pid}:${startedAt}:${name}`).join('|');
}

export function createFixPorts(options: FixPortOptions): FixPorts {
  const { runner, policy, logger } = options;
  return {
    async closePrograms(request, signal): Promise<CloseOutcome> {
      const refused =
        policy.protectedName(request.name) ||
        request.members.some((member) => policy.isSelf(member.pid)) ||
        (request.mode === 'force' && policy.noForce(request.name)) ||
        request.members.length === 0 ||
        request.members.length > MAX_MEMBERS;
      if (refused) {
        // The doctor does not offer this, so it is not asked: nothing is done, and it is no business of Windows.
        logger.warn('The doctor was asked to close what it does not close');
        return { status: 'denied' };
      }
      const wait = request.mode === 'force' ? FORCE_WAIT_MS : POLITE_WAIT_MS;
      try {
        const data = await runner.run(
          'doctor-close',
          { Targets: targetsOf(request), Mode: request.mode, WaitMs: wait },
          { signal, timeoutMs: wait + HELPER_SLACK_MS },
        );
        return parseClose(data, request.mode);
      } catch (error) {
        // Nothing was started where this program cannot run a helper: nothing was done. Anything else that goes wrong after the helper began is an end that is
        // not known, and the caller says so.
        if (error instanceof SystemError && error.code === 'unsupported') {
          return { status: 'denied' };
        }
        throw error;
      }
    },
    async disableStartup(request, signal): Promise<StartupOutcome> {
      const target = startupTargetOf(request);
      if (target === null) {
        // The doctor does not offer this, so it is not asked: nothing is done, and it is no business of Windows.
        logger.warn('The doctor was asked to turn off what it does not turn off');
        return { status: 'denied' };
      }
      try {
        const data = await runner.run(
          'doctor-startup-off',
          { Target: target },
          { signal, timeoutMs: STARTUP_OFF_MS },
        );
        return parseStartupOff(data);
      } catch (error) {
        // Nothing was started where this program cannot run a helper: nothing was done. Anything else that goes wrong after the helper began is an end that is not known, and the caller
        // says so.
        if (error instanceof SystemError && error.code === 'unsupported') {
          return { status: 'denied' };
        }
        throw error;
      }
    },
  };
}
