/**
 * The triggers of the workflows (LE-08), one for a workflow at most, by its id, in a file of their own: a workflow file that is brought in cannot give itself one. A trigger is deleted with its workflow.
 * While the file cannot be read there are no triggers, and none is written. A change says whether it is on the disk.
 */
import { z } from 'zod';
import { isWorkflowId } from '@shared/hive/workflowStore';
import { TRIGGER_LIMITS, triggerSchema, type Trigger } from '@shared/hive/workflowTrigger';
import { StoreLockedError } from '@shared/storeLocked';

export const TriggerFileSchema = z
  .object({
    version: z.literal(1),
    triggers: z
      .record(z.string().refine(isWorkflowId), triggerSchema)
      .refine((triggers) => Object.keys(triggers).length <= TRIGGER_LIMITS.triggers),
  })
  .strict();
export type TriggerFile = z.infer<typeof TriggerFileSchema>;

export const emptyTriggerFile = (): TriggerFile => ({ version: 1, triggers: {} });

/** The document of the triggers: a `JsonStore<TriggerFile>` is one. */
export interface TriggerDocument {
  get(): TriggerFile;
  update(mutate: (current: TriggerFile) => TriggerFile | void): TriggerFile;
  /** False while the file cannot be read, when what it holds is not known. */
  isReady?(): boolean;
  /** Writes what was changed, and says whether it is on the disk. */
  flush?(): Promise<boolean>;
  /** Takes away the copy that the end of the program may have left, and throws when it cannot be taken away. */
  assertNoExitSnapshot?(what: string, change?: 'clear' | 'delete'): void;
  /** Tells when a file that could not be read has been read. */
  onRecovered?(listener: () => void): () => void;
}

export class WorkflowTriggers {
  constructor(private readonly document: TriggerDocument) {}

  /** The trigger of the workflow `id`, or null. */
  of(id: string): Trigger | null {
    const { triggers } = this.document.get();
    return Object.hasOwn(triggers, id) ? (triggers[id] ?? null) : null;
  }

  /** All the triggers, each with the id of its workflow. */
  all(): ReadonlyArray<readonly [string, Trigger]> {
    return Object.entries(this.document.get().triggers);
  }

  /** Whether the workflow `id` may be given a trigger: it has one, or fewer than the most have one, counting only those that `kept` says are still kept. */
  hasRoom(id: string, kept: (id: string) => boolean): boolean {
    const others = Object.keys(this.document.get().triggers).filter(
      (other) => other !== id && kept(other),
    );
    return others.length < TRIGGER_LIMITS.triggers;
  }

  /**
   * Gives the workflow `id` the trigger, and drops the triggers of the workflows that are not kept any more (`kept`). Says whether it is on the disk; a change that is not is kept and written again later.
   * Throws `StoreLockedError` while the file cannot be read.
   */
  async set(id: string, trigger: Trigger, kept: (id: string) => boolean): Promise<boolean> {
    this.document.update((file) => ({
      version: 1,
      triggers: {
        ...Object.fromEntries(Object.entries(file.triggers).filter(([other]) => kept(other))),
        [id]: trigger,
      },
    }));
    return this.written();
  }

  /** Takes the trigger of the workflow `id` away, if it has one, and says whether that is done: it is on the disk and no copy that holds it is left. Throws `StoreLockedError` while the file cannot be read, for what it holds is not known. */
  async remove(id: string): Promise<boolean> {
    if (this.document.isReady?.() === false) throw new StoreLockedError();
    // Nothing to take away: an earlier removal that could not be written may still not be on the disk, so it is written again.
    if (this.of(id) === null) return this.gone();
    this.document.update((file) => ({
      version: 1,
      triggers: Object.fromEntries(Object.entries(file.triggers).filter(([other]) => other !== id)),
    }));
    return this.gone();
  }

  /** Takes away the triggers of the workflows that `kept` says are not kept, and says whether that is done; nothing while the file cannot be read. */
  async prune(kept: (id: string) => boolean): Promise<boolean> {
    if (this.document.isReady?.() === false) return false;
    if (!Object.keys(this.document.get().triggers).every((id) => kept(id))) {
      this.document.update((file) => ({
        version: 1,
        triggers: Object.fromEntries(Object.entries(file.triggers).filter(([id]) => kept(id))),
      }));
    }
    return this.gone();
  }

  /** Takes every trigger away. */
  async clear(): Promise<boolean> {
    this.document.update(() => emptyTriggerFile());
    return this.gone();
  }

  private async gone(): Promise<boolean> {
    if (!(await this.written())) return false;
    try {
      this.document.assertNoExitSnapshot?.('triggers', 'delete');
      return true;
    } catch {
      return false;
    }
  }

  private async written(): Promise<boolean> {
    return (await this.document.flush?.()) ?? true;
  }
}
