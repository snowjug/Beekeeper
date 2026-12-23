/**
 * The workflows as the application puts them together: the files over the folder of the user data, the store and the history over them, the approvals, the one native window, and the service that
 * runs a workflow and keeps a task as one. It is made in one place, in STAGES, because the service needs the Queen (her manager and her tools) and the Queen needs what the workflows give her:
 *
 *  1. `createWorkflows` makes the store, the history, the approvals and the window, and `forQueen` is what the Queen is given (the switch, the digest of a workflow, the history of a run);
 *  2. `attach(queen)` makes the service over her manager and her tools, and the transfer of workflows to and from files over the same window, and from then on the page may ask;
 *  3. `handle(router)` answers the channels, and is the last: nothing is asked of the workflows before the Queen is there, and asking before `attach` is a mistake that stops the start.
 *
 * It is off until the user turns it on (`enabled`), and nothing is read or written for a user who did not: the files are read when they are first used, and a run keeps nothing in the history unless
 * that switch is on.
 */
import { createHash } from 'node:crypto';
import type { RollbackView, UndoResult } from '@shared/guardian/rollback';
import { failureForLog } from '@shared/failure';
import { workflowDigest, type Sha256 } from '@shared/hive/workflow';
import type { WorkflowRunRefusal, WorkflowsView } from '@shared/hive/workflowPage';
import { isWorkflowTool, WORKFLOW_TOOLS } from '@shared/hive/workflowReview';
import type { Logger } from '@shared/logger';
import type { StartResult } from '../hive/queen/manager';
import type { Queen, QueenDeps } from '../hive/queen/queen';
import { ONE_TIME_TOOLS } from '../hive/workflows/collect';
import { toolboxDescriber } from '../hive/workflows/describe';
import { WorkflowApprovals } from '../hive/workflows/approvals';
import type { IpcRouter } from '../ipc/router';
import { Backoff } from '../services/backoff';
import type { StopContext, StopSource } from '../guardian/stop';
import type { Notice } from '../notifier';
import {
  defaultClearTimer,
  defaultSetTimer,
  type ClearTimer,
  type SetTimer,
} from '../services/timers';
import type { ConfirmPage } from './confirmation';
import { Confirmer, type Confirmed, type ConfirmOwner, type ConfirmPort } from './confirmer';
import { createDiskWorkflowFiles, pauseSync } from './diskFiles';
import type { DraftModel } from './draft';
import { WorkflowFile } from './file';
import { registerWorkflowHandlers } from './handlers';
import { WorkflowHistory } from './history';
import { HistoryFile } from './historyFile';
import { isUserStop, mayBeOffered, WorkflowOffers } from './offers';
import { WorkflowPhrases, type PhraseDocument } from './phrases';
import { WorkflowRecorder, type RecorderPorts } from './recorder';
import { TriggerWatch, type TriggerWatchDeps } from './triggerWatch';
import { WorkflowTriggers, type TriggerDocument } from './triggers';
import type { WorkflowFiles } from './ports';
import { WorkflowSchedules, type ScheduleDocument } from './schedules';
import { WorkflowService, type WorkflowAsk } from './service';
import { WorkflowStore } from './store';
import { WorkflowTransfer, type TransferPorts } from './transfer';

export interface WorkflowsDeps {
  /** The folder of the workflows, inside the folder of the user data. */
  dir: string;
  /** The switch of the workflows. */
  enabled: () => boolean;
  /** The switch of the history of the runs. */
  history: () => boolean;
  /** A private session is on. */
  isPrivate: () => boolean;
  /** The file of the phrases that the user gave to workflows (LE-06): a `JsonStore<PhraseFile>` is one. */
  phrases: PhraseDocument;
  /** Whether Beekeeper reads these words as something of its own, so that they cannot be the phrase of a workflow. */
  reads: (words: string) => boolean;
  /** The model that drafts a workflow from what the user wrote (LE-05): the chat runner, or a fake. */
  model: DraftModel;
  /** A run that a phrase asked for was refused after its window was open, for a reason that the user did not choose. */
  notice: (reason: WorkflowRunRefusal) => void;
  /** The file of the times at which workflows are offered (LE-07): a `JsonStore<ScheduleFile>` is one. */
  schedules: ScheduleDocument;
  /** The file of the triggers at which workflows are offered (LE-08): a `JsonStore<TriggerFile>` is one. */
  triggers: TriggerDocument;
  /** How the folders and the windows that the triggers name are watched. */
  watch: Pick<TriggerWatchDeps, 'watchFolder' | 'filesIn' | 'folderAt' | 'windows'>;
  /** The window of Windows in which the user chooses the folder of a trigger: its path, or null when nothing was chosen. */
  chooseFolder: () => Promise<string | null>;
  /** The switch of the offers of the workflows that have a time or a trigger. */
  offersEnabled: () => boolean;
  /** A notice of the PC that a workflow is due, or that an offer of it has passed. */
  notify: (notice: Notice) => void;
  /** What a recording watches (LE-01, LE-02). */
  recording: RecorderPorts;
  /** The planner that a workflow is handed to (LE-04, LE-09). */
  planner: {
    available: () => boolean;
    start: (instruction: string) => StartResult;
  };
  /** A recording is watching now, or no longer is: what shows it on the PC (the tray) is told. */
  recordingShown?: (watching: boolean) => void;
  /** The clock of the times (`PC_CLOCK`), where a test puts its own. */
  clock?: { setTimer: SetTimer; clearTimer: ClearTimer; timeZone: () => string };
  /** The page of the settings is told that the workflows changed, with the view as it stands. What this does or throws is of no concern to the change. */
  changed: (view: WorkflowsView) => void;
  /** The native window in which the user confirms (Electron's message box, or a fake). */
  confirm: ConfirmPort;
  /** The windows of Windows in which the user names a file to export to or to import, and the file itself (`createElectronTransferPorts`, or a fake). */
  transfer: TransferPorts;
  /** What Guardian recorded that can be put back (GU-18), asked for at every use: in the application the register is made after the workflows. */
  undo: () => {
    list(): readonly RollbackView[];
    undoTask(taskId: string, options?: { signal?: AbortSignal }): Promise<UndoResult[]>;
  };
  /** Puts the bar in front, pinned and without listening, when a run has begun (see `WorkflowServiceDeps.reveal`). */
  reveal?: () => void;
  /** An id for a workflow and for a run: random, of letters, digits, `-` and `_`, 8 to 40 of them. */
  newId: () => string;
  /** The token of an approval: random, and long. */
  newToken: () => string;
  now: () => number;
  /** Milliseconds that only go forward (`performance.now`), for how long a trigger stays quiet; a test gives its own. */
  monotonic?: () => number;
  logger: Logger;
  /** The files that the workflows and the history are kept in, where a test puts its own in place of the folder `dir` of the disk. */
  files?: WorkflowFiles;
  /** The SHA-256 of a text, as lower-case hexadecimal. */
  sha256?: Sha256;
}

export interface Workflows {
  store: WorkflowStore;
  history: WorkflowHistory;
  /** What the Queen is given (`QueenDeps.workflows`). */
  forQueen: NonNullable<QueenDeps['workflows']>;
  /** The Queen is made: the service is made over her manager and her tools. Until then nothing can be asked of the workflows. */
  attach: (queen: Pick<Queen, 'manager' | 'toolbox'>) => void;
  /** Answers the channels of the page of the settings and of the button of a card. It needs `attach`. */
  handle: (router: Pick<IpcRouter, 'handle'>) => void;
  /**
   * The switch of the workflows, or the private session, changed (told by whoever changes it: every start and end of a private session, and every change of the switch, whichever way it was
   * made): the window that is open is closed, what waits is taken back, the run of a workflow that is under way is ended when workflows are not allowed any more, and the page is told.
   */
  modeChanged: () => void;
  /**
   * The switch of the history of the runs changed (told by whoever changes it, whichever way it was made): the history is told, so that a run that began under the old switch is not kept, or lost, by the new one, and the page is told.
   * Whether a workflow may be run or kept did not change, so what waits, the window that is open, the records of the tasks that finished and the task that runs are as they were.
   */
  historyChanged: () => void;
  /**
   * What Guardian can put back changed (a run made a change, one was put back or forgotten, a private session ended): the page is told, for how many changes of the last run of a workflow can be put back
   * is in what it shows. It needs no `attach`.
   */
  undoChanged: () => void;
  /** A stop was made: the window is closed, the offers that were shown pass (a stop of the user's) and are held back (an emergency stop). How many windows that was, for the report of the stop. */
  stopped: (source?: StopSource, context?: StopContext) => number;
  /** The switch of the offers changed: what an emergency stop held back is let go when it is turned on. */
  offersChanged: () => void;
  /** The PC woke: the times are worked out again, for the timer of a PC that slept runs late. */
  woke: () => void;
  /** The page of the settings is gone (closed, or its process died): a draft that it asked for is dropped. */
  settingsGone: () => void;
  /** The end of the program: no more offers are made, and the file of the times is not looked at again. */
  dispose: () => void;
  /** Ends the watching of a recording (LE-02); what was noticed waits to be reviewed. */
  stopRecording: () => void;
  /** Whether a window of the workflows is open now, or what a run changed is being put back, which a stop would end: the assistant does not give "forget that" to the memory while one is. It needs no `attach`. */
  stoppable: () => boolean;
  /**
   * The one native window of the app, for what else is confirmed in it (a plug-in, AG-17; lines that a task would write, AG-07): a stop, a private session or the switch of the workflows closes it,
   * and its answer is then a no.
   */
  confirm: (pages: readonly ConfirmPage[], owner: ConfirmOwner) => Promise<Confirmed>;
  /** Closes the window that is open, whose answer is then a no. */
  abortConfirm: () => void;
  /** What was said or typed is the phrase of a workflow (LE-06): its window is opened, and what that came to is told. Null when the words are no phrase, and until `attach`. */
  askByPhrase: (said: string) => WorkflowAsk | null;
}

const sha256Of: Sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

/** The clock of the times of the workflows: the timers of Node, which keep no process alive, and the zone of the PC as it is when it is asked. */
const PC_CLOCK: NonNullable<WorkflowsDeps['clock']> = {
  setTimer: defaultSetTimer,
  clearTimer: defaultClearTimer,
  timeZone: () => Intl.DateTimeFormat().resolvedOptions().timeZone,
};

export function createWorkflows(deps: WorkflowsDeps): Workflows {
  const sha256 = deps.sha256 ?? sha256Of;
  const files = deps.files ?? createDiskWorkflowFiles(deps.dir);
  let service: WorkflowService | null = null;
  let transfer: WorkflowTransfer | null = null;
  let offers: WorkflowOffers | null = null;
  let looks: Backoff | null = null;

  const publish = (): void => {
    if (service === null) return;
    try {
      deps.changed(service.view());
    } catch {
      // A page that could not be told sees the change when it asks.
    }
  };

  const store = new WorkflowStore({
    file: new WorkflowFile({ files, sha256, pause: pauseSync }),
    sha256,
    newId: deps.newId,
    now: deps.now,
    enabled: deps.enabled,
    isPrivate: deps.isPrivate,
    changed: publish,
  });
  const history = new WorkflowHistory({
    file: new HistoryFile({ files, sha256, pause: pauseSync }),
    newId: deps.newId,
    enabled: deps.history,
    isPrivate: deps.isPrivate,
    changed: publish,
  });
  const approvals = new WorkflowApprovals({
    now: deps.now,
    newToken: deps.newToken,
    isPrivate: deps.isPrivate,
  });
  const confirmer = new Confirmer(deps.confirm, publish);
  // The watch of the triggers runs only while offers may be made; it is set again at every change of that, and of the triggers.
  let armTriggers: () => void = () => undefined;
  let watch: TriggerWatch | null = null;
  let recorder: WorkflowRecorder | null = null;

  return {
    store,
    history,
    forQueen: {
      enabled: deps.enabled,
      digestOf: (workflow) => workflowDigest(workflow, sha256),
      // A run is kept only if the history was on and no private session was when it began (the history says so with no ticket), and is put in when the run is over.
      recording: () => {
        const ticket = history.begin();
        return ticket === null
          ? null
          : (run) => {
              void history.finish(ticket, run).then(({ outcome }) => {
                // A run that could not be written is lost, so it is said: a word of a closed list, and no more.
                if (['invalid', 'unreadable', 'failed', 'unknown'].includes(outcome)) {
                  deps.logger.warn('A run of a workflow could not be put in the history', {
                    outcome,
                  });
                }
              });
            };
      },
    },
    attach: (queen) => {
      const describe = toolboxDescriber({
        toolbox: queen.toolbox,
        now: () => new Date(deps.now()),
      });
      const schedules = new WorkflowSchedules(deps.schedules);
      // A file of the times that cannot be read now (a program has it open) is looked at again until it can be, and its times and its hold are taken then. It is listened for before the first read, for any read may be the one that finds it.
      deps.schedules.onRecovered?.(() => {
        offers?.set(schedules.all());
        armTriggers();
        publish();
      });
      const triggers = new WorkflowTriggers(deps.triggers);
      const phrases = new WorkflowPhrases(deps.phrases);
      const clock = deps.clock ?? PC_CLOCK;
      const nameOf = (id: string): string | null => {
        const workflow = store.get(id)?.workflow;
        return workflow !== undefined && mayBeOffered(workflow) ? workflow.name : null;
      };
      offers = new WorkflowOffers({
        now: deps.now,
        ...clock,
        enabled: () => deps.enabled() && deps.offersEnabled(),
        isPrivate: deps.isPrivate,
        nameOf,
        notify: deps.notify,
        open: (id) => {
          // The window of the steps is over the bar, which is put in front first.
          deps.reveal?.();
          const ask = service?.askToRun(id) ?? null;
          if (ask === null) deps.notice(deps.enabled() ? 'missing' : 'off');
          else if (ask.refusal !== null) deps.notice(ask.refusal);
        },
        holds: schedules,
        logger: deps.logger,
      });
      let shown = false;
      const watching = new WorkflowRecorder({
        ports: deps.recording,
        now: deps.now,
        setTimer: clock.setTimer,
        clearTimer: clock.clearTimer,
        logger: deps.logger,
        changed: () => {
          const on = watching.view()?.state === 'recording';
          if (on !== shown) {
            shown = on;
            deps.recordingShown?.(on);
            if (on) {
              deps.notify({
                title: 'Beekeeper is recording what you do',
                body: 'Press Stop and review in Settings > Workflows when you are done.',
                kind: 'own',
              });
            }
          }
          publish();
        },
        timedOut: () =>
          deps.notify({
            title: 'The recording ended',
            body: 'Review or discard it in Settings > Workflows.',
            kind: 'own',
          }),
      });
      recorder = watching;
      service = new WorkflowService({
        store,
        history,
        approvals,
        recorder: watching,
        planner: deps.planner,
        manager: queen.manager,
        undo: {
          list: () => deps.undo().list(),
          undoTask: (taskId, options) => deps.undo().undoTask(taskId, options),
        },
        describe,
        schemaOf: (tool) => queen.toolbox.get(tool)?.args,
        model: deps.model,
        // The tools that a workflow may hold, and that are on: a draft is offered no other. An alarm or a reminder is for one moment, and what a step only looks up (a sum, the time) a run does not show.
        draftTools: () =>
          queen.toolbox
            .definitions()
            .filter(
              (tool) =>
                isWorkflowTool(tool.name) &&
                WORKFLOW_TOOLS[tool.name] !== 'observe' &&
                !ONE_TIME_TOOLS.has(tool.name),
            ),
        confirmer,
        changed: publish,
        reveal: deps.reveal,
        enabled: deps.enabled,
        isPrivate: deps.isPrivate,
        phrases,
        schedules,
        triggers,
        armTriggers: () => armTriggers(),
        chooseFolder: deps.chooseFolder,
        unwatched: (path) => watch?.unwatched().has(path) === true,
        programs: async () => {
          const windows = await deps.watch.windows(new Set());
          if (windows === null) return [];
          return [...new Set(windows.flatMap((one) => (one.app === null ? [] : [one.app])))].sort();
        },
        offers,
        reads: deps.reads,
        notice: deps.notice,
        logger: deps.logger,
      });
      offers.set(schedules.all());
      watch = new TriggerWatch({
        monotonic: deps.monotonic ?? (() => performance.now()),
        setTimer: clock.setTimer,
        clearTimer: clock.clearTimer,
        ...deps.watch,
        happened: (id) => offers?.happened(id),
        // The page says which folder cannot be watched.
        changed: publish,
        logger: deps.logger,
      });
      armTriggers = () => {
        const all = triggers.all();
        offers?.setTriggers(all);
        // While the file that keeps the hold of a stop cannot be read, a hold may be in it: nothing is watched. It is asked before paused(), for reading it may bring the hold back.
        const active =
          deps.enabled() &&
          deps.offersEnabled() &&
          !deps.isPrivate() &&
          deps.schedules.isReady?.() !== false &&
          offers?.paused() === false;
        // A workflow that may not be offered is not watched for.
        watch?.set(
          all.filter(([id]) => nameOf(id) !== null),
          active,
        );
      };
      // The file of the workflows too: the triggers are armed by the names that it gives, and no one else looks again when it could not be read. Whether it could is noted before they are armed.
      const readable = (): boolean => {
        const { state } = store.view();
        return state !== 'locked' && state !== 'unavailable';
      };
      let named = readable();
      armTriggers();
      // What was kept for a workflow that is not there any more (a deletion could not take it off the disk) is taken away once its file and that of the workflows can be read: at the start, and when one of those files can be.
      const prune = (): void => {
        if (deps.isPrivate()) return;
        const { state, dropped, workflows } = store.view();
        if (state !== 'ready' || dropped > 0) return;
        const kept = new Set(workflows.map((one) => one.id));
        const isKept = (id: string): boolean => kept.has(id);
        const warn = (what: string) => (error: unknown) => {
          deps.logger.warn(
            `The ${what} of deleted workflows could not be taken away`,
            failureForLog(error),
          );
        };
        if (phrases.any()) phrases.prune(isKept).catch(warn('voice commands'));
        triggers.prune(isKept).catch(warn('triggers'));
      };
      deps.triggers.onRecovered?.(() => {
        prune();
        armTriggers();
        publish();
      });
      deps.phrases.onRecovered?.(prune);
      prune();
      looks = new Backoff({
        look: () => {
          const workflows = readable();
          if (workflows && !named) {
            named = true;
            prune();
            armTriggers();
            publish();
          }
          return (
            workflows && deps.schedules.isReady?.() !== false && deps.triggers.isReady?.() !== false
          );
        },
        setTimer: clock.setTimer,
        clearTimer: clock.clearTimer,
      });
      if (!named || deps.schedules.isReady?.() === false || deps.triggers.isReady?.() === false) {
        looks.arm();
      }
      transfer = new WorkflowTransfer({
        store,
        describe,
        confirmer,
        ports: deps.transfer,
        sha256,
        enabled: deps.enabled,
        isPrivate: deps.isPrivate,
        logger: deps.logger,
      });
    },
    handle: (router) => {
      if (service === null || transfer === null) {
        throw new Error('The channels of the workflows were asked for before the Queen was made.');
      }
      registerWorkflowHandlers({ router, service, transfer });
    },
    modeChanged: () => {
      history.modeChanged();
      if (service === null) store.modeChanged();
      else service.modeChanged();
      transfer?.modeChanged();
      offers?.rearm();
      armTriggers();
      publish();
    },
    historyChanged: () => {
      history.modeChanged();
      publish();
    },
    undoChanged: publish,
    offersChanged: () => {
      if (deps.offersEnabled()) offers?.resume();
      else offers?.rearm();
      armTriggers();
      publish();
    },
    woke: () => offers?.rearm(),
    settingsGone: () => service?.settingsGone(),
    dispose: () => {
      looks?.cancel();
      offers?.dispose();
      watch?.dispose();
      recorder?.discard();
    },
    stopped: (source, context) => {
      if (source !== undefined) {
        offers?.stopped(source, context);
        // A stop of the user's ends the watching; what was noticed waits to be reviewed.
        if (isUserStop(source, context)) void recorder?.stopWatching();
      }
      transfer?.stopped();
      const closed = service?.stopped() ?? 0;
      if (source === 'takeover') {
        armTriggers();
        publish();
      }
      return closed;
    },
    stopRecording: () => void recorder?.stopWatching(),
    stoppable: () =>
      confirmer.busy || (service?.puttingBack() ?? false) || (service?.isDrafting() ?? false),
    confirm: (pages, owner) => confirmer.ask(pages, owner),
    abortConfirm: () => {
      confirmer.abort();
    },
    askByPhrase: (said) => service?.askByPhrase(said) ?? null,
  };
}
