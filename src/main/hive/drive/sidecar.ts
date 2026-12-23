/**
 * A program the screen engine talks to over its standard input and output. The real one is a child process started
 * outside `src/main/hive` (nothing in here may start one); a test's is a few lines. The engine never sees a shell,
 * a path or an environment: it is handed a started program and talks to it.
 */
export interface SidecarProcess {
  /** Sends text to the program. Throws when the pipe is closed. */
  write(text: string): void;
  /** What the program writes to its standard output, as text, in the pieces it comes in. */
  onOutput(listener: (text: string) => void): void;
  /** What the program writes as its own log (standard error). For the log of Beekeeper only, never for a model. */
  onLog(listener: (text: string) => void): void;
  /** The program ended, or could not start. Told once. */
  onExit(listener: (reason: string) => void): void;
  /**
   * Ends the program, and what it started. Safe to call again. On Windows the program is ended at once and nothing of it can
   * run after that: a key or a button that it holds down stays down, so whoever lets go of a program that may hold one asks it
   * to stop first (the engine does). What it started is ended on its own time, and what is returned settles when that is done:
   * it rejects when that could not be done. Asked again after that failed it may try again, or tell the same failure (the real
   * one does: the program was ended alone then, and there is no process left to ask taskkill about); the engine asks again
   * whenever it is asked to end the program (a stop, the removal of the engine, the quit), and tells what it is answered. One
   * that tries again by the number of the process must be sure that the process is still the one that it started: the number
   * of a process that is gone is given to another program, which is never to be ended for it (the probe of the windows holds
   * the moment that a process began for that). A program that has nothing to end for it returns nothing.
   */
  kill(): void | Promise<void>;
}

export interface SidecarLauncher {
  /** Starts the program at `binary` with these arguments, without a shell. Never throws: a program that cannot start exits at once. */
  start(binary: string, args: readonly string[]): SidecarProcess;
}
