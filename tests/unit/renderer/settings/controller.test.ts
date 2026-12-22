import { waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { useToastStore } from '@renderer/components/Toast';
import { SettingsController } from '@renderer/settings/controller';
import { applyPatch } from '@renderer/settings/lib/patch';
import { createSettingsStore } from '@renderer/settings/store';
import {
  asPatch,
  clearToasts,
  createFakeBridge,
  gate,
  makeEngine,
  makeInfo,
  makeModel,
  makeSpeech,
  makeView,
  startController,
} from './support';

afterEach(() => {
  clearToasts();
  document.documentElement.removeAttribute('data-theme');
});

describe('loading', () => {
  it('loads settings, app info, hotkey status, voice model and update state', async () => {
    const h = await startController({
      info: makeInfo({ theme: 'light' }),
      model: makeModel({ state: 'missing' }),
    });
    await waitFor(() => expect(h.controller.store.getState().model?.state).toBe('missing'));
    await waitFor(() => expect(h.controller.store.getState().hotkeys).not.toBeNull());

    const state = h.controller.store.getState();
    expect(state.view?.general.theme).toBe('system');
    expect(state.info?.version).toBe('1.0.0');
    expect(state.updates.status).toBe('idle');
    expect(document.documentElement.dataset['theme']).toBe('light');
    h.stop();
  });

  it('reports a failed load with a friendly message and recovers on retry', async () => {
    let healthy = false;
    const fake = createFakeBridge({
      'settings:get': () => {
        if (!healthy)
          throw new Error("Error invoking remote method 'settings:get': Error: disk is full");
        return makeView();
      },
      'app:info': () => makeInfo(),
      'hotkeys:status': () => ({
        assistant: { accelerator: 'Ctrl+Shift+Space', registered: true },
        circle: { accelerator: 'Alt+Shift+C', registered: true },
        capture: { accelerator: 'Alt+Shift+S', registered: true },
        dictation: { accelerator: 'Alt+Shift+D', registered: true },
      }),
      'voice:modelStatus': () => makeModel(),
      'speech:status': () => makeSpeech(),
      'drive:status': () => makeEngine(),
      'updates:state': () => ({ status: 'idle' }),
      'app:log': () => undefined,
    });
    const controller = new SettingsController(fake.bridge, createSettingsStore());
    await controller.load();
    expect(controller.store.getState()).toMatchObject({
      phase: 'error',
      loadError: 'disk is full',
    });
    expect(fake.inputsOf('app:log')).toHaveLength(1);

    healthy = true;
    await controller.load();
    expect(controller.store.getState()).toMatchObject({ phase: 'ready', loadError: null });
  });
});

describe('update (optimistic)', () => {
  it('shows the change at once, sends exactly the minimal patch and reconciles with the answer', async () => {
    const release = gate();
    let main = makeView();
    const h = await startController({
      view: main,
      handlers: {
        'settings:get': () => main,
        'settings:update': async (patch) => {
          await release.promise;
          main = applyPatch(main, asPatch(patch));
          return main;
        },
      },
    });

    const done = h.controller.update({ general: { theme: 'dark' } });
    const before = h.controller.store.getState();
    expect(before.view?.general.theme).toBe('dark');
    expect(before.committed?.general.theme).toBe('system');
    expect(before.inflight).toHaveLength(1);
    expect(h.inputsOf('settings:update')).toEqual([{ general: { theme: 'dark' } }]);

    release.open();
    await expect(done).resolves.toBe(true);
    const after = h.controller.store.getState();
    expect(after.committed?.general.theme).toBe('dark');
    expect(after.inflight).toHaveLength(0);
    h.stop();
  });

  it('sends nothing when the value is already what the window shows', async () => {
    const h = await startController();
    await expect(h.controller.update({ general: { theme: 'system' } })).resolves.toBe(true);
    expect(h.inputsOf('settings:update')).toHaveLength(0);
    h.stop();
  });

  it('rolls back and shows an error toast when the main process rejects the change', async () => {
    const h = await startController({
      handlers: {
        'settings:update': () => {
          throw new Error(
            "Error invoking remote method 'settings:update': Error: Settings file is read-only",
          );
        },
      },
    });

    await expect(h.controller.update({ privacy: { saveHistory: false } })).resolves.toBe(false);

    expect(h.controller.store.getState().view?.privacy.saveHistory).toBe(true);
    expect(h.controller.store.getState().inflight).toHaveLength(0);
    const toast = useToastStore.getState().toasts[0];
    expect(toast).toMatchObject({
      title: 'Could not save that setting',
      message: 'Settings file is read-only',
      tone: 'error',
    });
    expect(h.inputsOf('app:log')).toHaveLength(1);
    h.stop();
  });

  it('keeps other in-flight changes when one of them is rejected', async () => {
    const first = gate();
    const second = gate();
    let main = makeView();
    const h = await startController({
      view: main,
      handlers: {
        'settings:get': () => main,
        'settings:update': async (input) => {
          const patch = asPatch(input);
          if (patch.voice) {
            await first.promise;
            throw new Error('Rejected');
          }
          await second.promise;
          main = applyPatch(main, patch);
          return main;
        },
      },
    });

    const a = h.controller.update({ voice: { earcons: false } });
    const b = h.controller.update({ general: { units: 'imperial' } });
    expect(h.controller.store.getState().view).toMatchObject({
      voice: { earcons: false },
      general: { units: 'imperial' },
    });

    first.open();
    await expect(a).resolves.toBe(false);
    expect(h.controller.store.getState().view).toMatchObject({
      voice: { earcons: true },
      general: { units: 'imperial' },
    });

    second.open();
    await expect(b).resolves.toBe(true);
    expect(h.controller.store.getState().committed?.general.units).toBe('imperial');
    h.stop();
  });

  it('keeps in-flight changes on top of settings:changed events', async () => {
    const release = gate();
    const h = await startController({
      handlers: {
        'settings:update': async () => {
          await release.promise;
          return makeView();
        },
      },
    });

    const pending = h.controller.update({ voice: { earcons: false } });
    h.emit(
      'settings:changed',
      makeView((view) => {
        view.general.units = 'imperial';
      }),
    );
    expect(h.controller.store.getState().view).toMatchObject({
      general: { units: 'imperial' },
      voice: { earcons: false },
    });
    release.open();
    await pending;
    h.stop();
  });

  it('flush() waits until every change was confirmed', async () => {
    const release = gate();
    const h = await startController({
      handlers: {
        'settings:update': async () => {
          await release.promise;
          return makeView();
        },
      },
    });
    void h.controller.update({ general: { units: 'imperial' } });

    let flushed = false;
    const flushing = h.controller.flush().then(() => {
      flushed = true;
    });
    await Promise.resolve();
    expect(flushed).toBe(false);
    release.open();
    await flushing;
    expect(flushed).toBe(true);
    h.stop();
  });

  it('re-reads the resolved theme after the theme setting changed', async () => {
    let dark = true;
    const h = await startController({
      handlers: { 'app:info': () => makeInfo({ theme: dark ? 'dark' : 'light' }) },
    });
    expect(document.documentElement.dataset['theme']).toBe('dark');
    dark = false;
    await h.controller.update({ general: { theme: 'light' } });
    await waitFor(() => expect(document.documentElement.dataset['theme']).toBe('light'));
    h.stop();
  });
});

describe('save (a change that holds for now when the disk did not take it)', () => {
  const NOT_SAVED =
    'Beekeeper could not save that setting to your disk. It is changed for now, and it may go back when Beekeeper is started again. Try again in a moment.';
  const REFUSED = `Error invoking remote method 'settings:update': Error: ${NOT_SAVED}`;

  /** A main process that applies a change and then fails to write it, as it does for the settings that restrict. */
  function applyingThenFailing(initial = makeView()) {
    const main = { view: initial };
    return {
      main,
      handlers: {
        'settings:get': () => main.view,
        'settings:update': (patch: unknown) => {
          main.view = applyPatch(main.view, asPatch(patch));
          throw new Error(REFUSED);
        },
      },
    };
  }

  it('shows the change at once, sends the minimal patch, and says that it was saved when the main process answers', async () => {
    const release = gate();
    let main = makeView();
    const h = await startController({
      view: main,
      handlers: {
        'settings:get': () => main,
        'settings:update': async (patch) => {
          await release.promise;
          main = applyPatch(main, asPatch(patch));
          return main;
        },
      },
    });

    const done = h.controller.save({ memory: { enabled: true } });
    expect(h.controller.store.getState().view?.memory.enabled).toBe(true);
    expect(h.controller.store.getState().committed?.memory.enabled).toBe(false);
    expect(h.inputsOf('settings:update')).toEqual([{ memory: { enabled: true } }]);

    release.open();
    await expect(done).resolves.toEqual({ saved: true });
    expect(h.controller.store.getState().committed?.memory.enabled).toBe(true);
    expect(h.controller.store.getState().inflight).toHaveLength(0);
    expect(h.inputsOf('settings:get')).toHaveLength(1);
    expect(useToastStore.getState().toasts).toHaveLength(0);
    h.stop();
  });

  it('sends nothing when the value is already what the window shows', async () => {
    const h = await startController();
    await expect(h.controller.save({ memory: { enabled: false } })).resolves.toEqual({
      saved: true,
    });
    expect(h.inputsOf('settings:update')).toHaveLength(0);
    h.stop();
  });

  it('sends a change that the window already shows when it is asked to send it again: the main process has it in memory, and only a write that it confirms makes it safe', async () => {
    let refuse = true;
    let main = makeView();
    const h = await startController({
      view: main,
      handlers: {
        'settings:get': () => main,
        'settings:update': (patch) => {
          main = applyPatch(main, asPatch(patch));
          if (refuse) throw new Error(REFUSED);
          return main;
        },
      },
    });
    await expect(h.controller.save({ memory: { enabled: true } })).resolves.toEqual({
      saved: false,
      message: NOT_SAVED,
    });

    // Asked as before it is not sent: the window shows the change and says that it was saved.
    await expect(h.controller.save({ memory: { enabled: true } })).resolves.toEqual({
      saved: true,
    });
    expect(h.inputsOf('settings:update')).toHaveLength(1);

    // Asked to send it again it goes to the main process, which says that the disk still does not take it...
    await expect(
      h.controller.save({ memory: { enabled: true } }, { again: true }),
    ).resolves.toEqual({
      saved: false,
      message: NOT_SAVED,
    });
    expect(h.inputsOf('settings:update')).toHaveLength(2);
    expect(h.controller.store.getState().saveFailures['memory.enabled']).toBe(NOT_SAVED);

    // ...and, once the disk takes it, says that it was saved and the words of the refusal are gone.
    refuse = false;
    await expect(
      h.controller.save({ memory: { enabled: true } }, { again: true }),
    ).resolves.toEqual({
      saved: true,
    });
    expect(h.inputsOf('settings:update')).toHaveLength(3);
    expect(h.controller.store.getState().saveFailures['memory.enabled']).toBeUndefined();
    h.stop();
  });

  it('keeps the change that the main process applied when the disk did not take it, and gives back its words, with no toast', async () => {
    const held = applyingThenFailing();
    const h = await startController({ view: held.main.view, handlers: held.handlers });

    const result = await h.controller.save({ memory: { enabled: true } });

    expect(result).toEqual({ saved: false, message: NOT_SAVED });
    const state = h.controller.store.getState();
    expect(state.view?.memory.enabled).toBe(true);
    expect(state.committed?.memory.enabled).toBe(true);
    expect(state.inflight).toHaveLength(0);
    expect(useToastStore.getState().toasts).toHaveLength(0);
    h.stop();
  });

  it('shows the change all the while that the main process is asked what it has, and logs the kind of the failure and not its words', async () => {
    const release = gate();
    const held = applyingThenFailing();
    let reads = 0;
    const h = await startController({
      view: held.main.view,
      handlers: {
        ...held.handlers,
        'settings:get': async () => {
          reads += 1;
          if (reads > 1) await release.promise;
          return held.main.view;
        },
      },
    });

    const saving = h.controller.save({ memory: { enabled: true } });
    await waitFor(() => expect(reads).toBe(2));
    expect(h.controller.store.getState().view?.memory.enabled).toBe(true);

    release.open();
    await expect(saving).resolves.toMatchObject({ saved: false });
    await waitFor(() => expect(h.inputsOf('app:log')).toHaveLength(1));
    expect(JSON.stringify(h.inputsOf('app:log'))).not.toContain('your disk');
    h.stop();
  });

  it('shows what the main process has when the change was not applied, and still gives the words of the refusal', async () => {
    const h = await startController({
      handlers: {
        'settings:update': () => {
          throw new Error("Error invoking remote method 'settings:update': Error: Forbidden");
        },
      },
    });

    const result = await h.controller.save({ memory: { enabled: true } });

    expect(h.controller.store.getState().view?.memory.enabled).toBe(false);
    expect(result).toEqual({
      saved: false,
      message:
        'Beekeeper could not save that setting. Look at the switch for what it is now, and try again in a moment.',
    });
    h.stop();
  });

  it('takes the change back when the main process cannot be asked what it has', async () => {
    const held = applyingThenFailing();
    let reads = 0;
    const h = await startController({
      view: held.main.view,
      handlers: {
        ...held.handlers,
        'settings:get': () => {
          reads += 1;
          if (reads > 1) throw new Error('Error: no answer');
          return held.main.view;
        },
      },
    });

    const result = await h.controller.save({ memory: { enabled: true } });

    expect(result).toEqual({ saved: false, message: NOT_SAVED });
    expect(h.controller.store.getState().view?.memory.enabled).toBe(false);
    expect(h.controller.store.getState().inflight).toHaveLength(0);
    h.stop();
  });

  it('keeps the other changes that are still on their way, whatever happens to this one', async () => {
    const other = gate();
    const held = applyingThenFailing();
    const h = await startController({
      view: held.main.view,
      handlers: {
        ...held.handlers,
        'settings:update': async (input) => {
          const patch = asPatch(input);
          if (patch.voice) {
            await other.promise;
            held.main.view = applyPatch(held.main.view, patch);
            return held.main.view;
          }
          return held.handlers['settings:update'](input);
        },
      },
    });

    const pending = h.controller.update({ voice: { earcons: false } });
    await h.controller.save({ memory: { enabled: true } });
    expect(h.controller.store.getState().view).toMatchObject({
      voice: { earcons: false },
      memory: { enabled: true },
    });

    other.open();
    await expect(pending).resolves.toBe(true);
    h.stop();
  });

  it('is waited for by flush(), up to the moment that the window shows what the main process has', async () => {
    const release = gate();
    const held = applyingThenFailing();
    let reads = 0;
    const h = await startController({
      view: held.main.view,
      handlers: {
        ...held.handlers,
        'settings:get': async () => {
          reads += 1;
          if (reads > 1) await release.promise;
          return held.main.view;
        },
      },
    });
    void h.controller.save({ memory: { enabled: true } });
    await waitFor(() => expect(reads).toBe(2));

    let flushed = false;
    const flushing = h.controller.flush().then(() => {
      flushed = true;
    });
    await Promise.resolve();
    expect(flushed).toBe(false);

    release.open();
    await flushing;
    expect(flushed).toBe(true);
    expect(h.controller.store.getState().inflight).toHaveLength(0);
    h.stop();
  });

  describe('the words of a change that was not saved', () => {
    const PAGE_TITLE = 'Could not save a change on the Memory page';

    /** A main process that fails the changes of its first `failing` calls (after applying them) and holds the calls after them on `release`. */
    function failingFirst(failing: number, release = gate()) {
      const held = applyingThenFailing();
      let calls = 0;
      const handlers = {
        ...held.handlers,
        'settings:update': async (input: unknown) => {
          calls += 1;
          if (calls <= failing) return held.handlers['settings:update'](input);
          await release.promise;
          held.main.view = applyPatch(held.main.view, asPatch(input));
          return held.main.view;
        },
      };
      return { held, handlers, release };
    }

    /** A main process that holds the one call on `release`, and then applies the change and fails to save it. */
    function failingLate(release: ReturnType<typeof gate>) {
      const held = applyingThenFailing();
      const handlers = {
        ...held.handlers,
        'settings:update': async (input: unknown) => {
          await release.promise;
          return held.handlers['settings:update'](input);
        },
      };
      return { held, handlers };
    }

    it('are kept by the setting that the change was about, and there are none for a change that was saved', async () => {
      const held = applyingThenFailing();
      const h = await startController({ view: held.main.view, handlers: held.handlers });
      expect(h.controller.store.getState().saveFailures).toEqual({});

      await h.controller.save({ memory: { enabled: true } });

      expect(h.controller.store.getState().saveFailures).toEqual({ 'memory.enabled': NOT_SAVED });
      h.stop();

      const saved = await startController();
      await saved.controller.save({ memory: { enabled: true } });
      expect(saved.controller.store.getState().saveFailures).toEqual({});
      saved.stop();
    });

    it('are taken away as soon as that setting is changed again, and those of other settings stay', async () => {
      const { held, handlers, release } = failingFirst(2);
      const h = await startController({ view: held.main.view, handlers });
      await h.controller.save({ memory: { enabled: true } });
      await h.controller.save({ memory: { useWithCloud: true } });
      expect(h.controller.store.getState().saveFailures).toEqual({
        'memory.enabled': NOT_SAVED,
        'memory.useWithCloud': NOT_SAVED,
      });

      const again = h.controller.save({ memory: { enabled: false } });
      expect(h.controller.store.getState().saveFailures).toEqual({
        'memory.useWithCloud': NOT_SAVED,
      });

      release.open();
      await expect(again).resolves.toEqual({ saved: true });
      expect(h.controller.store.getState().saveFailures).toEqual({
        'memory.useWithCloud': NOT_SAVED,
      });
      h.stop();
    });

    it('are taken away by a change of that setting through update as well', async () => {
      const { held, handlers, release } = failingFirst(1);
      const h = await startController({ view: held.main.view, handlers });
      await h.controller.save({ memory: { enabled: true } });
      expect(h.controller.store.getState().saveFailures).toEqual({ 'memory.enabled': NOT_SAVED });

      const again = h.controller.update({ memory: { enabled: false } });
      expect(h.controller.store.getState().saveFailures).toEqual({});

      release.open();
      await expect(again).resolves.toBe(true);
      expect(h.controller.store.getState().saveFailures).toEqual({});
      h.stop();
    });

    it('of a change that a later change of the same setting overtook are not kept, and not said in a toast either', async () => {
      const held = applyingThenFailing();
      const release = gate();
      let calls = 0;
      let reads = 0;
      const h = await startController({
        section: 'memory',
        view: held.main.view,
        handlers: {
          'settings:get': async () => {
            reads += 1;
            if (reads === 2) await release.promise;
            return held.main.view;
          },
          'settings:update': (input) => {
            calls += 1;
            if (calls === 1) return held.handlers['settings:update'](input);
            held.main.view = applyPatch(held.main.view, asPatch(input));
            return held.main.view;
          },
        },
      });

      const first = h.controller.save({ memory: { enabled: true } });
      await waitFor(() => expect(reads).toBe(2));
      h.controller.navigate('privacy');
      await h.controller.save({ memory: { enabled: false } });
      release.open();

      await expect(first).resolves.toMatchObject({ saved: false });
      expect(h.controller.store.getState().saveFailures).toEqual({});
      expect(useToastStore.getState().toasts).toHaveLength(0);
      expect(h.controller.store.getState().view?.memory.enabled).toBe(false);
      h.stop();
    });

    it('are said once in a toast that names the page, and stay for the page, when another page is open at the moment that the change fails', async () => {
      const release = gate();
      const { held, handlers } = failingLate(release);
      const h = await startController({ section: 'memory', view: held.main.view, handlers });

      const saving = h.controller.save({ memory: { enabled: true } });
      h.controller.navigate('privacy');
      expect(useToastStore.getState().toasts).toHaveLength(0);
      release.open();
      await saving;

      expect(useToastStore.getState().toasts).toMatchObject([
        { title: PAGE_TITLE, message: NOT_SAVED, tone: 'error', durationMs: 0 },
      ]);
      expect(h.controller.store.getState().saveFailures).toEqual({ 'memory.enabled': NOT_SAVED });
      expect(h.controller.store.getState().view?.memory.enabled).toBe(true);

      h.controller.navigate('memory');
      h.controller.navigate('privacy');
      expect(useToastStore.getState().toasts).toHaveLength(1);
      h.stop();
    });

    it('are not said in a toast while the page that made the change is open, also when the user left it and came back before the change failed', async () => {
      const release = gate();
      const { held, handlers } = failingLate(release);
      const h = await startController({ section: 'memory', view: held.main.view, handlers });

      const saving = h.controller.save({ memory: { enabled: true } });
      h.controller.navigate('privacy');
      h.controller.navigate('memory');
      release.open();
      await saving;

      expect(useToastStore.getState().toasts).toHaveLength(0);
      expect(h.controller.store.getState().saveFailures).toEqual({ 'memory.enabled': NOT_SAVED });
      h.stop();
    });

    it('of a change of two settings are said once', async () => {
      const release = gate();
      const { held, handlers } = failingLate(release);
      const h = await startController({ section: 'memory', view: held.main.view, handlers });

      const saving = h.controller.save({ memory: { enabled: true, useWithCloud: true } });
      h.controller.navigate('privacy');
      release.open();
      await saving;

      expect(h.controller.store.getState().saveFailures).toEqual({
        'memory.enabled': NOT_SAVED,
        'memory.useWithCloud': NOT_SAVED,
      });
      expect(useToastStore.getState().toasts).toHaveLength(1);
      h.stop();
    });
  });
});

describe('what the controller writes to the main-process log', () => {
  // The log stays on the disk, and the message of an error can hold what was typed, a name or a path.
  it('reports a failure as its kind, under the scope of the screen, with no stack and no word of it', async () => {
    const h = await startController({});
    h.controller.report('speech:status', new RangeError('Priya quietly tango'), 'error');
    await waitFor(() => expect(h.inputsOf('app:log')).toHaveLength(1));
    expect(h.inputsOf('app:log')[0]).toEqual({
      level: 'error',
      scope: 'settings:speech:status',
      message: expect.stringMatching(/^RangeError(?: \||$)/) as string,
    });
    expect(JSON.stringify(h.inputsOf('app:log'))).not.toMatch(/Priya|quietly|tango/);
    h.stop();
  });

  it('says only that a failure was not an Error when it was a text', async () => {
    const h = await startController({});
    h.controller.report('window.onerror', 'Priya quietly tango');
    await waitFor(() => expect(h.inputsOf('app:log')).toHaveLength(1));
    expect(h.inputsOf('app:log')[0]).toEqual({
      level: 'warn',
      scope: 'settings:window.onerror',
      message: 'a failure that is not an Error',
    });
    h.stop();
  });
});
