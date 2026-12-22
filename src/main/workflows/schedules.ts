/**
 * The times at which workflows are offered (LE-07), one for a workflow at most, by its id, in a file of their own: a workflow file that is brought in cannot give itself one. A time is deleted with its workflow.
 * The file also keeps the hold that an emergency stop puts on the offers, so that a start of Beekeeper does not let it go. While the file cannot be read there are no times, and none is written. A change says
 * whether it is on the disk.
 */
import { z } from 'zod';
import {
  SCHEDULE_LIMITS,
  scheduleRuleSchema,
  type Schedule,
  type ScheduleRule,
} from '@shared/hive/workflowSchedule';
import { isWorkflowId } from '@shared/hive/workflowStore';
import { StoreLockedError } from '@shared/storeLocked';

export const ScheduleFileSchema = z
  .object({
    version: z.literal(1),
    schedules: z
      .record(z.string().refine(isWorkflowId), scheduleRuleSchema)
      .refine((schedules) => Object.keys(schedules).length <= SCHEDULE_LIMITS.schedules),
    held: z.literal(true).optional(),
  })
  .strict();
export type ScheduleFile = z.infer<typeof ScheduleFileSchema>;

export const emptyScheduleFile = (): ScheduleFile => ({ version: 1, schedules: {} });

const fileOf = (schedules: ScheduleFile['schedules'], held: boolean): ScheduleFile =>
  held ? { version: 1, schedules, held: true } : { version: 1, schedules };

/** The document of the times: a `JsonStore<ScheduleFile>` is one. */
export interface ScheduleDocument {
  get(): ScheduleFile;
  update(mutate: (current: ScheduleFile) => ScheduleFile | void): ScheduleFile;
  /** False while the file cannot be read, when what it holds is not known. */
  isReady?(): boolean;
  /** Writes what was changed, and says whether it is on the disk. */
  flush?(): Promise<boolean>;
  /** Tells when a file that could not be read has been read. */
  onRecovered?(listener: () => void): () => void;
}

export class WorkflowSchedules {
  constructor(private readonly document: ScheduleDocument) {}

  /** The time of the workflow `id`, or null. */
  of(id: string): ScheduleRule | null {
    const { schedules } = this.document.get();
    return Object.hasOwn(schedules, id) ? (schedules[id] ?? null) : null;
  }

  /** All the times, as the scheduler takes them: each is called by the id of its workflow. */
  all(): Schedule[] {
    return Object.entries(this.document.get().schedules).map(([id, rule]): Schedule => ({
      ...rule,
      id,
      workflowId: id,
      paused: false,
    }));
  }

  /** Whether the workflow `id` may be given a time: it has one, or fewer than the most have one, counting only those that `kept` says are still kept. */
  hasRoom(id: string, kept: (id: string) => boolean): boolean {
    const others = Object.keys(this.document.get().schedules).filter(
      (other) => other !== id && kept(other),
    );
    return others.length < SCHEDULE_LIMITS.schedules;
  }

  /**
   * Gives the workflow `id` the time, and drops the times of the workflows that are not kept any more (`kept`). Says whether it is on the disk; a change that is not is kept and written again later. Throws
   * `StoreLockedError` while the file cannot be read.
   */
  async set(id: string, rule: ScheduleRule, kept: (id: string) => boolean): Promise<boolean> {
    this.document.update((file) =>
      fileOf(
        {
          ...Object.fromEntries(Object.entries(file.schedules).filter(([other]) => kept(other))),
          [id]: rule,
        },
        file.held === true,
      ),
    );
    return this.written();
  }

  /** Takes the time of the workflow `id` away, if it has one, and says whether that is on the disk. Throws `StoreLockedError` while the file cannot be read, for what it holds is not known. */
  async remove(id: string): Promise<boolean> {
    if (this.document.isReady?.() === false) throw new StoreLockedError();
    // Nothing to take away: an earlier removal that could not be written may still not be on the disk, so it is written again.
    if (this.of(id) === null) return this.written();
    this.document.update((file) => {
      const schedules = { ...file.schedules };
      delete schedules[id];
      return fileOf(schedules, file.held === true);
    });
    return this.written();
  }

  /** Takes every time away; the hold of an emergency stop stays. */
  async clear(): Promise<boolean> {
    this.document.update((file) => fileOf({}, file.held === true));
    return this.written();
  }

  /** Whether what the file holds is known: false while it cannot be read, when a hold in it cannot be told. */
  known(): boolean {
    return this.document.isReady?.() !== false;
  }

  /** Whether an emergency stop holds the offers back until the user turns them on again. */
  held(): boolean {
    return this.document.get().held === true;
  }

  /** Keeps that the offers are held back, or lets that go, and says whether it is on the disk. Throws `StoreLockedError` while the file cannot be read. */
  async hold(held: boolean): Promise<boolean> {
    // The same: what is kept in memory is written again until it is on the disk.
    if (this.document.isReady?.() !== false && this.held() === held) return this.written();
    this.document.update((file) => fileOf(file.schedules, held));
    return this.written();
  }

  private async written(): Promise<boolean> {
    return (await this.document.flush?.()) ?? true;
  }
}
