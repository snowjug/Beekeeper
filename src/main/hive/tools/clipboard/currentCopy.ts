/**
 * The copy that is on the clipboard now, read once for something that the user asked for (TO-05 rewrites it, TO-18 pastes it): only when the rules of `shared/hive/tools/clipboard/writing.ts` let it, and only
 * when the number that counts the changes of the clipboard did not change while it was looked at, so that who made it, its marks and its words are of one copy.
 */
import { checkCopySource, type SourceRefusal } from '@shared/hive/tools/clipboard/writing';
import type { ClipboardProbe, ClipboardText } from './ports';

export type CopyRefusal =
  | SourceRefusal
  /** Another program had the clipboard open. */
  | 'read-failed'
  /** The copy changed while it was read. */
  | 'changed';

export interface CurrentCopyDeps {
  probe: ClipboardProbe;
  text: Pick<ClipboardText, 'read'>;
  /** The process of Beekeeper itself. */
  selfPid: number;
}

export type CurrentCopy =
  { ok: true; text: string; sequence: number } | { ok: false; reason: CopyRefusal };

export async function readCurrentCopy(deps: CurrentCopyDeps): Promise<CurrentCopy> {
  await deps.probe.ready?.();
  const sequence = deps.probe.sequence();
  if (sequence === null) return { ok: false, reason: 'unreadable' };
  const why = checkCopySource({
    owner: deps.probe.owner(),
    excluded: deps.probe.excluded(),
    selfPid: deps.selfPid,
  });
  if (why !== null) return { ok: false, reason: why };
  let text: string;
  try {
    text = await deps.text.read();
  } catch {
    return { ok: false, reason: 'read-failed' };
  }
  return deps.probe.sequence() === sequence
    ? { ok: true, text, sequence }
    : { ok: false, reason: 'changed' };
}
