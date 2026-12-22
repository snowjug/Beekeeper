/**
 * Making the plan that sorts the files of a folder: it looks at the folder and at the folders that the files would go to, and changes nothing. What it decides is made of names that the
 * code derived from the disk (the folder's own files), a table of kinds, a month, or the one name of a rule that the user wrote in the settings (checked again when the path is made), never of a
 * name that a caller or a model wrote.
 */
import { win32 } from 'node:path';
import type { DownloadRule } from '@shared/hive/tools/downloadRules';
import { folderStaysInside, protectedFolder, type Places } from './guard';
import { childPath, pathFits, uniqueName } from './names';
import { bucketOf, STRATEGY_WORDS, tallySkips, whyLeft, type Strategy } from './organize';
import type { FileOpsPort } from './ports';
import type { FileFacts, FilePlan, PlanMove, PlanSkip } from './types';

export interface PlanEnv {
  ops: FileOpsPort;
  now: () => number;
  newId: () => string;
  /** The most that one plan moves, and the most that is looked at. */
  maxMoves: number;
  maxLooked: number;
  /** The rules of the user, for the strategy of the rules: as they are right now. */
  rules: readonly DownloadRule[];
  /** The places that Guardian protects: no file is planned into a folder that is in one. */
  places: Places;
}

const byName = (a: string, b: string): number => {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  return x < y ? -1 : x > y ? 1 : a < b ? -1 : a > b ? 1 : 0;
};

/** The path of a folder that is `parts` deep in `root`, or null when a name in it is no name or the path is too long. */
function folderPath(root: string, parts: readonly string[]): string | null {
  let path = root;
  for (const part of parts) {
    const next = childPath(path, part);
    if (next === null) return null;
    path = next;
  }
  return pathFits(path) ? path : null;
}

interface Place {
  exists: boolean;
  /** A folder that can hold files: one that is there and is a folder, or one that is not there and will be made. */
  usable: boolean;
  /** It is not usable because it is hidden or only in the cloud. */
  unseen?: boolean;
  /** What is in it, in lower case. */
  taken: Set<string>;
}

/** What a folder holds that may be sorted, and what is left where it is and why: the one look at the folder that a plan and a suggestion are made of. */
export interface FolderScan {
  candidates: { name: string; facts: FileFacts }[];
  skips: PlanSkip[];
  /** How many entries were looked at, and whether the folder has more than are looked at. */
  looked: number;
  more: boolean;
}

export async function scanFolder(
  env: Pick<PlanEnv, 'ops' | 'maxLooked'>,
  root: string,
  now: number,
  signal: AbortSignal,
): Promise<FolderScan | 'stopped' | 'unreadable'> {
  const names = await env.ops.names(root);
  if (names === null) return 'unreadable';
  const looked = [...names].sort(byName).slice(0, env.maxLooked);
  const candidates: FolderScan['candidates'] = [];
  const skips: PlanSkip[] = [];
  for (const name of looked) {
    if (signal.aborted) return 'stopped';
    const facts = await env.ops.facts(win32.join(root, name));
    const why = whyLeft(name, facts, now);
    if (why !== null || facts === null) skips.push({ name, why: why ?? 'unreadable' });
    else candidates.push({ name, facts });
  }
  return { candidates, skips, looked: looked.length, more: names.length > env.maxLooked };
}

export async function makeOrganizePlan(
  env: PlanEnv,
  root: string,
  rootReal: string,
  strategy: Strategy,
  signal: AbortSignal,
): Promise<FilePlan | 'stopped' | 'unreadable'> {
  const { ops } = env;
  const rootName = win32.basename(root);
  const now = env.now();
  const scan = await scanFolder(env, root, now, signal);
  if (typeof scan === 'string') return scan;
  const { skips } = scan;
  const spelled = new Map<string, string>();
  const candidates = scan.candidates.map(({ name, facts }) => ({
    name,
    facts,
    // A folder that two rules spell in two ways is one folder, under the spelling that was met first.
    bucket: bucketOf(strategy, name, facts.modifiedAt, rootName, env.rules).map((part) => {
      const known = spelled.get(part.toLowerCase());
      if (known !== undefined) return known;
      spelled.set(part.toLowerCase(), part);
      return part;
    }),
  }));

  // Each folder that files would go to: whether it is there, whether it can hold files, and what is in it, so that no name is taken twice.
  const seen = new Map<string, Place>();
  const placeOf = async (parts: readonly string[]): Promise<Place> => {
    const id = parts.join('\\').toLowerCase();
    const known = seen.get(id);
    if (known !== undefined) return known;
    const path = folderPath(root, parts);
    let place: Place = { exists: false, usable: path !== null, taken: new Set() };
    if (path !== null) {
      const facts = await ops.facts(path);
      if (facts !== null) {
        // A folder that is there is one that files may go into only when it is a plain folder of the sorted folder, in sight and on this PC, and in no place that Guardian protects: and what is
        // in it is read only then (a folder that is protected, or only in the cloud, is not listed, whatever its names would have said of the names that are taken).
        const unseen = facts.kind === 'folder' && (facts.hidden || facts.placeholder);
        const usable =
          facts.kind === 'folder' &&
          !unseen &&
          (await folderStaysInside(ops, env.places, root, rootReal, path, true));
        const content = usable ? await ops.names(path) : null;
        place = {
          exists: true,
          usable: content !== null,
          unseen,
          taken: new Set((content ?? []).map((entry) => entry.toLowerCase())),
        };
      } else if (await protectedFolder(ops, env.places, root, rootReal, path)) {
        // One that is not there is not made in a protected place either.
        place = { exists: false, usable: false, taken: new Set() };
      }
    }
    seen.set(id, place);
    return place;
  };

  const moves: PlanMove[] = [];
  const counts = new Map<string, number>();
  let capped = scan.more;
  for (const candidate of candidates) {
    if (signal.aborted) return 'stopped';
    if (moves.length >= env.maxMoves) {
      capped = true;
      break;
    }
    // The folder of the first name, and then the one in it: a folder that is a file or a link holds nothing, and neither does one that is inside such a folder.
    let place: Place = { exists: true, usable: true, taken: new Set() };
    for (let depth = 1; depth <= candidate.bucket.length && place.usable; depth += 1) {
      place = await placeOf(candidate.bucket.slice(0, depth));
    }
    const folder = candidate.bucket.join('\\');
    const destination = place.usable ? folderPath(root, candidate.bucket) : null;
    if (destination === null) {
      const why = place.usable ? 'name' : place.unseen === true ? 'hidden-place' : 'place';
      skips.push({ name: candidate.name, why });
      continue;
    }
    const free = uniqueName(candidate.name, place.taken);
    const to = free === null ? null : childPath(destination, free);
    if (free === null || to === null) {
      skips.push({ name: candidate.name, why: 'name' });
      continue;
    }
    place.taken.add(free.toLowerCase());
    counts.set(folder, (counts.get(folder) ?? 0) + 1);
    moves.push({
      from: win32.join(root, candidate.name),
      to,
      folder,
      was: {
        id: candidate.facts.id,
        sizeBytes: candidate.facts.sizeBytes,
        modifiedAt: candidate.facts.modifiedAt,
      },
    });
  }

  return {
    id: env.newId(),
    kind: 'organize',
    strategy: STRATEGY_WORDS[strategy],
    root,
    rootReal,
    moves,
    folders: [...counts].map(([name, count]) => ({
      name,
      exists: seen.get(name.toLowerCase())?.exists === true,
      count,
    })),
    ...tallySkips(skips),
    looked: scan.looked,
    capped,
    createdAt: now,
  };
}
