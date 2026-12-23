/**
 * The names of the places in a list that are next to one of them, the one after it first and the one before it next: where the focus goes when the line that it was on is gone (it was forgotten, or it
 * was a suggestion that is a decision now and is somewhere else in the list). Nothing when the name is not in the list: a place that is not known has no neighbours.
 */
export function around(names: readonly string[], name: string): string[] {
  const at = names.indexOf(name);
  if (at === -1) return [];
  return [names[at + 1], names[at - 1]].filter((one): one is string => one !== undefined);
}
