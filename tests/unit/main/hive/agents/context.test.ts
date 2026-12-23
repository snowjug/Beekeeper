import { describe, expect, it } from 'vitest';
import { BUILTIN_ROLES, roleOf, type AgentRole } from '@shared/hive/agents/roles';
import {
  MAX_INPUTS,
  MAX_RESULTS,
  TaskContext,
  mayRead,
  type ContextResult,
} from '@main/hive/agents/context';

// The task context (AG-10, AG-12): what the bees of one task have found, as typed data that the Queen passes on by reference, and who may be given what.

const role = (id: string): AgentRole => {
  const found = roleOf(id);
  if (found === undefined) throw new Error(`no role ${id}`);
  return found;
};

const result = (id: string, overrides: Partial<ContextResult> = {}): ContextResult => ({
  id,
  role: 'scout',
  name: 'Scout Bee',
  ok: true,
  text: `What ${id} found`,
  network: true,
  ...overrides,
});

describe('the results of the bees of a task', () => {
  it('are kept by the name of the bee that gave them, and found again by it', () => {
    const context = new TaskContext();
    context.put(result('scout-1'));
    context.put(result('worker-1', { role: 'worker', name: 'Worker Bee', network: false }));

    expect(context.get('scout-1')?.text).toBe('What scout-1 found');
    expect(context.get('worker-1')?.name).toBe('Worker Bee');
    expect(context.get('scout-2')).toBeUndefined();
    expect(context.list().map((one) => one.id)).toEqual(['scout-1', 'worker-1']);
  });

  it('are no more than a bound: the oldest is let go to make room, and one that is put again replaces its old self', () => {
    const context = new TaskContext();
    for (let n = 1; n <= MAX_RESULTS + 2; n += 1) context.put(result(`scout-${n}`));

    expect(context.list()).toHaveLength(MAX_RESULTS);
    expect(context.get('scout-1')).toBeUndefined();
    expect(context.get('scout-2')).toBeUndefined();
    expect(context.get('scout-3')).toBeDefined();

    context.put(result('scout-5', { text: 'Corrected' }));
    expect(context.list()).toHaveLength(MAX_RESULTS);
    expect(context.get('scout-5')?.text).toBe('Corrected');
  });

  it('let go the one that was put least recently: a result that is put again is the newest', () => {
    const context = new TaskContext();
    for (let n = 1; n <= MAX_RESULTS; n += 1) context.put(result(`scout-${n}`));

    context.put(result('scout-1', { text: 'Said again' }));
    context.put(result('scout-9'));

    expect(context.get('scout-1')?.text).toBe('Said again');
    expect(context.get('scout-2')).toBeUndefined();
    expect(context.list().map((one) => one.id)).toEqual([
      'scout-3',
      'scout-4',
      'scout-5',
      'scout-6',
      'scout-7',
      'scout-8',
      'scout-1',
      'scout-9',
    ]);
  });

  it('are a copy that nothing outside can change, and say nothing of what is not there', () => {
    const context = new TaskContext();
    const original: { -readonly [Key in keyof ContextResult]: ContextResult[Key] } = {
      ...result('scout-1'),
    };
    context.put(original);
    original.text = 'Changed from outside';

    expect(context.get('scout-1')?.text).toBe('What scout-1 found');
    expect(Object.isFrozen(context.get('scout-1'))).toBe(true);
    for (const name of ['constructor', '__proto__', 'toString', '', 'scout-01']) {
      expect(context.get(name)).toBeUndefined();
    }
  });

  it('are asked for at most three at a time', () => {
    expect(MAX_INPUTS).toBe(3);
  });
});

describe('who may be given what a bee found', () => {
  it.each([
    ['worker', 'scout', true],
    ['worker', 'worker', true],
    ['worker', 'memory', true],
    ['doctor', 'worker', true],
    ['scout', 'scout', true],
    ['scout', 'worker', false],
    ['scout', 'memory', false],
    ['scout', 'doctor', false],
  ] as const)(
    'gives the %s Bee what the %s Bee found: %s, so that what a bee learns from outside is never mixed with what another knows of this PC and handed to one that goes on the internet',
    (reader, writer, allowed) => {
      const written = role(writer);
      const found = result(`${writer}-1`, {
        role: written.id,
        name: written.name,
        network: written.network,
      });

      expect(mayRead(role(reader), found)).toBe(allowed);
    },
  );

  it('keeps no bee that has the internet from anything that a bee without it found, whoever the bees are', () => {
    for (const reader of BUILTIN_ROLES.filter((one) => one.network)) {
      for (const writer of BUILTIN_ROLES.filter((one) => !one.network)) {
        expect(
          mayRead(
            reader,
            result(`${writer.id}-1`, { role: writer.id, name: writer.name, network: false }),
          ),
          `${reader.id} reading ${writer.id}`,
        ).toBe(false);
      }
    }
  });
});
