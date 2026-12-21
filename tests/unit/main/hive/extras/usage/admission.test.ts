import { describe, expect, it, vi } from 'vitest';
import { emptyLearned, type LearnedFile } from '@shared/hive/extras/learned';
import { openAppCommand } from '@main/commands/apps-web/open-app';
import { LearnedService } from '@main/hive/extras/learned/service';
import { learnedCodec } from '@main/hive/extras/learned/codec';
import { SealedFile } from '@main/hive/extras/sealed/file';
import { SealedStore } from '@main/hive/extras/sealed/store';
import { UsageCounters } from '@main/hive/extras/usage/service';
import type { AppMatch } from '@main/system/types';
import { createFakeLogger } from '../../../commands/helpers';
import { createHarness } from '../../../commands/apps-web/support';
import { Draws, FakeCipher, FakeFiles, flush, gate } from '../support/fakes';

// What is counted is begun when the request is admitted, before the apps are looked for (c-adv F1): the real counters over the real sealed store, and a lookup of the apps that waits while the
// private session ends, the switch is turned or the user forgets (the lookup of a cold start takes seconds).

const NOTEPAD: AppMatch = {
  app: { key: 'notepad', name: 'Notepad', kind: 'shortcut', target: 'C:\\Start\\Notepad.lnk' },
  score: 1,
};

function world() {
  const mode = { enabled: true, isPrivate: false };
  const store = new SealedStore<LearnedFile>({
    file: new SealedFile({
      codec: learnedCodec,
      files: new FakeFiles(),
      cipher: new FakeCipher(),
      random: new Draws(5).random,
    }),
    empty: emptyLearned,
    enabled: () => mode.enabled,
    isPrivate: () => mode.isPrivate,
  });
  const usage = new UsageCounters({ store, places: () => [], logger: createFakeLogger() });
  const service = new LearnedService(store);
  const settle = async (): Promise<void> => {
    await store.idle();
    await flush();
  };
  return { mode, store, usage, service, settle };
}

describe('open-app: what is counted is begun when the request is admitted', () => {
  it('counts an app that is opened when nothing came between the request and the opening', async () => {
    const { usage, store, settle } = world();
    const h = createHarness({
      system: {
        findApps: () => Promise.resolve([NOTEPAD]),
        launchApp: vi.fn(() => Promise.resolve()),
      },
    });
    h.ctx.services.usage = usage;
    await openAppCommand.run({ query: 'notepad' }, h.ctx);
    await settle();
    expect(store.view().value.apps).toMatchObject([{ key: 'notepad', count: 1 }]);
  });

  it.each(['private', 'off', 'forget'] as const)(
    'does not count a request that was already looking for its app when %s happened',
    async (edge) => {
      const { mode, store, usage, service, settle } = world();
      // Something is counted already, so that a forget has something to forget.
      usage.appOpened(usage.begin(), { key: 'edge', name: 'Edge', kind: 'shortcut' });
      await settle();

      const lookup = gate();
      if (edge === 'private') mode.isPrivate = true;
      if (edge === 'off') mode.enabled = false;
      const launchApp = vi.fn(() => Promise.resolve());
      const h = createHarness({
        system: {
          findApps: async () => {
            await lookup.promise;
            return [NOTEPAD];
          },
          launchApp,
        },
      });
      h.ctx.services.usage = usage;
      const running = openAppCommand.run({ query: 'notepad' }, h.ctx);
      await flush();
      expect(h.system.findApps).toHaveBeenCalledTimes(1);
      if (edge === 'forget') {
        expect(await service.forget('usage')).toEqual({ ok: true });
      } else {
        // The private session ends, or the switch is turned on, while the apps are looked for.
        mode.isPrivate = false;
        mode.enabled = true;
        store.modeChanged();
      }
      lookup.open();
      await running;
      await settle();
      expect(launchApp).toHaveBeenCalledTimes(1);
      expect(store.view().value.apps.map((one) => one.key)).toEqual(
        edge === 'forget' ? [] : ['edge'],
      );
    },
  );

  it('does not count a step of a task, whatever happens', async () => {
    const { usage, store, settle } = world();
    const h = createHarness({
      system: {
        findApps: () => Promise.resolve([NOTEPAD]),
        launchApp: vi.fn(() => Promise.resolve()),
      },
    });
    h.ctx.services.usage = usage;
    h.ctx.beforeHandoff = () => Promise.resolve(true);
    await openAppCommand.run({ query: 'notepad' }, h.ctx);
    await settle();
    expect(store.view().value.apps).toEqual([]);
  });
});
