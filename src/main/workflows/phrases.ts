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
  /** Takes away the copy that the end of the program may have left, and throws when it cannot be taken away. */
  assertNoExitSnapshot?(what: string, change?: 'clear' | 'delete'): void;
  /** Tells when a file that could not be read has been read. */
  onRecovered?(listener: () => void): () => void;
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

  /**
   * Takes the phrase of the workflow `id` away, and says whether that is done: it is on the disk and no copy that holds it is left. It is written again when the phrase is gone already, for a removal that did
   * not reach the disk. Throws `StoreLockedError` while the file cannot be read, for what it holds is not known.
   */
  async remove(id: string): Promise<boolean> {
    if (this.document.isReady?.() === false) throw new StoreLockedError();
    if (this.of(id) !== null) this.drop((other) => other !== id);
    return this.gone();
  }

  async clear(): Promise<boolean> {
    this.document.update(() => emptyPhraseFile());
    return this.gone();
  }

  /** Whether any workflow has a phrase. */
  any(): boolean {
    return Object.keys(this.document.get().phrases).length > 0;
  }

  /** Takes away the phrases of the workflows that `kept` says are not kept, and says whether that is done; nothing while the file cannot be read. */
  async prune(kept: (id: string) => boolean): Promise<boolean> {
    if (this.document.isReady?.() === false) return false;
    if (Object.keys(this.document.get().phrases).every((id) => kept(id))) return true;
    this.drop(kept);
    return this.gone();
  }

  private drop(keep: (id: string) => boolean): void {
    this.document.update((file) => ({
      version: 1,
      phrases: Object.fromEntries(Object.entries(file.phrases).filter(([id]) => keep(id))),
    }));
  }

  private async gone(): Promise<boolean> {
    if (!(await this.written())) return false;
    try {
      this.document.assertNoExitSnapshot?.('voice commands', 'delete');
      return true;
    } catch {
      return false;
    }
  }

  private async written(): Promise<boolean> {
    return (await this.document.flush?.()) ?? true;
  }
}
