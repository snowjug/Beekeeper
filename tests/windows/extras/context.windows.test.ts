/**
 * The kept conversation (LV-14) on the real file system of Windows, where another program can hold its files: a write that is
 * refused and an erase that goes only half way, and a mark of an erase that can be written but not removed. The key is sealed
 * by a cipher that only scrambles (the real one is `safeStorage`, DPAPI). Switched on by `npm run verify:windows`.
 */
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createContextKeeper } from '@main/hive/extras/context/compose';
import type { SecretCipher } from '@main/services/secureKeys';
import type { ConversationTurn, HistoryEntry } from '@shared/cards';
import { silentLogger } from '@shared/logger';
import { holdFile, type FileHolder, type HoldOptions } from '../support/fileHolder';

const enabled = process.platform === 'win32' && process.env['BEEKEEPER_WINDOWS_VERIFY'] === '1';

/** Long enough for the whole check: the holder is stopped when the check is done with it. */
const HOLD_MS = 60_000;

const NOW = Date.UTC(2027, 0, 15, 12, 0, 0);

const scramble = (bytes: Uint8Array): Buffer => Buffer.from(bytes.map((byte) => byte ^ 0x5a));
const scrambler: SecretCipher = {
  isEncryptionAvailable: () => true,
  encryptString: (plain) => scramble(Buffer.from(plain, 'utf8')),
  decryptString: (sealed) => scramble(sealed).toString('utf8'),
};

const turn = (id: string): ConversationTurn => ({
  id: `turn-${id}`,
  at: NOW,
  text: `request ${id}`,
  commandId: null,
  historyId: id,
  keep: true,
});

const row = (id: string): HistoryEntry => ({
  id,
  at: NOW,
  text: `request ${id}`,
  source: 'text',
  commandId: null,
  summary: '',
});

describe.skipIf(!enabled)('the kept conversation, on the real file system of Windows', () => {
  const roots: string[] = [];
  const holders: FileHolder[] = [];

  /** A conversation kept in a folder of its own in the temporary folder of the PC. */
  function kept() {
    const root = mkdtempSync(join(tmpdir(), 'beekeeper-verify-context-'));
    roots.push(root);
    const dir = join(root, 'context');
    const state = { turns: [] as ConversationTurn[], isPrivate: false };
    const keeper = () =>
      createContextKeeper({
        dir,
        secret: scrambler,
        enabled: () => true,
        isPrivate: () => state.isPrivate,
        turns: () => state.turns,
        logger: silentLogger,
      });
    /** What a program that starts now brings back. */
    const restored = async (...ids: string[]): Promise<string[]> => {
      const next = keeper();
      const turns = next.restore(ids.map(row), NOW + 60_000);
      await next.idle();
      return turns.map((one) => one.historyId ?? '');
    };
    return { dir, state, keeper: keeper(), restored };
  }

  async function holding(path: string, share?: HoldOptions['share']): Promise<FileHolder> {
    const holder = await holdFile(path, HOLD_MS, share === undefined ? {} : { share });
    holders.push(holder);
    return holder;
  }

  afterEach(async () => {
    for (const holder of holders.splice(0)) await holder.stop();
    for (const root of roots.splice(0)) {
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    }
  });

  it('[LV-14] keeps the next request once another program lets go of the kept file that it held while it was written', async () => {
    const { dir, state, keeper, restored } = kept();
    state.turns = [turn('a')];
    await keeper.sync();
    expect(readdirSync(dir).sort()).toEqual(['memory.bin', 'memory.key']);

    const holder = await holding(join(dir, 'memory.bin'));
    state.turns = [turn('a'), turn('b')];
    await keeper.sync();
    expect(await keeper.unkept()).toBe(true);
    await holder.stop();

    state.turns = [turn('a'), turn('b'), turn('c')];
    await keeper.sync();
    expect(await keeper.unkept()).toBe(false);
    expect(await restored('c', 'b', 'a')).toEqual(['a', 'b', 'c']);
  });

  it('[LV-14] brings back what was kept after an erase while another program would not let an older mark be removed', async () => {
    const { dir, state, keeper, restored } = kept();
    state.turns = [turn('a')];
    await keeper.sync();
    const stuck = `${dir}.erase.stuck`;
    writeFileSync(stuck, '');
    const holder = await holding(stuck, 'ReadWrite');
    const marks = (): string[] =>
      readdirSync(dirname(dir)).filter((name) => name.startsWith('context.erase'));

    state.isPrivate = true;
    await keeper.sync();
    expect(existsSync(dir)).toBe(false);
    expect(marks(), 'the mark of this erase goes, the held one stays').toEqual([
      'context.erase.stuck',
    ]);
    state.isPrivate = false;
    state.turns = [turn('b')];
    await keeper.sync();
    expect(await keeper.unkept()).toBe(false);
    expect(await restored('b', 'a')).toEqual(['b']);

    await holder.stop();
    expect(await restored('b')).toEqual(['b']);
    expect(marks()).toEqual([]);
  });
});
