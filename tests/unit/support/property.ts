/**
 * Randomised ("property") tests without a dependency: a small seeded generator and a runner that repeats a body with
 * a new seed each time. A failure says which seed it was, so that it can be replayed:
 *
 *   BEEKEEPER_SEED=<seed> BEEKEEPER_RUNS=1 npx vitest run <file>
 *
 * Without BEEKEEPER_SEED every run of the suite explores new cases; the seed is printed only when a property fails.
 */
import { it } from 'vitest';

/** mulberry32: a few lines, good enough to spread cases, and the same seed always gives the same numbers. */
export class Random {
  private state: number;

  constructor(readonly seed: number) {
    this.state = seed >>> 0;
  }

  /** A number from 0 up to, not including, 1. */
  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** A whole number from min to max, both included. */
  int(min: number, max: number): number {
    return min + Math.floor(this.next() * (max - min + 1));
  }

  float(min: number, max: number): number {
    return min + this.next() * (max - min);
  }

  chance(probability = 0.5): boolean {
    return this.next() < probability;
  }

  pick<T>(items: readonly T[]): T {
    const item = items[this.int(0, items.length - 1)];
    if (item === undefined) throw new Error('Nothing to pick from.');
    return item;
  }

  /** `count` values made by `make`, where count is from min to max. */
  list<T>(min: number, max: number, make: (index: number) => T): T[] {
    return Array.from({ length: this.int(min, max) }, (_unused, index) => make(index));
  }

  /** Text from the alphabet given (or a mixed one with the characters that cause trouble), min to max characters. */
  text(min = 0, max = 24, alphabet: readonly string[] = TROUBLE): string {
    return this.list(min, max, () => this.pick(alphabet)).join('');
  }
}

/** Characters that have broken text handling before: hidden, reordering, control, multi-unit and plain ones. */
export const TROUBLE: readonly string[] = [
  ...'abcXYZ019 .,:-_/\\"\'()[]{}',
  '\n',
  '\r',
  '\t',
  '\u0000',
  '\u001b',
  '\u007f',
  '\u0085',
  '\u00ad',
  '\u200b',
  '\u200e',
  '\u202e',
  '\u2066',
  '\ufeff',
  '\u{e0041}',
  '\u{1f41d}',
  '\u05d0',
  '\u0301',
  'é',
  'ß',
];

const DEFAULT_RUNS = 200;

function numberFromEnvironment(name: string): number | null {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return null;
  const value = Number(raw);
  return Number.isInteger(value) && value >= 0 ? value : null;
}

/**
 * A test that repeats `body` with a different seed each time. The body asserts what must be true for every case;
 * the first run that fails stops the test with its seed in the message.
 */
export function property(
  name: string,
  body: (random: Random, run: number) => void,
  options: { runs?: number; timeout?: number } = {},
): void {
  const test = (): void => {
    const runs = numberFromEnvironment('BEEKEEPER_RUNS') ?? options.runs ?? DEFAULT_RUNS;
    const first = numberFromEnvironment('BEEKEEPER_SEED') ?? Math.floor(Math.random() * 2 ** 31);
    for (let run = 0; run < runs; run += 1) {
      const seed = (first + run) >>> 0;
      try {
        body(new Random(seed), run);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        throw new Error(
          `The property "${name}" failed on run ${run} with seed ${seed}. Replay it with BEEKEEPER_SEED=${seed} BEEKEEPER_RUNS=1. ${reason}`,
          { cause: error },
        );
      }
    }
  };
  it(name, test, options.timeout);
}

/** The same for a body that has to wait for something: each run is finished before the next one begins. */
export function propertyAsync(
  name: string,
  body: (random: Random, run: number) => Promise<void>,
  options: { runs?: number } = {},
): void {
  it(name, async () => {
    const runs = numberFromEnvironment('BEEKEEPER_RUNS') ?? options.runs ?? DEFAULT_RUNS;
    const first = numberFromEnvironment('BEEKEEPER_SEED') ?? Math.floor(Math.random() * 2 ** 31);
    for (let run = 0; run < runs; run += 1) {
      const seed = (first + run) >>> 0;
      try {
        await body(new Random(seed), run);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        throw new Error(
          `The property "${name}" failed on run ${run} with seed ${seed}. Replay it with BEEKEEPER_SEED=${seed} BEEKEEPER_RUNS=1. ${reason}`,
          { cause: error },
        );
      }
    }
  });
}
