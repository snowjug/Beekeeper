/**
 * What the doctor may do to a program, as the real PC has it: the programs that are part of Windows, of its security or of Beekeeper are never offered and never
 * touched, and one that holds the desktop up may be asked to close but never ended by force. The lists are those that the commands already hold to (`processes.ts`):
 * what is protected for "close Chrome" is protected here, and no list is kept twice.
 */
import type { ProgramPolicy } from '../hive/doctor/ports';
import { NO_FORCE_PROCESSES, PROTECTED_PROCESSES } from '../system/processes';

export interface ProgramPolicyOptions {
  /** The process ids of this program: its main process and the helpers that it started. */
  selfPids: () => readonly number[];
  /** The name of the program's own file without ".exe": whatever has that name is Beekeeper, a helper of it or another copy. */
  selfName: string;
}

export function createProgramPolicy(options: ProgramPolicyOptions): ProgramPolicy {
  const own = options.selfName.toLowerCase();
  return {
    protectedName: (name) => {
      const key = name.toLowerCase();
      return key === own || PROTECTED_PROCESSES.has(key);
    },
    noForce: (name) => NO_FORCE_PROCESSES.has(name.toLowerCase()),
    isSelf: (pid) => options.selfPids().includes(pid),
  };
}
