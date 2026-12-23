import { win32 } from 'node:path';
import { failureForLog } from '@shared/failure';
import { keptAppFor } from '@shared/hive/extras/prefs';
import {
  appIdOf,
  FOLDER_ROOTS,
  usesOf,
  withAppOpened,
  withChoice,
  withFolderUsed,
  type FolderRoot,
} from '@shared/hive/extras/usage';
import { usageOf, type LearnedFile } from '@shared/hive/extras/learned';
import type { Logger } from '@shared/logger';
import type { SealedStore } from '../sealed/store';
import type { CountedApp, UsageService } from './ports';

/** A place of the user's documents, with its name: a folder is kept below the name, and never with the path of the user's profile. */
export interface NamedFolder {
  root: FolderRoot;
  path: string;
}

export interface UsageCountersDeps {
  store: SealedStore<LearnedFile>;
  /** The places of the documents, as Windows says where they are now. */
  places: () => readonly NamedFolder[];
  logger: Logger;
  now?: () => number;
  /** A private task has not ended: nothing is counted until it has, whatever the private session is now (c-sec F1). */
  privateTask?: () => boolean;
}

/** The ticket of a thing that is not counted: no epoch of what was learned is this one. */
const NO_TICKET = -1;

/** An app that was opened once is not put before another: it takes more than that to be what the user opens. */
const MOST_USED_FROM = 2;

/** Where a folder is below one of the places of the documents, or null when it is none of them or is one of them. */
export function placeOf(
  folder: string,
  places: readonly NamedFolder[],
): { root: FolderRoot; parts: string[] } | null {
  if (!win32.isAbsolute(folder)) return null;
  let best: { root: FolderRoot; parts: string[] } | null = null;
  for (const place of places) {
    if (!FOLDER_ROOTS.includes(place.root) || !win32.isAbsolute(place.path)) continue;
    const below = win32.relative(place.path, folder);
    // Another drive, a folder beside the place, or the place itself: none is a folder below it.
    if (below === '' || below.startsWith('..') || win32.isAbsolute(below)) continue;
    const parts = below.split(win32.sep).filter((part) => part !== '');
    if (parts.length === 0) continue;
    // The deepest place wins, where one is inside another.
    if (best === null || parts.length < best.parts.length) best = { root: place.root, parts };
  }
  return best;
}

/** The counters of use: what is counted goes into the learned document, under the rules of the store. */
export class UsageCounters implements UsageService {
  constructor(private readonly deps: UsageCountersDeps) {}

  begin(): number {
    // A private task stays private when the session is over, and its next step begins then: what it opens is no business of what was learned.
    if (this.deps.privateTask?.() === true) return NO_TICKET;
    return this.deps.store.epoch;
  }

  appOpened(
    ticket: number,
    app: { key: string; name: string; kind: string },
    chosenFrom?: string,
    offered?: readonly string[],
  ): void {
    const now = this.deps.now?.() ?? Date.now();
    this.count(ticket, (file) => {
      let parts = usageOf(file);
      const opened = withAppOpened(parts, app, now);
      if (opened === null) return null;
      parts = opened;
      if (chosenFrom !== undefined) {
        parts = withChoice(parts, chosenFrom, app, now, offered) ?? parts;
      }
      return parts;
    }).catch((error: unknown) => {
      this.deps.logger.warn('An app that was opened could not be counted', failureForLog(error));
    });
  }

  folderUsed(ticket: number, folder: string): void {
    let place: ReturnType<typeof placeOf> = null;
    try {
      place = typeof folder === 'string' ? placeOf(folder, this.deps.places()) : null;
    } catch (error) {
      // What Windows cannot say where its places are counts nothing: a count is never a reason for what was opened to fail.
      this.deps.logger.warn('A folder that was used could not be placed', failureForLog(error));
    }
    if (place === null) return;
    const now = this.deps.now?.() ?? Date.now();
    this.count(ticket, (file) => withFolderUsed(usageOf(file), place, now)).catch(
      (error: unknown) => {
        this.deps.logger.warn('A folder that was used could not be counted', failureForLog(error));
      },
    );
  }

  arrange<T extends { app: CountedApp }>(choices: readonly T[]): T[] {
    try {
      // Nothing is read while learning is off or a private session is on: nothing that was learned is used there, and the files are not opened for a question that is asked.
      const mode = this.deps.store.mode();
      if (!mode.enabled || mode.private) return [...choices];
      const view = this.deps.store.view();
      if (view.state !== 'ready') return [...choices];
      const uses = usesOf(view.value);
      const weight = (choice: T): number => {
        const count = uses.get(appIdOf(choice.app)) ?? 0;
        return count >= MOST_USED_FROM ? count : 0;
      };
      return choices
        .map((choice, index) => ({ choice, index, weight: weight(choice) }))
        .sort((a, b) => b.weight - a.weight || a.index - b.index)
        .map(({ choice }) => choice);
    } catch (error) {
      // What cannot be read puts nothing in another order.
      this.deps.logger.warn(
        'The order of the choices could not be looked up',
        failureForLog(error),
      );
      return [...choices];
    }
  }

  preferred<T extends { app: CountedApp }>(
    query: string,
    choices: readonly T[],
    ticket?: number,
  ): T | null {
    try {
      // The same: a private session is no session of what was learned.
      const mode = this.deps.store.mode();
      if (!mode.enabled || mode.private) return null;
      // What was begun before a private session, a switch or a forget is not given what was kept after it, and nothing that is being taken out is done by itself.
      if (ticket !== undefined && this.deps.store.epoch !== ticket) return null;
      if (this.deps.store.forgetting) return null;
      const view = this.deps.store.view();
      if (view.state !== 'ready') return null;
      const kept = keptAppFor(view.value.prefs, query);
      if (kept === null) return null;
      // Two programs that share the key and the kind of the app that was kept (two shortcuts of one name, though the list of apps may hold only one of them) are not told apart by what was kept: the user is asked which.
      const named = choices.filter(({ app }) => app.key === kept.key && app.kind === kept.kind);
      const [only] = named;
      return named.length === 1 && only !== undefined && only.app.twin !== true ? only : null;
    } catch (error) {
      // What cannot be read opens nothing of its own accord: the question is asked.
      this.deps.logger.warn(
        'The app that is kept for some words could not be looked up',
        failureForLog(error),
      );
      return null;
    }
  }

  private count(
    ticket: number,
    change: (file: LearnedFile) => ReturnType<typeof usageOf> | null,
  ): Promise<unknown> {
    return this.deps.store.record((file) => {
      const parts = change(file);
      return parts === null
        ? { kind: 'same', result: false }
        : { kind: 'write', next: { ...file, ...parts }, result: true };
    }, ticket);
  }
}
