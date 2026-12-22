import { describe, expect, it } from 'vitest';
import { TRIGGER_LIMITS } from '@shared/hive/workflowTrigger';
import { emptyTriggerFile, TriggerFileSchema, WorkflowTriggers } from '@main/workflows/triggers';
import { fakeTriggers, idOf } from './support';

// LE-08: the triggers of the workflows, one for a workflow at most.

const WORD = { kind: 'program', program: 'winword.exe' } as const;

describe('the file of the triggers', () => {
  it('holds a trigger for the id of a workflow, and nothing else, and no more than are watched for', () => {
    expect(TriggerFileSchema.parse(emptyTriggerFile())).toEqual({ version: 1, triggers: {} });
    const full = Object.fromEntries(
      Array.from({ length: TRIGGER_LIMITS.triggers }, (_, n) => [idOf(n + 1), WORD]),
    );
    expect(TriggerFileSchema.safeParse({ version: 1, triggers: full }).success).toBe(true);
    const folder = { kind: 'folder', folder: 'C:\\Users\\me\\Downloads' };
    expect(
      TriggerFileSchema.safeParse({ version: 1, triggers: { [idOf(1)]: folder } }).success,
    ).toBe(true);
    for (const wrong of [
      { version: 1, triggers: { ...full, [idOf(99)]: WORD } },
      { version: 2, triggers: {} },
      { version: 1, triggers: {}, more: true },
      { version: 1, triggers: { x: WORD } },
      { version: 1, triggers: { [idOf(1)]: { kind: 'program', program: 'Winword.exe' } } },
      { version: 1, triggers: { [idOf(1)]: { kind: 'program', program: 'C:\\a.exe' } } },
      { version: 1, triggers: { [idOf(1)]: { kind: 'folder', folder: '' } } },
      { version: 1, triggers: { [idOf(1)]: { ...WORD, folder: 'C:\\' } } },
      { version: 1, triggers: { [idOf(1)]: { kind: 'hotkey' } } },
    ]) {
      expect(TriggerFileSchema.safeParse(wrong).success).toBe(false);
    }
  });

  it('has room for a trigger that is changed, counts only those of workflows that are kept, and drops those of workflows that are not', async () => {
    const held = fakeTriggers();
    const triggers = new WorkflowTriggers(held.document);
    const every = (): boolean => true;
    for (let n = 1; n <= TRIGGER_LIMITS.triggers; n += 1) {
      await triggers.set(idOf(n), WORD, every);
    }
    expect(triggers.all()).toHaveLength(TRIGGER_LIMITS.triggers);
    expect(triggers.hasRoom(idOf(1), every)).toBe(true);
    expect(triggers.hasRoom(idOf(99), every)).toBe(false);
    expect(triggers.hasRoom(idOf(99), (id) => id !== idOf(2))).toBe(true);
    await triggers.set(idOf(99), WORD, (id) => id !== idOf(2));
    expect(triggers.of(idOf(2))).toBeNull();
    expect(triggers.of(idOf(99))).toEqual(WORD);
    await expect(triggers.remove(idOf(99))).resolves.toBe(true);
    expect(triggers.of(idOf(99))).toBeNull();
    await triggers.clear();
    expect(triggers.all()).toEqual([]);
  });

  it('does not call a trigger removed while its file cannot be read, and says when a change is not on the disk yet', async () => {
    const held = fakeTriggers();
    const triggers = new WorkflowTriggers(held.document);
    await triggers.set(idOf(1), WORD, () => true);
    held.locked = true;
    await expect(triggers.remove(idOf(1))).rejects.toThrow();
    held.locked = false;
    expect(triggers.of(idOf(1))).toEqual(WORD);
    held.unsaved = true;
    await expect(triggers.remove(idOf(1))).resolves.toBe(false);
    await expect(triggers.set(idOf(2), WORD, () => true)).resolves.toBe(false);
  });

  it.each(['remove', 'prune', 'clear'] as const)(
    'does not call a %s done while a copy that the end of the program left is on the disk (c-cor 201503 F1)',
    async (how) => {
      const held = fakeTriggers();
      const triggers = new WorkflowTriggers(held.document);
      await triggers.set(idOf(1), WORD, () => true);
      held.exitCopy = true;
      const taken = (): Promise<boolean> => {
        if (how === 'remove') return triggers.remove(idOf(1));
        return how === 'prune' ? triggers.prune(() => false) : triggers.clear();
      };
      await expect(taken()).resolves.toBe(false);
      held.exitCopy = false;
      await expect(taken()).resolves.toBe(true);
    },
  );
});
