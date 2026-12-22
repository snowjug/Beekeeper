/**
 * What a page may do with the workflows: list them (`workflows:view`, with the history of the runs), run one (`workflows:run`, from the settings window), keep the task of a card as one (`workflows:saveTask`, from the
 * assistant), draft one from what the user writes (`workflows:draft`, LE-05, from the settings window), take one out to a file or bring one in (`workflows:export`, `workflows:import`, from the settings window:
 * the user names the file in a window of Windows), and, from the settings window, delete one or all of them, repair the list and start it again (`workflows:delete`, `clear`, `repair`, `startFresh`), delete the
 * history of the runs and start it again (`workflows:clearHistory`, `startFreshHistory`), put back what the last run of a workflow changed (`workflows:undoRun`), and give a workflow a phrase or take it away
 * (`workflows:setPhrase`, LE-06), a time at which it is offered (`workflows:setSchedule`, LE-07), or what on the PC it is offered at (`workflows:setTrigger`, `chooseFolder`, `programs`, LE-08). The router has
 * checked by now that the window is the one that the channel is for and that the payload is what the channel takes (an id of the form that ids have, a whole number for a revision, the stamp of the history as the service
 * writes it, values that are no more than a workflow has parameters, each a text, a number or a boolean, a task id of the length that those have, a description of at most 500 characters). Nothing that comes here is an
 * authority: a run, the keeping of a task or of a draft, an import and a change that cannot be taken back are asked of the user in a native window by the service or the transfer, and the answers are of closed lists
 * (`workflowPage.ts`) that say no word that was sent. What a handler throws never reaches a page as it is: the router answers every channel of this area with one fixed message (`closedErrors.ts`).
 */
import type { IpcRouter } from '../ipc/router';
import type { WorkflowService } from './service';
import type { WorkflowTransfer } from './transfer';

export interface WorkflowHandlerDeps {
  router: Pick<IpcRouter, 'handle'>;
  service: Pick<
    WorkflowService,
    | 'view'
    | 'run'
    | 'saveTask'
    | 'draft'
    | 'record'
    | 'reviewRecording'
    | 'discardRecording'
    | 'adapt'
    | 'editable'
    | 'edit'
    | 'delete'
    | 'clear'
    | 'repair'
    | 'startFresh'
    | 'clearHistory'
    | 'startFreshHistory'
    | 'undoRun'
    | 'setSchedule'
    | 'setTrigger'
    | 'chooseTriggerFolder'
    | 'programs'
    | 'setPhrase'
  >;
  transfer: Pick<WorkflowTransfer, 'exportWorkflow' | 'importWorkflow'>;
}

export function registerWorkflowHandlers({ router, service, transfer }: WorkflowHandlerDeps): void {
  router.handle('workflows:view', () => service.view());
  router.handle('workflows:run', ({ id, values }) => service.run(id, values, 'settings'));
  router.handle('workflows:saveTask', ({ taskId }) => service.saveTask(taskId));
  router.handle('workflows:draft', ({ description }) => service.draft(description));
  router.handle('workflows:record', () => service.record());
  router.handle('workflows:reviewRecording', () => service.reviewRecording());
  router.handle('workflows:discardRecording', () => service.discardRecording());
  router.handle('workflows:adapt', ({ id }) => service.adapt(id));
  router.handle('workflows:editable', ({ id }) => service.editable(id));
  router.handle('workflows:edit', (edit) => service.edit(edit));
  router.handle('workflows:export', ({ id }) => transfer.exportWorkflow(id));
  router.handle('workflows:import', () => transfer.importWorkflow());
  router.handle('workflows:undoRun', ({ id }) => service.undoRun(id, 'settings'));
  router.handle('workflows:setSchedule', ({ id, rule }) => service.setSchedule(id, rule));
  router.handle('workflows:setTrigger', ({ id, program }) =>
    service.setTrigger(id, program === null ? null : { kind: 'program', program }),
  );
  router.handle('workflows:chooseFolder', ({ id }) => service.chooseTriggerFolder(id));
  router.handle('workflows:programs', () => service.programs());
  router.handle('workflows:setPhrase', ({ id, phrase }) => service.setPhrase(id, phrase));
  router.handle('workflows:delete', ({ id, revision }) => service.delete(id, revision, 'settings'));
  router.handle('workflows:clear', ({ revision }) => service.clear(revision, 'settings'));
  router.handle('workflows:repair', ({ revision }) => service.repair(revision, 'settings'));
  router.handle('workflows:startFresh', ({ revision }) => service.startFresh(revision, 'settings'));
  router.handle('workflows:clearHistory', ({ stamp }) => service.clearHistory(stamp, 'settings'));
  router.handle('workflows:startFreshHistory', ({ stamp }) =>
    service.startFreshHistory(stamp, 'settings'),
  );
}
