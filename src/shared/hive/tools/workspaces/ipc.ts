/** What the page of the settings asks of the workspaces (TO-11), and what it is told. Types only: the contract of each channel is in shared/ipc/areas/workspaces.contract.ts. */
import type { Workspace } from './model';

export interface WorkspacesListing {
  /** False while the file that holds the workspaces cannot be read: nothing can be changed then, and what is listed is not all that is kept. */
  ready: boolean;
  workspaces: Workspace[];
}

/** What came of keeping a workspace: the one that is kept, or why it was not (`message` is what was wrong with it, in words of ours). */
export type WorkspaceSaveResult =
  | { ok: true; workspace: Workspace; replaced: boolean }
  | {
      ok: false;
      reason: 'invalid' | 'too-many' | 'exists' | 'unknown' | 'locked';
      message?: string;
    };

/** What came of deleting a workspace: `onDisk` is whether the file has it yet (it is written within a moment, and again later when it could not be). */
export type WorkspaceDeleteResult =
  { ok: true; onDisk: boolean } | { ok: false; reason: 'unknown' | 'locked' };
