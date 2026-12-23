/**
 * Summarizing as the app puts it together: which switches of the settings stop it, and which let a model in the cloud have a document.
 */
import { describe, expect, it } from 'vitest';
import type { ProviderInfo } from '@shared/ai/providers';
import { SettingsSchema, type Settings } from '@shared/settings';
import { AiError } from '@main/ai/errors';
import type { RunEvent } from '@main/ai/fallback';
import { createHiveTools } from '@main/hive/tools/compose';
import type { SummaryModels, SummaryRefusal } from '@main/hive/tools/files/summaries/engine';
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

const notAsked: SummaryModels['run'] = () => {
  throw new Error('not asked here');
};

function setup(run: SummaryModels['run'] = notAsked) {
  const settings: Settings = SettingsSchema.parse({});
  const session = { private: false };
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
        run,
      },
      isPrivate: () => session.private,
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
  return { hive, session, settings, summaries, prepare };
}

/** A model that says a part of an answer and then waits until it is told to end. */
function stalledModel() {
  let waiting!: () => void;
  const model = {
    /** Settles when the model waits for more to say. */
    stalled: new Promise<void>((resolve) => (waiting = resolve)),
    asked: undefined as AbortSignal | undefined,
    closed: false,
    async *run(this: void, _request: unknown, signal: AbortSignal): AsyncIterable<RunEvent> {
      model.asked = signal;
      try {
        yield { type: 'text', delta: 'A partial sentence' };
        await new Promise<void>((resolve) => {
          signal.addEventListener('abort', () => resolve(), { once: true });
          waiting();
        });
        throw new AiError('aborted', 'Stopped.');
      } finally {
        model.closed = true;
      }
    },
  };
  return model;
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

  type Turn = (world: ReturnType<typeof setup>) => void;
  const settingTurned =
    (turn: (settings: Settings) => void): Turn =>
    ({ hive, settings }) => {
      turn(settings);
      hive.refresh();
    };

  it.each<[string, SummaryRefusal, Turn]>([
    [
      'the permission to read files is taken back',
      'denied',
      settingTurned((settings) => (settings.guardian.fileAccess = 'deny')),
    ],
    [
      'summaries are switched off',
      'off',
      settingTurned((settings) => (settings.tools.summaries = false)),
    ],
    [
      'the cloud is switched off',
      'cloud-off',
      settingTurned((settings) => (settings.tools.cloudText = false)),
    ],
    [
      'questions are to be kept on this PC',
      'cloud-off',
      settingTurned((settings) => (settings.ai.localOnly = true)),
    ],
    [
      'read-only mode is turned on',
      'read-only',
      settingTurned((settings) => (settings.guardian.readOnly = true)),
    ],
    [
      'the private session ends',
      'session-ended',
      ({ hive, session }) => {
        session.private = false;
        hive.endPrivateSession();
      },
    ],
  ])('end a summary that a model is writing at once when %s', async (_when, reason, turn) => {
    const model = stalledModel();
    const world = setup(model.run);
    world.settings.tools.summaries = true;
    world.settings.tools.cloudText = true;
    world.session.private = true;
    const ready = await world.summaries.prepare(PATH, new AbortController().signal);
    if (!ready.ok) throw new Error(ready.reason);
    const running = world.summaries.summarize(ready.prepared, new AbortController().signal);
    await model.stalled;

    // A change that takes nothing back leaves it be.
    world.hive.refresh();
    expect(model.asked?.aborted).toBe(false);
    turn(world);
    expect(model.asked?.aborted).toBe(true);
    expect(await running).toEqual({ ok: false, reason });
    expect(model.closed).toBe(true);
  });
});
