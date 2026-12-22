/**
 * Making the plan that renames files: it looks at the folder and changes nothing. The names that it comes to are made by the steps from the names that the disk has and from the words that the
 * user wrote in them, and every one is checked here (what Windows takes for a name, what it would take for a hidden or a half-written file, what the ending of the name is, and whether the name is
 * free); a name that is not good is left out, and the file stays as it is.
 */
import { win32 } from 'node:path';
import { countHidden } from '@shared/guardian/text';
import type { RenameRequest } from '@shared/hive/tools/fileRename';
import { childPath, isTemporaryName, splitName } from './names';
import { tallySkips, whyLeft } from './organize';
import type { PlanEnv } from './plan';
import { compareNames, inNumberOrder, inSelection, newNameOf } from './rename';
import type { FileFacts, FilePlan, PlanMove, PlanSkip, SkipReason } from './types';

/**
 * What is wrong with the name that the steps made, or null when it can be used (a name that Windows would refuse, or a path that would be too long, is found when the path is made, by `childPath`).
 * `taken` has the names of the folder in lower case and how many things have each; `claimed` has the new names that are given already.
 */
function whyNot(
  name: string,
  renamed: string,
  taken: ReadonlyMap<string, number>,
  claimed: ReadonlySet<string>,
): SkipReason | null {
  // A name that begins with a space, one that holds what cannot be seen (it would be shown as another name than it is) and one that a program that is still writing a file or a dot would give are not made.
  if (renamed.startsWith(' ') || countHidden(renamed) > 0 || isTemporaryName(renamed)) {
    return 'name';
  }
  // The ending of a file is what Windows opens it with: the steps never change it, except in case.
  if (splitName(renamed).extension.toLowerCase() !== splitName(name).extension.toLowerCase()) {
    return 'extension';
  }
  const lower = renamed.toLowerCase();
  // Another thing of the folder has that name (one that is renamed itself as well: a name is never taken from a file that is to be given another, since which comes first would matter). The same name
  // in another case is the file itself, which is only given its letters in another case.
  const others = (taken.get(lower) ?? 0) - (lower === name.toLowerCase() ? 1 : 0);
  if (others > 0 || claimed.has(lower)) return 'taken';
  return null;
}

export async function makeRenamePlan(
  env: PlanEnv,
  root: string,
  rootReal: string,
  request: RenameRequest,
  signal: AbortSignal,
): Promise<FilePlan | 'stopped' | 'unreadable'> {
  const { ops } = env;
  const names = await ops.names(root);
  if (names === null) return 'unreadable';

  const now = env.now();
  const taken = new Map<string, number>();
  for (const name of names) {
    const lower = name.toLowerCase();
    taken.set(lower, (taken.get(lower) ?? 0) + 1);
  }

  const skips: PlanSkip[] = [];
  const chosen: { name: string; modifiedAt: number; facts: FileFacts }[] = [];
  // What is looked at on the disk is counted in the names that the selection takes: the others cost nothing, so that a file that is asked for is found wherever its name sorts.
  let looked = 0;
  let checked = 0;
  let capped = false;
  for (const name of [...names].sort(compareNames)) {
    if (signal.aborted) return 'stopped';
    const selected = inSelection(name, request.selection);
    if (selected && checked >= env.maxLooked) {
      capped = true;
      break;
    }
    looked += 1;
    if (!selected) continue;
    checked += 1;
    const facts = await ops.facts(win32.join(root, name));
    const why = whyLeft(name, facts, now);
    if (why !== null || facts === null) {
      skips.push({ name, why: why ?? 'unreadable' });
      continue;
    }
    chosen.push({ name, modifiedAt: facts.modifiedAt, facts });
  }

  const numbering = request.steps.find((step) => step.op === 'number');
  const ordered = inNumberOrder(chosen, numbering?.order ?? 'name');
  const claimed = new Set<string>();
  const moves: PlanMove[] = [];
  for (const [index, file] of ordered.entries()) {
    if (signal.aborted) return 'stopped';
    if (moves.length >= env.maxMoves) {
      capped = true;
      break;
    }
    const renamed = newNameOf(file.name, request.steps, { index, modifiedAt: file.modifiedAt });
    if (renamed === file.name) {
      skips.push({ name: file.name, why: 'unchanged' });
      continue;
    }
    const why = whyNot(file.name, renamed, taken, claimed);
    const to = why === null ? childPath(root, renamed) : null;
    if (why !== null || to === null) {
      skips.push({ name: file.name, why: why ?? 'name' });
      continue;
    }
    claimed.add(renamed.toLowerCase());
    moves.push({
      from: win32.join(root, file.name),
      to,
      folder: '',
      was: {
        id: file.facts.id,
        sizeBytes: file.facts.sizeBytes,
        modifiedAt: file.facts.modifiedAt,
      },
    });
  }

  return {
    id: env.newId(),
    kind: 'rename',
    strategy: '',
    steps: request.steps,
    root,
    rootReal,
    moves,
    folders: [],
    ...tallySkips(skips),
    looked,
    capped,
    createdAt: now,
  };
}
