/**
 * Summarizing as the app puts it together: which switches of the settings stop it, and which let a model in the cloud have a document.
 */
import { describe, expect, it } from 'vitest';
import type { ProviderInfo } from '@shared/ai/providers';
import { SettingsSchema, type Settings } from '@shared/settings';
import { createHiveTools } from '@main/hive/tools/compose';
import { FakeDisk } from '../../../developer/support/fakeDisk';
import { fakeSearchPort } from '../../support/fakeSearchPort';

const DOWNLOADS = 'C:\\Users\\me\\Downloads';
const PATH = `${DOWNLOADS}\\notes.txt`;
const CLOUD: ProviderInfo = {
  id: 'cloud',
  label: 'Cloud',
  kind: 'openai-compatible',
  model: 'big',
  local: false,
  tier: 'fast',
  capabilities: [],
  price: null,
};

function setup() {
  const settings: Settings = SettingsSchema.parse({});
  const disk = new FakeDisk();
  disk.mkdir(DOWNLOADS);
  disk.file(PATH, 'Buy milk.');
  const hive = createHiveTools({
    files: { ...fakeSearchPort().port, roots: () => [DOWNLOADS] },
    settings: () => settings,
    summaries: {
      disk,
      protectedPaths: () => [],
      isLocal: () => Promise.resolve(true),
      resolve: (path) => disk.realpath(path).catch(() => null),
      models: {
        choose: (localOnly) => (localOnly ? null : CLOUD),
        run: () => {
          throw new Error('not asked here');
        },
      },
      isPrivate: () => false,
      nonce: () => 'abcdef123456',
      audit: () => true,
    },
  });
  const summaries = hive.services.summaries;
  if (summaries === undefined) throw new Error('not made');
  const prepare = async () => {
    const outcome = await summaries.prepare(PATH, new AbortController().signal);
    return outcome.ok ? outcome.prepared.model.label : outcome.reason;
  };
  return { settings, summaries, prepare };
}

describe('summaries under the settings', () => {
  it('are off until switched on, and need Guardian’s leave to read files', async () => {
    const { settings, summaries, prepare } = setup();
    expect(summaries.unavailable()).toBe('off');
    expect(await prepare()).toBe('off');
    settings.tools.summaries = true;
    expect(summaries.unavailable()).toBeNull();
    settings.guardian.fileAccess = 'deny';
    expect(await prepare()).toBe('denied');
  });

  it('give a document to a model in the cloud only with its own switch on and questions not kept on this PC', async () => {
    const { settings, prepare } = setup();
    settings.tools.summaries = true;
    expect(await prepare()).toBe('cloud-off');
    settings.tools.cloudText = true;
    expect(await prepare()).toBe('Cloud');
    settings.ai.localOnly = true;
    expect(await prepare()).toBe('cloud-off');
    settings.ai.localOnly = false;
    settings.guardian.readOnly = true;
    expect(await prepare()).toBe('read-only');
  });
});
