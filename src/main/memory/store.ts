/**
 * The memory as the bar and the page of the settings use it: one list of things that the user said, kept in a sealed file (`MemoryFile`). Every
 * change is made whole, under one lock, from the reading of the list to the putting of the new file in place, so that a thing that was forgotten is
 * never brought back by a change that was made from the list as it was, and it is answered only after the file was replaced: "forgotten" is never
 * said of a thing that is still in the file. A read writes nothing and counts no use.
 *
 * Off (the switch of the settings) the assistant neither reads nor writes, which is the assistant's to see (`view().enabled`); here it is only that
 * nothing is kept. A private session writes nothing, edits nothing and forgets nothing either. The page of the settings may list, edit and forget what
 * the assistant no longer uses, so neither an edit nor a forget is refused when the switch is off: the page is the user.
 */
import { holdsSecret } from '@shared/guardian/secret';
import { asShown } from '@shared/guardian/text';
import {
  MEMORY_FILE_VERSION,
  MEMORY_LIMITS,
  MemoryItemSchema,
  isMemoryText,
  type MemoryItem,
  type MemoryKind,
  type MemoryRefusal,
  type MemoryRemoval,
  type MemoryResult,
  type MemoryView,
} from '@shared/memory/types';
import {
  MemoryWriteError,
  type MemoryFileApi,
  type MemoryGuard,
  type MemoryLoad,
  type MemoryStorePort,
} from './ports';
import { snapshotOf } from './snapshot';
import { typedMemoryOf } from './typed';

export interface MemoryStoreDeps {
  file: MemoryFileApi;
  /** A new id for a memory: random, of letters, digits, `-` and `_`, 8 to 64 of them. */
  newId: () => string;
  now: () => number;
  /** The switch of the settings. */
  enabled: () => boolean;
  /** A private session is on. */
  isPrivate: () => boolean;
  /**
   * Called when the memory changed: a thing was kept or forgotten, a memory was started again, or a change may or may not have been made. The page of the
   * settings is told with it. What it does, or throws, is of no concern to the change, which is made and answered all the same.
   */
  changed?: () => void;
}

const encoder = new TextEncoder();

/** A run of blanks that is no line break: the separators of lines and paragraphs are line breaks, as the file counts them, and are not made blanks. */
const BLANKS = /[^\S\r\n\u2028\u2029]+/g;

/**
 * The words of an edit as the memory keeps them. What is said to remember is cleaned before it gets to the memory (see `parseMemoryRequest`), and
 * the words of an edit have no grammar in front of them, so they are cleaned the same way here: what is not seen is taken out, the forms of
 * letters are written plainly, the blanks inside are one space and there is none at either end. The words are the user's: the letters of Turkish
 * stay as they are written, and the checks for a secret read them as a person does (a dotted capital I is an I), each by itself.
 */
function cleaned(text: string): string {
  return asShown(text).replace(BLANKS, ' ').trim();
}

/** How many times a new id is asked for when it is one that a memory has: an id that is random is never that, so this is for a fault. */
const ID_ATTEMPTS = 3;

const refused = (reason: MemoryRefusal): { ok: false; reason: MemoryRefusal } => ({
  ok: false,
  reason,
});

export class MemoryStore implements MemoryStorePort {
  /** What the file held when it was read, or what was put in it: null before it is read, and when a write left it in doubt. */
  private current: MemoryLoad | null = null;
  /** The end of the operations that are queued: the next one begins when it is over, whatever came of it. */
  private queue: Promise<unknown> = Promise.resolve();
  private changes = 0;
  /** How many forgets (of one memory or of all of them) and edits were asked for: they count from the moment that they are asked for, and not from the turn of the change. */
  private asked = 0;
  /** The memories that are asked to be forgotten, or to be edited, and are not yet, with how many such changes wait for each. */
  private readonly forgetting = new Map<string, number>();
  /** How many forgets of all of the memories wait. */
  private forgettingAll = 0;
  private seen: { enabled: boolean; isPrivate: boolean } | null = null;

  constructor(private readonly deps: MemoryStoreDeps) {}

  get generation(): number {
    this.noteMode();
    return this.changes;
  }

  /**
   * Goes up with everything that makes the generation go up, and also at the moment that a forget or an edit is asked for, which the generation does
   * not mark until the turn of the change comes: a block that was made from the memory before is not what the memory is made of any more once what
   * it holds may be forgotten or edited, and it is not good under a later epoch.
   */
  get epoch(): number {
    return this.generation + this.asked;
  }

  view(): MemoryView {
    this.noteMode();
    const load = this.known();
    const items = load.state === 'ready' ? [...load.items] : [];
    return {
      state: load.state,
      enabled: this.deps.enabled(),
      private: this.deps.isPrivate(),
      snapshot: snapshotOf(items),
      items,
    };
  }

  /**
   * What the memory holds, to be used (given to a planner, read for the browser) and not shown: without the memories that are asked to be
   * forgotten or to be edited and are not yet, and with none when all of them are to be forgotten. A forget or an edit that waits behind another
   * change has not been made, but what it is about is not used while it waits; if it is refused the memories are back, and if an edit is made the
   * memory is used again with its new words.
   */
  forUse(): MemoryView {
    const view = this.view();
    if (this.forgettingAll > 0) return { ...view, items: [] };
    if (this.forgetting.size === 0) return view;
    return { ...view, items: view.items.filter((item) => !this.forgetting.has(item.id)) };
  }

  mode(): { enabled: boolean; private: boolean } {
    this.noteMode();
    return { enabled: this.deps.enabled(), private: this.deps.isPrivate() };
  }

  /**
   * The switch or the private session changed, which whoever changes it says. The mode is looked at only when the memory is used, and a change that is undone
   * before it is looked at again (a private session that began and ended, the switch turned off and on) leaves it as it was seen: what was begun before it (a
   * list that was shown, the words that "forget that" is about, a block that was given) is stale all the same. Every change that is told of counts once.
   */
  modeChanged(): void {
    this.changes += 1;
    this.seen = { enabled: this.deps.enabled(), isPrivate: this.deps.isPrivate() };
  }

  remember(
    text: string,
    kind: MemoryKind = 'fact',
    typed?: { key: string; value: string },
    guard?: MemoryGuard,
  ): Promise<MemoryResult<{ item: MemoryItem }>> {
    return this.locked(async (): Promise<MemoryResult<{ item: MemoryItem }>> => {
      const stopped = guard?.() ?? null;
      if (stopped !== null) return refused(stopped);
      if (!this.deps.enabled()) return refused('off');
      if (this.deps.isPrivate()) return refused('private');
      if (!isMemoryText(text, MEMORY_LIMITS.textChars)) return refused('invalid');
      const items = this.itemsToChange();
      if ('reason' in items) return items;
      // A key has one value, and this is the turn of the change: a request that was made together with this one may have taken it since the one who asked
      // looked, and a memory that holds two values of the key is a memory that the browser cannot be read from.
      if (typed !== undefined && items.some((item) => item.key === typed.key)) {
        return refused('held');
      }
      if (items.length >= MEMORY_LIMITS.items) return refused('full');
      let id = this.deps.newId();
      for (let attempt = 1; items.some((item) => item.id === id); attempt += 1) {
        if (attempt >= ID_ATTEMPTS) return refused('write-failed');
        id = this.deps.newId();
      }
      const at = this.deps.now();
      const item: MemoryItem = {
        id,
        version: 1,
        kind,
        text,
        createdAt: at,
        updatedAt: at,
        ...(typed === undefined ? {} : { key: typed.key, value: typed.value }),
      };
      // What the file will hold is what the file accepts: a key that is not a key, or a value that is not one line, is not kept.
      if (!MemoryItemSchema.safeParse(item).success) return refused('invalid');
      const next = [...items, item];
      if (sizeOf(next) > MEMORY_LIMITS.fileBytes) return refused('full');
      return this.put(next, { ok: true, item });
    });
  }

  async forget(
    id: string,
    version: number,
    guard?: MemoryGuard,
  ): Promise<MemoryResult<MemoryRemoval>> {
    // From now on, and not from the turn of the change: what is asked to be forgotten is not used while the change waits.
    this.asked += 1;
    this.forgetting.set(id, (this.forgetting.get(id) ?? 0) + 1);
    try {
      return await this.locked(async (): Promise<MemoryResult<MemoryRemoval>> => {
        const stopped = guard?.() ?? null;
        if (stopped !== null) return refused(stopped);
        if (this.deps.isPrivate()) return refused('private');
        const items = this.itemsToChange();
        if ('reason' in items) return items;
        const found = items.find((item) => item.id === id);
        if (found === undefined) return refused('not-found');
        if (found.version !== version) return refused('stale');
        // Whatever was made from this memory and is still under way is no longer good, so that is said before the file is changed.
        this.changes += 1;
        return this.put(
          items.filter((item) => item.id !== id),
          { ok: true },
          true,
        );
      });
    } finally {
      const waiting = (this.forgetting.get(id) ?? 1) - 1;
      if (waiting > 0) this.forgetting.set(id, waiting);
      else this.forgetting.delete(id);
    }
  }

  async edit(
    id: string,
    version: number,
    text: string,
  ): Promise<MemoryResult<{ item: MemoryItem } & MemoryRemoval>> {
    // From now on, and not from the turn of the change, as for a forget: what is asked to be edited is not used while the change waits, and is used
    // again when it is over, with its new words if the edit was made and with its old ones if it was not.
    this.asked += 1;
    this.forgetting.set(id, (this.forgetting.get(id) ?? 0) + 1);
    try {
      return await this.locked(() => this.edited(id, version, text));
    } finally {
      const waiting = (this.forgetting.get(id) ?? 1) - 1;
      if (waiting > 0) this.forgetting.set(id, waiting);
      else this.forgetting.delete(id);
    }
  }

  /** What an edit does when its turn comes. */
  private async edited(
    id: string,
    version: number,
    text: string,
  ): Promise<MemoryResult<{ item: MemoryItem } & MemoryRemoval>> {
    // No guard, and not refused when the switch is off: see `MemoryStorePort.edit`.
    if (this.deps.isPrivate()) return refused('private');
    const items = this.itemsToChange();
    if ('reason' in items) return items;
    const found = items.find((item) => item.id === id);
    if (found === undefined) return refused('not-found');
    if (found.version !== version) return refused('stale');
    const shown = cleaned(text);
    // A secret is told first, as it is for what is said to remember (the same test: `holdsSecret`): it is what must not be kept, and whatever else is wrong with the words comes second.
    if (holdsSecret(shown)) return refused('secret');
    // The words that it has already: nothing to change, nothing to write, no version to move, nobody to tell.
    if (shown === found.text) return { ok: true, item: found };
    // A typed memory is only as good as its words: what its new words still state is read again, and what they do not state is not kept.
    // A memory that was not typed stays as it is, whatever its new words say.
    const typed = found.key === undefined ? null : typedMemoryOf(shown);
    const { key: _key, value: _value, ...plain } = found;
    const item: MemoryItem = {
      ...plain,
      version: found.version + 1,
      text: shown,
      updatedAt: this.deps.now(),
      ...(typed !== null && typed.key === found.key ? { key: typed.key, value: typed.value } : {}),
    };
    // What the file will hold is what the file accepts: the words are one line of 300 characters at most, as the words of a new memory are, and
    // the version is one that it takes (that of a memory that has been edited a million times is not).
    if (!MemoryItemSchema.safeParse(item).success) return refused('invalid');
    const next = items.map((one) => (one === found ? item : one));
    if (sizeOf(next) > MEMORY_LIMITS.fileBytes) return refused('full');
    // Whatever was made from the old words and is still under way is no longer good, so that is said before the file is changed.
    this.changes += 1;
    return this.put(next, { ok: true, item }, true);
  }

  async forgetAll(snapshot?: string): Promise<MemoryResult<MemoryRemoval>> {
    this.asked += 1;
    this.forgettingAll += 1;
    try {
      return await this.locked(async (): Promise<MemoryResult<MemoryRemoval>> => {
        if (this.deps.isPrivate()) return refused('private');
        const items = this.itemsToChange();
        if ('reason' in items) return items;
        // The user confirmed the list that they were shown: what was kept since, behind a change that was waiting or by the assistant, is not forgotten
        // unseen. It is looked at now, when the turn of the change comes, and not when it was asked for.
        if (snapshot !== undefined && snapshotOf(items) !== snapshot) return refused('stale');
        this.changes += 1;
        // A memory with nothing in it has nothing to forget, and no file is made for that.
        return items.length === 0 ? { ok: true } : this.put([], { ok: true }, true);
      });
    } finally {
      this.forgettingAll -= 1;
    }
  }

  startFresh(): Promise<MemoryResult> {
    return this.locked((): MemoryResult => {
      if (this.deps.isPrivate()) return refused('private');
      const load = this.known();
      // The files of a memory that is ready, or that is not there, are not put aside: only one that cannot be had.
      if (load.state !== 'locked' && load.state !== 'damaged') return refused('invalid');
      try {
        this.deps.file.startFresh();
      } catch {
        return refused('write-failed');
      }
      this.changes += 1;
      this.current = { state: 'absent' };
      this.notice();
      return { ok: true };
    });
  }

  /** Runs `operation` when the ones before it are over: one at a time, each from the memory as the one before it left it. */
  private locked<Result>(operation: () => Result | Promise<Result>): Promise<Result> {
    const run = this.queue.then(() => {
      this.noteMode();
      return operation();
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  /**
   * What the file holds. It is read the first time, and again when it could not be read. A memory that is already held is not read again, and a leftover that could not be
   * removed is tried again at this look all the same (c-cor 014445 F4): what was forgotten does not stay in an older copy of the file until the next write or the next start.
   */
  private known(): MemoryLoad {
    if (this.current === null || this.current.state === 'unavailable') {
      this.current = this.deps.file.load();
    } else {
      this.deps.file.retryCleanup?.();
    }
    return this.current;
  }

  /** The memories to make a change from, or why none can be made. */
  private itemsToChange(): readonly MemoryItem[] | { ok: false; reason: MemoryRefusal } {
    const load = this.known();
    if (load.state === 'ready') return load.items;
    if (load.state === 'absent') return [];
    return refused(load.state);
  }

  /**
   * Puts the items in place of the file, and says `done` when that is over, or why it is not. A change that takes something out of the memory (`removes`: a
   * forget, forgetting all, an edit) says in its answer that an older copy of the file stands, when it does after the write: the file looks through its
   * folder when it writes, so it is asked after, and what the write removed is not said.
   */
  private async put<Done extends object>(
    items: readonly MemoryItem[],
    done: { ok: true } & Done,
    removes = false,
  ): Promise<MemoryResult<Done & MemoryRemoval>> {
    try {
      // A private session keeps nothing and forgets nothing: it is asked again right before the file is put in place (not only at the turn of the change), for a write
      // that waits for a program that has the old file open can take more than a second.
      await this.deps.file.commit(items, () => !this.deps.isPrivate());
    } catch (error) {
      if (error instanceof MemoryWriteError && error.kind === 'unknown-outcome') {
        // The file may or may not have been replaced: it is read again the next time, and what it holds is what is.
        this.current = null;
        this.notice();
        return refused('unknown-outcome');
      }
      // Nothing was put in place: the memory is as it was, and nobody is told that it changed.
      if (error instanceof MemoryWriteError && error.kind === 'refused') return refused('private');
      return refused('write-failed');
    }
    this.current = { state: 'ready', items: [...items] };
    this.notice();
    return removes && this.deps.file.leftover?.() === true ? { ...done, leftover: true } : done;
  }

  /** Says that the memory changed. What the one who is told does with it is its own concern. */
  private notice(): void {
    try {
      this.deps.changed?.();
    } catch {
      // A page that cannot be told is not a reason for a change that was made not to be answered.
    }
  }

  /** What the memory was last used under is noted, and a change of it (the switch, a private session) makes what was begun before it stale. */
  private noteMode(): void {
    const enabled = this.deps.enabled();
    const isPrivate = this.deps.isPrivate();
    const before = this.seen;
    this.seen = { enabled, isPrivate };
    if (before !== null && (before.enabled !== enabled || before.isPrivate !== isPrivate)) {
      this.changes += 1;
    }
  }
}

/** The bytes of the file as they will be once it is opened: what the limit of its size is of. */
function sizeOf(items: readonly MemoryItem[]): number {
  return encoder.encode(JSON.stringify({ version: MEMORY_FILE_VERSION, items })).length;
}
