import type { SidecarProcess } from '@main/hive/drive/sidecar';

/** A program that is a few lines of test: what it is sent is kept, and what it says is said by the test. */
export class FakeSidecar implements SidecarProcess {
  readonly written: string[] = [];
  killed = false;
  /** How often the program was asked to end: one that could not be ended is asked again. */
  kills = 0;
  /** What the program started cannot be ended while this holds, as when taskkill is refused: ending the program fails then. */
  treeHolds = false;
  /** The answer to ending the program and what it started, when the test holds it back (it settles when the test says so). */
  treeEnd: (() => Promise<void>) | null = null;
  exited: string | null = null;
  /** A program that is slow to go: killing it does not end it until the test says so (`exit`). */
  exitOnKill = true;
  private outputs: Array<(text: string) => void> = [];
  private logs: Array<(text: string) => void> = [];
  private exits: Array<(reason: string) => void> = [];
  /** Makes `write` throw, as a closed pipe does. */
  breakPipe = false;
  /** Called with every message that is written, as an object: a program that answers by itself is built on this. */
  onMessage: ((message: Record<string, unknown>) => void) | null = null;

  write(text: string): void {
    if (this.breakPipe || this.exited !== null) throw new Error('write after the pipe closed');
    this.written.push(text);
    if (this.onMessage === null) return;
    for (const line of text.split('\n')) {
      if (line.trim() !== '') this.onMessage(JSON.parse(line) as Record<string, unknown>);
    }
  }

  onOutput(listener: (text: string) => void): void {
    this.outputs.push(listener);
  }

  onLog(listener: (text: string) => void): void {
    this.logs.push(listener);
  }

  onExit(listener: (reason: string) => void): void {
    this.exits.push(listener);
    // A program that is gone already says so to whoever asks late, as a real one does.
    if (this.exited !== null) listener(this.exited);
  }

  kill(): void | Promise<void> {
    this.killed = true;
    this.kills += 1;
    if (this.exitOnKill) this.exit('killed');
    if (this.treeEnd !== null) return this.treeEnd();
    return this.treeHolds ? Promise.reject(new Error('Access denied')) : undefined;
  }

  /** What the program writes to its standard output. */
  say(text: string): void {
    for (const listener of this.outputs) listener(text);
  }

  /** One line of JSON, ended as a program ends it. */
  sayJson(value: unknown): void {
    this.say(`${JSON.stringify(value)}\n`);
  }

  log(text: string): void {
    for (const listener of this.logs) listener(text);
  }

  exit(reason: string): void {
    if (this.exited !== null) return;
    this.exited = reason;
    for (const listener of this.exits) listener(reason);
  }

  /** The messages that were sent, as objects. */
  sent(): Array<Record<string, unknown>> {
    return this.written.flatMap((text) =>
      text
        .split('\n')
        .filter((line) => line.trim() !== '')
        .map((line) => JSON.parse(line) as Record<string, unknown>),
    );
  }

  /** The id of the request that was sent last, or of the one at `index`. */
  idOf(index = -1): number {
    const message = this.sent().at(index);
    const id = message?.['id'];
    if (typeof id !== 'number') throw new Error('no request with an id was sent');
    return id;
  }

  reply(id: number, result: unknown): void {
    this.sayJson({ jsonrpc: '2.0', id, result });
  }

  fail(id: number, code: number, message: string, data?: unknown): void {
    this.sayJson({
      jsonrpc: '2.0',
      id,
      error: { code, message, ...(data === undefined ? {} : { data }) },
    });
  }
}
