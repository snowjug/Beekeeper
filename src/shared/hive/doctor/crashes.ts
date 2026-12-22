/**
 * The programs that crashed or stopped responding (DO-05): what the doctor reads of the Application log of Windows, and the two records that it takes. Nothing of a record is read but
 * the name of the file of the program and, for a crash, the code of the exception. Any program can write to that log, so what is read is data that says no more than it says.
 */
export type CrashKind = 'crash' | 'hang';

export const CRASH_SOURCES: ReadonlyArray<{ provider: string; id: number; kind: CrashKind }> = [
  { provider: 'Application Error', id: 1000, kind: 'crash' },
  { provider: 'Application Hang', id: 1002, kind: 'hang' },
];
