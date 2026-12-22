/**
 * What happens on the PC that a workflow may be offered at (LE-08), besides a time (`workflowSchedule.ts`, LE-07): a new file in a folder that the user chose, or a window that a program the user chose opens.
 * A trigger only offers: a notice is shown, and a click on it opens the window of the steps, which is what runs the workflow. Nothing of what happened (the name of a file, the title of a window) is given to
 * the workflow or kept.
 */
import { z } from 'zod';

export const TRIGGER_LIMITS = {
  /** How many workflows may have a trigger. */
  triggers: 10,
  folderChars: 500,
  programChars: 100,
} as const;

/** The name of the file of a program as Windows gives it, in lower case: no folder, and it ends with `.exe`. */
const PROGRAM = /^[^\\/:*?"<>|\p{Cc}]+\.exe$/u;

export function isProgramName(value: string): boolean {
  return (
    value.length <= TRIGGER_LIMITS.programChars &&
    PROGRAM.test(value) &&
    value === value.toLowerCase()
  );
}

export const triggerSchema = z.discriminatedUnion('kind', [
  /** An absolute path, as the window of Windows in which the folder was chosen gave it. */
  z
    .object({
      kind: z.literal('folder'),
      folder: z.string().min(1).max(TRIGGER_LIMITS.folderChars),
    })
    .strict(),
  z.object({ kind: z.literal('program'), program: z.string().refine(isProgramName) }).strict(),
]);

export type Trigger = z.infer<typeof triggerSchema>;

/** The last part of a path of Windows or of Unix: the name of the folder, without where it is. */
export function folderName(folder: string): string {
  const parts = folder.split(/[\\/]+/).filter((part) => part !== '');
  return parts.at(-1) ?? folder;
}

/** The trigger in fixed words around the name of the folder or of the program that the user chose. */
export function triggerWords(trigger: Trigger): string {
  return trigger.kind === 'folder'
    ? `when a new file is in “${folderName(trigger.folder)}”`
    : `when ${trigger.program} opens a window`;
}
