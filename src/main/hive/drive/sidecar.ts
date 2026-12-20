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
   * Ends the program. Safe to call again. On Windows it is ended at once and nothing of it can run after that: a key or a
   * button that it holds down stays down, so whoever lets go of a program that may hold one asks it to stop first (the
   * engine does).
   */
  kill(): void;
}

export interface SidecarLauncher {
  /** Starts the program at `binary` with these arguments, without a shell. Never throws: a program that cannot start exits at once. */
  start(binary: string, args: readonly string[]): SidecarProcess;
}
