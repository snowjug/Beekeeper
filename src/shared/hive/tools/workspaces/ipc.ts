/** What the page of the settings asks of the workspaces (TO-11), and what it is told. Types only: the contract of each channel is in shared/ipc/areas/workspaces.contract.ts. */
import type { Workspace } from './model';

export interface WorkspacesListing {
  /** False while the file that holds the workspaces cannot be read: nothing can be changed then, and what is listed is not all that is kept. */
  ready: boolean;
  workspaces: Workspace[];
  /**
   * Whether the file has what is listed: it is written within a moment of a change, and again later when it could not be, and asking for the list writes what is waiting. False while a change is not on the disk
   * (the workspaces are kept in memory, and are gone when Beekeeper closes before the file can be written), and while the file cannot be read.
   */
  onDisk: boolean;
}

/** What came of keeping a workspace: the one that is kept, and whether the file has it yet (`onDisk`), or why it was not kept (`message` is what was wrong with it, in words of ours). */
export type WorkspaceSaveResult =
  | { ok: true; workspace: Workspace; replaced: boolean; onDisk: boolean }
  | {
      ok: false;
      reason: 'invalid' | 'too-many' | 'exists' | 'unknown' | 'locked';
      message?: string;
    };

/** What came of deleting a workspace: `onDisk` is whether the file has it yet (it is written within a moment, and again later when it could not be). */
export type WorkspaceDeleteResult =
  { ok: true; onDisk: boolean } | { ok: false; reason: 'unknown' | 'locked' };
