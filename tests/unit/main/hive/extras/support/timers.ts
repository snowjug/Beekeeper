import type { Timers } from '@main/hive/extras/learned/daily';
import { flush } from './fakes';

/** Timers that are fired by the test, one at a time, and know how long each was set for. */
export class FakeTimers implements Timers {
  private readonly pending = new Map<number, { callback: () => void; ms: number }>();
  private next = 1;

  set(callback: () => void, ms: number): unknown {
    const id = this.next;
    this.next += 1;
    this.pending.set(id, { callback, ms });
    return id;
  }

  clear(handle: unknown): void {
    this.pending.delete(handle as number);
  }

  get count(): number {
    return this.pending.size;
  }

  /** How long each of the timers that are set is for. */
  get waits(): number[] {
    return [...this.pending.values()].map((timer) => timer.ms);
  }

  /** The callback of the timer that is set, which a test may keep to call it when the timer has been cleared. */
  callback(): () => void {
    const [only] = [...this.pending.values()];
    if (only === undefined) throw new Error('No timer is set.');
    return only.callback;
  }

  /** Lets the timer that is set go off, and everything that follows from it run. */
  async fire(): Promise<void> {
    const [entry] = [...this.pending.entries()];
    if (entry === undefined) throw new Error('No timer is set.');
    this.pending.delete(entry[0]);
    entry[1].callback();
    await flush();
    await flush();
  }
}
