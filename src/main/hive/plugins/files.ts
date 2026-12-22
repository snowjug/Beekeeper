/**
 * The plug-ins folder on the disk (AG-17): `<userData>/plugins/<id>/plugin.json`. Only a folder of its own is a plug-in (a link is not one), and a manifest longer than what is read of one is
 * refused before it is read.
 */
import { lstat, open, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { PluginFiles } from './store';

const MANIFEST = 'plugin.json';

const missing = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === 'ENOENT';

export function createPluginFiles(folder: string): PluginFiles {
  return {
    async folders(most) {
      try {
        const entries = await readdir(folder, { withFileTypes: true });
        return entries
          .filter((entry) => entry.isDirectory())
          .map((entry) => entry.name)
          .slice(0, most);
      } catch (error) {
        if (missing(error)) return [];
        throw error;
      }
    },
    async manifest(name, maxBytes) {
      const path = join(folder, name, MANIFEST);
      try {
        const found = await lstat(path);
        if (!found.isFile()) throw new Error('plugin.json is not a file');
      } catch (error) {
        if (missing(error)) return null;
        throw error;
      }
      const handle = await open(path, 'r');
      try {
        const buffer = Buffer.alloc(maxBytes + 1);
        let length = 0;
        while (length <= maxBytes) {
          const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
          if (bytesRead === 0) break;
          length += bytesRead;
        }
        if (length > maxBytes) throw new Error('plugin.json is too long');
        return buffer.toString('utf8', 0, length).replace(/^\uFEFF/, '');
      } finally {
        await handle.close();
      }
    },
  };
}
