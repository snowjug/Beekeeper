/**
 * The command that the user wrote for the project, run for a task (AG-07c): what runs it is handed in by `app.ts` from the system layer, and what it wrote is made fit to be shown and given to a model.
 */

export interface RunRequest {
  /** As the user would type it in a terminal. No part of it comes from a model. */
  command: string;
  cwd: string;
  signal: AbortSignal;
  timeoutMs: number;
  /** How much of the end of what is written out is kept. */
  maxBytes: number;
  /** Asked right before the command is started, with nothing awaited in between. */
  proceed: () => boolean;
}

/** `held`: the last word said no. `busy`: a run is under way. `not-started`: it could not be started, or could not be held so that all it starts can be ended. */
export type RunResult =
  | { ok: true; code: number | null; output: string; cut: boolean; timedOut: boolean }
  | { ok: false; reason: 'held' | 'busy' | 'not-started' | 'stopped' };

export interface CommandRunner {
  /** Never rejects. The signal and the time limit end the command and all that it started; what is left of it when it ends is ended too. */
  run(request: RunRequest): Promise<RunResult>;
}

/** The longest a run is given. */
export const RUN_TIMEOUT_MS = 5 * 60_000;
export const RUN_KEPT_BYTES = 64 * 1024;
/** How much of the end of the output a model is shown. */
export const RUN_SHOWN_CHARS = 10_000;

/** Terminal sequences (colours, cursor moves, titles) and the bytes that no screen shows. */
// eslint-disable-next-line no-control-regex -- the sequences and the control characters are what is taken out
const SEQUENCES = /\u001b(?:\][^\u0007\u001b]*(?:\u0007|\u001b\\)?|\[[0-?]*[ -/]*[@-~]|[@-_])/g;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;

/** What was written out as lines a person reads: without colours and controls, a line that a program wrote over itself (a progress bar) as it ended up. */
export function readable(output: string): string {
  return output
    .replace(/\ufeff/g, '')
    .replace(SEQUENCES, '')
    .split('\n')
    .map((line) => {
      const trimmed = line.replace(/\r+$/, '');
      return trimmed.slice(trimmed.lastIndexOf('\r') + 1).replace(CONTROL, '');
    })
    .join('\n')
    .trimEnd();
}

/** The end of the text, as many whole lines as fit, and whether anything was left out before them. */
export function tailOf(text: string, maxChars: number): { text: string; cut: boolean } {
  if (text.length <= maxChars) return { text, cut: false };
  const end = text.slice(-maxChars);
  const at = end.indexOf('\n');
  return { text: at < 0 ? end : end.slice(at + 1), cut: true };
}
