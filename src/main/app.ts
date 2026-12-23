import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, join } from 'node:path';
import {
  app,
  BrowserWindow,
  clipboard,
  ClipboardItem,
  nativeTheme,
  net,
  powerMonitor,
  safeStorage,
  screen,
  shell,
  type Display,
} from 'electron';
import type { StatusCard } from '@shared/cards';
import { emptyUsageFile, UsageFileSchema, type UsageFile } from '@shared/ai/usage';
import { failureForLog, listed } from '@shared/failure';
import { isGuideOnly, isOffLimits } from '@shared/guardian/policy';
import { changedBees } from '@shared/hive/agents/custom';
import { doctorSwitches } from '@shared/hive/doctor/settings';
import { DESKDIVE_VERSION, engineSpecFor } from '@shared/hive/engine';
import { FOLDER_ROOTS } from '@shared/hive/extras/usage';
import { isTaskFinished, isTaskStatusActive } from '@shared/hive/task';
import type { UpdateState } from '@shared/ipc/types';
import { APP_ID } from '@shared/constants';
import { getModelUrlPath } from '@shared/models';
import { APP_ORIGIN } from '@shared/windows';
import { AiService } from './ai/aiService';
import { AzureOpenAiClient } from './ai/azureOpenAi';
import { createChatRunner } from './ai/chatRunner';
import { envKeyOrigins, forgetKeysWhenAddressesMove, keyOrigins } from './ai/keyBinding';
import { registerLiveHandlers } from './ai/realtime/handlers';
import { createLiveService, liveConsentMoved } from './ai/realtime/live';
import { connectRealtimeSocket } from './ai/realtime/socket';
import { createRegistry } from './ai/registry';
import { UsageMeter } from './ai/usageMeter';
import { wireAppearance } from './appearance';
import { buildSettingsView } from './settingsView';
import { AssistantService, toCommandSettings } from './assistant/assistantService';
import { replacementForSettled } from './assistant/settledCards';
import { SpeechActivity, registerSpeechStop } from './assistant/speechActivity';
import { createUiBridge } from './assistant/uiBridge';
import { createOcrService } from './capture/ocr';
import { resolveOcrAssets } from './capture/ocr-assets';
import { withIdleRelease } from './capture/ocrIdle';
import { createPictureCover } from './capture/coverPicture';
import { createScreenText } from './capture/screenText';
import { CaptureStore } from './capture/store';
import { captureDisplay, loadScreenGrabber, nativeSize, physicalBounds } from './capture/screen';
import { captureExcluding } from './capture/exclude';
import { createCircleActions } from './circle/actions';
import { CircleService } from './circle/service';
import { CircleWindowController } from './circle/windowController';
import { allCommands, createCommandEngine } from './commands';
import type { CommandServices } from './commands/types';
import type { AppContext } from './context';
import { EngineManager } from './drive/engineManager';
import { registerDriveHandlers } from './drive/handlers';
import { createSpawnLauncher } from './drive/spawnSidecar';
import { loadDotEnvFiles, readAzureEnv } from './env';
import { HotkeyManager, takenNotice } from './hotkeys';
import { createFeatures, type Features } from './features';
import { createGuardianCore } from './guardian';
import { registerGuardianHandlers } from './guardian/handlers';
import { createApprovalPresenter, declineWhenBarHides } from './guardian/approvalPresenter';
import { createConfirmationApprovals } from './guardian/approvals';
import { createWriteApproval } from './workflows/writeApproval';
import { Guardian } from './guardian/gate';
import { hideJoined, hideSensitive } from './guardian/mask';
import { wirePrivateSession } from './guardian/privateEffects';
import { PrivateSession } from './guardian/privateSession';
import { protectedPaths } from './guardian/protectedPaths';
import { RollbackRegistry } from './guardian/rollback';
import { auditGuardianSettings } from './guardian/settingsAudit';
import { STOP_OPERATIONS } from './guardian/stopReport';
import { createDiskFileSystem } from './hive/files/disk';
import { createFilePort, createMailPort } from './hive/files/port';
import { createDiskFileOps } from './hive/tools/files/changes/disk';
import { fileChangesAudit } from './hive/tools/files/changes/auditNotes';
import { emptyJournal, parseJournalFile } from './hive/tools/files/changes/journal';
import type { JournalFile } from './hive/tools/files/changes/types';
import { createDiskHashes } from './hive/tools/files/duplicates/hashDisk';
import { summaryAudit } from './hive/tools/files/summaries/auditNotes';
import { createSummaryModels } from './hive/tools/files/summaries/models';
import { writingAudit } from './hive/tools/clipboard/writingAudit';
import { pasteRules } from './hive/tools/clipboard/pasteRules';
import { transferAudit } from './hive/tools/clipboard/transferAudit';
import { createDoctor } from './doctor';
import { registerDoctorHandlers } from './doctor/handlers';
import { createHistoryStore } from './doctor/historyStore';
import { createLiveSampler } from './doctor/live';
import { createDoctorMonitor } from './doctor/monitor';
import { createNoticeStore } from './doctor/noticeStore';
import { createTrendStore } from './doctor/trendStore';
import { pruneExpired } from './hive/doctor/recurrence';
import { taskScope } from './hive/doctor/proposals';
import { createStepReviewer } from './hive/agents/reviewer';
import { browserMemoryOf } from './hive/extras/learned/browser';
import { createLearned } from './hive/extras/learned/compose';
import { createContextKeeper } from './hive/extras/context/compose';
import { registerContextHandlers } from './hive/extras/context/handlers';
import { holdQuit, storeAtQuit } from './hive/extras/quit';
import { kindThrough, withFolderCounting } from './hive/extras/usage/files';
import { createActiveContext } from './hive/extras/vision/activeContext';
import { DeskDiveEngine } from './hive/drive/engine';
import { holdQuitForEngine, screenEngineStop } from './hive/drive/stopping';
import { registerHiveHandlers } from './hive/handlers';
import { HiveActivity } from './hive/monitor/activity';
import { HiveMonitor } from './hive/monitor/monitor';
import { presentTasks } from './hive/presenter';
import { createQueen, type Queen } from './hive/queen/queen';
import { PLAN_OPTIONS } from './hive/queen/planner';
import {
  emptyWorkspaces,
  parseWorkspacesFile,
  workspaceStoreOver,
} from './hive/tools/workspaces/store';
import type { WorkspacesFile } from '@shared/hive/tools/workspaces/model';
import type { FocusView } from '@shared/hive/tools/focus/ipc';
import { createSealedStorage } from './hive/tools/clipboard/sealed';
import { createHiveTools } from './hive/tools/compose';
import type { UserFolder } from './hive/tools/ports';
import { focusView } from './hive/tools/focus/handlers';
import { focusStop } from './hive/tools/focus/stop';
import { createWebTools } from './hive/web/tools';
import { createNodeProjectDisk } from './hive/developer/disk';
import { registerDeveloperHandlers } from './hive/developer/handlers';
import { createProjectReader } from './hive/developer/project';
import { createDeveloperTools } from './hive/developer/tools';
import { createPluginFiles } from './hive/plugins/files';
import { registerPluginHandlers } from './hive/plugins/handlers';
import { createPluginStore, emptyPins, parsePinsFile, type PinsFile } from './hive/plugins/store';
import { createPluginTools } from './hive/plugins/tools';
import { createWindowReader } from './hive/ui/reader';
import { registerAiHandlers, registerCircleHandlers } from './ipc/circleHandlers';
import { NOT_SAVED, registerCoreHandlers } from './ipc/handlers';
import { IpcRouter } from './ipc/router';
import { initLogging } from './logging';
import { createElectronNotifier } from './notifier.electron';
import { createMemory } from './memory/compose';
import { createMemoryCipher } from './memory/cipher';
import { memoryFilter } from './memory/consent';
import { createPageFetcher } from './net/pageFetch';
import { resolveAppPaths } from './paths';
import { registerAppProtocol } from './protocol';
import { installSecurity, isTrustedUrl } from './security';
import { createConfirmationService } from './services/confirmation';
import { createDictionaryService } from './services/dictionary';
import { createGeolocationService } from './services/geolocation';
import { createHistoryService, openHistoryStore } from './services/history';
import { JsonStore } from './services/jsonStore';
import { ModelManager } from './services/modelManager';
import { createNotesService, openNotesStore } from './services/notes';
import { SecureKeys } from './services/secureKeys';
import { SettingsStore } from './services/settingsStore';
import { createTimersService, openTimersStore } from './services/timers';
import { createUndoHandlers } from './services/undoHandlers';
import { createWeatherService } from './services/weather';
import { createSystemApi } from './system';
import { programsOfKnownApp } from './system/appAliases';
import { programsOf } from './system/appPrograms';
import { createLazyAttributesPort } from './system/attributes';
import { createClipboardForeground } from './system/clipboardForeground';
import { createDiskSealedFiles } from './system/clipboardFiles';
import { createLazyClipboardProbe } from './system/clipboardProbe';
import { createElectronClipboardText } from './system/clipboardText.electron';
import { createLazyDrivePort, createLazyFixedDrives } from './system/drives';
import { createLazyFileFlagsPort } from './system/fileFlags';
import { createFolderPicker } from './system/folderDialog';
import { createLazyHandlerPort } from './system/handlers';
import { createInputRelease } from './system/inputRelease';
import { createElectronMonitors } from './system/monitors.electron';
import { createLazyNoReplaceMove } from './system/noReplaceMove';
import { createLazyPlaceFile } from './system/placeFile';
import { programName } from './system/programNames';
import { flushWhenTheSessionEnds } from './system/sessionEnd';
import { createElectronTrash } from './system/trash.electron';
import { createCommandRunner } from './system/commandRunner';
import { createLazyWindowPlacer } from './system/windowPlacer';
import { createLazyPasteTarget } from './system/pasteTarget';
import { createLazyWindowProbe } from './system/windowProbe';
import { createDurableMove } from './system/win32Move';
import { trackCommandRuns, trackScreenUse } from './screenIndicator';
import { readTaskbarTheme, TrayController } from './tray';
import { TrayStateMachine } from './trayState';
import { UpdateController } from './updater';
import { isBatterySaverOn } from './wake/batterySaver';
import { WakeWordController } from './wake/controller';
import { AssistantController, displayUnderCursor } from './windows/assistantController';
import { EdgeGlowController } from './windows/edgeGlow';
import { WindowManager } from './windows/manager';
import { MicrophoneGrants, recordsSound, revokeMicrophone } from './windows/microphone';
import { createWorkflows } from './workflows/compose';
import { createElectronConfirm } from './workflows/electronConfirm';
import { createElectronTransferPorts } from './workflows/electronFiles';
import { PHRASE_REFUSED_WORDS, phraseResult } from './workflows/phraseCard';
import { emptyPhraseFile, PhraseFileSchema, type PhraseFile } from './workflows/phrases';
import { emptyScheduleFile, ScheduleFileSchema, type ScheduleFile } from './workflows/schedules';
import { emptyTriggerFile, TriggerFileSchema, type TriggerFile } from './workflows/triggers';
import { createTriggerPorts } from './system/triggerPorts';
import { createRecordingPorts } from './system/recordingPorts';
import { WindowOpeners } from './windows/openers';

const STARTED_AT = Date.now();

/** The OCR engine (WebAssembly, tens of MB) is released after this long without Circle to Search. */
const OCR_IDLE_RELEASE_MS = 60_000;

/** Wraps Electron's network stack (system proxy, certificates) in the standard fetch signature. */
const netFetch: typeof fetch = (input, init) => {
  const target = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  return net.fetch(target, init);
};

function statusCard(
  tone: StatusCard['tone'],
  icon: StatusCard['icon'],
  title: string,
  detail?: string,
): StatusCard {
  return {
    kind: 'status',
    id: randomUUID(),
    createdAt: Date.now(),
    tone,
    icon,
    title,
    ...(detail ? { detail } : {}),
  };
}

function updateNotification(state: UpdateState): { title: string; body: string } | null {
  switch (state.status) {
    case 'none':
      return {
        title: "You're up to date",
        body: `Beekeeper ${app.getVersion()} is the latest version.`,
      };
    case 'available':
    case 'downloading':
      return {
        title: 'Update found',
        body: `Version ${state.version ?? ''} is downloading in the background.`.replace('  ', ' '),
      };
    case 'ready':
      return { title: 'Update ready', body: 'Restart Beekeeper to install it.' };
    case 'error':
      return { title: 'Update check failed', body: state.message ?? 'Try again later.' };
    case 'disabled':
      return {
        title: 'Updates are off',
        body: state.message ?? 'This build does not update itself.',
      };
    default:
      return null;
  }
}

/** Builds the whole application: services, windows, tray, hotkeys and IPC. */
export function bootstrap(mainDir: string): AppContext {
  const dev = !app.isPackaged;
  const devOrigin = process.env['ELECTRON_RENDERER_URL'] ?? null;
  const portable = Boolean(process.env['PORTABLE_EXECUTABLE_DIR']);
  const e2e = process.env['BEEKEEPER_E2E'] === '1';
  if (e2e) {
    // A mis-heard sentence falls back to a web search: end-to-end runs must never start the
    // developer's own browser, unless a test on the test machine asks for the real one.
    if (process.env['BEEKEEPER_E2E_BROWSER'] !== '1') shell.openExternal = () => Promise.resolve();
    // The tests also run on Linux, which has no keyring to seal with: there, and only in a test, the sealed files are
    // sealed with Electron's own key. Beekeeper itself is a Windows program.
    if (process.platform === 'linux') safeStorage.setUsePlainTextEncryption(true);
  }

  app.setAppUserModelId(APP_ID);
  const paths = resolveAppPaths(mainDir);
  for (const folder of [paths.userData, paths.logsDir, paths.modelsDir])
    mkdirSync(folder, { recursive: true });
  const logger = initLogging(paths.logsDir, dev);
  logger.info(
    `Starting Beekeeper ${app.getVersion()} (electron ${process.versions.electron}, ${dev ? 'dev' : 'packaged'}${portable ? ', portable' : ''})`,
  );

  // The emergency stop exists from the start: whatever can run on the user's behalf registers with it.
  const guardianCore = createGuardianCore({ auditDir: paths.auditDir, logger });
  const { stop } = guardianCore;
  // Off at every start: a private session lives in memory only.
  const privateSession = new PrivateSession();
  // Every notice of the PC is made through this one (and holds back, while focus mode is on, the ones that arrive by themselves).
  const notifier = createElectronNotifier(logger);

  // ---- configuration --------------------------------------------------------------------------
  const dotenv = loadDotEnvFiles([
    join(paths.userData, '.env'),
    ...(dev ? [join(paths.appRoot, '.env')] : []),
  ]);
  const azureEnv = readAzureEnv({ ...dotenv, ...process.env });
  const settings = new SettingsStore({ filePath: join(paths.userData, 'settings.json'), logger });
  nativeTheme.themeSource = settings.get().general.theme;
  const keys = new SecureKeys({
    filePath: join(paths.userData, 'secrets.json'),
    cipher: safeStorage,
    fallbacks: {
      ...(azureEnv.speechKey ? { speech: azureEnv.speechKey } : {}),
      ...(azureEnv.openAiKey ? { openai: azureEnv.openAiKey } : {}),
    },
    // A key goes to one address: the key of the environment to the endpoint that the environment gives with it, and a
    // key that was entered to the address it was first used for. Where each is sent is read from the settings at every use.
    fallbackOrigins: envKeyOrigins(azureEnv),
    originOf: keyOrigins(() => settings.get(), azureEnv),
    logger,
  });
  const settingsView = () => buildSettingsView(settings.get(), keys);
  // Loosening a rule leaves a trace: every change of the Guardian settings is written to the audit log.
  auditGuardianSettings({ settings, audit: guardianCore.audit, logger });

  // ---- protocol, security, windows --------------------------------------------------------------
  const captures = new CaptureStore();
  registerAppProtocol({
    rendererRoot: paths.rendererRoot,
    modelsDir: paths.modelsDir,
    dev,
    captures,
    logger,
  });
  const windows = new WindowManager({ paths, logger, dev, devOrigin });
  // The permissions of every page, before any window is made. Who was given the microphone is kept, so that it can be taken back from them (GU-01).
  const microphoneGrants = new MicrophoneGrants();
  installSecurity({
    dev,
    devOrigin,
    logger,
    microphoneAllowed: () => settings.get().voice.microphoneAllowed,
    mayRecord: (contents) => recordsSound(windows.roleOf(contents)),
    microphoneGranted: (contentsId) => microphoneGrants.add(contentsId),
  });
  // How the interface looks (the scheme and the accent): told to the windows that are open when it changes, and to the ones that start by `app:info` (UX-17).
  const appearance = wireAppearance({ settings, theme: nativeTheme, windows });
  // A window opened after the worker reported must still learn the wake-word status.
  const openers = new WindowOpeners(windows, (role) => {
    windows.send(role, 'voice:wakeStatus', wake.status);
  });
  // The window in front is noted right before the bar is shown, for "this window" (the everyday tools set this once they are made, below).
  let noteForeground: () => void = () => undefined;
  // And for what may be told to the Queen of the program that was in front (VI-12), set once it is made, below.
  let noteProgram: () => void = () => undefined;
  // Where focus mode stands and the way to end it, for the tray (the everyday tools set these once they are made, below).
  let focusNow: () => FocusView = () => ({ active: false });
  let endFocus: () => void = () => undefined;
  // Whether the palette is opening a file, which a stop ends (set once the everyday tools are made, below).
  let paletteOpening: () => boolean = () => false;
  const assistant = new AssistantController({
    windows,
    logger,
    hideOnBlur: !e2e,
    beforeShow: () => {
      noteForeground();
      noteProgram();
    },
  });
  const edgeGlow = new EdgeGlowController(windows);

  // ---- services ---------------------------------------------------------------------------------
  const historyStore = openHistoryStore(join(paths.userData, 'history.json'), logger);
  const notesStore = openNotesStore(join(paths.userData, 'notes.json'), logger);
  const timersStore = openTimersStore(join(paths.userData, 'timers.json'), logger);
  const history = createHistoryService({ store: historyStore });
  const notes = createNotesService({ store: notesStore });
  const timers = createTimersService({ store: timersStore, logger });
  const geolocation = createGeolocationService({ fetch: netFetch, now: () => new Date(), logger });
  const weather = createWeatherService({
    fetch: netFetch,
    geolocation,
    now: () => new Date(),
    logger,
    settings: () => settings.get().general.weatherLocation,
  });
  const dictionary = createDictionaryService({ fetch: netFetch, logger });
  const confirmations = createConfirmationService({
    logger,
    // What was agreed to, with a click or a countdown, is not done once read-only mode is on.
    readOnly: () => settings.get().guardian.readOnly,
    onSettled: (event) => {
      // What an agreed-to action came to (the text that a model in the cloud wrote, for one) is what "copy that" means.
      if (event.status === 'executed' && event.card !== undefined) {
        assistantService.noteSettled(event.confirmId, event.card);
      }
      const replacement = replacementForSettled(event, statusCard);
      if (replacement === null) return;
      windows.send('assistant', 'assistant:cardUpdate', {
        confirmId: event.confirmId,
        replacement,
      });
    },
  });
  // Esc, "stop" and the Stop buttons end a pending confirmation, a streamed answer and speech together, and the action of a
  // confirmation that is already running (the force close, the Recycle Bin, the power call): its helper is ended with them.
  stop.register({ id: STOP_OPERATIONS.confirmations, cancel: () => confirmations.stopAll() });
  // Speech is in the window of the bar, which tells when it starts and ends: a stop counts it when there was some.
  const speech = new SpeechActivity();
  registerSpeechStop(stop, speech, () => {
    windows.send('assistant', 'assistant:stopSpeaking', {});
  });
  const models = new ModelManager({ modelsDir: paths.modelsDir, fetch: netFetch, logger });

  // The assistant bar and the listening glow are on screen when a command asks for a screenshot:
  // take them off for the capture and bring the bar back afterwards.
  const SCREEN_SETTLE_MS = 70;
  // What the user takes of the screen (a screenshot, Capture Studio, Circle to Search) has the windows of the programs that are never touched blacked out while Settings > Guardian says so (GU-06).
  const captureWindows = createLazyWindowProbe({
    selfPid: process.pid,
    ownImages: () => [process.execPath],
  });
  const takePicture = (display: Display) =>
    captureExcluding(
      {
        enabled: () => settings.get().guardian.coverInCaptures,
        windows: (signal) => captureWindows.visible(signal),
        excluded: (window) =>
          isOffLimits(
            settings.get().guardian,
            {
              app: window.app ?? undefined,
              title: window.title,
              titleCut: window.titleCut,
            },
            programsOf,
          ),
      },
      () => physicalBounds(display.bounds, display.scaleFactor),
      () => captureDisplay(display, screen.getAllDisplays(), logger),
    );
  const captureWithoutOverlays = async (
    displayId?: number,
  ): Promise<{
    png: Buffer;
    width: number;
    height: number;
    display: number;
  }> => {
    const barHidden = assistant.suspend();
    const glowHidden = edgeGlow.suspend();
    try {
      // DWM needs a frame or two before the hidden windows are gone from the desktop composition.
      if (barHidden || glowHidden) await new Promise((done) => setTimeout(done, SCREEN_SETTLE_MS));
      const display =
        screen.getAllDisplays().find((each) => each.id === displayId) ?? displayUnderCursor();
      const capture = await takePicture(display);
      return {
        png: capture.image.toPNG(),
        width: capture.width,
        height: capture.height,
        display: display.id,
      };
    } finally {
      edgeGlow.resume();
      assistant.resume();
    }
  };
  // Which program Windows opens a file or an address in, as the user chose it. A web address, a file or a mail draft that
  // a task opens is held to the rules for apps by that program, and so is what a shortcut of the Start menu leads to.
  const handlers = createLazyHandlerPort();
  const system = createSystemApi({
    resourcesDir: paths.resourcesDir,
    picturesDir: paths.picturesDir,
    capture: captureWithoutOverlays,
    logger,
    // Windows says what a shortcut of the Start menu leads to: the program it starts is what the rules for apps are about.
    readShortcut: (path) => {
      try {
        const { target, args } = shell.readShortcutLink(path);
        return target === '' ? null : { target, args: args ?? '' };
      } catch {
        return null;
      }
    },
    // A shortcut to a file that is not a program opens it in the program that Windows is set to open that file with.
    programForFile: (path) => handlers.programFor({ kind: 'file', path }),
  });

  // ---- optional cloud features, OCR and Circle to Search --------------------------------------------
  // Language models: the ones that are set up (Azure and the user's own), chosen and ordered by the
  // router, with fallback and a count of what each used, kept under the monthly limit.
  const usageStore = new JsonStore<UsageFile>({
    filePath: join(paths.userData, 'usage.json'),
    defaults: emptyUsageFile,
    parse: (raw) => UsageFileSchema.parse(raw),
    logger,
  });
  // What is counted is kept here as well until `usage.json` has it on the disk, so that a program that holds that file, or the end of the program, does not lose it: the next start counts it.
  const usageLeftover = new JsonStore<UsageFile>({
    filePath: join(paths.userData, 'usage.unsaved.json'),
    defaults: emptyUsageFile,
    parse: (raw) => UsageFileSchema.parse(raw),
    logger,
  });
  const usageMeter = new UsageMeter({
    store: usageStore,
    leftover: usageLeftover,
    limitUsd: () => settings.get().ai.monthlyLimitUsd,
    logger,
  });
  // Usage older than thirteen calendar months is deleted at start-up and once a day, whether or not anything is counted.
  usageMeter.prune();
  const usagePrune = setInterval(() => usageMeter.prune(), 24 * 60 * 60_000);
  usagePrune.unref();
  // What the user asked Beekeeper to remember: off until it is turned on, sealed with a key that only this user of Windows can open. The files are
  // read when the memory is first used, and nothing is made on the disk for a user who never turns it on.
  const memory = createMemory({
    dir: join(paths.userData, 'memory'),
    secret: safeStorage,
    enabled: () => settings.get().memory.enabled,
    readOnly: () => settings.get().guardian.readOnly,
    isPrivate: () => privateSession.isOn(),
    hideSecrets: () => settings.get().guardian.hideSecrets,
    changed: (view) => windows.send('settings', 'memory:changed', view),
    newId: randomUUID,
    now: Date.now,
  });
  // The memory looks at the private session only when it is used, so a round trip between two looks (it began and it ended) would leave what was begun before it good
  // (a list that was shown, "forget that", a block that was given to a planner): every start and every end of it is told to the memory.
  privateSession.onChange(() => memory.modeChanged());
  // What Beekeeper learns from how it is used, off until "Learn from how I use Beekeeper" is turned on: how each task ended, and nothing that it was about, sealed as the memory is. A private
  // session that begins or ends, and a switch that is turned, are told to it, so that what was begun before is not kept after (they are not seen between two looks).
  const learned = createLearned({
    dir: join(paths.userData, 'learned'),
    secret: safeStorage,
    enabled: () => settings.get().memory.learn,
    isPrivate: () => privateSession.isOn(),
    changed: () => windows.send('settings', 'learned:changed', null),
    // The Queen is made below: what her toolbox knows is asked when a task ends.
    toolNames: () => queen?.toolbox.registered() ?? [],
    // The browser that the user opens most is suggested as a memory, which the memory keeps under its own rules when the user presses the button (ME-07).
    browser: browserMemoryOf({ memory, readOnly: () => settings.get().guardian.readOnly }),
    // The pointing out in the bar that something was noticed about how apps are opened (ME-14): its own switch, off until the user turns it on; never in read-only mode nor while a task runs; and
    // "Look at it" opens Settings > Memory, where the user decides.
    suggestions: {
      enabled: () => settings.get().memory.suggestions,
      readOnly: () => settings.get().guardian.readOnly,
      isPrivate: () => privateSession.isOn(),
      busy: () => queen?.port.active() ?? false,
      openSettings: () => openers.openSettings('memory'),
      newId: randomUUID,
    },
    // Where Windows keeps the documents of the user: a folder is counted only below one of these places, and is kept by the name of the place and never with the path of the profile.
    places: () =>
      FOLDER_ROOTS.flatMap((root) => {
        try {
          return [{ root, path: app.getPath(root) }];
        } catch {
          return [];
        }
      }),
    logger,
  });
  privateSession.onChange(() => {
    learned.modeChanged();
    // A card that was drawn in the bar before a private session began is not the user's to answer in it, and one that was drawn in it is gone when it ends.
    learned.suggest.switched();
  });

  // The workflows (steps that the user kept from a task, which run only when they confirm every step in a window of Windows): off until the user turns them on, kept in a folder of their own. They are made in
  // stages, because the service needs the Queen: what she is given is made here, the service is made over her below, and the channels are answered last. A private session begins and ends, and a switch turns,
  // without anything else seeing it between two looks, so every start and end of one and every change of a switch is told to them (below, and in `settings.onChange`).
  // The phrases that the user gave to workflows (LE-06): their own words, in a file of their own, which a workflow file that is brought in cannot write.
  const phrasesStore = new JsonStore<PhraseFile>({
    filePath: join(paths.userData, 'workflow-phrases.json'),
    defaults: emptyPhraseFile,
    parse: (raw) => PhraseFileSchema.parse(raw),
    logger,
  });
  // The times at which workflows are offered (LE-07), in a file of their own for the same reason.
  const schedulesStore = new JsonStore<ScheduleFile>({
    filePath: join(paths.userData, 'workflow-schedules.json'),
    defaults: emptyScheduleFile,
    parse: (raw) => ScheduleFileSchema.parse(raw),
    logger,
  });
  // And what on the PC they are offered at (LE-08), which the folders and the windows are watched for only while the offers are on.
  const triggersStore = new JsonStore<TriggerFile>({
    filePath: join(paths.userData, 'workflow-triggers.json'),
    defaults: emptyTriggerFile,
    parse: (raw) => TriggerFileSchema.parse(raw),
    logger,
  });
  const triggerWindows = createLazyWindowProbe({
    selfPid: process.pid,
    ownImages: () => [process.execPath],
  });
  const triggerPorts = createTriggerPorts(triggerWindows);
  const workflows = createWorkflows({
    dir: join(paths.userData, 'workflows'),
    enabled: () => settings.get().workflows.enabled,
    history: () => settings.get().workflows.history,
    isPrivate: () => privateSession.isOn(),
    phrases: phrasesStore,
    schedules: schedulesStore,
    triggers: triggersStore,
    watch: triggerPorts,
    // What a recording watches (LE-01, LE-02), which the tray shows while it does.
    recording: createRecordingPorts({
      windows: triggerPorts.windows,
      probe: triggerWindows,
      system,
    }),
    recordingShown: (watching) => tray.setRecording(watching),
    // The Queen, whom a workflow is handed to when it is to be worked out (LE-04, LE-09), is made further down.
    planner: {
      available: () => settings.get().ai.agentEnabled && chat.isAvailable(PLAN_OPTIONS),
      start: (text) =>
        queen?.port.start(text) ?? {
          ok: false,
          reason: 'busy',
          message: 'Beekeeper is still starting. Try again in a moment.',
        },
    },
    chooseFolder: createFolderPicker(() => windows.get('settings'), {
      title: 'Choose the folder to watch',
      buttonLabel: 'Watch this folder',
    }),
    offersEnabled: () => settings.get().workflows.offers,
    // A due workflow is what the user set to be told: it is never held back.
    notify: (notice) => {
      notifier.notify(notice);
    },
    // The assistant is made further down: it is asked when a phrase is given.
    reads: (words) => assistantService.readsAsRequest(words),
    // The model that drafts a workflow from what the user wrote (LE-05) is made further down too.
    model: {
      isAvailable: (options) => chat.isAvailable(options),
      run: (request, signal, options, hooks) => chat.run(request, signal, options, hooks),
    },
    notice: (reason) => {
      notifier.notify({
        title: 'The workflow was not run',
        body: PHRASE_REFUSED_WORDS[reason],
        kind: 'essential',
      });
    },
    changed: (view) => windows.send('settings', 'workflows:changed', view),
    confirm: createElectronConfirm((owner) => windows.get(owner)),
    transfer: createElectronTransferPorts(() => windows.get('settings')),
    // The register of what can be put back is made further down, after the Queen that the workflows wait for: it is asked for when it is used.
    undo: () => rollback,
    // A run is asked for on the page of the settings, and its card, with Pause and Cancel, is in the bar: the bar is put in front as it is for a question of Guardian, and it does not listen.
    reveal: () => {
      if (!assistant.isVisible()) assistant.show({ listen: false, source: 'api' });
      assistant.setPinned(true);
    },
    newId: randomUUID,
    newToken: () => randomBytes(32).toString('base64url'),
    now: Date.now,
    logger,
  });
  privateSession.onChange(() => workflows.modeChanged());
  // A draft of a workflow is for the page that asked for it, which the user can close while the model is asked.
  windows.onGone((role) => {
    if (role === 'settings') workflows.settingsGone();
  });
  // Esc and "stop" close the window in which a workflow is being confirmed, as they stop everything else; a stop of the user's also passes the offers, and an emergency stop holds them back (LE-07).
  stop.register({
    id: STOP_OPERATIONS.workflows,
    cancel: (source, context) => workflows.stopped(source, context),
  });

  const chat = createChatRunner({
    registry: createRegistry({
      settings: () => settings.get(),
      keys,
      env: azureEnv,
      fetch: netFetch,
      logger,
    }),
    meter: usageMeter,
    settings: () => settings.get(),
    logger,
    // The memories of a request go to a model on this PC, and to one in the cloud only when the user allowed it (Settings > Memory): the switch is
    // read for every provider that is tried, so turning it off holds for the very next request. A block that the memory has moved on from (a
    // forget, the switch) goes to no model at all, and a conversation that holds what the memories said goes only where the memories may go.
    memoryAllowed: memoryFilter({
      memory: () => settings.get().memory,
      isLive: (block) => memory.isLive(block),
    }),
  });
  const ai = new AiService({
    client: new AzureOpenAiClient({ fetch: netFetch, logger }),
    chat,
    fetch: netFetch,
    settings: () => settings.get(),
    keys,
    env: azureEnv,
    logger,
  });

  const requireHere = createRequire(__filename);
  const ocrAssets = resolveOcrAssets({
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    projectRoot: paths.appRoot,
    resolveModule: (id) => requireHere.resolve(id),
  });
  const ocr = withIdleRelease(
    createOcrService({
      langPath: ocrAssets.langPath,
      cachePath: paths.tempDir,
      workerPath: ocrAssets.workerPath,
      corePath: ocrAssets.corePath,
      logger,
    }),
    OCR_IDLE_RELEASE_MS,
  );

  const circleService = new CircleService({
    ocr,
    store: captures,
    ai,
    settings: () => settings.get(),
    // The language picked for "Translate here" is kept for the next time, except in a private session.
    keepLanguage: (translateTo) => {
      if (!privateSession.isOn() && settings.get().circle.translateTo !== translateTo) {
        settings.update({ circle: { translateTo } });
      }
    },
    newId: randomUUID,
    logger,
    actions: createCircleActions({
      writeClipboardImage: (png) =>
        clipboard.write([
          new ClipboardItem({ 'image/png': new Blob([png], { type: 'image/png' }) }),
        ]),
      writeClipboardText: (text) => clipboard.writeText(text),
      openUrl: (url) => shell.openExternal(url),
      writeFile,
      ensureDir: (path) => mkdirSync(path, { recursive: true }),
      scheduleReminder: (at, label) => {
        timers.schedule({ at, label, type: 'reminder' });
      },
      picturesDir: paths.picturesDir,
      now: () => new Date(),
    }),
  });
  const circle = new CircleWindowController({
    windows,
    service: circleService,
    logger,
    capture: (display) => takePicture(display).finally(() => edgeGlow.resume()),
    clearScreen: () => {
      const hadBar = assistant.hideImmediately();
      const hadGlow = edgeGlow.suspend();
      return hadBar || hadGlow;
    },
    notify: ({ title, message }) => {
      // What the person just did with Circle to Search answers itself.
      notifier.notify({ title, body: message ?? '', kind: 'own' });
    },
    cancelOnBlur: !e2e,
  });
  const startCircle = (source: string): void => {
    // The OCR engine sleeps when idle: wake it while the screen is being captured.
    ocr.warmUp().catch((error: unknown) => logger.warn('OCR warm-up failed', failureForLog(error)));
    void circle.toggle(source);
  };
  // Feature modules (speech, Capture Studio, dictation) are created after the IPC router exists.
  let features: Features | null = null;
  // The Queen needs Guardian, which needs the IPC router: she is built once both exist.
  let queen: Queen | null = null;

  // The last conversation, kept across a restart while "Keep the last conversation after a restart" is on (LV-14), sealed as the memory is. It is made anew after every change of the turns; a private
  // session, a clear of the history and a switch turned off erase it.
  const conversationKeeper = createContextKeeper({
    dir: join(paths.userData, 'context'),
    secret: safeStorage,
    enabled: () => settings.get().privacy.saveHistory && settings.get().privacy.keepConversation,
    isPrivate: () => privateSession.isOn(),
    turns: () => assistantService.getTurns(),
    logger,
  });
  const assistantService: AssistantService = new AssistantService({
    engine: createCommandEngine({ modules: allCommands, logger }),
    // Late-bound: the services (UI bridge) need the assistant service and vice versa.
    getServices: () => services,
    getSettings: () => settings.get(),
    logger,
    streamer: ai,
    takeWake: () => assistant.takeWake(),
    queen: {
      takes: (text) => queen?.port.takes(text) ?? false,
      // A command that is sure of a request (the figure of the whole PC for "what is using my memory") leaves it to the Queen when a family of her tools says that it is for it all the same.
      claims: (text, commandId) => queen?.port.claims(text, commandId) ?? false,
      start: (text) =>
        queen?.port.start(text) ?? {
          ok: false,
          reason: 'busy',
          message: 'Beekeeper is still starting. Try again in a moment.',
        },
      active: () => queen?.port.active() ?? false,
    },
    // A question that waits for a click, a restart that counts down, an action that runs, the window in which a workflow is confirmed, a change that is being put back (what a run changed, or from Settings >
    // Guardian) and a file that the palette is opening are what a stop ends: "forget that" is their stop too.
    stoppable: () =>
      confirmations.activeCount() > 0 ||
      workflows.stoppable() ||
      paletteOpening() ||
      rollback.list().some((one) => one.state === 'undoing'),
    emitStream: (event) => windows.send('assistant', 'assistant:stream', event),
    conversationChanged: () => void conversationKeeper.sync(),
    // The bar may show the history (pinned, say), and the dashboard the newest requests, when a task that one started is over: they are told to read it again.
    historyChanged: () => {
      windows.send('assistant', 'assistant:historyChanged', null);
      windows.send('settings', 'assistant:historyChanged', null);
    },
    isPrivate: () => privateSession.isOn(),
    memory: memory.assistant,
    // The phrase of a workflow asks for it to be run: the window of its steps is what starts it (LE-06).
    workflowPhrase: (said) => {
      const ask = workflows.askByPhrase(said);
      if (ask === null) return null;
      // The window that opens takes the focus from the bar, which must stay up under it: it is pinned now, before the loss of focus is told, and not only when the card of the answer gets to it.
      if (ask.refusal === null) assistant.setPinned(true);
      return phraseResult(ask, { id: randomUUID(), createdAt: Date.now() });
    },
    // What a stop could not undo (a picture that is still on the disk) is told in a notice when Esc has closed the bar.
    notify: ({ title, body }) => {
      notifier.notify({ title, body, kind: 'essential' });
    },
    newId: randomUUID,
  });
  stop.register({ id: STOP_OPERATIONS.streams, cancel: () => assistantService.cancelStreams() });
  // A change of the memory that waits behind another is not made after the user stopped (Esc, "stop", a button, the hotkey).
  stop.register({ id: STOP_OPERATIONS.memory, cancel: () => assistantService.cancelMemory() });
  // Esc and the Stop buttons also end the command that is under way (an app that is being looked for is not opened after).
  stop.register({
    id: STOP_OPERATIONS.commands,
    cancel: (source) => assistantService.cancelRun(source),
  });
  // A private session start or end is on record, shown in the windows, and ends by forgetting the talk.
  wirePrivateSession({
    session: privateSession,
    audit: guardianCore.audit,
    publish: (state) => windows.broadcast('guardian:state', state),
    forget: () => assistantService.forgetConversation(),
    logger,
  });
  // A private session that begins erases the kept conversation at once (the end of one forgets the conversation, which erases it too).
  privateSession.onChange(() => void conversationKeeper.sync());
  // The last conversation, when it was kept, is there before anything is asked.
  try {
    assistantService.restoreTurns(conversationKeeper.restore(history.list(), Date.now()));
  } catch (error) {
    logger.warn('The last conversation could not be brought back', failureForLog(error));
  }
  const services: CommandServices = {
    system,
    weather,
    dictionary,
    notes,
    timers,
    history,
    memory: memory.commands,
    // The counters of how the user's apps are used (ME-05): what the user asks for in the bar is counted, and a question to them has the app that they open most often first.
    usage: learned.usage,
    confirm: confirmations,
    ui: createUiBridge({
      windows,
      openers,
      stop,
      getAssistant: () => assistantService,
      startCircle: () => startCircle('voice'),
      // Late-bound: the feature modules are created once the IPC router exists.
      startCapture: (source) => void features?.studio.capture(source),
      openCaptureStudio: (shot) => void features?.studio.openFile(shot, 'voice'),
      startDictation: () => features?.dictation.toggle('voice'),
      logger,
    }),
    // Late-bound: the Queen is made once the IPC router exists.
    tasks: { current: () => queen?.manager.status() ?? null },
    listCommands: () => allCommands,
  };

  // ---- tray, hotkeys, updates -------------------------------------------------------------------
  const quit = (): void => app.quit();

  // An end-to-end run of a packaged build must not update itself: it would install a newer release on quit.
  const updates = new UpdateController({
    enabled: !dev && !portable && !e2e,
    disabledReason: portable
      ? 'The portable build does not update itself. Download a new version from GitHub.'
      : 'Updates are disabled in development builds.',
    autoUpdate: () => settings.get().updates.autoUpdate,
    logger,
    onState: (state, { requested }) => {
      windows.broadcast('updates:state', state);
      // The answer to "check for updates" is the person's own and is shown as always. A download that the schedule made arrives by itself, and focus mode holds it back (Settings still says that the update is ready).
      if (
        state.status === 'ready' &&
        notifier.admit(requested ? 'own' : 'informational') === 'shown'
      ) {
        windows.send('assistant', 'toast:show', {
          title: 'Update ready',
          message: `Beekeeper ${state.version ?? ''} is downloaded.`.replace('  ', ' '),
          tone: 'success',
          action: { label: 'Restart', id: 'install-update' },
        });
      }
    },
  });

  const hotkeys = new HotkeyManager({
    settings,
    logger,
    trigger: (id) => {
      if (features?.onHotkey(id)) return;
      if (id === 'assistant') assistant.toggle('hotkey');
      else startCircle('hotkey');
    },
  });

  const tray = new TrayController({
    assetsDir: paths.assetsDir,
    version: app.getVersion(),
    logger,
    assistantHotkey: () => settings.get().hotkeys.assistant,
    startWithWindows: () => settings.get().general.startWithWindows,
    wakePhrase: () => settings.get().voice.wakePhrase,
    focus: () => focusNow(),
    actions: {
      toggleAssistant: () => assistant.toggle('tray'),
      openCircle: () => startCircle('tray'),
      captureScreen: () => void features?.studio.capture('tray'),
      startDictation: () => features?.dictation.toggle('tray'),
      openNotes: () => assistant.show({ listen: false, source: 'tray', view: 'notes' }),
      openTimers: () => assistant.show({ listen: false, source: 'tray', view: 'timers' }),
      openSettings: () => openers.openSettings(),
      setStartWithWindows: (enabled) => settings.update({ general: { startWithWindows: enabled } }),
      endFocus: () => endFocus(),
      stopScreen: () => {
        stop.trigger('ui');
      },
      stopRecording: () => {
        workflows.stopRecording();
        openers.openSettings('workflows');
      },
      checkForUpdates: () => {
        void updates.check(true).then((state) => {
          const message = updateNotification(state);
          // The answer to the click of the person.
          if (message) notifier.notify({ ...message, kind: 'own' });
        });
      },
      quit,
    },
  });
  const trayState = new TrayStateMachine(tray);

  const wake = new WakeWordController({
    getSettings: () => settings.get(),
    wakePhrase: () => settings.get().voice.wakePhrase,
    modelUrl: () => (models.isReady() ? `${APP_ORIGIN}${getModelUrlPath()}` : null),
    worker: {
      run: (config, paused) => {
        windows.ensure('worker');
        windows.send('worker', 'worker:config', config);
        windows.send('worker', 'worker:setPaused', { paused });
      },
      stop: () => windows.destroy('worker'),
    },
    publish: (status) => windows.broadcast('voice:wakeStatus', status),
    setArmed: (armed) => trayState.setWakeArmed(armed),
    wake: () => assistant.show({ listen: true, source: 'wake' }),
    batterySaverOn: () => isBatterySaverOn(),
    logger,
  });
  assistant.onVisibility((visible) => wake.setAssistantOpen(visible));

  // How the tasks of the Queen went (Settings > Hive): numbers and the states of the tasks, with no word of any of them, kept for the session, and only while "Save conversation history" is on and no private
  // session is. The page of Settings is told when it changes by the monitor that is made over the Queen's manager below. A private session that begins or ends is told to it as well as seen by it (a round
  // trip between two looks would leave what was begun before it good), and so is the switch (in `settings.onChange`).
  let hiveMonitor: HiveMonitor | null = null;
  const hiveActivity = new HiveActivity({
    enabled: () => settings.get().privacy.saveHistory,
    isPrivate: () => privateSession.isOn(),
    changed: () => hiveMonitor?.changed(),
    // "Clear history" and "Clear the record" let go of the tasks that ended as well (the Queen is made below).
    forget: () => queen?.manager.forgetFinished(),
  });
  privateSession.onChange(() => {
    hiveActivity.modeChanged();
    hiveMonitor?.changed();
  });

  const ctx: AppContext = {
    paths,
    logger,
    dev,
    packaged: app.isPackaged,
    portable,
    settings,
    keys,
    windows,
    appearance,
    openers,
    assistant,
    assistantService,
    edgeGlow,
    circle,
    ai,
    wake,
    tray,
    trayState,
    hotkeys,
    history,
    hiveActivity,
    notes,
    timers,
    confirmations,
    stop,
    speech,
    audit: guardianCore.audit,
    models,
    updates,
    settingsView,
    quit,
  };

  // ---- IPC ----------------------------------------------------------------------------------------
  const router = new IpcRouter({
    roleOf: (contents) => windows.roleOf(contents),
    isTrustedSender: (url, isMainFrame) => isMainFrame && isTrustedUrl(url, devOrigin),
    logger,
  });
  registerCoreHandlers(router, ctx);
  const protectedRoots = protectedPaths({
    userData: paths.userData,
    appRoot: paths.appRoot,
    env: process.env,
  });
  // The one gate every agent step passes through (the planner of a later version begins its tasks here).
  // Its questions are confirmation cards in the bar, and a question is declined when the bar goes away.
  const guardian = new Guardian({
    settings: () => settings.get().guardian,
    audit: { append: (record) => guardianCore.audit().append(record) },
    stop,
    approvals: createConfirmationApprovals({
      confirmations,
      present: createApprovalPresenter({
        assistant,
        send: (card) => windows.send('assistant', 'guardian:approval', { card }),
      }),
      // A step that writes lines (a file of the project) is confirmed in a window of Windows, over the bar.
      native: createWriteApproval({
        confirm: (pages) => workflows.confirm(pages, 'assistant'),
        abort: () => workflows.abortConfirm(),
        present: () => {
          if (!assistant.isVisible()) assistant.show({ listen: false, source: 'api' });
          assistant.setPinned(true);
        },
      }),
    }),
    privateMode: () => privateSession.isOn(),
    protectedPaths: () => protectedRoots,
    programsOf,
    // The Guardian Bee: a second look at a step before anyone is asked, by a quick language model that can only say no. Off until the user says so (Settings > AI), asked at every step.
    reviewer: createStepReviewer({
      model: chat,
      hide: (text) => (settings.get().guardian.hideSecrets ? hideSensitive(text).text : text),
    }),
    reviewMode: () => settings.get().ai.guardianReview,
    reviewRequired: () => settings.get().ai.guardianReviewRequired,
    logger,
  });
  declineWhenBarHides({ assistant, confirmations });
  // A live conversation (LV-02): the microphone streams to the service that the user chose. Its session is held here, and all that ends it is here: the bar going, the screen
  // locked, sleep, the emergency stop, a private session starting or ending, a lost window and a change of the settings that no longer allows it.
  let screenLocked = false;
  const live = createLiveService({
    settings: () => settings.get(),
    keys,
    env: azureEnv,
    connect: connectRealtimeSocket,
    clock: {
      now: () => performance.now(),
      setTimeout: (callback, ms) => setTimeout(callback, ms),
      clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
    },
    logger,
    send: (event) => windows.send('assistant', 'live:event', event),
    present: () => assistant.isVisible() && !screenLocked,
  });
  registerLiveHandlers(router, live);
  assistant.onVisibility((visible) => {
    if (!visible) live.end('hidden');
  });
  // The listening glow is on the screen that the bar is on, wherever the bar is put or moved.
  assistant.onPlaced((display) => edgeGlow.follow(display));
  windows.onGone((role) => {
    if (role === 'assistant') live.end('hidden');
    // A page that is gone cannot say that it closed the microphone or that the glow is to go (GU-02). The wake word's page holds only its own.
    if (role === 'assistant') {
      trayState.setMicActive(false, 'window');
      edgeGlow.hideImmediately();
    }
    if (role === 'worker') wake.workerGone();
  });
  stop.register({ id: STOP_OPERATIONS.live, cancel: () => (live.end('switched-off') ? 1 : 0) });
  privateSession.onChange(() => live.end('switched-off'));
  powerMonitor.on('lock-screen', () => {
    screenLocked = true;
    live.end('hidden');
  });
  powerMonitor.on('unlock-screen', () => {
    screenLocked = false;
  });
  powerMonitor.on('suspend', () => live.end('hidden'));
  // What an agent changed and can be put back (GU-18): kept in memory, put back only when the user asks in Settings > Guardian, held to read-only mode and to the protected
  // places, written to the audit log, and forgotten with a private session. The effects that it can put back are those of the commands (the volume, the brightness, notes, timers).
  // Read-only mode is asked at every call that an undo makes (and before it begins), so a mode that comes on while the volume is being put back ends it there.
  const readOnlyNow = (): boolean => settings.get().guardian.readOnly;
  const rollback = new RollbackRegistry({
    handlers: () => createUndoHandlers(() => services, readOnlyNow),
    audit: () => guardianCore.audit(),
    readOnly: readOnlyNow,
    protectedPaths: () => protectedRoots,
    isPrivate: () => privateSession.isOn(),
    stop,
    now: Date.now,
    newId: randomUUID,
    logger,
  });
  rollback.onChange((list) => {
    windows.send('settings', 'guardian:rollbacksChanged', list);
    // How many changes of the last run of a workflow can be put back is on the page of the workflows.
    workflows.undoChanged();
  });
  privateSession.onChange((on) => {
    if (!on) rollback.forgetPrivate();
  });
  registerGuardianHandlers({
    router,
    stop,
    preview: (input) => guardian.preview(input),
    audit: guardianCore.audit,
    privateSession,
    rollback,
  });
  // What the doctor remembers of the kinds of problem that its checks found (DO-16), off until "Remember what the doctor finds" is on: sealed as the memory is, and nothing of a
  // private session. A session that begins or ends, and a switch that is turned, are told to it, so that what was begun before is not written after.
  const doctorHistory = createHistoryStore({
    dir: join(paths.userData, 'doctor-history'),
    secret: safeStorage,
    enabled: () => doctorSwitches(settings.get().doctor).remember,
    isPrivate: () => privateSession.isOn(),
    changed: () => windows.send('settings', 'doctor:memoryChanged', {}),
    logger,
  });
  privateSession.onChange(() => doctorHistory.modeChanged());
  // What is older than it is kept is taken out of the file at the start and every few hours, also while the switch is off.
  void pruneExpired(doctorHistory, Date.now());
  setInterval(() => void pruneExpired(doctorHistory, Date.now()), 6 * 60 * 60_000).unref();
  // How busy this PC is over time (DO-11), off until "Keep a history of how busy this PC is" is on: ten-minute numbers only, sealed, and nothing of a private session. While it
  // is off, what was kept is removed, also what a run that ended early could not remove.
  const doctorTrends = createTrendStore({
    dir: join(paths.userData, 'doctor-trends'),
    secret: safeStorage,
    enabled: () => doctorSwitches(settings.get().doctor).history,
    isPrivate: () => privateSession.isOn(),
    days: () => settings.get().doctor.historyDays,
    now: Date.now,
    changed: () => windows.send('settings', 'doctor:memoryChanged', {}),
    logger,
  });
  privateSession.onChange(() => doctorTrends.modeChanged());
  if (!doctorSwitches(settings.get().doctor).history) void doctorTrends.forget();
  // What is older than it is kept is taken out of the file at the start, every hour (in a private session too) and when a private session ends, also while no look is made
  // (Guardian's Never, a lock, sleep). A removal that did not finish is tried again with it.
  void doctorTrends.expire();
  setInterval(() => void doctorTrends.expire(), 60 * 60_000).unref();
  privateSession.onChange((on) => {
    if (!on) void doctorTrends.expire();
  });
  // The PC doctor: off until the user turns it on in Settings > Doctor. It reads the PC with helper scripts and offers fixes, which the Queen's tools put to the user through
  // the gate. Esc and the switch end what it is doing, and it never touches Windows, its security, the shell's own process or Beekeeper (what the commands already keep).
  const doctor = createDoctor({
    resourcesDir: paths.resourcesDir,
    logger,
    enabled: () => settings.get().doctor.enabled,
    internetChecks: () => settings.get().doctor.internetChecks,
    selfPids: () => [process.pid, ...app.getAppMetrics().map((metric) => metric.pid)],
    selfName: basename(process.execPath, '.exe'),
    newId: randomUUID,
    documents: () => app.getPath('documents'),
    drives: createLazyDrivePort(),
    privateNow: () => privateSession.isOn(),
    mayChange: () => !isGuideOnly(settings.get().guardian),
    notify: ({ title, body }) => {
      notifier.notify({ title, body, kind: 'essential' });
    },
    history: doctorHistory,
    trends: doctorTrends,
  });
  stop.register({ id: STOP_OPERATIONS.doctor, cancel: () => doctor.service.cancelAll() });
  // A private session that begins makes what the doctor is doing private for good, also when it ends before the doctor is done.
  privateSession.onChange((on) => {
    if (on) doctor.service.privateBegan();
  });
  // The health view of Settings > Doctor (UX-14): the figures and one check on request. Guardian's Never for what runs on this PC holds for it too.
  const doctorPage = registerDoctorHandlers({
    router,
    enabled: () => settings.get().doctor.enabled,
    allowed: () => settings.get().guardian.diagnosticsAccess !== 'deny',
    sample: createLiveSampler(),
    look: (signal) => doctor.service.look(signal),
    history: doctorHistory,
    trends: doctorTrends,
    logger,
  });
  // What a check of the Doctor page found is shown to no page that asks after a private session began or ended: a check made during one is not kept after it.
  privateSession.onChange(() => doctorPage.letGo());
  // The notices of the doctor (DO-17), off until "Tell me when something needs attention" is on: the figures are looked at once a minute, with no helper and no program named, and only the
  // times of the notices are kept, sealed. Nothing is looked at in a private session, while Guardian says Never for what runs on this PC, or while the session is locked.
  const doctorNotices = createNoticeStore({
    dir: join(paths.userData, 'doctor-notices'),
    secret: safeStorage,
    enabled: () => doctorSwitches(settings.get().doctor).notify,
    isPrivate: () => privateSession.isOn(),
    logger,
  });
  privateSession.onChange(() => doctorNotices.modeChanged());
  const doctorMonitor = createDoctorMonitor({
    on: () => doctorSwitches(settings.get().doctor).notify,
    history: { on: () => doctorSwitches(settings.get().doctor).history, store: doctorTrends },
    allowed: () => !privateSession.isOn() && settings.get().guardian.diagnosticsAccess !== 'deny',
    locked: () => powerMonitor.getSystemIdleState(60) === 'locked',
    store: doctorNotices,
    notifier,
    open: () => assistant.show({ listen: false, source: 'api' }),
    logger,
  });
  privateSession.onChange(() => doctorMonitor.refresh());
  // A look that spans a lock or a sleep is not one stretch with what was seen before: it begins again.
  powerMonitor.on('lock-screen', () => doctorMonitor.refresh());
  powerMonitor.on('unlock-screen', () => doctorMonitor.refresh());
  powerMonitor.on('suspend', () => doctorMonitor.refresh());
  powerMonitor.on('resume', () => doctorMonitor.refresh());
  doctorMonitor.refresh();
  // Reading a page of the web, for a task, at an address that a model gave: off until the user turns it on in Settings > AI. The connection checks every address (https, the name of a site, the usual
  // port, an address of the public internet only), follows no redirect, sends no cookie and reads text only; each page is asked about with the whole address in the question. A stop ends a read that is
  // under way: it is made with the signal of the task.
  const pageReader = createWebTools({
    fetcher: createPageFetcher(),
    enabled: () => settings.get().ai.agentReadPages,
    hide: (text) => (settings.get().guardian.hideSecrets ? hideSensitive(text).text : text),
  });
  // The plug-ins (AG-17): manifests in the plugins folder of Beekeeper's data, used as far as the user approved them, and only while Settings > AI has them on. What was approved is a file of its own,
  // which only the main process writes. No code of a plug-in runs: the program asks the site itself, with the same checks as for a page that is read.
  const pluginPins = new JsonStore<PinsFile>({
    filePath: join(paths.userData, 'plugin-pins.json'),
    defaults: emptyPins,
    parse: parsePinsFile,
    logger,
  });
  const pluginsFolder = join(paths.userData, 'plugins');
  const pluginStore = createPluginStore({
    files: createPluginFiles(pluginsFolder),
    pins: pluginPins,
    logger,
  });
  const lookForPlugins = (): void => {
    if (!settings.get().ai.agentPlugins) return;
    pluginStore.scan().catch((error: unknown) => {
      logger.warn('The plug-ins could not be read', failureForLog(error));
    });
  };
  lookForPlugins();
  const pluginTools = createPluginTools({
    store: pluginStore,
    fetcher: createPageFetcher(),
    enabled: () => settings.get().ai.agentPlugins,
    hide: (text) => (settings.get().guardian.hideSecrets ? hideSensitive(text).text : text),
  });
  // The Queen plans a request that no command understands and carries it out step by step; every step
  // goes through the Guardian above. She is off until the user turns her on in Settings > AI.
  // Each with the name that Windows knows it by, which it keeps when it is moved to a directory of another name.
  const userFolders = (): UserFolder[] =>
    (
      [
        ['documents', 'Documents'],
        ['desktop', 'Desktop'],
        ['downloads', 'Downloads'],
        ['pictures', 'Pictures'],
      ] as const
    ).flatMap(([id, name]) => {
      try {
        return [{ name, path: app.getPath(id) }];
      } catch {
        return [];
      }
    });
  // The screen engine (DeskDive): downloaded once, checked against sums that are part of this version of Beekeeper,
  // and started only when a task that the user allowed to use the screen asks to look. Esc stops it with everything
  // else, and the program is never started by anything but the Queen's tools, after Guardian has said yes.
  const engines = new EngineManager({
    rootDir: join(paths.userData, 'engines', 'deskdive'),
    fetch: netFetch,
    logger,
    spec: engineSpecFor(process.platform, process.arch),
  });
  const screenEngine = new DeskDiveEngine({
    launcher: createSpawnLauncher(),
    binary: () => engines.binaryPath(),
    // Switched off in Settings: nothing starts the program, not even a look that was under way at that moment.
    allowed: () => settings.get().ai.driveEnabled,
    logger,
    version: DESKDIVE_VERSION,
    appVersion: app.getVersion(),
    // A program that Windows ended in the middle of a step cannot let go of the key or the button that the step holds down.
    releaseInput: createInputRelease(),
  });
  stop.register(screenEngineStop(screenEngine, logger));
  registerDriveHandlers({ router, engines, release: () => screenEngine.terminate() });
  registerContextHandlers(router, conversationKeeper);
  engines.onChange(() => windows.send('settings', 'drive:status', engines.status()));
  // The files of the user, for the tools of the Queen and for the everyday tools alike: one port, so that the same rules bind both.
  // Windows says which files and folders it keeps out of sight (the hidden attribute), which Node does not, and which drives are of this PC (a drive that is mapped to a share
  // looks like any other to a path): a link on the way to a drive that is not known to be one is not followed.
  const drives = createLazyDrivePort();
  const diskFs = createDiskFileSystem(createLazyAttributesPort(), undefined, undefined, drives);
  const filePortBase = createFilePort({
    fs: diskFs,
    roots: userFolders,
    protectedPaths: () => protectedRoots,
    openPath: async (path) => (await shell.openPath(path)) === '',
    // File Explorer, with the file or the folder selected.
    revealPath: (path) => shell.showItemInFolder(path),
  });
  // The folders that hold the files that are opened or shown are counted (ME-05, only while "Learn from how I use Beekeeper" is on): nothing that the port finds, opens or shows is changed by it.
  const filePort = withFolderCounting(filePortBase, learned.usage, kindThrough(diskFs));
  // The everyday tools of this PC: each has its switch in Settings > Tools and is off until the user turns it on. The commands of the bar get their
  // services, and the Queen her family of tools. What changes the files of the user (sorting a folder) writes down first what it will do, so that it can be put back: the record
  // is a document of the user data folder (kept in memory in a private session), and no file is replaced, copied or deleted by it.
  const fileChanges = new JsonStore<JournalFile>({
    filePath: join(paths.userData, 'file-changes.json'),
    defaults: emptyJournal,
    parse: parseJournalFile,
    logger,
    // What is about to be moved is on the disk before anything is moved, so that a power cut cannot leave a change that nothing can take back.
    durable: { move: createDurableMove() },
  });
  // The workspaces of the user (a name for a few apps, files and pages that are opened together): a document of the user data folder with what the user wrote or what was taken from the screen (names of
  // programs, paths of files, addresses of pages), never the text of a document. A file that is not one is put aside by the store and not written over.
  const workspacesFile = new JsonStore<WorkspacesFile>({
    filePath: join(paths.userData, 'workspaces.json'),
    defaults: emptyWorkspaces,
    parse: parseWorkspacesFile,
    logger,
  });
  // The windows that can be seen, and where windows are put, for the everyday tools: the window in front when a copy is made, and the windows that are arranged. Loaded when asked, except the one
  // that is asked about the window in front right before the bar is shown, which is loaded at the start (the answer cannot wait for it).
  const toolsWindowProbe = createLazyWindowProbe({
    selfPid: process.pid,
    ownImages: () => [process.execPath, engines.imagePath()],
  });
  // Maximizing, minimizing or restoring a window (or putting one back) makes Windows give that window the focus, and the bar hides when it loses it: the placer asks the bar to hold its hiding back while it does that.
  const windowPlacer = createLazyWindowPlacer({ holdBar: () => assistant.holdBlur() });
  void windowPlacer.warm();
  // And the probe that says which window is in front, so that "the selected text" can be taken from it the first time the bar is opened.
  void toolsWindowProbe.foregroundNow?.();
  const fileOps = createDiskFileOps({
    fs: diskFs,
    flags: createLazyFileFlagsPort(),
    move: createLazyNoReplaceMove(),
    drives,
  });
  // Pasting what was copied into another app (Settings > Tools, off until the user turns it on): the windows are the probe's, Ctrl+V is sent with SendInput, and Guardian's rules are asked about the window.
  const pasteTarget = createLazyPasteTarget();
  const hiveTools = createHiveTools({
    files: filePort,
    settings: () => settings.get(),
    changes: {
      ops: fileOps,
      protectedPaths: () => protectedRoots,
      storage: fileChanges,
      isPrivate: () => privateSession.isOn(),
      // The log of Guardian gets the kind of change, the number of files and the name of the folder, never the name of a file, and no words at all in a private session.
      audit: fileChangesAudit({
        append: (record) => guardianCore.audit().append(record),
        isPrivate: () => privateSession.isOn(),
        logger,
      }),
      newId: randomUUID,
      // The record of what was moved is cleared of what is older than 30 days when the program begins and every few hours after (it would not go while no file is changed).
      every: (ms, run) => {
        const timer = setInterval(run, ms);
        timer.unref();
        return () => clearInterval(timer);
      },
      // Finding and removing copies (Settings > Tools, off until the user turns it on): hashes read from the disk, the Recycle Bin of Windows (which Electron never passes over), fixed drives only.
      copies: {
        hashes: createDiskHashes(),
        trash: createElectronTrash(),
        isFixed: createLazyFixedDrives(),
      },
    },
    // The smart clipboard history (Settings > Tools, off until the user turns it on). It asks Windows about the clipboard without opening it (who put a copy there, and whether the program says that it is not to be
    // recorded), reads the text through Electron, and asks a probe of its own which window is in front; what Beekeeper itself copies is not recorded.
    clipboard: {
      probe: createLazyClipboardProbe(),
      text: createElectronClipboardText(),
      foreground: createClipboardForeground(toolsWindowProbe),
      selfPid: process.pid,
      // A rule for apps may name a program as Windows shows it.
      programsOf,
      isPrivate: () => privateSession.isOn(),
      // What the history keeps over a restart, when the user asks for that: sealed, in a folder of the user data, with a key that Windows seals for this user.
      storage: createSealedStorage({
        files: createDiskSealedFiles({ folder: join(paths.userData, 'clipboard') }),
        cipher: createMemoryCipher(safeStorage),
        random: randomBytes,
        logger,
      }),
      every: (ms, run) => {
        const timer = setInterval(run, ms);
        timer.unref();
        return () => clearInterval(timer);
      },
      newId: randomUUID,
      logger,
    },
    // Arranging windows (Settings > Tools, off until the user turns it on): the windows that can be seen are the probe's, where they are put is user32's (through koffi), the monitors are Electron's.
    windows: {
      probe: toolsWindowProbe,
      placer: windowPlacer,
      monitors: createElectronMonitors(),
      selfPid: process.pid,
      // The names that people know apps by ("file explorer" is explorer, "word" is winword) find the windows of those programs before a title is looked in.
      knownPrograms: programsOfKnownApp,
      // The programs that a name stands for: a rule for apps may call an app as Windows shows it, and a task's windows are held to it by their files.
      programsOf,
      logger,
    },
    // Workspaces (Settings > Tools, off until the user turns it on): kept in a document of the user data folder. What a workspace opens is asked of the services of the bar when it is started, and the windows
    // that it arranges are those of the arranging of windows above.
    workspaces: {
      // The page of Settings that is open shows what the bar keeps or deletes.
      store: workspaceStoreOver(workspacesFile, () =>
        windows.broadcast('workspaces:changed', null),
      ),
      isPrivate: () => privateSession.isOn(),
      newId: randomUUID,
      logger,
    },
    // Focus mode (Settings > Tools, off until the user turns it on): a time that ends by itself, during which the notices that arrive by themselves are held back by the notifier, and the windows of the programs
    // that were named are kept minimized (through the arranging of windows above). It keeps nothing on the disk.
    focus: { notifier, isPrivate: () => privateSession.isOn(), logger },
    // Summarizing a document (Settings > Tools, off until the user turns it on): the file is read as the project files are, and its words go to one model, the one that the routing chooses, on this PC
    // unless the cloud was allowed and asked about. The log of Guardian says that it happened, never which file.
    summaries: {
      disk: createNodeProjectDisk(createLazyFileFlagsPort()),
      protectedPaths: () => protectedRoots,
      isLocal: (path) => fileOps.isLocal(path),
      // Where a path really is, without following a link to another PC.
      resolve: (path) => fileOps.realpath(path),
      models: createSummaryModels({ chat }),
      isPrivate: () => privateSession.isOn(),
      nonce: () => randomBytes(8).toString('hex'),
      audit: summaryAudit({
        append: (record) => guardianCore.audit().append(record),
        isPrivate: () => privateSession.isOn(),
        logger,
      }),
    },
    // The palette of the bar (Settings > Tools, off until the user turns it on): it offers what the commands, the pages of Settings and the apps of the PC are called, and reads nothing that the other tools do not.
    palette: {
      commands: () => allCommands,
      routes: (text) => assistantService.routesTo(text),
      apps: system,
      newId: randomUUID,
      isPrivate: () => privateSession.isOn(),
      forget: () => windows.broadcast('palette:forget', null),
    },
    // Summarizing, rewriting and translating what was copied (Settings > Tools, off until the user turns it on): the same models as a summary of a document, with the same question before the cloud.
    writing: {
      models: createSummaryModels({ chat }),
      audit: writingAudit({
        append: (record) => guardianCore.audit().append(record),
        isPrivate: () => privateSession.isOn(),
        logger,
      }),
    },
    transfer: {
      windows: {
        visible: async (signal) => {
          await pasteTarget.ready();
          return toolsWindowProbe.visible(signal);
        },
        notShown: async (signal, wanted) =>
          (await toolsWindowProbe.notShown?.(signal, wanted)) ?? null,
        activate: (window, signal) => toolsWindowProbe.activate(window, signal),
        foregroundNow: () => toolsWindowProbe.foregroundNow?.() ?? null,
        classOf: (window) => pasteTarget.classOf(window),
        blocksInput: (window) => pasteTarget.blocksInput(window),
      },
      pasteKeys: (guard) => pasteTarget.pasteKeys(guard),
      copyKeys: (guard) => pasteTarget.copyKeys(guard),
      // The bar stays while the selection is copied in another window, and has the keys again after.
      holdBar: () => assistant.holdBlur(),
      programsOfName: programsOfKnownApp,
      mayPaste: pasteRules({ guardian: () => settings.get().guardian, programsOf }),
      audit: transferAudit({
        append: (record) => guardianCore.audit().append(record),
        isPrivate: () => privateSession.isOn(),
        logger,
      }),
    },
  });
  // What the palette looked for and listed is forgotten with the bar, and a stop ends what it is opening.
  assistant.onVisibility((visible) => {
    if (!visible) hiveTools.barHidden();
  });
  stop.register({ id: STOP_OPERATIONS.palette, cancel: () => hiveTools.stopPalette() });
  // "This window" is the window that was in front when the bar was opened.
  noteForeground = () => hiveTools.noteForeground();
  paletteOpening = () => hiveTools.paletteOpening();
  const focus = hiveTools.services.focus;
  if (focus !== undefined) {
    focusNow = () => focusView(focus.status());
    endFocus = () => void focus.end('user');
    // Focus began, was extended, changed what it keeps out of the way or ended: the chip of the bar and the page of Settings are told (a window that is not there fetches it when it is shown), and the tray says when it ends.
    focus.onChange((status) => {
      windows.broadcast('focus:changed', focusView(status));
      tray.refresh();
    });
    // A stop ends the keeping of the windows out of the way, and the rest of focus goes on; Esc, which closes the bar, is not a stop of it.
    stop.register(focusStop(focus));
  }
  privateSession.onChange((on) => {
    if (!on) hiveTools.endPrivateSession(queen?.manager.overview());
  });
  // A private session began or ended: the clipboard history pauses, or starts again from where the clipboard stands then.
  privateSession.onChange(() => hiveTools.refresh());
  hiveTools.handle(router);
  // A history that was left on in an earlier session starts looking again with the program.
  hiveTools.refresh();
  services.tools = hiveTools.services;
  // The files of the one project folder that the user chose (AG-07): read for a task once Settings > AI has the switch on and a folder, and changed only with the second switch on and the user's word
  // for each change. Nothing in it is run, a drive that is not of this PC is not looked at, and no place that agents are kept out of is in it.
  const projectReader = createProjectReader({
    disk: createNodeProjectDisk(createLazyFileFlagsPort(), undefined, createLazyPlaceFile()),
    drives,
    protectedRoots: () => protectedRoots,
    profile: () => app.getPath('home'),
  });
  const projectFiles = createDeveloperTools({
    reader: projectReader,
    enabled: () => settings.get().ai.agentDeveloper,
    folder: () => settings.get().ai.developerFolder,
    hide: () => settings.get().guardian.hideSecrets,
    permitted: () => settings.get().guardian.fileAccess !== 'deny',
    editable: () => settings.get().ai.agentDeveloperEdits,
    readOnly: readOnlyNow,
    // The command that the user wrote for the tests of the folder: run only after the window that shows it, held so that all it starts can be ended, and shown in the tray while it runs.
    runner: trackCommandRuns(createCommandRunner(), (running) => tray.setCommandRunning(running)),
    testCommand: () => settings.get().ai.developerTestCommand,
    changes: (listener) => settings.onChange(listener),
  });
  // Which window is where, as Windows tells it: for the screen tools of the Queen, and for the note of the program that was in front.
  const queenWindows = createLazyWindowProbe({
    selfPid: process.pid,
    ownImages: () => [process.execPath, engines.imagePath()],
  });
  // The program that was in front when the bar was opened, told to the Queen for a task when the user switched it on (VI-12): only its name from a fixed list, only while Guardian always allows the
  // screen and no private session is on, and never for a window that Guardian never looks at.
  const activeContext = createActiveContext({
    enabled: () => settings.get().ai.agentActiveContext,
    screenOn: () => settings.get().ai.driveEnabled && engines.status().state === 'ready',
    screenAlways: () => settings.get().guardian.screenAccess === 'allow',
    isPrivate: () => privateSession.isOn(),
    mayLookAt: (window) =>
      !isOffLimits(
        settings.get().guardian,
        {
          app: window.app ?? undefined,
          title: window.title,
          titleCut: window.titleCut,
        },
        programsOf,
      ),
    programName,
    probe: queenWindows,
    now: () => Date.now(),
  });
  noteProgram = () => activeContext.note();
  privateSession.onChange(() => activeContext.modeChanged());
  queen = createQueen({
    guardian,
    chat,
    settings: () => settings.get(),
    files: filePort,
    mail: createMailPort({ openExternal: (url) => shell.openExternal(url) }),
    // The families of tools that join the Queen's, each held to the same gate and the same stop: the everyday tools of this PC (Settings > Tools) and the
    // tools of the PC doctor. One list: a family is added to it, and not as another property of this object.
    families: [hiveTools.family, doctor.family, pageReader, projectFiles, pluginTools],
    // A web address, a file or a mail draft that a task opens is opened by the program the user chose for it, and the
    // rules for apps are held to that program: Windows is asked which one it is before Guardian is.
    handlers,
    programsOf,
    rollback,
    drive: {
      desktop: screenEngine,
      // Which window is where, as Windows tells it: a step is asked about as the window it lands in, and Beekeeper's own
      // windows and those of the screen engine are never worked. Where it cannot tell, nothing is done on the screen.
      windows: queenWindows,
      // The words on a picture of the screen, read on this PC: their text for the model, and where each of them is, by
      // which a step is judged besides what the model says it does.
      screenText: createScreenText(ocr),
      cover: createPictureCover(),
      // What is in a window (its controls and the words in view), asked of Windows UI Automation by a helper script that is
      // run with the signal of the task, for the tools that read a window and point at one of its controls.
      windowReader: createWindowReader({
        run: (args, signal) => system.readWindowTree({ ...args }, signal),
        logger,
        hide: (text) => (settings.get().guardian.hideSecrets ? hideJoined(text) : text),
      }),
      enabled: () => settings.get().ai.driveEnabled && engines.status().state === 'ready',
      // The engine stops itself when the user presses Escape twice: that is the emergency stop, for everything.
      stopAll: () => {
        stop.trigger('takeover');
      },
    },
    services: () => services,
    commandSettings: () => toCommandSettings(settings.get(), ai.isConfigured()),
    turns: () => assistantService.getTurns(),
    // The memories of the user that match a task are given to the model that plans it, before every turn of the task (a memory that is off, or
    // holds nothing that matches, gives none), and only to a model on this PC: the chat runner gives them to a provider in the cloud only when
    // it is told that it may.
    memory: (request) => memory.forPlanner(request),
    // The program that was in front when the bar was opened, for a task of hers (VI-12, off until the user switches it on).
    hint: (signal) => activeContext.acquire(signal),
    // What a task did is kept for a draft of a workflow only while workflows are on, and a run of a workflow starts through her one slot and is put in the history.
    workflows: workflows.forQueen,
    // What each task that is over is recorded as (the numbers of how it went), when the history allows it.
    activity: hiveActivity,
    isPrivate: () => privateSession.isOn(),
    logger,
    newId: randomUUID,
  });
  workflows.attach(queen);
  learned.watch(queen.manager);
  // The daily tidying of what was learned: a timer that exists only while learning is on.
  learned.start();
  // The page of the Hive in Settings: asked for when it opens, and told of every change after, while the window is there (a window that is not open is not queued for: its page asks when it opens).
  hiveMonitor = new HiveMonitor({
    manager: queen.manager,
    activity: hiveActivity,
    send: (snapshot) => {
      if (windows.isLoaded('settings')) windows.send('settings', 'hive:activityChanged', snapshot);
    },
  });
  hiveMonitor.start();
  registerHiveHandlers({ router, manager: queen.manager, monitor: hiveMonitor });
  // The project folder of agents is named by the dialog of Windows, over the settings window, and by nothing that a page sends.
  registerDeveloperHandlers({
    router,
    reader: projectReader,
    settings,
    pickFolder: createFolderPicker(() => windows.get('settings')),
    notSaved: NOT_SAVED,
  });
  registerPluginHandlers({
    router,
    store: pluginStore,
    folder: pluginsFolder,
    enabled: () => settings.get().ai.agentPlugins,
    confirm: (pages) => workflows.confirm(pages, 'settings'),
    saved: () => pluginPins.flush(),
    openFolder: async () => {
      await mkdir(pluginsFolder, { recursive: true });
      return (await shell.openPath(pluginsFolder)) === '';
    },
    notSaved: NOT_SAVED,
  });
  // The tray shows that a task is working the screen (GU-02), beside what the card of the task says, and has an item that stops it.
  queen.manager.onChange(trackScreenUse((inUse) => tray.setScreenInUse(inUse)));
  // What the doctor offered to a task is let go when the task ends, whichever way it ends.
  queen.manager.onChange((view) => {
    if (isTaskFinished(view.state)) doctor.service.forget(taskScope(view.id));
  });
  // How a task that a saved request started went is written beside that request in the history (UX-15).
  queen.manager.onChange(assistantService.followTask);
  memory.handle(router);
  learned.handle(router);
  workflows.handle(router);
  presentTasks({
    manager: queen.manager,
    send: (view) => windows.send('assistant', 'hive:task', view),
    isBarVisible: () => assistant.isVisible(),
    // A question that a task waits on is essential. The end of a task is what the person asked for, so it is never held back by focus mode: its answer would be lost.
    notify: ({ title, body, question }) => {
      notifier.notify({
        title,
        body,
        kind: question === true ? 'essential' : 'own',
        onClick: () => assistant.show({ listen: false, source: 'api' }),
      });
    },
  });
  registerCircleHandlers(router, { service: circleService, controller: circle, windows });
  registerAiHandlers(router, {
    ai,
    usage: usageMeter,
    keys,
    settingsView,
    windows,
    testElevenLabs: () =>
      features?.speech.testElevenLabs() ??
      Promise.resolve({ ok: false, message: 'Speech is not ready yet.' }),
  });
  features = createFeatures({
    ctx,
    router,
    captures,
    ocr,
    netFetch,
    captureScreen: captureWithoutOverlays,
    notifier,
    scrollHost: {
      stop,
      hideOverlays() {
        assistant.suspend();
        edgeGlow.suspend();
        return () => {
          edgeGlow.resume();
          assistant.resume();
        };
      },
    },
  });

  // ---- tray first (spec 7: cold start to tray ready < 2.5 s) -----------------------------------------
  tray.create();
  void readTaskbarTheme().then((theme) => tray.setTaskbarTheme(theme));
  logger.info(`Tray ready ${Date.now() - STARTED_AT} ms after launch`);

  // ---- live settings ------------------------------------------------------------------------------
  // A key goes only to the address it was entered for: when an address moves to another host, its key is deleted.
  forgetKeysWhenAddressesMove({ settings, keys, env: azureEnv, logger });
  const applyLoginItem = (enabled: boolean): void => {
    // An end-to-end run must not change what starts with Windows: the build under test shares its name with the installed one.
    if (!app.isPackaged || portable || e2e) return;
    app.setLoginItemSettings({ openAtLogin: enabled, args: ['--hidden'] });
  };
  settings.onChange((next, previous) => {
    if (next.general.theme !== previous.general.theme) nativeTheme.themeSource = next.general.theme;
    // The sound of a live conversation would go somewhere else: its switch is turned off, to be turned on where the new place is shown (after the others were told
    // of this change), and one that is on ends when the settings no longer allow it.
    if (liveConsentMoved(next, previous, azureEnv)) {
      queueMicrotask(() => settings.update({ voice: { liveConversation: false } }));
    }
    live.settingsChanged();
    // Read-only mode began: what was waiting for a click or counting down is not done after it.
    if (!previous.guardian.readOnly && next.guardian.readOnly) {
      confirmations.cancelChanges();
      // Nothing is pointed out in read-only mode (ME-14): what was offered is void, and the bar drops its card.
      learned.suggest.switched();
      windows.send('assistant', 'suggestions:withdrawn', null);
    }
    // The microphone was switched off (GU-01): what records lets go of it, and whatever a page says or does, what may still hold it is destroyed. (The bar's own settings
    // listener gives up a capture and goes on with what it says; the wake word is looked at with every change of the voice settings, below.)
    if (previous.voice.microphoneAllowed && !next.voice.microphoneAllowed) {
      features?.dictation.cancel('mic-off');
      revokeMicrophone({
        windows,
        grants: microphoneGrants,
        assistant,
        openers,
        glow: edgeGlow,
        tray: trayState,
        settings,
        notSaved: NOT_SAVED,
      });
    }
    // The switch of the memory turned: told to it as well as seen by it, so that off and on again between two looks is not missed.
    if (next.memory.enabled !== previous.memory.enabled) memory.modeChanged();
    // The same for what Beekeeper learns from how it is used (ME-04, ME-05): its own switch. The pointing out in the bar needs it: a card that was drawn before it was turned off is not the user's to answer.
    if (next.memory.learn !== previous.memory.learn) {
      learned.modeChanged();
      learned.suggest.switched();
    }
    // A question whether words about the user's files may be a task was asked under the AI settings of then (which model plans, whether tasks are on): a yes after a change of them starts none.
    if (JSON.stringify(next.ai) !== JSON.stringify(previous.ai)) {
      assistantService.withdrawTaskOffers();
    }
    // A bee that the user made is not changed while it works (AG-14): a task that has one of the bees that were changed, or taken away, at work is stopped (the settings do not reach a bee that has begun).
    if (JSON.stringify(next.ai.customBees) !== JSON.stringify(previous.ai.customBees)) {
      queen?.manager.revokeBees(changedBees(previous.ai.customBees, next.ai.customBees));
    }
    // And for the record of how the tasks went (AG-16), which follows "Save conversation history".
    if (next.privacy.saveHistory !== previous.privacy.saveHistory) {
      hiveActivity.modeChanged();
      hiveMonitor?.changed();
      // A request that is under way is not saved to the history across a switch that was turned off and on again (c-sec 024705 F1).
      assistantService.historySwitched();
    }
    // The keeping of the last conversation (LV-14) and the history that it needs: turned off, what was kept is erased and what was brought back is dropped.
    if (
      next.privacy.saveHistory !== previous.privacy.saveHistory ||
      next.privacy.keepConversation !== previous.privacy.keepConversation
    ) {
      if (!(next.privacy.saveHistory && next.privacy.keepConversation)) {
        assistantService.forgetRestored();
      }
      void conversationKeeper.sync();
    }
    // The switch of the pointing out in the bar (ME-14): what was offered is not what the user turned on, or off.
    if (next.memory.suggestions !== previous.memory.suggestions) learned.suggest.switched();
    // What may be told of the program that was in front (VI-12) changed: what was noted before is not told, also after a switch that was turned off and on again.
    if (
      next.ai.agentActiveContext !== previous.ai.agentActiveContext ||
      next.ai.driveEnabled !== previous.ai.driveEnabled ||
      next.guardian.screenAccess !== previous.guardian.screenAccess
    ) {
      activeContext.modeChanged();
    }
    // The same for the workflows. The switch that lets them run, or keep a task, closes the window that is open and takes back what waits; the switch of the history of the runs is told to the history alone, for it
    // changes nothing of what may be run or kept (a task that finished well stays to be kept, and a keep that is being asked about goes on).
    if (next.workflows.enabled !== previous.workflows.enabled) {
      workflows.modeChanged();
    } else if (next.workflows.history !== previous.workflows.history) {
      workflows.historyChanged();
    }
    if (next.workflows.offers !== previous.workflows.offers) workflows.offersChanged();
    // Switched off: the screen engine is not left running.
    if (previous.ai.driveEnabled && !next.ai.driveEnabled) screenEngine.release();
    // The PC doctor is switched off: what it is doing ends, and nothing that it offered can be taken up after.
    if (previous.doctor.enabled && !next.doctor.enabled) doctor.service.disable();
    // Plug-ins were switched on (their folder is read) or off (what is under way stops).
    if (next.ai.agentPlugins !== previous.ai.agentPlugins) {
      if (next.ai.agentPlugins) lookForPlugins();
      else pluginStore.stopAll();
    }
    // "Remember what the doctor finds" turned, or the doctor did: told to the store, so that what was begun before is not written after.
    if (
      previous.doctor.enabled !== next.doctor.enabled ||
      previous.doctor.remember !== next.doctor.remember
    ) {
      doctorHistory.modeChanged();
    }
    // A switch of the everyday tools turned, or read-only mode, the permission to use files or "Keep questions on this PC" did: the clipboard history starts, stops, or forgets what it kept, now, and not at
    // its next look, a search for copies that may not go on stops reading, a summary that a model may no longer write is ended, and the windows that are being arranged or put back are ended (the service
    // looks at the switch and at the mode again at every window, and this is what tells it at once).
    if (
      JSON.stringify(next.tools) !== JSON.stringify(previous.tools) ||
      next.guardian.readOnly !== previous.guardian.readOnly ||
      next.guardian.fileAccess !== previous.guardian.fileAccess ||
      next.ai.localOnly !== previous.ai.localOnly
    ) {
      hiveTools.refresh();
    }
    // The internet checks are switched off: the ones under way end, and nothing that they bring back is told.
    if (previous.doctor.internetChecks && !next.doctor.internetChecks)
      doctor.service.stopInternet();
    // Never for what runs on this PC: what is under way stops, and what was read is let go, so that no model is given it (c-sec 105748 F1).
    if (
      previous.guardian.diagnosticsAccess !== 'deny' &&
      next.guardian.diagnosticsAccess === 'deny'
    ) {
      doctor.service.revoke();
      doctorPage.letGo();
    }
    // The notices or the history of the doctor turned, or the permission for what runs on this PC did: what is under way is worthless, and it begins again or stops.
    const trendsWere = doctorSwitches(previous.doctor).history;
    const trendsAre = doctorSwitches(next.doctor).history;
    // Turned off, the history is removed; turned on, it begins with nothing.
    if (trendsWere !== trendsAre) void doctorTrends.forget();
    else if (previous.doctor.historyDays !== next.doctor.historyDays) void doctorTrends.expire();
    // A switch that deletes turned: what a check of the Doctor page holds of it is shown to no page that asks later (c-cor 192159 F1).
    if (
      previous.doctor.enabled !== next.doctor.enabled ||
      previous.doctor.remember !== next.doctor.remember ||
      trendsWere !== trendsAre
    ) {
      doctorPage.letGo();
    }
    if (
      doctorSwitches(previous.doctor).notify !== doctorSwitches(next.doctor).notify ||
      trendsWere !== trendsAre ||
      previous.guardian.diagnosticsAccess !== next.guardian.diagnosticsAccess
    ) {
      doctorNotices.modeChanged();
      doctorTrends.modeChanged();
      doctorMonitor.refresh();
    }
    if (next.general.startWithWindows !== previous.general.startWithWindows) {
      applyLoginItem(next.general.startWithWindows);
    }
    // The shortcuts are what the settings say: when their file was locked at the start the defaults were registered, and the file that can be read again (this is told when it is) says others.
    hotkeys.reconcile();
    windows.broadcast('settings:changed', settingsView());
    tray.refresh();
    if (JSON.stringify(next.voice) !== JSON.stringify(previous.voice)) {
      wake.evaluate();
      void wake.refreshPower();
    }
  });
  applyLoginItem(settings.get().general.startWithWindows);

  // The wake word needs the offline model: start it as soon as the download finishes.
  let modelWasReady = models.isReady();
  models.onProgress(() => {
    const ready = models.isReady();
    if (ready !== modelWasReady) {
      modelWasReady = ready;
      wake.evaluate();
    }
  });

  nativeTheme.on('updated', () => {
    windows.updateTitleBarOverlays();
    void readTaskbarTheme().then((theme) => tray.setTaskbarTheme(theme));
  });

  // ---- timers -------------------------------------------------------------------------------------
  timers.onFire((record, info) => {
    const title =
      record.type === 'timer' ? "Time's up" : record.type === 'alarm' ? 'Alarm' : 'Reminder';
    // What the person set to be told: it is never held back.
    notifier.notify({
      title,
      body: record.label,
      kind: 'own',
      onClick: () => assistant.show({ listen: false, source: 'api' }),
    });
    assistant.show({ listen: false, source: 'api' });
    windows.send('assistant', 'assistant:timerFired', { timer: record, missed: info.missed });
  });
  timers.start();

  // ---- resilience: sleep/resume, display changes, crashes -------------------------------------------
  const recover = (reason: string): void => {
    logger.info(`Re-registering hotkeys and timers after ${listed(reason, ['resume', 'unlock'])}`);
    const before = hotkeys.status();
    // Windows forgets the shortcuts across sleep: one that another app has taken meanwhile is told.
    const lost = takenNotice(hotkeys.refresh(), () => openers.openSettings('hotkeys'), before);
    if (lost !== null) notifier.notify(lost);
    timers.start();
    assistant.reposition();
  };
  powerMonitor.on('resume', () => recover('resume'));
  powerMonitor.on('unlock-screen', () => recover('unlock'));
  powerMonitor.on('resume', () => workflows.woke());
  const refreshPower = (): void => void wake.refreshPower();
  powerMonitor.on('on-battery', refreshPower);
  powerMonitor.on('on-ac', refreshPower);
  powerMonitor.on('resume', refreshPower);
  const saverPoll = setInterval(refreshPower, 5 * 60_000);
  saverPoll.unref();
  screen.on('display-added', () => assistant.reposition());
  screen.on('display-removed', () => assistant.reposition());
  screen.on('display-metrics-changed', () => assistant.reposition());
  process.on('uncaughtException', (error) =>
    logger.error('Uncaught exception (recovered)', failureForLog(error)),
  );
  process.on('unhandledRejection', (reason) =>
    logger.error('Unhandled rejection (recovered)', failureForLog(reason)),
  );
  app.on('window-all-closed', () => {
    // Beekeeper lives in the tray: closing windows must not quit the app.
  });
  // The quit that was held once for the program of the screen is not held again.
  let leaving = false;
  // What the stores still hold back (a write that waits for its debounce, one that waits to be tried again) is written out at the end of the program, and when Windows ends the session (shutdown, restart, log off:
  // Electron sends no `before-quit` then, and each window is told by `session-end`). They write only what is held back, so that more than once does no harm.
  const flushStores = (): void => {
    settings.flushSync();
    historyStore.flushSync();
    notesStore.flushSync();
    timersStore.flushSync();
    usageStore.flushSync();
    usageLeftover.flushSync();
    phrasesStore.flushSync();
    schedulesStore.flushSync();
    triggersStore.flushSync();
    workspacesFile.flushSync();
    pluginPins.flushSync();
  };
  flushWhenTheSessionEnds({
    windows: () => BrowserWindow.getAllWindows(),
    onWindowCreated: (listener) => {
      app.on('browser-window-created', (_event, window) => listener(window));
    },
    flush: flushStores,
    logger,
  });
  const queenTasks = {
    active: () => {
      const status = queen?.manager.status() ?? null;
      return status !== null && isTaskStatusActive(status);
    },
    idle: () => queen?.manager.idle() ?? Promise.resolve(),
  };
  app.on('before-quit', (event) => {
    if (leaving) return;
    leaving = true;
    // Nothing started on the user's behalf may outlive the app.
    stop.trigger('shutdown');
    // An erase of the kept conversation that failed (another program held its files) is tried once more, and waited for.
    conversationKeeper.settle();
    // The program is asked to stop and is waited for (at the most a moment), so that it lets go of a key that it holds: once the
    // app is gone nothing can do that for it. After it, and for a moment at the most, what the sealed documents still hold back is written out, and so is the record of the task that the
    // stop above ends (it is asked for a moment after the stop).
    if (
      holdQuit({
        engine: (quit) => holdQuitForEngine(screenEngine, quit, logger),
        stores: [
          conversationKeeper,
          storeAtQuit(learned, queenTasks),
          // What the doctor remembers of a task is written when the task ends, which the stop above brings about.
          storeAtQuit(
            { busy: () => doctorHistory.busy, idle: () => doctorHistory.idle() },
            queenTasks,
          ),
        ],
        quit: () => app.quit(),
        logger,
      })
    ) {
      event.preventDefault();
    }
    learned.stop();
    engines.dispose();
    hotkeys.dispose();
    updates.stop();
    timers.dispose();
    workflows.dispose();
    wake.dispose();
    hiveTools.dispose();
    hiveMonitor?.stop();
    doctorMonitor.stop();
    circleService.end();
    void ocr.dispose();
    void features?.dispose();
    flushStores();
    for (const win of BrowserWindow.getAllWindows()) win.removeAllListeners('close');
    tray.destroy();
  });

  // ---- hotkeys, pre-created windows, first run -------------------------------------------------------
  const status = hotkeys.registerAll();
  const taken = takenNotice(status, () => openers.openSettings('hotkeys'));
  if (taken !== null) {
    logger.warn(
      'Some hotkeys could not be registered; the user can pick others in Settings > Hotkeys',
    );
    notifier.notify(taken);
  }
  setTimeout(() => {
    assistant.preload();
    wake.evaluate();
    void wake.refreshPower();
  }, 150);
  setTimeout(() => void loadScreenGrabber(logger), 1000);
  // Index the installed (Start menu and packaged) apps so "open <app>" answers instantly.
  setTimeout(() => {
    system
      .refreshApps()
      .catch((error: unknown) =>
        logger.warn('Indexing the installed apps failed', failureForLog(error)),
      );
  }, 3000);
  if (!settings.get().onboarding.completed) openers.openOnboarding();
  updates.start();

  if (e2e) {
    (globalThis as Record<string, unknown>)['__beekeeper'] = {
      ctx,
      services,
      router,
      features,
      circle,
      circleService,
      ocr,
      // Summary of a real screenshot of the display under the cursor (no pixels leave the process).
      captureStats: async () => {
        const display = displayUnderCursor();
        const started = performance.now();
        const capture = await captureDisplay(display, screen.getAllDisplays(), logger);
        const elapsedMs = Math.round(performance.now() - started);
        const pixels = capture.image.toBitmap();
        let opaque = true;
        let lit = 0;
        let samples = 0;
        for (let offset = 0; offset + 3 < pixels.length; offset += 4 * 997) {
          samples += 1;
          if (pixels[offset + 3] !== 255) opaque = false;
          if (pixels[offset] || pixels[offset + 1] || pixels[offset + 2]) lit += 1;
        }
        return {
          elapsedMs,
          width: capture.width,
          height: capture.height,
          expected: nativeSize(display),
          opaque,
          litFraction: samples === 0 ? 0 : lit / samples,
        };
      },
      // Saves a screenshot of the display under the cursor, or of a rectangle of it (in DIPs).
      captureRegion: async (
        savePath: string,
        rect?: { x: number; y: number; width: number; height: number },
      ) => {
        const display = displayUnderCursor();
        const capture = await captureDisplay(display, screen.getAllDisplays(), logger);
        let image = capture.image;
        if (rect) {
          const origin = screen.dipToScreenRect(null, display.bounds);
          const target = screen.dipToScreenRect(null, rect);
          const x = Math.max(0, target.x - origin.x);
          const y = Math.max(0, target.y - origin.y);
          image = image.crop({
            x,
            y,
            width: Math.min(capture.width - x, target.width),
            height: Math.min(capture.height - y, target.height),
          });
        }
        await writeFile(savePath, image.toPNG());
      },
    };
  }
  return ctx;
}
