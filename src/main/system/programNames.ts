import { APP_ALIASES } from './appAliases';

/** The files of the programs that Beekeeper knows (the name of the process and `.exe`), and what each is called. */
const NAMES: ReadonlyMap<string, string> = new Map(
  APP_ALIASES.flatMap((alias) =>
    (alias.processes ?? []).map((image) => [`${image}.exe`, alias.display] as const),
  ),
);

/**
 * The name of the program that a file runs, when it is in the list of the programs that Beekeeper knows (`APP_ALIASES`); null otherwise, whatever the file is called. The whole file has to be one of the
 * list: a name that only holds one is no program of it. What comes out is always a name that is written here in the list, and never a word that came from the PC.
 */
export function programName(file: string | null): string | null {
  return file === null ? null : (NAMES.get(file.toLowerCase()) ?? null);
}
