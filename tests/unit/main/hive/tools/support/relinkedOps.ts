import type { FileFacts } from '@main/hive/tools/files/changes/types';
import { FakeOps } from './fakeOps';

/**
 * A disk on which a folder can be made a link after the files were put in it: what is asked about the folder itself says that it is a link (or only where it really leads), while a
 * file at its old path is still found there, as Windows finds it through a junction.
 */
export class Relinked extends FakeOps {
  private readonly asLink = new Set<string>();
  private readonly leads = new Map<string, string>();
  private readonly rebased = new Map<string, string>();

  /** The folder is a link to `target` now. */
  junction(path: string, target: string): this {
    this.asLink.add(this.key(path));
    this.leads.set(this.key(path), target);
    return this;
  }

  /** The folder is the plain folder that it was again. */
  unlink(path: string): this {
    this.asLink.delete(this.key(path));
    this.leads.delete(this.key(path));
    return this;
  }

  /** The folder is still a folder, but where it really is has changed. */
  moveReally(path: string, real: string): this {
    this.leads.set(this.key(path), real);
    return this;
  }

  /** The folder, and everything in it, is really somewhere else: a folder that is reached through a link, as a Downloads folder that was moved to another drive is. */
  rebase(path: string, real: string): this {
    this.rebased.set(this.key(path), real);
    return this;
  }

  /** Every folder that was listed, by the path that was asked. */
  readonly listed: string[] = [];

  /** What a junction leads to holds what is at its path: listing where it leads lists that. */
  override names(path: string): Promise<readonly string[] | null> {
    this.listed.push(path);
    const source = this.has(path)
      ? undefined
      : [...this.leads].find(([, real]) => this.key(real) === this.key(path))?.[0];
    return super.names(source ?? path);
  }

  override async facts(path: string): Promise<FileFacts | null> {
    const found = await super.facts(path);
    return found !== null && this.asLink.has(this.key(path)) ? { ...found, kind: 'other' } : found;
  }

  override realpath(path: string): Promise<string | null> {
    const key = this.key(path);
    let real = this.leads.get(key);
    for (const [base, target] of this.rebased) {
      if (real === undefined && (key === base || key.startsWith(`${base}\\`))) {
        real = `${target}${path.slice(base.length)}`;
      }
    }
    if (real === undefined) return super.realpath(path);
    this.onCall?.('realpath', path);
    return Promise.resolve(real);
  }
}
