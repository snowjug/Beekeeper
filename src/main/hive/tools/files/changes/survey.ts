/**
 * What a folder holds, as each way of sorting it would see it: how many files would go into which folders. It looks at the folder once, with the rules of the planner (what is left where it
 * is, and where a file goes), changes nothing and keeps nothing; it is what a suggestion of a way to sort is made of. It does not look at what is in the folders that files would go to, as a
 * plan does (a folder that takes no file is left out of a plan, and counted here).
 */
import { win32 } from 'node:path';
import type { DownloadRule } from '@shared/hive/tools/downloadRules';
import { bucketOf, ruleFolder, tallySkips, type Strategy } from './organize';
import { scanFolder, type FolderScan, type PlanEnv } from './plan';
import type { SkipReason } from './types';

export interface FolderCount {
  name: string;
  count: number;
}

export interface WaySummary {
  strategy: Strategy;
  /** The folders that the files would go into, the fullest first. */
  folders: FolderCount[];
}

export interface FolderSurvey {
  root: string;
  /** How many files may be sorted. */
  files: number;
  left: Partial<Record<SkipReason, number>>;
  /** The ways of sorting that there are for this folder: the rules of the user are a way only for Downloads, when there are some. */
  ways: WaySummary[];
  /** How many files a rule of the user places; zero where the rules are no way. */
  ruled: number;
  /** A sorting does not move all of the files at once, or not all of the folder was looked at. */
  capped: boolean;
  /** The most that one sorting moves. */
  moveCap: number;
}

/** The files that go to each folder, by the folders of each file, spelled as the first file to name them spells them (Windows does not tell the case of a letter). */
function folderCounts(buckets: readonly (readonly string[])[]): FolderCount[] {
  const counts = new Map<string, FolderCount>();
  for (const parts of buckets) {
    const name = parts.join('\\');
    const known = counts.get(name.toLowerCase());
    if (known === undefined) counts.set(name.toLowerCase(), { name, count: 1 });
    else known.count += 1;
  }
  return [...counts.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

export async function surveyFolder(
  env: Pick<PlanEnv, 'ops' | 'maxLooked' | 'maxMoves' | 'now'>,
  root: string,
  rules: readonly DownloadRule[],
  signal: AbortSignal,
  /** The folder is the folder of downloads, which the rules are for. */
  downloads = win32.basename(root).toLowerCase() === 'downloads',
): Promise<FolderSurvey | 'stopped' | 'unreadable'> {
  const scan: FolderScan | 'stopped' | 'unreadable' = await scanFolder(
    env,
    root,
    env.now(),
    signal,
  );
  if (typeof scan === 'string') return scan;
  const rootName = win32.basename(root);
  const usesRules = rules.length > 0 && downloads;
  const strategies: Strategy[] = usesRules
    ? ['rules', 'kind', 'month', 'kind-and-month']
    : ['kind', 'month', 'kind-and-month'];
  return {
    root,
    files: scan.candidates.length,
    left: tallySkips(scan.skips).skippedCount,
    ways: strategies.map((strategy) => ({
      strategy,
      folders: folderCounts(
        scan.candidates.map(({ name, facts }) =>
          bucketOf(strategy, name, facts.modifiedAt, rootName, rules),
        ),
      ),
    })),
    ruled: usesRules
      ? scan.candidates.filter(({ name }) => ruleFolder(name, rules) !== null).length
      : 0,
    capped: scan.more || scan.candidates.length > env.maxMoves,
    moveCap: env.maxMoves,
  };
}
