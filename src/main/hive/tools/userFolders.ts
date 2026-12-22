/**
 * The folders of the user by name: a known folder that was moved to a directory of another name is still "Documents" or "Downloads" to a request.
 */
import { win32 } from 'node:path';
import type { FileSearchPort, UserFolder } from './ports';

/** A folder as it is handed in: a path alone is a folder that goes by the name of its directory. */
export const asUserFolder = (folder: string | UserFolder): UserFolder =>
  typeof folder === 'string' ? { name: win32.basename(folder), path: folder } : folder;

export const foldersOf = (
  files: Pick<FileSearchPort, 'roots' | 'folders'>,
): readonly UserFolder[] => files.folders?.() ?? files.roots().map(asUserFolder);

/** The folder that a name means, whatever the case of its letters. */
export function folderNamed(
  folders: readonly UserFolder[],
  name: string | undefined,
): UserFolder | undefined {
  const wanted = name?.toLowerCase();
  return folders.find((folder) => folder.name.toLowerCase() === wanted);
}

/** A name that no directory has. */
const NO_DIRECTORY = '\\';

const directoryOf = (folder: UserFolder): string => win32.basename(folder.path).toLowerCase();

/**
 * What the engines that change files are to be asked for, for they find a folder by the name of its directory, and take the first that has it:
 * the directory of the folder that the name means, or a name that none has when that would lead to another folder.
 */
export function directoryNameOf(folders: readonly UserFolder[], name: string): string {
  const meant = folderNamed(folders, name);
  if (meant === undefined) return NO_DIRECTORY;
  const first = folders.find((folder) => directoryOf(folder) === directoryOf(meant));
  return first?.path.toLowerCase() === meant.path.toLowerCase()
    ? win32.basename(meant.path)
    : NO_DIRECTORY;
}
