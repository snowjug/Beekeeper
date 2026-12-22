/**
 * Where the workspaces are kept: a document of the user data folder, `workspaces.json`, that is read when it is asked for and written a moment after it changes. It holds what the user wrote or what was taken
 * from the screen (the names of programs, the paths of files, the addresses of pages) and no text of a document, so it is plain; it is checked as it is read (`WorkspacesFileSchema`), and a file that is not one
 * is put aside by the store that reads it and is not written over.
 */
import { WorkspacesFileSchema, type WorkspacesFile } from '@shared/hive/tools/workspaces/model';
import type { WorkspaceStorePort } from './ports';

/** What the store of documents of the app (`JsonStore`) gives, as far as the workspaces need it. */
export interface JsonDocument<T> {
  get(): T;
  isReady(): boolean;
  set(next: T): void;
  flush(): Promise<boolean>;
}

/** The empty document: what a user who has kept nothing has. */
export const emptyWorkspaces = (): WorkspacesFile => ({ version: 1, workspaces: [] });

/** Checks what was read from the file: a document that is not one throws, which makes the store put the file aside and start from nothing. */
export function parseWorkspacesFile(raw: unknown): WorkspacesFile {
  return WorkspacesFileSchema.parse(raw);
}

export function workspaceStoreOver(
  document: JsonDocument<WorkspacesFile>,
  /** Told after each change that the document took, whoever made it (the bar or the page of Settings). */
  changed: () => void = () => undefined,
): WorkspaceStorePort {
  return {
    read: () => document.get(),
    ready: () => document.isReady(),
    write: (next) => {
      document.set(next);
      changed();
    },
    flush: () => document.flush(),
  };
}
