/**
 * Which names a workspace may be kept under (TO-11): a name is what the person says to start it, so a workspace is kept only under a name that the words of the bar read back as that very name. A name with a bracket
 * or a colon in it, or that is only "new", is something that a person can type in Settings and cannot say: the workspace would be kept and there would be no way to start it by its name.
 */
import { normalizeInput } from '@shared/assistant/normalize';
import { parseWorkspace } from './grammar';
import { MAX_NAME, workspaceKey } from './names';

/**
 * Whether the words that start the workspace of this name ("start writing workspace") are read back by the bar as the start of a workspace of that name: as `normalizeInput` and the grammar read them, and as
 * `workspaceKey` tells names apart, with the "my" or the "the" that a name begins with put back as the bar does when it looks for the workspace. What the bar makes plain before it reads (a curly apostrophe, a long
 * dash) is no part of a name for that reason, and a name that begins with the word "workspace", with or without a "my" or "the" before it, is read as the words around it. The words with a "my" before the name
 * ("start my writing workspace" is what the button of the card and the hint of the list say) read it back as well, as the grammar takes the "my" and the "the" for the words around the name alike.
 */
export function isSayable(name: string): boolean {
  return startNames(`start ${name} workspace`).includes(workspaceKey(name));
}

/** The names that the bar takes these words to ask for when it reads them as the start of a workspace (none when it reads them as anything else): the name that it reads, which is in the form that `workspaceKey` gives, and that name with a "my" or a "the". */
function startNames(words: string): string[] {
  const parsed = parseWorkspace(normalizeInput(words).text);
  if (parsed?.action !== 'start') return [];
  return [parsed.name, `my ${parsed.name}`, `the ${parsed.name}`];
}

/** Which names are allowed, in words for the person who gave one that is not: Settings says it next to the name, and the bar when it cannot keep the windows under the name that it was given. */
export const SAYABLE_NAME_RULE = `A name is what you say to start it: letters and numbers, with spaces and the marks . + # ' & - in it, up to ${String(MAX_NAME)} characters. It cannot begin with a mark or with "workspace" (or "my workspace" or "the workspace"), have "called" or "named" in it, or be only words like "new", "my" or "the".`;
