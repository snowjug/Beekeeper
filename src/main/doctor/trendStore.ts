/**
 * Where the history of how busy this PC is is kept (DO-11): a sealed file in a folder of its own. It is read and written only while the switch is on and no private session is, and it is
 * forgotten by removing the folder, which needs nothing to be read. While a removal is under way, or could not be finished, nothing of the history is read or written.
 */
import { randomBytes } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import {
  TREND_VERSION,
  TRENDS,
  TrendHistorySchema,
  emptyTrends,
  prunedTrends,
  withBucket,
  type TrendBucket,
  type TrendHistory,
} from '@shared/hive/doctor/trends';
import type { Logger } from '@shared/logger';
import { failureForLog } from '@shared/failure';
import { SealedFile, type SealedCodec } from '../hive/extras/sealed/file';
import { SealedStore } from '../hive/extras/sealed/store';
import { createMemoryCipher } from '../memory/cipher';
import type { MemoryFiles } from '../memory/ports';
import type { SecretCipher } from '../services/secureKeys';
import { createDoctorFiles, createRemovalMarker, isThere, type RemovalMarker } from './files';

export const trendCodec: SealedCodec<TrendHistory> = {
  magic: 'BKDTR',
  version: TREND_VERSION,
  maxBytes: TRENDS.fileBytes,
  parse(raw) {
    const read = TrendHistorySchema.safeParse(raw);
    return read.success ? read.data : null;
  },
};

export interface TrendStoreDeps {
  dir: string;
  secret: SecretCipher;
  /** The doctor and the history are both on. */
  enabled: () => boolean;
  isPrivate: () => boolean;
  /** How many days are kept. */
  days: () => number;
  now: () => number;
  logger: Logger;
  files?: () => MemoryFiles;
  /** Removes the folder of the history. */
  remove?: () => Promise<void>;
  /** Removes the key of the history: what stays of its file cannot be opened without it. */
  dropKey?: () => Promise<void>;
  /** A history is there without its key: a removal of it was begun and not finished. */
  keyless?: () => boolean;
  /** Kept while a removal is not finished, so that a restart does not read what was to be gone. */
  marker?: RemovalMarker;
  /** A removal could not be finished, or one that could not was. */
  changed?: () => void;
  random?: (bytes: number) => Uint8Array;
}

/** What a look was taken under: a record is made only if nothing was forgotten and no switch or session changed since. */
export interface TrendTicket {
  store: SealedStore<TrendHistory>;
  epoch: number;
}

export interface TrendStore {
  ticket(): TrendTicket;
  /** A finished bucket is kept, under the ticket of its first look and only while `also` says yes. */
  add(bucket: TrendBucket, ticket: TrendTicket, also: () => boolean): Promise<void>;
  /** The history of the days that are kept, or null when nothing may be read. */
  read(): TrendHistory | null;
  /** Whether what was read of the history was forgotten since, or the switch or the private session changed. */
  changed(): () => boolean;
  /** Removes it all, and begins with nothing. False when it could not be removed: nothing is read or written until it is. */
  forget(): Promise<boolean>;
  /** The last try to remove the history failed: it is tried again. */
  failed(): boolean;
  /** Takes what is older than it is kept out of the file, without a look: nothing else would, while no look is made. Also tries a removal again that did not finish. */
  expire(): Promise<void>;
  modeChanged(): void;
}

export function createTrendStore(deps: TrendStoreDeps): TrendStore {
  const make = (): SealedStore<TrendHistory> =>
    new SealedStore<TrendHistory>({
      file: new SealedFile<TrendHistory>({
        codec: trendCodec,
        files: deps.files?.() ?? createDoctorFiles(deps.dir),
        cipher: createMemoryCipher(deps.secret),
        random: deps.random ?? ((bytes) => randomBytes(bytes)),
      }),
      empty: emptyTrends,
      enabled: deps.enabled,
      isPrivate: deps.isPrivate,
      failed: () => deps.logger.warn('The history of this PC could not be written'),
    });
  // Windows holds a file for a moment after it is closed, or while an antivirus reads it: `rm` tries again only when it is told to (c-win 175519 F2).
  const removeAt = (path: string): Promise<void> =>
    rm(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  const remove = deps.remove ?? (() => removeAt(deps.dir));
  const dropKey = deps.dropKey ?? (() => removeAt(join(deps.dir, 'memory.key')));
  const keyless =
    deps.keyless ??
    (() => isThere(join(deps.dir, 'memory.bin')) && !isThere(join(deps.dir, 'memory.key')));
  const marker = deps.marker ?? createRemovalMarker(deps.dir, deps.logger);
  let store = make();
  // A removal that an earlier run could not finish holds this one back until it is done: its mark says so, or, when that could not be made, a history without its key.
  let left = marker.exists() || keyless();
  let failed = false;
  let removing: Promise<boolean> | null = null;

  const tell = (now: boolean): void => {
    if (failed === now) return;
    failed = now;
    deps.changed?.();
  };

  function removeAll(): Promise<boolean> {
    left = true;
    marker.set();
    if (removing !== null) return removing;
    const before = store;
    before.modeChanged();
    removing = (async () => {
      await before.idle();
      // Emptied first, so that what stays of a removal that fails holds no figures, even when the mark could not be made either (c-sec 173159 F1).
      const emptied = await before.purge();
      try {
        // What could not be emptied loses its key first, without which it cannot be opened (c-cor 181818 F2).
        if (!emptied.ok) await dropKey();
        await remove();
      } catch (error) {
        deps.logger.warn('The history of this PC could not be removed', failureForLog(error));
        tell(true);
        return false;
      }
      store = make();
      // A mark that stays would have the history that is noted next removed at the next start: nothing is noted until it is gone (c-cor 173309 F1, c-wire 174850 F1).
      if (!marker.clear()) {
        tell(true);
        return false;
      }
      left = false;
      tell(false);
      return true;
    })().finally(() => {
      removing = null;
    });
    return removing;
  }

  async function expire(): Promise<void> {
    if (left) {
      await removeAll();
      return;
    }
    if (!deps.enabled()) return;
    // Taking out what is over its time is done in a private session too: nothing is noted by it.
    await store.trim((current) => {
      const kept = prunedTrends(current, deps.now(), deps.days());
      return kept.buckets.length === current.buckets.length ? null : kept;
    });
  }

  return {
    ticket: () => ({ store, epoch: store.epoch }),
    async add(bucket, ticket, also) {
      if (left || ticket.store !== store) return;
      let { epoch } = ticket;
      // A damaged file is put aside, as the other sealed files are, and the history begins again with this bucket: without this it would stop for good.
      if (ticket.store.view().state === 'damaged') {
        if (ticket.store.epoch !== epoch || !also()) return;
        if (!(await ticket.store.startFresh()).ok) return;
        epoch = ticket.store.epoch;
      }
      await ticket.store.record<void>(
        (current) => ({
          kind: 'write',
          next: withBucket(current, bucket, deps.now(), deps.days()),
          result: undefined,
        }),
        epoch,
        also,
      );
    },
    read() {
      // Asked before the file is looked at: nothing is read while nothing may be.
      if (left || !deps.enabled() || deps.isPrivate()) return null;
      const view = store.view();
      if (view.state !== 'ready') return null;
      const kept = prunedTrends(view.value, deps.now(), deps.days());
      // What is over its time goes from the file too, not only from what is told.
      if (kept.buckets.length !== view.value.buckets.length) void expire();
      return kept;
    },
    forget: removeAll,
    failed: () => failed,
    changed() {
      const held = store;
      const epoch = held.epoch;
      return () => left || store !== held || held.epoch !== epoch;
    },
    expire,
    modeChanged: () => store.modeChanged(),
  };
}
