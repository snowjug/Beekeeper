/** What tells the names of workspaces apart (TO-11), by themselves so that the words that start a workspace (`grammar`) and the model that checks a name (`model`) can both be built on them. */

/** The most characters that the name of a workspace has. */
export const MAX_NAME = 40;

/**
 * What tells one name from another: the same words in lower case with one space between them, and a letter that is written in two ways (an "é", or an "e" and an accent) as one.
 * "My writing" and "my  Writing" are one name; "my writing" and "mywriting" are two.
 */
export function workspaceKey(name: string): string {
  return name.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
}

/** Whether the name that the words of "start my <name> workspace" were read as is this workspace's: itself, or with the "my" or "the" that the words took away. */
export function saysWorkspace(said: string, name: string): boolean {
  const kept = workspaceKey(name);
  const key = workspaceKey(said);
  return kept === key || kept === `my ${key}` || kept === `the ${key}`;
}
