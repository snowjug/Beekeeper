/** Where the smart clipboard history stands, as the main process tells it and as the page of the settings shows it. Never a word of what was copied. */
export interface ClipboardStatus {
  /** The switch of Settings > Tools is on. */
  enabled: boolean;
  /** Copies are being recorded now: on, and no private session. */
  recording: boolean;
  /** A private session is on: nothing is recorded and nothing is shown. */
  paused: boolean;
  /** How many items are kept. */
  count: number;
  /** The history is kept over a restart too, sealed. */
  keepOnDisk: boolean;
  /** What was kept on the disk could not be removed, or cannot be written. */
  diskProblem: boolean;
}

export interface ClipboardClearResult {
  /** How many items were forgotten. */
  cleared: number;
  /** Nothing of the history is left on the disk. */
  diskCleared: boolean;
}
