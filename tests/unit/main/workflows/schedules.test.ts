import { describe, expect, it } from 'vitest';
import { SCHEDULE_LIMITS } from '@shared/hive/workflowSchedule';
import {
  emptyScheduleFile,
  ScheduleFileSchema,
  WorkflowSchedules,
} from '@main/workflows/schedules';
import { fakeSchedules, idOf } from './support';

// LE-07: the times of the workflows, one for a workflow at most.

const DAILY = { kind: 'daily', at: '08:00' } as const;

describe('the file of the times', () => {
  it('holds a time for the id of a workflow, and nothing else, and no more than are offered', () => {
    expect(ScheduleFileSchema.parse(emptyScheduleFile())).toEqual({ version: 1, schedules: {} });
    const full = Object.fromEntries(
      Array.from({ length: SCHEDULE_LIMITS.schedules }, (_, n) => [idOf(n + 1), DAILY]),
    );
    expect(ScheduleFileSchema.safeParse({ version: 1, schedules: full }).success).toBe(true);
    for (const wrong of [
      { version: 1, schedules: { ...full, [idOf(99)]: DAILY } },
      { version: 2, schedules: {} },
      { version: 1, schedules: {}, more: true },
      { version: 1, schedules: { x: DAILY } },
      { version: 1, schedules: { [idOf(1)]: { kind: 'every', every: 5 } } },
      { version: 1, schedules: { [idOf(1)]: { kind: 'daily', at: '8:00' } } },
      { version: 1, schedules: { [idOf(1)]: { ...DAILY, paused: true } } },
    ]) {
      expect(ScheduleFileSchema.safeParse(wrong).success).toBe(false);
    }
  });

  it('gives the times as the scheduler takes them, has room for a time that is changed, and counts only those of workflows that are kept', async () => {
    const held = fakeSchedules();
    const times = new WorkflowSchedules(held.document);
    const every = (): boolean => true;
    for (let n = 1; n <= SCHEDULE_LIMITS.schedules; n += 1) {
      await times.set(idOf(n), DAILY, every);
    }
    expect(times.all()[0]).toEqual({ ...DAILY, id: idOf(1), workflowId: idOf(1), paused: false });
    expect(times.hasRoom(idOf(1), every)).toBe(true);
    expect(times.hasRoom(idOf(99), every)).toBe(false);
    expect(times.hasRoom(idOf(99), (id) => id !== idOf(2))).toBe(true);
    await times.set(idOf(99), DAILY, (id) => id !== idOf(2));
    expect(times.of(idOf(2))).toBeNull();
    expect(times.of(idOf(99))).toEqual(DAILY);
    await expect(times.remove(idOf(99))).resolves.toBe(true);
    expect(times.of(idOf(99))).toBeNull();
    await times.clear();
    expect(times.all()).toEqual([]);
  });

  it('keeps the hold of an emergency stop through every other change, and refuses it while the file cannot be read', async () => {
    const held = fakeSchedules();
    const times = new WorkflowSchedules(held.document);
    const every = (): boolean => true;
    await expect(times.hold(true)).resolves.toBe(true);
    await times.set(idOf(1), DAILY, every);
    await times.remove(idOf(1));
    await times.set(idOf(2), DAILY, every);
    await times.clear();
    expect(times.held()).toBe(true);
    await times.hold(false);
    expect(held.file).toEqual(emptyScheduleFile());
    held.locked = true;
    await expect(times.hold(true)).rejects.toThrow();
  });

  it('does not call a time removed or a hold kept on a second request while it is not written (c-adv 153753 F3)', async () => {
    const held = fakeSchedules();
    const times = new WorkflowSchedules(held.document);
    await times.set(idOf(1), DAILY, () => true);
    held.unsaved = true;
    for (let n = 0; n < 2; n += 1) {
      await expect(times.remove(idOf(1))).resolves.toBe(false);
      await expect(times.hold(true)).resolves.toBe(false);
    }
  });

  it('does not call a time removed while its file cannot be read, for the file may still hold it', async () => {
    const held = fakeSchedules();
    const times = new WorkflowSchedules(held.document);
    await times.set(idOf(1), DAILY, () => true);
    held.locked = true;
    expect(times.known()).toBe(false);
    await expect(times.remove(idOf(1))).rejects.toThrow();
    held.locked = false;
    expect(times.known()).toBe(true);
    expect(times.of(idOf(1))).toEqual(DAILY);
  });
});
