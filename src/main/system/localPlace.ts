import { win32 as winPath } from 'node:path';
import type { PathKind, SystemFs } from './systemFs';

/**
 * A path on a drive ("C:\tools\run.js"). A path on a share ("\\server\share\run.js", "\\?\UNC\...") or a device is not
 * one: reaching it makes Windows contact that server, and send what it knows of the user, before anyone was asked.
 */
const LOCAL_PATH = /^[a-z]:[\\/]/i;

/** The deepest path that is looked at: a longer one is not the path of a file that anyone has. */
const MAX_PARTS = 64;

/**
 * What a path on a drive of this PC is, a plain file or a plain folder, found out without looking through a link and
 * without reaching a share. A link (a symbolic link or a junction, which `kind` tells from what it leads to) can lead
 * anywhere, a share included, and a drive can be the mapping of a share: looking at what is on either makes Windows
 * contact that server before anyone was asked, however local the path looks. So the drive is asked about first (a drive
 * that is not known to be one of this PC is not looked at), and then each part is looked at, from the drive down, only
 * once the parts above it are known to be plain folders; a link, anything else that is not a folder or a file, or a part
 * that is not there, makes the answer null (not known), and nothing below it is looked at.
 */
export async function plainKind(
  fs: Pick<SystemFs, 'kind' | 'driveKind'>,
  path: string,
): Promise<'file' | 'folder' | null> {
  const normal = winPath.normalize(path);
  if (!LOCAL_PATH.test(normal)) return null;
  const parts = normal.split('\\').filter((part) => part !== '');
  if (parts.length < 2 || parts.length > MAX_PARTS) return null;
  const root = `${parts[0] ?? ''}\\`;
  if ((await fs.driveKind(root)) !== 'local') return null;
  let at = root;
  let kind: PathKind | null = 'folder';
  for (const part of parts.slice(1)) {
    if (kind !== 'folder') return null;
    at = winPath.join(at, part);
    kind = await fs.kind(at);
  }
  return kind === 'file' || kind === 'folder' ? kind : null;
}
