/**
 * The Recycle Bin as Electron reaches it. On Windows `shell.trashItem` asks the shell to delete with "recycle on delete", and stops an item that the shell would delete for good (a drive
 * whose Recycle Bin is off, or an item that cannot be recycled) instead of deleting it: it fails, and nothing is removed. Nothing here ever deletes a file in another way.
 */
import { shell } from 'electron';
import type { TrashPort } from '../hive/tools/files/duplicates/apply';

export function createElectronTrash(): TrashPort {
  return {
    trash: (path) =>
      shell.trashItem(path).then(
        () => true,
        () => false,
      ),
  };
}
