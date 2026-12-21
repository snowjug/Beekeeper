import type { FileFacts } from '@main/hive/tools/files/changes/types';
import { FakeOps } from './fakeOps';

/**
 * A disk on which a folder can be made a link after the files were put in it: what is asked about the folder itself says that it is a link (or only where it really leads), while a
 * file at its old path is still found there, as Windows finds it through a junction.
 */
export class Relinked extends FakeOps {
  private readonly asLink = new Set<string>();
  private readonly leads = new Map<string, string>();

  /** The folder is a link to `target` now. */
  junction(path: string, target: string): this {
    this.asLink.add(this.key(path));
    this.leads.set(this.key(path), target);
    return this;
  }

  /** The folder is still a folder, but where it really is has changed. */
  moveReally(path: string, real: string): this {
    this.leads.set(this.key(path), real);
    return this;
  }

  override async facts(path: string): Promise<FileFacts | null> {
    const found = await super.facts(path);
    return found !== null && this.asLink.has(this.key(path)) ? { ...found, kind: 'other' } : found;
  }

  override realpath(path: string): Promise<string | null> {
    const real = this.leads.get(this.key(path));
    return real === undefined ? super.realpath(path) : Promise.resolve(real);
  }
}
