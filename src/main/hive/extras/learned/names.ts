/**
 * The names that a record of a task may hold. A step of a task is shown by a label that `TaskManager` makes from the name that the MODEL called (underscores become spaces), before
 * anything checked that the tool exists: the label of a step is the model's text, and is never kept. What is kept is the name of a tool that the toolbox knows, found by its label.
 */
import { kitOfTool, PLANNER_TOOLS, QUEEN_ONLY_TOOLS } from '@shared/hive/agents/kits';

/** The tools that the planner answers itself: they are no kind of work, and the record says that she asked or handed over by a flag and a count of its own. */
export const ASK_TOOL = 'ask_user';

const LABEL_OF = (name: string): string => name.replace(/_/g, ' ');

/** The names that a label may stand for, by label: the tools that the toolbox knows and the planner's own. A label that is not here is no tool of ours. */
export function canonicalNames(known: readonly string[]): ReadonlyMap<string, string> {
  const names = new Map<string, string>();
  for (const name of [...known, ...PLANNER_TOOLS]) names.set(LABEL_OF(name), name);
  return names;
}

/** The kind of work that a tool is: the kit that it is in (`kits.ts`), and the doctor for the tools that only the Queen uses. Null for the planner's own tools and for a tool that nobody classed. */
export function kindOfTool(name: string): string | null {
  const kit = kitOfTool(name);
  if (kit !== null) return kit;
  return QUEEN_ONLY_TOOLS.includes(name) ? 'doctor' : null;
}

/** Whether a kind of work is the screen: looking at it and working it, or reading a window. */
export function isScreenKind(kind: string): boolean {
  return kind === 'screen' || kind === 'look' || kind === 'window';
}

/** Whether a tool is one of the planner's own, which are not of any kind of work. */
export function isPlannerTool(name: string): boolean {
  return PLANNER_TOOLS.includes(name);
}
