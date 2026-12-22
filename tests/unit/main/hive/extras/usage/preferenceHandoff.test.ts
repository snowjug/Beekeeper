import { describe, expect, it, vi } from 'vitest';
import { emptyLearned, type LearnedFile } from '@shared/hive/extras/learned';
import { silentLogger } from '@shared/logger';
import { watchReadOnly } from '@main/assistant/readOnlyServices';
import { openAppCommand } from '@main/commands/apps-web/open-app';
import { learnedCodec } from '@main/hive/extras/learned/codec';
import { LearnedService } from '@main/hive/extras/learned/service';
import { SealedFile } from '@main/hive/extras/sealed/file';
import { SealedStore } from '@main/hive/extras/sealed/store';
import { UsageCounters } from '@main/hive/extras/usage/service';
import { createAppsApi } from '@main/system/apps';
import { resolveSystemPaths } from '@main/system/exec';
import {
  createFakeLogger,
  createFakeServices,
  createFakeSystem,
  runContext,
} from '../../../commands/helpers';
import { createMemoryFs, fakeExec, fakeRunner } from '../../../system/support';
import { Draws, FakeCipher, FakeFiles, flush, gate } from '../support/fakes';

// The app that the user kept for some words is started without being asked. The whole way from the request to Windows is real here: the command, the guard of read-only mode that stands over the
// services of a command, the adapter that starts programs (with its look at the shortcut, which takes a while), and the counters and the sealed store that say what is kept. What is kept can be
// taken back while the shortcut is looked at (a forget, a "no", the switch of learning, a private session), and none of that may be too late to hold the program back (c-adv 230132 F2).

const NOW = 1_800_000_000_000;
const CODE = { key: 'visual studio code', name: 'Visual Studio Code', kind: 'shortcut' } as const;
const ENV = { APPDATA: 'C:\\Users\\me\\AppData\\Roaming', SystemRoot: 'C:\\Windows' };
const MENU = `${ENV.APPDATA}\\Microsoft\\Windows\\Start Menu\\Programs`;
const CODE_LINK = `${MENU}\\Visual Studio Code.lnk`;

function world() {
  const files = new FakeFiles();
  const mode = { enabled: true, isPrivate: false, readOnly: false };
  const store = new SealedStore<LearnedFile>({
    file: new SealedFile({
      codec: learnedCodec,
      files,
      cipher: new FakeCipher(),
      random: new Draws(3).random,
    }),
    empty: emptyLearned,
    enabled: () => mode.enabled,
    isPrivate: () => mode.isPrivate,
  });
  const service = new LearnedService(store, { now: () => NOW });
  const usage = new UsageCounters({
    store,
    places: () => [],
    logger: createFakeLogger(),
    now: () => NOW,
  });
  const settle = async (): Promise<void> => {
    await store.idle();
    await flush();
  };
  return { files, mode, store, service, usage, settle };
}

/** The apps of the Start menu, as the real adapter finds them, and the program that starts them, which a test can hold while the shortcut is looked at. */
function adapter() {
  const fs = createMemoryFs([CODE_LINK, `${MENU}\\Visual Studio Installer.lnk`]);
  const spawnDetached = vi.fn(() => Promise.resolve());
  const api = createAppsApi({
    fs,
    env: ENV,
    paths: resolveSystemPaths(ENV),
    spawnDetached,
    exec: fakeExec().exec,
    runner: fakeRunner(() => []).runner,
    now: () => NOW,
    sleep: () => Promise.resolve(),
    selfPid: 1234,
    logger: silentLogger,
  });
  const disk = gate();
  const exists = fs.exists.bind(fs);
  fs.exists = async (path: string) => {
    if (path === CODE_LINK) await disk.promise;
    return exists(path);
  };
  return { api, spawnDetached, disk };
}

type Edge = 'unchanged' | 'private' | 'private again' | 'off' | 'forget' | 'stop';

const USE = { op: 'use', subject: 'studio', key: CODE.key, kind: CODE.kind } as const;

/** Visual Studio Code is kept for the words "studio" (counted, then chosen), with the real command over the services of the program. */
async function keptStudio() {
  const w = world();
  for (let n = 0; n < 3; n += 1) w.usage.appOpened(w.usage.begin(), CODE, 'studio');
  await w.settle();
  expect(await w.service.prefer(USE)).toEqual({ ok: true });

  const { api, spawnDetached, disk } = adapter();
  expect(await api.findApps('studio')).toHaveLength(2);
  const launchApp = vi.fn(api.launchApp);
  const services = createFakeServices([], {
    system: createFakeSystem({ findApps: api.findApps, launchApp }),
  });
  services.usage = w.usage;
  // The services as a command is given them in the program: the guard of read-only mode stands over them.
  const watch = watchReadOnly(services, () => w.mode.readOnly);
  const ask = () =>
    openAppCommand.run({ query: 'studio' }, runContext({ services: watch.services }));
  return { w, spawnDetached, disk, launchApp, watch, ask };
}

describe('open-app: what is kept for some words is kept still when the program is handed to Windows', () => {
  it.each<Edge>(['unchanged', 'private', 'private again', 'off', 'forget', 'stop'])(
    'starts the app once when nothing changed, and nothing when it was taken back meanwhile (%s)',
    async (edge) => {
      const { w, spawnDetached, disk, launchApp, watch, ask } = await keptStudio();
      const running = ask();
      await flush();
      // The shortcut is being looked at: the app is kept for the words, and nothing is started yet.
      expect(spawnDetached).not.toHaveBeenCalled();
      expect(launchApp).toHaveBeenCalledTimes(1);

      if (edge === 'forget') {
        expect(await w.service.forget('prefs')).toEqual({ ok: true });
      } else if (edge === 'stop') {
        expect(await w.service.prefer({ ...USE, op: 'decline' })).toEqual({ ok: true });
      } else if (edge === 'private again') {
        // A private session that began and ended while the shortcut was looked at: the mode is as it was, and the request is from before it.
        w.mode.isPrivate = true;
        w.store.modeChanged();
        w.mode.isPrivate = false;
        w.store.modeChanged();
      } else if (edge !== 'unchanged') {
        w.mode.isPrivate = edge === 'private';
        w.mode.enabled = edge !== 'off';
        w.store.modeChanged();
      }
      disk.open();
      const result = await running;
      await w.settle();

      if (edge === 'unchanged') {
        expect(spawnDetached).toHaveBeenCalledTimes(1);
        expect(result.cards[0]).toMatchObject({ title: 'Opening Visual Studio Code' });
        return;
      }
      expect(spawnDetached).not.toHaveBeenCalled();
      // Nothing is started, and the user is asked as they always were when nothing is kept.
      expect(result.cards[0]).toMatchObject({ title: 'Which one did you mean?' });
      expect(watch.refused()).toBe(false);
    },
  );

  it.each([
    ['turned down', 'before', { ...USE, op: 'decline' }],
    ['turned down', 'while', { ...USE, op: 'decline' }],
    ['forgot', 'before', { op: 'forget', id: 'app:studio' }],
  ] as const)(
    'starts nothing that the user %s, for a request made %s the change was being written (c-sec 042130 F1)',
    async (_what, when, change) => {
      const { w, spawnDetached, disk, ask } = await keptStudio();
      const writing = gate();
      w.files.plan('memory.bin', { wait: writing.promise });
      let running = when === 'before' ? ask() : null;
      await flush();
      const changed = w.service.prefer(change);
      await flush();
      running ??= ask();
      await flush();
      disk.open();

      const result = await running;

      expect(spawnDetached).not.toHaveBeenCalled();
      expect(result.cards[0]).toMatchObject({ title: 'Which one did you mean?' });
      writing.open();
      expect(await changed).toEqual({ ok: true });
    },
  );
});
