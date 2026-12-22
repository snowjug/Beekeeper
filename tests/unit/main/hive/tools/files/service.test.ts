import { describe, expect, it, vi } from 'vitest';
import { createFileToolsService } from '@main/hive/tools/files/service';
import type { FileSearchPort, FileSearchResult } from '@main/hive/tools/ports';
import type { CapabilityMode } from '@shared/guardian/policy';
import { describeFileQuery, parseFileQuery } from '@shared/hive/tools/fileQuery';
import { DOCUMENTS, DOWNLOADS, TAX_RETURN } from '../support/fakeSearchPort';

const NOW = new Date(2026, 10, 10, 15, 42, 0);
const query = parseFileQuery('pdfs about taxes', NOW);

function setup(
  state: { enabled: boolean; access: CapabilityMode; readOnly?: boolean } = {
    enabled: true,
    access: 'ask',
  },
) {
  const result: FileSearchResult = {
    found: [TAX_RETURN],
    truncated: true,
    searched: ['Documents'],
  };
  const search = vi.fn((_q: unknown, _limit: number, _signal: AbortSignal) =>
    Promise.resolve(result),
  );
  const open = vi.fn((_path: string, _signal: AbortSignal, _last?: () => Promise<boolean>) =>
    Promise.resolve(true),
  );
  const reveal = vi.fn((_path: string, _signal: AbortSignal, _last?: () => Promise<boolean>) =>
    Promise.resolve(false),
  );
  const port: FileSearchPort = {
    roots: () => [DOCUMENTS, DOWNLOADS],
    find: () => Promise.resolve([]),
    search,
    open,
    reveal,
  };
  const service = createFileToolsService({
    files: port,
    enabled: () => state.enabled,
    fileAccess: () => state.access,
    readOnly: () => state.readOnly === true,
  });
  return { service, state, search, open, reveal, signal: new AbortController().signal };
}

describe('the files tools as one service', () => {
  it('says why it cannot be used: the switch first, and then the permission to read files', () => {
    const { service, state } = setup();
    expect(service.unavailable()).toBeNull();
    state.access = 'deny';
    expect(service.unavailable()).toBe('denied');
    state.enabled = false;
    expect(service.unavailable()).toBe('off');
    state.access = 'ask';
    expect(service.unavailable()).toBe('off');
    state.access = 'allow';
    state.enabled = true;
    expect(service.unavailable()).toBeNull();
  });

  it.each<[string, { enabled: boolean; access: CapabilityMode }, string]>([
    ['the switch is off', { enabled: false, access: 'ask' }, 'off'],
    ['Guardian says no to reading files', { enabled: true, access: 'deny' }, 'denied'],
  ])('asks the disk nothing and opens and shows nothing when %s', async (_why, state, reason) => {
    const world = setup(state);
    const refused = { ok: false, reason };
    expect(await world.service.search(query, 10, world.signal)).toEqual(refused);
    expect(await world.service.open(TAX_RETURN.path, world.signal)).toEqual(refused);
    expect(await world.service.reveal(TAX_RETURN.path, world.signal)).toEqual(refused);
    expect(world.search).not.toHaveBeenCalled();
    expect(world.open).not.toHaveBeenCalled();
    expect(world.reveal).not.toHaveBeenCalled();
  });

  it('looks at the switch at every call, so that turning it off holds for the next one', async () => {
    const world = setup();
    expect((await world.service.search(query, 10, world.signal)).ok).toBe(true);
    world.state.enabled = false;
    expect((await world.service.search(query, 10, world.signal)).ok).toBe(false);
    world.state.enabled = true;
    expect((await world.service.search(query, 10, world.signal)).ok).toBe(true);
    expect(world.search).toHaveBeenCalledTimes(2);
  });

  it('hands on what the search found, how far it looked, and says what the request came to', async () => {
    const world = setup();
    const attempt = await world.service.search(query, 7, world.signal);
    expect(attempt).toEqual({
      ok: true,
      value: {
        query,
        description: describeFileQuery(query),
        found: [TAX_RETURN],
        truncated: true,
        searched: ['Documents'],
        places: ['Documents', 'Downloads'],
      },
    });
    expect(world.search).toHaveBeenCalledWith(query, 7, world.signal);
  });

  it('names the folders that are looked in, as the user knows them', () => {
    const { service } = setup();
    expect(service.roots()).toEqual([DOCUMENTS, DOWNLOADS]);
  });

  it('opens a file with the last word of the caller kept for the end, and says what the port said', async () => {
    const world = setup();
    const last = vi.fn(() => Promise.resolve(true));
    expect(await world.service.open(TAX_RETURN.path, world.signal, last)).toEqual({
      ok: true,
      value: true,
    });
    expect(world.open).toHaveBeenCalledWith(TAX_RETURN.path, world.signal, expect.any(Function));
    // What the port is given as the last word asks the caller too, and says what the caller says.
    const given = world.open.mock.calls[0]?.[2];
    expect(await given?.()).toBe(true);
    expect(last).toHaveBeenCalledTimes(1);
    last.mockResolvedValueOnce(false);
    expect(await given?.()).toBe(false);
  });

  it('shows a file in Explorer, and says what the port said', async () => {
    const world = setup();
    expect(await world.service.reveal(TAX_RETURN.path, world.signal)).toEqual({
      ok: true,
      value: false,
    });
    expect(world.reveal).toHaveBeenCalledWith(TAX_RETURN.path, world.signal, expect.any(Function));
  });
});

describe('opening and showing a file while read-only mode is on', () => {
  it('refuses both before the disk is asked anything, and still searches, which changes nothing', async () => {
    const world = setup({ enabled: true, access: 'ask', readOnly: true });
    expect(await world.service.open(TAX_RETURN.path, world.signal)).toEqual({
      ok: false,
      reason: 'read-only',
    });
    expect(await world.service.reveal(TAX_RETURN.path, world.signal)).toEqual({
      ok: false,
      reason: 'read-only',
    });
    expect(world.open).not.toHaveBeenCalled();
    expect(world.reveal).not.toHaveBeenCalled();
    expect((await world.service.search(query, 10, world.signal)).ok).toBe(true);
    // The feature itself is there: it is the handoff that read-only mode holds back.
    expect(world.service.unavailable()).toBeNull();
  });

  it('says that the switch and the permission come first, when they hold it back as well', async () => {
    const world = setup({ enabled: false, access: 'deny', readOnly: true });
    expect(await world.service.open(TAX_RETURN.path, world.signal)).toEqual({
      ok: false,
      reason: 'off',
    });
    world.state.enabled = true;
    expect(await world.service.reveal(TAX_RETURN.path, world.signal)).toEqual({
      ok: false,
      reason: 'denied',
    });
  });
});

describe('what changes while the port looks at a file, before it hands it to Windows', () => {
  /** A port that looks at the file as the real one does (it waits for the disk, which is where the settings change) and asks the last word before it hands anything over. */
  function waiting(change: () => void) {
    const handed: string[] = [];
    const port: FileSearchPort = {
      roots: () => [DOCUMENTS],
      find: () => Promise.resolve([]),
      search: () => Promise.resolve({ found: [], truncated: false, searched: [] }),
      open: async (path, _signal, last) => {
        await Promise.resolve();
        change();
        if (last !== undefined && !(await last())) return false;
        handed.push(`open ${path}`);
        return true;
      },
      reveal: async (path, _signal, last) => {
        await Promise.resolve();
        change();
        if (last !== undefined && !(await last())) return false;
        handed.push(`reveal ${path}`);
        return true;
      },
    };
    return { port, handed };
  }

  it.each<
    [string, (state: { enabled: boolean; access: CapabilityMode; readOnly: boolean }) => void]
  >([
    [
      'read-only mode is turned on',
      (state) => {
        state.readOnly = true;
      },
    ],
    [
      'the switch of Settings > Tools is turned off',
      (state) => {
        state.enabled = false;
      },
    ],
    [
      'the permission to read files is taken away',
      (state) => {
        state.access = 'deny';
      },
    ],
  ])('hands nothing to Windows, to open or to show, when %s', async (_what, change) => {
    for (const action of ['open', 'reveal'] as const) {
      const state = { enabled: true, access: 'ask' as CapabilityMode, readOnly: false };
      const { port, handed } = waiting(() => {
        change(state);
      });
      const service = createFileToolsService({
        files: port,
        enabled: () => state.enabled,
        fileAccess: () => state.access,
        readOnly: () => state.readOnly,
      });
      const signal = new AbortController().signal;
      const attempt =
        action === 'open'
          ? await service.open(TAX_RETURN.path, signal)
          : await service.reveal(TAX_RETURN.path, signal);
      expect(attempt, action).toEqual({ ok: true, value: false });
      expect(handed, action).toEqual([]);
    }
  });

  it('hands nothing over when the switch is turned off, or read-only mode on, while the last word of the caller is being waited for', async () => {
    for (const change of [
      (state: { enabled: boolean; readOnly: boolean }) => {
        state.enabled = false;
      },
      (state: { enabled: boolean; readOnly: boolean }) => {
        state.readOnly = true;
      },
    ]) {
      const state = { enabled: true, readOnly: false };
      const { port, handed } = waiting(() => undefined);
      const service = createFileToolsService({
        files: port,
        enabled: () => state.enabled,
        fileAccess: () => 'ask',
        readOnly: () => state.readOnly,
      });
      const signal = new AbortController().signal;
      // The caller's word takes time (a question to the user), and the settings change while it is waited for: it says yes after that.
      const slow = async () => {
        await Promise.resolve();
        change(state);
        await Promise.resolve();
        return true;
      };
      expect(await service.open(TAX_RETURN.path, signal, slow)).toEqual({ ok: true, value: false });
      expect(handed).toEqual([]);
    }
  });

  it('hands the file over when nothing changed, and the last word of the caller is still asked, last', async () => {
    const state = { enabled: true, access: 'ask' as CapabilityMode, readOnly: false };
    const { port, handed } = waiting(() => undefined);
    const service = createFileToolsService({
      files: port,
      enabled: () => state.enabled,
      fileAccess: () => state.access,
      readOnly: () => state.readOnly,
    });
    const signal = new AbortController().signal;
    const no = () => Promise.resolve(false);
    expect(await service.open(TAX_RETURN.path, signal, no)).toEqual({ ok: true, value: false });
    expect(await service.open(TAX_RETURN.path, signal)).toEqual({ ok: true, value: true });
    expect(await service.reveal(TAX_RETURN.path, signal)).toEqual({ ok: true, value: true });
    expect(handed).toEqual([`open ${TAX_RETURN.path}`, `reveal ${TAX_RETURN.path}`]);
  });
});
