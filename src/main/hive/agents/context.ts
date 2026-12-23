/**
 * The task context (AG-10, AG-12): what the bees of one task have found, as typed data that every bee that is asked for later can be given. A bee that finishes writes its answer
 * here, under its own name ("scout-1"), and the Queen can pass it on to the next bee by that name (`delegate`'s `inputs`) instead of putting it in her own words: the bee is given
 * exactly what the first one said, as data in a block of its own, and not what the Queen made of it. It is made for one run of the Queen and kept in memory only: it holds no
 * words but those of the answers (already cut and cleaned of hidden characters), and it is gone when the task is.
 *
 * Who may be given what is decided here, in code: a bee that goes on the internet is never handed, by name, what a bee that does not found out on this PC (its files, its notes, what runs on
 * it, what the user asked Beekeeper to remember), because what such a bee asks of a service on the internet must not be able to carry it. Everything else may be passed on. This is the
 * wall of the named channel and no more: the note of the planning model is its own words, and the same model holds the answers and has the same tools on the internet itself, so a note is
 * not checked against what the bees found (it is scanned for orders like any text that a model writes).
 */
import type { AgentRole, RoleId } from '@shared/hive/agents/roles';

/** The most results that are kept: more than the parts that one task may hand over, and a bound all the same. */
export const MAX_RESULTS = 8;
/** The most results that one bee is given. */
export const MAX_INPUTS = 3;

export interface ContextResult {
  /** The name of the bee that gave it, as the Queen is told it: the role and the number ("scout-1"). */
  readonly id: string;
  readonly role: RoleId;
  /** What the bee is called, in words of ours. */
  readonly name: string;
  /** The bee finished its part; false when it could not. */
  readonly ok: boolean;
  /** What it answered: plain words, cut to what the Queen is told. */
  readonly text: string;
  /** The bee could use the internet: what it found may go to another bee that can. */
  readonly network: boolean;
  /** What it says is not kept for long (see `Forget`): once it is due, it is not handed on. */
  readonly forget?: () => boolean;
}

export class TaskContext {
  private readonly kept = new Map<string, ContextResult>();

  /** Keeps the result as a copy that nothing can change. The oldest is let go when there are too many, and a result that is put again takes the place of its old self. */
  put(result: ContextResult): void {
    this.kept.delete(result.id);
    this.kept.set(result.id, Object.freeze({ ...result }));
    for (const id of this.kept.keys()) {
      if (this.kept.size <= MAX_RESULTS) break;
      this.kept.delete(id);
    }
  }

  get(id: string): ContextResult | undefined {
    return this.kept.get(id);
  }

  /** What is kept, oldest first. */
  list(): readonly ContextResult[] {
    return [...this.kept.values()];
  }
}

/** Whether a bee of this role may be given what another bee found: a bee that has the internet only what a bee that has it found. */
export function mayRead(reader: Pick<AgentRole, 'network'>, result: ContextResult): boolean {
  return !reader.network || result.network;
}
