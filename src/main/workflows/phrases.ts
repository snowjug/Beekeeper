/**
 * The phrases that the user gave to workflows (a custom voice command, LE-06), by the id of the workflow, in a file of their own: a workflow file that is brought in cannot give itself one. A phrase is the user's own
 * words; it is deleted with its workflow. While the file cannot be read there are no phrases, and none is written. A change says whether it is on the disk.
 */
import { z } from 'zod';
import { PHRASE_LIMITS, phraseKey } from '@shared/hive/workflowPhrase';
import { isWorkflowId } from '@shared/hive/workflowStore';
import { StoreLockedError } from '@shared/storeLocked';

export const PhraseFileSchema = z
  .object({
    version: z.literal(1),
    phrases: z.record(z.string().refine(isWorkflowId), z.string().max(PHRASE_LIMITS.maxChars)),
  })
  .strict();
export type PhraseFile = z.infer<typeof PhraseFileSchema>;

export const emptyPhraseFile = (): PhraseFile => ({ version: 1, phrases: {} });

/** The document of the phrases: a `JsonStore<PhraseFile>` is one. */
export interface PhraseDocument {
  get(): PhraseFile;
  update(mutate: (current: PhraseFile) => PhraseFile | void): PhraseFile;
  /** False while the file cannot be read, when what it holds is not known. */
  isReady?(): boolean;
  /** Writes what was changed, and says whether it is on the disk. */
  flush?(): Promise<boolean>;
}

export class WorkflowPhrases {
  constructor(private readonly document: PhraseDocument) {}

  /** The phrase of the workflow `id`, as the user wrote it, or null. */
  of(id: string): string | null {
    const { phrases } = this.document.get();
    return Object.hasOwn(phrases, id) ? (phrases[id] ?? null) : null;
  }

  /** The id of the workflow whose phrase `said` is, of those that `kept` says are still kept, or null. */
  find(said: string, kept: (id: string) => boolean): string | null {
    const key = phraseKey(said);
    if (key === '') return null;
    const found = Object.entries(this.document.get().phrases).find(
      ([id, phrase]) => phraseKey(phrase) === key && kept(id),
    );
    return found?.[0] ?? null;
  }

  /**
   * Gives the workflow `id` the phrase, and drops the phrases of the workflows that are not kept any more (`kept`). Says whether it is on the disk; a change that is not is kept and written again later. Throws
   * `StoreLockedError` while the file cannot be read.
   */
  async set(id: string, phrase: string, kept: (id: string) => boolean): Promise<boolean> {
    this.document.update((file) => ({
      version: 1,
      phrases: {
        ...Object.fromEntries(Object.entries(file.phrases).filter(([other]) => kept(other))),
        [id]: phrase,
      },
    }));
    return this.written();
  }

  /** Takes the phrase of the workflow `id` away, if it has one, and says whether that is on the disk. Throws `StoreLockedError` while the file cannot be read, for what it holds is not known. */
  async remove(id: string): Promise<boolean> {
    if (this.document.isReady?.() === false) throw new StoreLockedError();
    if (this.of(id) === null) return true;
    this.document.update((file) => {
      const phrases = { ...file.phrases };
      delete phrases[id];
      return { version: 1, phrases };
    });
    return this.written();
  }

  async clear(): Promise<boolean> {
    this.document.update(() => emptyPhraseFile());
    return this.written();
  }

  private async written(): Promise<boolean> {
    return (await this.document.flush?.()) ?? true;
  }
}
