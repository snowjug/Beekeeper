/**
 * Where the history of how busy this PC is is kept (DO-11): a sealed file in a folder of its own. It is read and written only while the switch is on and no private session is, and it is
 * forgotten by removing the folder, which needs nothing to be read.
 */
import { randomBytes } from 'node:crypto';
import { rm } from 'node:fs/promises';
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
import { createDoctorFiles } from './files';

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
  /** Removes it all, and begins with nothing. */
  forget(): Promise<void>;
  /** Takes what is older than it is kept out of the file, without a look: nothing else would, while no look is made. */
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
  const remove = deps.remove ?? (() => rm(deps.dir, { recursive: true, force: true }));
  let store = make();
  return {
    ticket: () => ({ store, epoch: store.epoch }),
    async add(bucket, ticket, also) {
      if (ticket.store !== store) return;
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
      if (!deps.enabled() || deps.isPrivate()) return null;
      const view = store.view();
      return view.state === 'ready' ? prunedTrends(view.value, deps.now(), deps.days()) : null;
    },
    async forget() {
      const before = store;
      before.modeChanged();
      store = make();
      await before.idle();
      try {
        await remove();
      } catch (error) {
        // It is removed again at the next start while the switch is off.
        deps.logger.warn('The history of this PC could not be removed', failureForLog(error));
      }
    },
    changed() {
      const held = store;
      const epoch = held.epoch;
      return () => store !== held || held.epoch !== epoch;
    },
    async expire() {
      if (!deps.enabled() || deps.isPrivate()) return;
      const held = store;
      const epoch = held.epoch;
      const view = held.view();
      if (view.state !== 'ready') return;
      const kept = prunedTrends(view.value, deps.now(), deps.days());
      if (kept.buckets.length === view.value.buckets.length) return;
      await held.record<void>(
        (current) => ({
          kind: 'write',
          next: prunedTrends(current, deps.now(), deps.days()),
          result: undefined,
        }),
        epoch,
      );
    },
    modeChanged: () => store.modeChanged(),
  };
}
