/**
 * The ports of the memory: what it asks of the machine, so that everything of it is tested against fakes that can fail at every
 * step. The real ones are made in `app.ts` over Electron's `safeStorage` (the key is sealed by Windows, for this user of Windows) and
 * over the files of the user-data folder.
 */
import type { MemoryItem } from '@shared/memory/types';

/**
 * Seals and opens a text for this user of Windows. The real one is `safeStorage` (DPAPI) and works on text, so the key that it
 * seals is written as base64: see `MemoryFile`. Both throw when the machine cannot do it (no sealing is available; the text was
 * sealed by another user, or is not a sealed text).
 */
export interface MemoryCipher {
  seal(text: string): string;
  open(sealed: string): string;
}

export type MemoryFileName = 'memory.key' | 'memory.bin';

/** The file system as the memory needs it. Every call may throw (a sharing violation, a refusal, a full disk). */
export interface MemoryFiles {
  /** The bytes of the file, or null when there is none. */
  read(name: MemoryFileName): Uint8Array | null;
  /**
   * Replaces the file with these bytes, so that a reader sees either the old file or the new one and never a part: a temporary
   * file is written and flushed, and then put in place; the old file is never deleted first. It is bounded in time.
   */
  write(name: MemoryFileName, data: Uint8Array): Promise<void>;
  /** Puts the whole folder of the memory aside under a name that holds the time, in one step. Nothing is deleted. */
  moveAside(): void;
  /** Removes the temporary files that a write that was cut off left behind. */
  removeStale(): void;
}

/** Why the sealed file cannot be opened as what it should be. */
export type MemoryDamage = 'key' | 'size' | 'tag' | 'parse' | 'schema';

/** What opening the memory finds. */
export type MemoryLoad =
  | { state: 'absent' }
  | { state: 'ready'; items: MemoryItem[] }
  | { state: 'locked' }
  | { state: 'damaged'; reason: MemoryDamage }
  | { state: 'unavailable' };

/** A write that failed, or whose outcome is not known (it failed after the file was put in place). */
export class MemoryWriteError extends Error {
  constructor(
    readonly kind: 'sealing' | 'io' | 'unknown-outcome',
    message: string,
  ) {
    super(message);
    this.name = 'MemoryWriteError';
  }
}

/**
 * The sealed file, as the store of the memory sees it. `load` never throws; `commit` and `startFresh` throw a `MemoryWriteError`.
 * One operation at a time is the store's to ensure; the file also serialises its own writes.
 */
export interface MemoryFileApi {
  load(): MemoryLoad;
  /** Seals these items and puts them in place of the file, after the key if there was none. */
  commit(items: readonly MemoryItem[]): Promise<void>;
  /** Puts the files aside (never deletes them); the next `load` finds nothing. */
  startFresh(): void;
}
