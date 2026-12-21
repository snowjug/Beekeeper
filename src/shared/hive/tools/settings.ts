/**
 * The settings of the everyday tools (HiveTools): what the tools of this PC may do for the user. Every switch is off until the user turns it on
 * (Settings > Tools), and each has a default, so that a settings file from before they existed still loads.
 */
import { z } from 'zod';

export const ToolsSchema = z.object({
  /** Look for files and folders, and show or open what was found: what reads the names of the files of the user. */
  files: z.boolean().default(false),
  /** Sort, rename and clear up the files of the user's folders, always after a preview and a yes, with the last change that can be put back: what changes the files of the user. */
  fileChanges: z.boolean().default(false),
  /** Keep a history of what was copied (never what looks like a secret, and never from a password manager). In memory only, unless `clipboardKeepOnDisk`. */
  clipboardHistory: z.boolean().default(false),
  /** The history of the clipboard is kept over a restart, sealed so that only this user of Windows on this PC can read it. */
  clipboardKeepOnDisk: z.boolean().default(false),
  /** Rewrite, summarize and translate what is on the clipboard. */
  clipboardAi: z.boolean().default(false),
  /** Arrange the windows on the screen, and open the apps and files of a workspace together. */
  windows: z.boolean().default(false),
  /** Focus mode: a timer, quiet notifications and the windows of the apps that were named kept out of the way. */
  focus: z.boolean().default(false),
  /** Meetings and the routines of a day, made of what Beekeeper already does. */
  routines: z.boolean().default(false),
  /**
   * The text of a document or of the clipboard may be shown to a model in the cloud, for what the user asked. Off: it is shown only to a model on this PC,
   * and a task that has read such text goes on only with a model on this PC.
   */
  cloudText: z.boolean().default(false),
});

export type ToolsSettings = z.infer<typeof ToolsSchema>;

/** The names of the switches, for the page of the settings and for the tests. */
export const TOOLS_SWITCHES = Object.keys(ToolsSchema.shape) as readonly (keyof ToolsSettings)[];
