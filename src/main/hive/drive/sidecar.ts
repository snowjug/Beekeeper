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
  /** Ends the program. Safe to call again. */
  kill(): void;
}

export interface SidecarLauncher {
  /** Starts the program at `binary` with these arguments, without a shell. Never throws: a program that cannot start exits at once. */
  start(binary: string, args: readonly string[]): SidecarProcess;
}
