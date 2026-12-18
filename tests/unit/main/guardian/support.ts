import type { AuditStorage } from '@main/guardian/audit';

/** The audit folder in memory, with a switch to make the next write fail like a full disk. */
export class MemoryAuditStorage implements AuditStorage {
  readonly files = new Map<string, string>();
  failNextAppend = false;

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
    this.files.set(name, (this.files.get(name) ?? '') + text);
  }

  size(name: string): number {
    return Buffer.byteLength(this.files.get(name) ?? '');
  }

  remove(name: string): void {
    this.files.delete(name);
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
