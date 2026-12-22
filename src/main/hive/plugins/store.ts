/**
 * The plug-ins that are installed and the ones that the user approved (AG-17). A plug-in is its manifest, in `<userData>/plugins/<id>/plugin.json`. What the user approved is the digest of a manifest
 * as it was shown to them: a manifest that was changed since is not approved any more. The manifest is read again when a call is made.
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  canonicalManifest,
  ManifestSchema,
  MAX_APPROVED_PLUGINS,
  MAX_MANIFEST_BYTES,
  MAX_PLUGIN_FOLDERS,
  PLUGIN_ID,
  wordsOf,
  type PluginManifest,
} from '@shared/hive/plugins/manifest';
import { failureForLog } from '@shared/failure';
import type { Logger } from '@shared/logger';
import { scanForInjection } from '../../guardian/untrusted';

export interface PluginFiles {
  /** The names of the folders of the plug-ins folder, at most `most`; none when there is no plug-ins folder. */
  folders: (most: number) => Promise<string[]>;
  /** The text of the manifest of a folder, null when it has none. Throws when it is longer than `maxBytes` or cannot be read. */
  manifest: (folder: string, maxBytes: number) => Promise<string | null>;
}

export interface PinsFile {
  version: 1;
  /** The digest of the manifest that was approved, by the id of the plug-in. */
  pins: Record<string, string>;
}

export interface PinStore {
  get: () => PinsFile;
  set: (next: PinsFile) => void;
}

export const emptyPins = (): PinsFile => ({ version: 1, pins: {} });

const PinsSchema = z.strictObject({
  version: z.literal(1),
  pins: z.record(z.string().regex(PLUGIN_ID), z.string().regex(/^[0-9a-f]{64}$/)),
});

/** The pins as the file holds them. Throws for a file that is not one, which the store then treats as no approval at all. */
export const parsePinsFile = (raw: unknown): PinsFile => PinsSchema.parse(raw);

export type PluginStatus = 'approved' | 'new' | 'changed' | 'invalid';

export type PluginEntry =
  | {
      folder: string;
      status: Exclude<PluginStatus, 'invalid'>;
      manifest: PluginManifest;
      digest: string;
    }
  | { folder: string; status: 'invalid'; problem: string };

export interface PluginStore {
  /** Reads every plug-in folder again, and says how each stands. What is approved is what a task may use from then on. */
  scan: () => Promise<PluginEntry[]>;
  /** What the last look found approved: for what is shown of the tools, which is asked at every look-up. */
  approved: () => readonly PluginManifest[];
  /** The manifest of a plug-in as it is now, when it is still the one that was approved; null otherwise. */
  current: (id: string) => Promise<PluginManifest | null>;
  /** Approves a plug-in as it was shown (its digest): false when it is no longer that, or is not valid. */
  approve: (id: string, digest: string) => Promise<boolean>;
  /** Takes the approval back: what of the plug-in is under way is stopped. */
  revoke: (id: string) => void;
  /** A signal of one call of a plug-in, aborted when the approval is taken back; `done` when the call is over. */
  calling: (id: string) => { signal: AbortSignal; done: () => void };
  /** Stops every call that is under way: plug-ins were switched off. */
  stopAll: () => void;
}

export function digestOf(manifest: PluginManifest): string {
  return createHash('sha256').update(canonicalManifest(manifest)).digest('hex');
}

export function createPluginStore(deps: {
  files: PluginFiles;
  pins: PinStore;
  logger: Logger;
}): PluginStore {
  const { files, pins, logger } = deps;
  let usable: PluginManifest[] = [];
  const running = new Map<string, Set<AbortController>>();

  /** What is in one folder: the manifest, checked, or why it is not one. */
  async function read(
    folder: string,
  ): Promise<{ manifest: PluginManifest; digest: string } | { problem: string }> {
    let text: string | null;
    try {
      text = await files.manifest(folder, MAX_MANIFEST_BYTES);
    } catch (error) {
      logger.warn('A plug-in manifest could not be read', failureForLog(error));
      return { problem: 'Its plugin.json cannot be read (it may be too long).' };
    }
    if (text === null) return { problem: 'It has no plugin.json.' };
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return { problem: 'Its plugin.json is not valid JSON.' };
    }
    const checked = ManifestSchema.safeParse(parsed);
    if (!checked.success) {
      const issue = checked.error.issues[0];
      const where = issue === undefined ? '' : issue.path.map(String).join('.');
      return {
        problem: `${where === '' ? '' : `${where}: `}${issue?.message ?? 'It is not a plug-in.'}`,
      };
    }
    const manifest = checked.data;
    if (manifest.id !== folder) return { problem: `Its id must be the name of its folder.` };
    if (scanForInjection(wordsOf(manifest)).severity !== 'none') {
      return { problem: 'Its words read like instructions to a model.' };
    }
    return { manifest, digest: digestOf(manifest) };
  }

  async function scan(): Promise<PluginEntry[]> {
    const names = (await files.folders(MAX_PLUGIN_FOLDERS)).sort();
    const entries: PluginEntry[] = [];
    const approvedNow: PluginManifest[] = [];
    for (const folder of names) {
      if (!PLUGIN_ID.test(folder)) {
        entries.push({
          folder,
          status: 'invalid',
          problem: 'The folder name is not a plug-in id.',
        });
        continue;
      }
      const found = await read(folder);
      if ('problem' in found) {
        entries.push({ folder, status: 'invalid', problem: found.problem });
        continue;
      }
      const pin = pins.get().pins[folder];
      const status = pin === undefined ? 'new' : pin === found.digest ? 'approved' : 'changed';
      entries.push({ folder, status, ...found });
      if (status === 'approved' && approvedNow.length < MAX_APPROVED_PLUGINS) {
        approvedNow.push(found.manifest);
      }
    }
    usable = approvedNow;
    return entries;
  }

  const stopCalls = (id: string): void => {
    for (const control of running.get(id) ?? []) control.abort();
    running.delete(id);
  };

  return {
    scan,
    approved: () => usable,
    async current(id) {
      if (!PLUGIN_ID.test(id) || !usable.some((manifest) => manifest.id === id)) return null;
      const found = await read(id);
      if ('problem' in found || pins.get().pins[id] !== found.digest) {
        usable = usable.filter((manifest) => manifest.id !== id);
        return null;
      }
      return found.manifest;
    },
    async approve(id, digest) {
      if (!PLUGIN_ID.test(id)) return false;
      await scan();
      const full = usable.length >= MAX_APPROVED_PLUGINS;
      if (full && !usable.some((manifest) => manifest.id === id)) return false;
      const found = await read(id);
      if ('problem' in found || found.digest !== digest) return false;
      pins.set({ version: 1, pins: { ...pins.get().pins, [id]: digest } });
      await scan();
      return usable.some((manifest) => manifest.id === id);
    },
    revoke(id) {
      const next = { ...pins.get().pins };
      delete next[id];
      pins.set({ version: 1, pins: next });
      usable = usable.filter((manifest) => manifest.id !== id);
      stopCalls(id);
    },
    calling(id) {
      const control = new AbortController();
      const of = running.get(id) ?? new Set<AbortController>();
      of.add(control);
      running.set(id, of);
      return {
        signal: control.signal,
        done: () => {
          of.delete(control);
        },
      };
    },
    stopAll() {
      for (const id of [...running.keys()]) stopCalls(id);
    },
  };
}
