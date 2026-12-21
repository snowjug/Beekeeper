import { describe, expect, it, vi } from 'vitest';
import { createFileToolsService } from '@main/hive/tools/files/service';
import type { FileSearchPort, FileSearchResult } from '@main/hive/tools/ports';
import type { CapabilityMode } from '@shared/guardian/policy';
import { describeFileQuery, parseFileQuery } from '@shared/hive/tools/fileQuery';
import { DOCUMENTS, DOWNLOADS, TAX_RETURN } from '../support/fakeSearchPort';

const NOW = new Date(2026, 10, 10, 15, 42, 0);
const query = parseFileQuery('pdfs about taxes', NOW);

function setup(
  state: { enabled: boolean; access: CapabilityMode } = { enabled: true, access: 'ask' },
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
  const reveal = vi.fn((_path: string, _signal: AbortSignal) => Promise.resolve(false));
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
    const last = () => Promise.resolve(true);
    expect(await world.service.open(TAX_RETURN.path, world.signal, last)).toEqual({
      ok: true,
      value: true,
    });
    expect(world.open).toHaveBeenCalledWith(TAX_RETURN.path, world.signal, last);
  });

  it('shows a file in Explorer, and says what the port said', async () => {
    const world = setup();
    expect(await world.service.reveal(TAX_RETURN.path, world.signal)).toEqual({
      ok: true,
      value: false,
    });
    expect(world.reveal).toHaveBeenCalledWith(TAX_RETURN.path, world.signal);
  });
});
