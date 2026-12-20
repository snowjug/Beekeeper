import type { AuditStorage } from '@main/guardian/audit';

/** The audit folder in memory, with switches to make a write fail like a full disk, or stop halfway. */
export class MemoryAuditStorage implements AuditStorage {
  readonly files = new Map<string, string>();
  failNextAppend = false;
  /** The next write puts half of its text in the file, and then fails: what a disk that fills up does. */
  tearNextAppend = false;
  /** Taking bytes off the end of a file fails (a file that something else holds). */
  truncateFails = false;

  list(): string[] {
    return [...this.files.keys()].sort();
  }

  read(name: string): string {
    const text = this.files.get(name);
    if (text === undefined) throw new Error(`ENOENT: ${name}`);
    return text;
  }

  append(name: string, text: string): void {
    if (this.failNextAppend) {
      this.failNextAppend = false;
      throw new Error('ENOSPC: no space left on device');
    }
    if (this.tearNextAppend) {
      this.tearNextAppend = false;
      this.files.set(
        name,
        (this.files.get(name) ?? '') + text.slice(0, Math.ceil(text.length / 2)),
      );
      throw new Error('ENOSPC: no space left on device, after a short write');
    }
    this.files.set(name, (this.files.get(name) ?? '') + text);
  }

  truncate(name: string, bytes: number): void {
    if (this.truncateFails) throw new Error('EPERM: operation not permitted, truncate');
    const text = this.files.get(name);
    if (text === undefined) return;
    const kept = Buffer.from(text, 'utf8').subarray(0, bytes).toString('utf8');
    // A file is only ever made shorter.
    if (kept.length < text.length) this.files.set(name, kept);
  }

  size(name: string): number {
    return Buffer.byteLength(this.files.get(name) ?? '');
  }

  remove(name: string): void {
    this.beforeRemove?.(name);
    this.files.delete(name);
  }

  /** What the log keeps of its ends apart from the files, as the text that it wrote. */
  anchor: string | null = null;
  /** The next write of that record fails (it is a file of its own, and a disk that is full fails it too). */
  failNextAnchorWrite = false;
  /** Every write of that record fails, for as long as this is on (a file that is read-only, or one that something else holds). */
  failAnchorWrites = false;
  /** Every read of that record fails, though it is there (a file that may not be opened); a record that is not there is null. */
  failAnchorReads = false;
  /** Called before each file is removed, with the record as it is then: what a stop in between would leave. */
  beforeRemove: ((name: string) => void) | null = null;
  /** Called before the record is written, with the files as they are then: what a stop in between would leave. */
  beforeWriteAnchor: (() => void) | null = null;

  readAnchor(): string | null {
    if (this.failAnchorReads) throw new Error('EACCES: permission denied');
    return this.anchor;
  }

  writeAnchor(text: string): void {
    this.beforeWriteAnchor?.();
    if (this.failAnchorWrites) throw new Error('EPERM: operation not permitted, rename');
    if (this.failNextAnchorWrite) {
      this.failNextAnchorWrite = false;
      throw new Error('ENOSPC: no space left on device');
    }
    this.anchor = text;
  }

  removeAnchor(): void {
    this.anchor = null;
  }

  /** What the log keeps of a check that it failed, apart from the files and from the record of the ends, as the text that it wrote. */
  failure: string | null = null;
  /** Every read of that record fails. */
  failFailureReads = false;
  /** Every write of that record fails, for as long as this is on. */
  failFailureWrites = false;
  /** Taking that record away fails. */
  failFailureRemoval = false;

  readFailure(): string | null {
    if (this.failFailureReads) throw new Error('EACCES: permission denied');
    return this.failure;
  }

  writeFailure(text: string): void {
    if (this.failFailureWrites) throw new Error('ENOSPC: no space left on device');
    this.failure = text;
  }

  removeFailure(): void {
    if (this.failFailureRemoval) throw new Error('EPERM: operation not permitted, unlink');
    this.failure = null;
  }

  /** The lines of one file, for tests that tamper with them. */
  lines(name: string): string[] {
    return this.read(name)
      .split('\n')
      .filter((line) => line !== '');
  }

  setLines(name: string, lines: readonly string[]): void {
    this.files.set(name, `${lines.join('\n')}\n`);
  }
}
