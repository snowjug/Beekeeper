/** IPC channel allow-lists of the workspaces (zod-free: preload scripts import this file). */
import type { WindowRole } from '../../windows';

type Roles = readonly WindowRole[];

export const WORKSPACES_INVOKE = {
  /** The workspaces that are kept, as they are: the names of programs, the paths of files and the addresses of pages that the user wrote or that were taken from the screen. Only the settings window asks. */
  'workspaces:list': ['settings'],
  /** Keeps one workspace, new or changed (it is checked as it is whatever the page did). Only the settings window asks. */
  'workspaces:save': ['settings'],
  /** Deletes one workspace. Only the settings window asks. */
  'workspaces:delete': ['settings'],
} as const satisfies Record<string, Roles>;

export const WORKSPACES_EVENTS = {
  /** A workspace was kept or deleted, from the bar or from the page: the page of Settings asks for the list again. Nothing of a workspace goes with it. */
  'workspaces:changed': ['settings'],
} as const satisfies Record<string, Roles>;
