import { app, clipboard, shell } from 'electron';
import type { HistoryEntry } from '@shared/cards';
import { failureFromWindow } from '@shared/failure';
import type { ConfirmResult, VoiceModelState } from '@shared/ipc/types';
import type { ModelProgress } from '@shared/models';
import type { SettingsPatch } from '@shared/settings';
import { StoreLockedError } from '@shared/storeLocked';
import { parseSafeExternalUrl } from '@shared/url';
import type { AppContext } from '../context';
import { cancelledTotal } from '../guardian/stopReport';
import { isAllowedUserPath } from '../pathGuard';
import { ExitCopyLeftError } from '../services/jsonStore';
import { displayUnderCursor } from '../windows/assistantController';
import { toVoiceModelState } from './modelState';
import type { IpcRouter } from './router';

const MIC_PRIVACY_URI = 'ms-settings:privacy-microphone';

/** Said to the page when a setting that restricts could not be written to the disk. Nothing of the setting or of the disk is in it. */
export const NOT_SAVED =
  'Beekeeper could not save that setting to your disk. It is changed for now, and it may go back when Beekeeper is started again. Try again in a moment.';

/** Said to the page when what it asked to clear is in a file that another program has open, which cannot be read: nothing of it was deleted. Nothing of the file is in it. */
const NOT_CLEARED =
  'Beekeeper could not clear that: the file that holds it is in use by another program, so nothing was deleted. Try again in a moment.';
const NOT_DELETED =
  'Beekeeper could not delete that: the file that holds it is in use by another program, so nothing was deleted. Try again in a moment.';

/** Said to the page when the history was cleared but the file on this PC does not hold that yet (a write that failed is tried again by Beekeeper): what was cleared may come back if Beekeeper closes now. */
const CLEARED_NOT_SAVED =
  'Your history was cleared, but the file on this PC has not been updated yet, so what was cleared may come back if Beekeeper closes now. Beekeeper tries again by itself; press Clear again to check.';

/**
 * Makes a clear that was refused because the file that holds what is to be cleared cannot be read (a program has it open) an error that says that nothing was deleted: the page shows the
 * words of an error, and what it is told is "cleared" only when it was (c-cor aa44e55 F6).
 */
function clearing<T>(clear: () => T, refused = NOT_CLEARED): T {
  try {
    return clear();
  } catch (error) {
    if (error instanceof StoreLockedError) throw new Error(refused);
    throw error;
  }
}

/**
 * A clear or a delete of the history that makes the program forget what it holds in memory of the conversation too, whenever the rows were taken out: also when it is told that a copy that the end
 * of the program left could not be taken away (the rows are gone then, and what the page is told says so). Not when the file could not be read: nothing was deleted then, and nothing is forgotten (ME-03).
 */
function forgettingToo<T>(forget: () => void, take: () => T): T {
  let result: T;
  try {
    result = take();
  } catch (error) {
    if (error instanceof ExitCopyLeftError) forget();
    throw error;
  }
  forget();
  return result;
}

/**
 * Whether a change is of what restricts what Beekeeper may keep or do: the memory, the workflows, the doctor (it records and watches the PC), the everyday tools (the clipboard history keeps what the
 * user copies), Guardian, the privacy settings, "keep questions on this PC", a live conversation or the microphone turned off, the bees that the user made (one that is turned off, or has tools taken away, must not come back with them), the
 * reading of pages and of the project folder, the changes of it, the plug-ins and the Guardian Bee. A change of these that does not reach the disk is a protection that comes back off, or a memory, a workflow, a history, a watch of the PC or a reading that
 * comes back on.
 */
function restricts(patch: SettingsPatch): boolean {
  return (
    patch.memory !== undefined ||
    patch.workflows !== undefined ||
    patch.doctor !== undefined ||
    patch.tools !== undefined ||
    patch.guardian !== undefined ||
    patch.privacy !== undefined ||
    patch.ai?.localOnly !== undefined ||
    patch.ai?.customBees !== undefined ||
    patch.ai?.agentReadPages !== undefined ||
    patch.ai?.agentDeveloper !== undefined ||
    patch.ai?.agentDeveloperEdits !== undefined ||
    patch.ai?.developerFolder !== undefined ||
    patch.ai?.developerTestCommand !== undefined ||
    patch.ai?.agentPlugins !== undefined ||
    patch.ai?.guardianReview !== undefined ||
    patch.ai?.guardianReviewRequired !== undefined ||
    patch.voice?.liveConversation === false ||
    patch.voice?.microphoneAllowed === false
  );
}

/** Handlers for app basics, settings, windows, hotkeys, the assistant bar, voice model and updates. */
export function registerCoreHandlers(router: IpcRouter, ctx: AppContext): void {
  const { logger } = ctx;
  let lastProgress: ModelProgress | null = null;

  const modelState = (): VoiceModelState => toVoiceModelState(ctx.models.getStatus(), lastProgress);

  ctx.models.onProgress((progress) => {
    lastProgress = progress;
    ctx.windows.broadcast('voice:modelProgress', modelState());
  });

  // ---- app ----------------------------------------------------------------------------------
  // The router leaves out of this what the window may not be told: userDataPath is for the settings window alone.
  router.handle('app:info', (_input, { role }) => {
    // How the interface looks is asked of one place, so that what this window is told is what the events after it follow (`Appearance`).
    const look = ctx.appearance.current();
    return {
      name: 'Beekeeper',
      version: app.getVersion(),
      platform: process.platform,
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      isPackaged: ctx.packaged,
      isDev: ctx.dev,
      portable: ctx.portable,
      material: ctx.windows.materialFor(role),
      theme: look.theme,
      accent: look.accent,
      appearanceSeq: look.seq,
      role,
      osBuild: ctx.windows.osBuild,
      userDataPath: ctx.paths.userData,
    };
  });

  // A window tells the log what kind of failure it had (`failureForLog`) or a text of its own code, and never a stack (it begins with
  // the message of the error, which can hold a name, a word or a path): the schema has no place for one, so one that is sent is dropped.
  // The text of a failure is read as one by the program (`failureFromWindow`: its name, its fields and none of its places), and any other text
  // is handed to the log as it came, to be kept as any text is: a text is never taken for the text of a failure because of its shape.
  router.handle('app:log', ({ level, scope, message }) => {
    const scoped = logger.scope(`renderer:${scope}`);
    scoped[level](failureFromWindow(message) ?? message);
  });

  router.handle('app:openExternal', async ({ url }) => {
    const safe = parseSafeExternalUrl(url);
    if (!safe) return false;
    await shell.openExternal(safe.href);
    return true;
  });

  router.handle('app:copyText', async ({ text }) => {
    await clipboard.writeText(text);
  });

  router.handle('os:openMicSettings', async () => {
    await shell.openExternal(MIC_PRIVACY_URI);
    return true;
  });

  // ---- settings & hotkeys -------------------------------------------------------------------
  // The router answers each window with the part of the view that it is given (see settingsViewFor.ts).
  router.handle('settings:get', () => ctx.settingsView());
  router.handle('settings:update', async (patch) => {
    ctx.settings.update(patch);
    // What turns something off is on disk before the page is told (the settings are written a moment after a change, and a write that fails
    // or a crash in that moment would bring back, at the next start, a memory that was turned off, or a protection that was turned on). When it
    // could not be written the page is told so: the setting holds for this session, which is the safe way for a switch that restricts, and
    // the change is written again by itself when the disk takes it.
    if (restricts(patch) && !(await ctx.settings.flush())) throw new Error(NOT_SAVED);
    return ctx.settingsView();
  });
  router.handle('hotkeys:status', () => ctx.hotkeys.status());
  router.handle('hotkeys:set', ({ id, accelerator }) => {
    const result = ctx.hotkeys.set(id, accelerator);
    if (result.ok) ctx.tray.refresh();
    return result;
  });

  // ---- windows ------------------------------------------------------------------------------
  router.handle('window:openSettings', ({ section }) => {
    ctx.openers.openSettings(section);
  });
  router.handle('window:openOnboarding', () => {
    ctx.openers.openOnboarding();
  });
  router.handle('window:closeSelf', (_input, { role }) => {
    if (role === 'settings' || role === 'onboarding' || role === 'circle') ctx.openers.close(role);
  });
  router.handle('window:fullScreen', ({ on }) => ({ fullScreen: ctx.openers.fullScreen(on) }));
  router.handle('onboarding:finish', () => {
    ctx.settings.update({ onboarding: { completed: true } });
    ctx.openers.close('onboarding');
    ctx.assistant.show({ listen: false, source: 'api' });
  });

  // ---- assistant bar ------------------------------------------------------------------------
  router.handle('assistant:submit', ({ text, source }) =>
    ctx.assistantService.submit(text, source),
  );

  router.handle('assistant:readsAsStop', ({ text }) => ctx.assistantService.readsAsStop(text));
  router.handle('assistant:awaitsAnswer', () => ctx.assistantService.awaitsAnswer());

  router.handle('assistant:confirm', async ({ confirmId }): Promise<ConfirmResult> => {
    return ctx.confirmations.confirm(confirmId);
  });

  router.handle('assistant:cancelPending', ({ confirmId }) => {
    if (confirmId) return { cancelled: ctx.confirmations.cancel(confirmId) ? 1 : 0 };
    const result = ctx.stop.trigger('ui');
    // What the stop could not end is told in a notice, as for Esc and "stop": a card of the bar would be gone with the next request.
    ctx.assistantService.tellOfIncompleteStop(result);
    return { cancelled: cancelledTotal(result) };
  });

  router.handle('assistant:cardAction', async ({ action }) => {
    switch (action.type) {
      case 'url': {
        const safe = parseSafeExternalUrl(action.url);
        if (!safe) return false;
        await shell.openExternal(safe.href);
        return true;
      }
      case 'path': {
        if (!isAllowedUserPath(action.path, [ctx.paths.picturesDir, ctx.paths.logsDir])) {
          logger.warn('Refused to open a path outside Beekeeper folders');
          return false;
        }
        if (action.mode === 'reveal') {
          shell.showItemInFolder(action.path);
          return true;
        }
        return (await shell.openPath(action.path)) === '';
      }
      case 'command':
        // Commands are submitted by the renderer through assistant:submit.
        return false;
    }
  });

  router.handle('assistant:setPinned', ({ pinned }) => {
    ctx.assistant.setPinned(pinned);
  });
  router.handle('assistant:setSpeaking', ({ speaking }) => {
    ctx.speech.set(speaking);
  });
  router.handle('assistant:close', ({ reason }) => {
    // Esc is the user's "stop": it ends whatever is still running for them, then closes the bar. What it could not end (a change of the memory that had begun) is told in a notice, for the bar is closing.
    if (reason === 'escape') ctx.assistantService.tellOfIncompleteStop(ctx.stop.trigger('esc'));
    ctx.assistant.hide(reason === 'escape' ? 'escape' : 'api');
  });
  router.handle('assistant:hidden', () => {
    ctx.assistant.acknowledgeHidden();
  });

  router.handle('assistant:history', ({ query, limit }) => {
    const entries: HistoryEntry[] = ctx.history.list(query, limit);
    return { entries, total: ctx.history.list(undefined, 1000).length };
  });
  // How the tasks went (numbers, no words) is history as well, and goes with it: after the history, which is the one that can be refused, so that a clear that says that nothing was deleted deleted none of it.
  // When the rows were taken out and a copy that the end of the program left could not be (`ExitCopyLeftError`), the history is cleared as far as the user can tell, and so are the tasks: they are forgotten and the error is told.
  // The bar is told that the saved requests changed (it may be open, pinned, on its History, while the clear is made in Settings), and the dashboard of Settings, which lists the newest; and the clear is told as made only when the file holds it.
  const requestsChanged = (): void => {
    ctx.windows.send('assistant', 'assistant:historyChanged', null);
    ctx.windows.send('settings', 'assistant:historyChanged', null);
  };
  router.handle('assistant:clearHistory', async () => {
    const cleared = forgettingToo(
      () => {
        ctx.assistantService.forgetConversation();
        requestsChanged();
      },
      () =>
        clearing(() => {
          let count: number;
          try {
            count = ctx.history.clear();
          } catch (error) {
            if (error instanceof ExitCopyLeftError) ctx.hiveActivity.clear();
            throw error;
          }
          return count + ctx.hiveActivity.clear();
        }),
    );
    if (!(await ctx.history.flush())) throw new Error(CLEARED_NOT_SAVED);
    return cleared;
  });
  router.handle('assistant:deleteHistory', async ({ ids }) => {
    const removed = forgettingToo(
      () => {
        ctx.assistantService.forgetHistory(ids);
        requestsChanged();
      },
      () => clearing(() => ctx.history.remove(ids), NOT_DELETED),
    );
    // It is said to be deleted when the file says so: a write that failed is tried again by the store, and the page does not claim a deletion until then.
    return { removed, saved: await ctx.history.flush() };
  });
  router.handle('assistant:recall', ({ offset }) => ctx.history.recall(offset));
  router.handle('assistant:timers', () => ctx.timers.list());
  router.handle('assistant:cancelTimer', ({ id }) => ctx.timers.cancel(id));
  router.handle('assistant:stopStream', ({ cardId }) => {
    // The Stop button of an answer card names its card: it ends that answer, and not a newer one that replaced it.
    ctx.assistantService.cancelStreams(cardId);
  });

  router.handle('glow:set', ({ active }) => {
    // On the screen of the bar that listens, which a follow-up may hear while the pointer works on another one.
    if (active) ctx.edgeGlow.show(ctx.assistant.display() ?? displayUnderCursor());
    else ctx.edgeGlow.hide();
  });

  // ---- voice model --------------------------------------------------------------------------
  router.handle('voice:modelStatus', () => modelState());
  router.handle('voice:modelEnsure', () => {
    // A fresh run must not replay the previous run's (cancelled or failed) progress.
    lastProgress = null;
    void ctx.models.ensure();
    return modelState();
  });
  router.handle('voice:modelCancel', () => {
    ctx.models.cancel();
    return modelState();
  });
  router.handle('voice:modelRemove', async () => {
    await ctx.models.remove();
    lastProgress = null;
    // Removing the model must also stop the wake-word worker that depends on it.
    ctx.wake.evaluate();
    return modelState();
  });
  router.handle('voice:micActive', ({ active }) => {
    ctx.trayState.setMicActive(active, 'window');
  });
  router.handle('voice:wakeDetected', ({ phrase }) => {
    // Which phrase was heard: a wake that was heard for a phrase that has been changed since does not open the bar.
    ctx.wake.handleDetected({ phrase });
  });
  router.handle('voice:workerStatus', ({ state, message }) => {
    ctx.wake.handleStatus({ state, ...(message ? { message } : {}) });
  });

  // ---- privacy, maintenance, updates ---------------------------------------------------------
  router.handle('privacy:clearNotes', () => clearing(() => ctx.notes.clear()));
  router.handle('privacy:openLogs', async () => {
    await shell.openPath(ctx.paths.logsDir);
  });
  router.handle('updates:check', () => ctx.updates.check(true));
  router.handle('updates:install', () => {
    ctx.updates.install();
  });
  router.handle('updates:state', () => ctx.updates.getState());
}
