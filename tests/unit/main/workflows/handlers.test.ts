import { describe, expect, it, vi } from 'vitest';
import { WORKFLOWS_EVENTS, WORKFLOWS_INVOKE } from '@shared/ipc/areas/workflows.channels';
import { canInvoke, canReceive, EVENT_CHANNELS, INVOKE_CHANNELS } from '@shared/ipc/channels';
import { WINDOW_ROLES } from '@shared/windows';
import { validateInvoke } from '@main/ipc/validate';
import { registerWorkflowHandlers } from '@main/workflows/handlers';

// Phase 6, P6-F: the IPC of the workflows: who may ask what, what is taken, and that a page is an asker and never an authority.

type Handler = (input: unknown, context: { role: string; sender: { id: number } }) => unknown;

function setup() {
  const handlers = new Map<string, Handler>();
  const router = {
    handle: (channel: string, handler: Handler) => {
      handlers.set(channel, handler);
    },
  };
  const service = {
    view: vi.fn(() => ({ marker: 'view' })),
    run: vi.fn((_id: string, _values: unknown, _owner: string) => ({ ok: true, taskId: 't1' })),
    saveTask: vi.fn((_taskId: string) => ({ ok: true, id: 'wf-000001', kept: 'saved' })),
    delete: vi.fn((_id: string, _revision: number, _owner: string) => ({ ok: true })),
    clear: vi.fn((_revision: number, _owner: string) => ({ ok: true })),
    repair: vi.fn((_revision: number, _owner: string) => ({ ok: true })),
    startFresh: vi.fn((_revision: number, _owner: string) => ({ ok: true })),
    clearHistory: vi.fn((_stamp: string, _owner: string) => ({ ok: true })),
    startFreshHistory: vi.fn((_stamp: string, _owner: string) => ({ ok: true })),
    undoRun: vi.fn((_id: string, _owner: string) => ({ ok: true, undone: 2, left: 0 })),
    setPhrase: vi.fn((_id: string, _phrase: string | null) => ({ ok: true })),
    editable: vi.fn((_id: string) => ({ ok: false, reason: 'missing' })),
    edit: vi.fn((_edit: unknown) => ({ ok: true, kept: 'saved' })),
    adapt: vi.fn((_id: string) => ({ ok: false, reason: 'no-model' })),
    record: vi.fn(() => ({ ok: true })),
    reviewRecording: vi.fn(() => ({ ok: false, reason: 'nothing' })),
    discardRecording: vi.fn(() => undefined),
    setTrigger: vi.fn((_id: string, _trigger: unknown) => ({ ok: true })),
    chooseTriggerFolder: vi.fn((_id: string) => ({ ok: true })),
    programs: vi.fn(() => ['winword.exe']),
  };
  const transfer = {
    exportWorkflow: vi.fn((_id: string) => ({ ok: true })),
    importWorkflow: vi.fn(() => ({ ok: true, id: 'wf-000002', kept: 'saved' })),
  };
  registerWorkflowHandlers({
    router: router as never,
    service: service as never,
    transfer: transfer as never,
  });
  const call = (channel: string, input?: unknown, role = 'settings'): unknown => {
    const handler = handlers.get(channel);
    if (!handler) throw new Error(`no handler for ${channel}`);
    return handler(input, { role, sender: { id: 1 } });
  };
  return { handlers, service, transfer, call };
}

const ID = 'wf-000001';

describe('the IPC of the workflows', () => {
  it('has a handler for every channel of its area, and for nothing else, and the contract has them all', () => {
    const { handlers } = setup();
    expect([...handlers.keys()].sort()).toEqual(Object.keys(WORKFLOWS_INVOKE).sort());
    for (const channel of Object.keys(WORKFLOWS_INVOKE)) {
      expect(Object.keys(INVOKE_CHANNELS)).toContain(channel);
    }
    expect(Object.keys(WORKFLOWS_EVENTS)).toEqual(['workflows:changed']);
    expect(Object.keys(EVENT_CHANNELS)).toContain('workflows:changed');
  });

  it('is for the settings window, but for the button of the card, which is the assistant’s: no other window lists, runs, keeps, deletes or repairs anything', () => {
    for (const role of WINDOW_ROLES) {
      expect(canInvoke(role, 'workflows:view'), `${role} view`).toBe(role === 'settings');
      expect(canInvoke(role, 'workflows:run'), `${role} run`).toBe(role === 'settings');
      expect(canInvoke(role, 'workflows:saveTask'), `${role} saveTask`).toBe(role === 'assistant');
      expect(canInvoke(role, 'workflows:export'), `${role} export`).toBe(role === 'settings');
      expect(canInvoke(role, 'workflows:import'), `${role} import`).toBe(role === 'settings');
      expect(canInvoke(role, 'workflows:undoRun'), `${role} undoRun`).toBe(role === 'settings');
      expect(canInvoke(role, 'workflows:setPhrase'), `${role} setPhrase`).toBe(role === 'settings');
      expect(canInvoke(role, 'workflows:draft'), `${role} draft`).toBe(role === 'settings');
      expect(canInvoke(role, 'workflows:editable'), `${role} editable`).toBe(role === 'settings');
      expect(canInvoke(role, 'workflows:edit'), `${role} edit`).toBe(role === 'settings');
      expect(canInvoke(role, 'workflows:adapt'), `${role} adapt`).toBe(role === 'settings');
      for (const channel of [
        'workflows:record',
        'workflows:reviewRecording',
        'workflows:discardRecording',
      ] as const) {
        expect(canInvoke(role, channel), `${role} ${channel}`).toBe(role === 'settings');
      }
      expect(canInvoke(role, 'workflows:setSchedule'), `${role} setSchedule`).toBe(
        role === 'settings',
      );
      expect(canInvoke(role, 'workflows:setTrigger'), `${role} setTrigger`).toBe(
        role === 'settings',
      );
      expect(canInvoke(role, 'workflows:chooseFolder'), `${role} chooseFolder`).toBe(
        role === 'settings',
      );
      expect(canInvoke(role, 'workflows:programs'), `${role} programs`).toBe(role === 'settings');
      for (const channel of [
        'workflows:delete',
        'workflows:clear',
        'workflows:repair',
        'workflows:startFresh',
        'workflows:clearHistory',
        'workflows:startFreshHistory',
      ] as const) {
        expect(canInvoke(role, channel), `${role} ${channel}`).toBe(role === 'settings');
      }
      expect(canReceive(role, 'workflows:changed'), `${role} changed`).toBe(role === 'settings');
    }
  });

  it('takes the id of a workflow and the values of its parameters, and nothing else', () => {
    const takes = (payload: unknown): boolean => validateInvoke('workflows:run', payload).ok;
    expect(takes({ id: ID, values: {} })).toBe(true);
    expect(takes({ id: ID, values: { who: 'Maya', times: 3, loud: false } })).toBe(true);
    expect(takes({ id: 'A_b-c-1234567890', values: { a_1: 'x'.repeat(2000) } })).toBe(true);
    for (const bad of [
      undefined,
      {},
      { id: ID },
      { values: {} },
      { id: 'short', values: {} },
      { id: `${ID}\u200b`, values: {} },
      { id: 'x'.repeat(41), values: {} },
      { id: 7, values: {} },
      { id: ID, values: [] },
      { id: ID, values: { Who: 'x' } },
      { id: ID, values: { '1who': 'x' } },
      { id: ID, values: { ['w'.repeat(31)]: 'x' } },
      { id: ID, values: { who: 'x'.repeat(2001) } },
      { id: ID, values: { who: null } },
      { id: ID, values: { who: Number.POSITIVE_INFINITY } },
      { id: ID, values: { who: { a: 1 } } },
      { id: ID, values: { who: ['x'] } },
      { id: ID, values: Object.fromEntries(Array.from({ length: 13 }, (_, i) => [`p${i}`, 1])) },
      { id: ID, values: {}, confirm: true },
    ]) {
      expect(takes(bad), JSON.stringify(bad)).toBe(false);
    }
    expect(
      takes({
        id: ID,
        values: Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`p${i}`, 1])),
      }),
    ).toBe(true);
  });

  it('takes the id of a workflow and a time of each day or of some days, or nothing, for its time: no other kind, no ids of a schedule', () => {
    const takes = (payload: unknown): boolean =>
      validateInvoke('workflows:setSchedule', payload).ok;
    for (const rule of [
      null,
      { kind: 'daily', at: '08:00' },
      { kind: 'weekly', at: '23:59', days: [0, 6] },
    ]) {
      expect(takes({ id: ID, rule }), JSON.stringify(rule)).toBe(true);
    }
    for (const rule of [
      undefined,
      { kind: 'every', every: 5 },
      { kind: 'daily', at: '24:00' },
      { kind: 'daily', at: '08:00', paused: false },
      { kind: 'daily', at: '08:00', workflowId: ID },
      { kind: 'weekly', at: '08:00', days: [] },
      { kind: 'weekly', at: '08:00', days: [1, 1] },
      { kind: 'weekly', at: '08:00', days: [7] },
    ]) {
      expect(takes({ id: ID, rule }), JSON.stringify(rule)).toBe(false);
    }
    expect(takes({ id: 'short', rule: null })).toBe(false);
  });

  it('takes for a trigger the id of a workflow and the name of a program or nothing, and no folder; a folder is chosen with the id alone', () => {
    const takes = (payload: unknown): boolean => validateInvoke('workflows:setTrigger', payload).ok;
    for (const program of [null, 'winword.exe', 'my program (x86).exe']) {
      expect(takes({ id: ID, program }), String(program)).toBe(true);
    }
    for (const bad of [
      {},
      { id: ID },
      { id: ID, program: '' },
      { id: ID, program: 'winword' },
      { id: ID, program: 'Winword.exe' },
      { id: ID, program: 'C:\\Windows\\notepad.exe' },
      { id: ID, program: '../x.exe' },
      { id: ID, program: `${'x'.repeat(100)}.exe` },
      { id: ID, program: 'a\nb.exe' },
      { id: ID, folder: 'C:\\Users' },
      { id: ID, program: null, folder: 'C:\\Users' },
      { id: 'short', program: null },
    ]) {
      expect(takes(bad), JSON.stringify(bad)).toBe(false);
    }
    const chooses = (payload: unknown): boolean =>
      validateInvoke('workflows:chooseFolder', payload).ok;
    expect(chooses({ id: ID })).toBe(true);
    expect(chooses({ id: ID, folder: 'C:\\Users' })).toBe(false);
    expect(chooses({})).toBe(false);
  });

  it('takes what the user wrote for a draft, of at most 500 characters and not blank, and nothing else: no steps, no tools, no model', () => {
    const takes = (payload: unknown): boolean => validateInvoke('workflows:draft', payload).ok;
    expect(takes({ description: 'open notepad' })).toBe(true);
    expect(takes({ description: 'x'.repeat(500) })).toBe(true);
    for (const bad of [
      undefined,
      {},
      { description: '' },
      { description: '   ' },
      { description: 'x'.repeat(501) },
      { description: 7 },
      { description: 'x', tools: [] },
      { description: 'x', steps: [] },
    ]) {
      expect(takes(bad), JSON.stringify(bad)).toBe(false);
    }
  });

  it('takes the id of a task for the button of a card, and nothing else: no draft, no name, no steps', () => {
    const takes = (payload: unknown): boolean => validateInvoke('workflows:saveTask', payload).ok;
    expect(takes({ taskId: 'task-1' })).toBe(true);
    for (const bad of [
      undefined,
      {},
      { taskId: '' },
      { taskId: 'x'.repeat(81) },
      { taskId: 1 },
      { taskId: 't', name: 'x' },
      { taskId: 't', workflow: {} },
      { taskId: 't', steps: [] },
    ]) {
      expect(takes(bad), JSON.stringify(bad)).toBe(false);
    }
  });

  it('takes the id of a workflow to export, and never a path or a name for the file: the user names it in a window of Windows', () => {
    const takes = (payload: unknown): boolean => validateInvoke('workflows:export', payload).ok;
    expect(takes({ id: ID })).toBe(true);
    for (const bad of [
      undefined,
      {},
      { id: 'short' },
      { id: `${ID}\u200b` },
      { id: 7 },
      { id: ID, path: 'C:\\Users\\me\\x.json' },
      { id: ID, name: 'x' },
      { id: ID, text: '{}' },
    ]) {
      expect(takes(bad), JSON.stringify(bad)).toBe(false);
    }
  });

  it('takes the id of a workflow to put back the changes of, and nothing else: what is put back is what Guardian recorded of its last run', () => {
    const takes = (payload: unknown): boolean => validateInvoke('workflows:undoRun', payload).ok;
    expect(takes({ id: ID })).toBe(true);
    for (const bad of [
      undefined,
      {},
      { id: 'short' },
      { id: `${ID}\u200b` },
      { id: 7 },
      { id: ID, taskId: 'task-1' },
      { id: ID, count: 3 },
      { id: ID, entries: ['a'] },
      { taskId: 'task-1' },
    ]) {
      expect(takes(bad), JSON.stringify(bad)).toBe(false);
    }
  });

  it('asks the service to put back what the last run changed as the settings window, for the id that was named, and hands it nothing else', () => {
    const { call, service } = setup();
    expect(call('workflows:undoRun', { id: ID })).toEqual({ ok: true, undone: 2, left: 0 });
    expect(service.undoRun).toHaveBeenCalledTimes(1);
    expect(service.undoRun).toHaveBeenCalledWith(ID, 'settings');
  });

  it('takes for an edit the steps to keep by where they stand, the values that were changed and the words for new ones, and passes it on as it is', () => {
    const takes = (payload: unknown): boolean => validateInvoke('workflows:edit', payload).ok;
    const edit = {
      id: ID,
      digest: 'a'.repeat(64),
      name: 'Morning',
      description: '',
      steps: [{ from: 1, values: { percent: 30, repeating: false, name: 'x' } }],
    };
    expect(takes(edit)).toBe(true);
    expect(takes({ ...edit, steps: [], add: 'mute' })).toBe(true);
    for (const bad of [
      { ...edit, id: 'short' },
      { ...edit, digest: 'z'.repeat(64) },
      { ...edit, name: '' },
      { ...edit, name: 'x'.repeat(81) },
      { ...edit, description: 'x'.repeat(501) },
      { ...edit, add: 'x'.repeat(501) },
      { ...edit, confirm: true },
      { ...edit, steps: [{ from: 50, values: {} }] },
      { ...edit, steps: [{ from: -1, values: {} }] },
      { ...edit, steps: [{ from: 0, values: { percent: null } }] },
      { ...edit, steps: [{ from: 0, values: { 'a b': 1 } }] },
      { ...edit, steps: [{ from: 0, values: {}, tool: 'open_app' }] },
      { ...edit, steps: Array.from({ length: 51 }, (_, from) => ({ from, values: {} })) },
    ]) {
      expect(takes(bad), JSON.stringify(bad)).toBe(false);
    }
    const { call, service } = setup();
    call('workflows:edit', edit);
    expect(service.edit).toHaveBeenCalledWith(edit);
    call('workflows:editable', { id: ID });
    expect(service.editable).toHaveBeenCalledWith(ID);
    call('workflows:adapt', { id: ID });
    expect(service.adapt).toHaveBeenCalledWith(ID);
    expect(validateInvoke('workflows:adapt', { id: ID, instruction: 'x' }).ok).toBe(false);
  });

  it('passes a recording to the service with nothing: the channels take no words', () => {
    for (const channel of [
      'workflows:record',
      'workflows:reviewRecording',
      'workflows:discardRecording',
    ] as const) {
      expect(validateInvoke(channel, undefined).ok, channel).toBe(true);
      expect(validateInvoke(channel, { programs: ['x.exe'] }).ok, channel).toBe(false);
    }
    const { call, service } = setup();
    call('workflows:record');
    call('workflows:reviewRecording');
    call('workflows:discardRecording');
    expect(service.record).toHaveBeenCalledTimes(1);
    expect(service.reviewRecording).toHaveBeenCalledTimes(1);
    expect(service.discardRecording).toHaveBeenCalledTimes(1);
  });

  it('passes a program to the service as the trigger of its kind, nothing as taking it away, and for the window of the folders the id alone', () => {
    const { call, service } = setup();
    call('workflows:setTrigger', { id: ID, program: 'winword.exe' });
    call('workflows:setTrigger', { id: ID, program: null });
    expect(service.setTrigger.mock.calls).toEqual([
      [ID, { kind: 'program', program: 'winword.exe' }],
      [ID, null],
    ]);
    call('workflows:chooseFolder', { id: ID });
    expect(service.chooseTriggerFolder).toHaveBeenCalledWith(ID);
    expect(call('workflows:programs')).toEqual(['winword.exe']);
  });

  it('takes the id of a workflow and its phrase, or none, to give it a voice command, and nothing else', () => {
    const takes = (payload: unknown): boolean => validateInvoke('workflows:setPhrase', payload).ok;
    expect(takes({ id: ID, phrase: 'start my day' })).toBe(true);
    expect(takes({ id: ID, phrase: null })).toBe(true);
    for (const bad of [
      undefined,
      {},
      { id: ID },
      { phrase: 'start my day' },
      { id: 'short', phrase: 'start my day' },
      { id: ID, phrase: 'x'.repeat(201) },
      { id: ID, phrase: 7 },
      { id: ID, phrase: 'start my day', run: true },
    ]) {
      expect(takes(bad), JSON.stringify(bad)).toBe(false);
    }
  });

  it('asks the service to give a workflow its phrase, or to take it away, and hands it nothing else', () => {
    const { call, service } = setup();
    expect(call('workflows:setPhrase', { id: ID, phrase: 'start my day' })).toEqual({ ok: true });
    expect(call('workflows:setPhrase', { id: ID, phrase: null })).toEqual({ ok: true });
    expect(service.setPhrase.mock.calls).toEqual([
      [ID, 'start my day'],
      [ID, null],
    ]);
  });

  it('takes nothing to import: no path, no file and no text come from a page, for the user names the file in a window of Windows', () => {
    const takes = (payload: unknown): boolean => validateInvoke('workflows:import', payload).ok;
    expect(takes(undefined)).toBe(true);
    for (const bad of [
      {},
      { path: 'C:\\Users\\me\\x.json' },
      { text: '{}' },
      { workflow: {} },
      'C:\\x.json',
      null,
    ]) {
      expect(takes(bad), JSON.stringify(bad)).toBe(false);
    }
  });

  it('asks the transfer to export the workflow that the page named, and to import, and hands it nothing else', () => {
    const { call, transfer } = setup();
    expect(call('workflows:export', { id: ID })).toEqual({ ok: true });
    expect(transfer.exportWorkflow).toHaveBeenCalledTimes(1);
    expect(transfer.exportWorkflow).toHaveBeenCalledWith(ID);
    expect(call('workflows:import')).toEqual({ ok: true, id: 'wf-000002', kept: 'saved' });
    expect(transfer.importWorkflow).toHaveBeenCalledTimes(1);
    expect(transfer.importWorkflow).toHaveBeenCalledWith();
  });

  it('asks the service for the view, and for a run as the settings window and for the values given', () => {
    const { call, service } = setup();
    expect(call('workflows:view')).toEqual({ marker: 'view' });
    const values = { who: 'Maya' };
    expect(call('workflows:run', { id: ID, values })).toEqual({ ok: true, taskId: 't1' });
    expect(service.run).toHaveBeenCalledWith(ID, values, 'settings');
  });

  it('asks the service to keep the task of the card that the button is on, and hands it nothing else of what the page sent', () => {
    const { call, service } = setup();
    expect(call('workflows:saveTask', { taskId: 'task-1' }, 'assistant')).toEqual({
      ok: true,
      id: 'wf-000001',
      kept: 'saved',
    });
    expect(service.saveTask).toHaveBeenCalledTimes(1);
    expect(service.saveTask).toHaveBeenCalledWith('task-1');
  });

  it('takes the id of a workflow and the revision of the list that the page saw to delete one, and nothing else: no name, no confirmation', () => {
    const takes = (payload: unknown): boolean => validateInvoke('workflows:delete', payload).ok;
    expect(takes({ id: ID, revision: 0 })).toBe(true);
    expect(takes({ id: 'A_b-c-1234567890', revision: 41 })).toBe(true);
    for (const bad of [
      undefined,
      {},
      { id: ID },
      { revision: 1 },
      { id: 'short', revision: 1 },
      { id: `${ID}\u200b`, revision: 1 },
      { id: ID, revision: -1 },
      { id: ID, revision: 1.5 },
      { id: ID, revision: '1' },
      { id: ID, revision: null },
      { id: ID, revision: Number.POSITIVE_INFINITY },
      { id: ID, revision: Number.NaN },
      { id: ID, revision: 1, confirm: true },
      { id: ID, revision: 1, name: 'x' },
    ]) {
      expect(takes(bad), JSON.stringify(bad)).toBe(false);
    }
  });

  it.each(['workflows:clear', 'workflows:repair', 'workflows:startFresh'] as const)(
    'takes the revision of the list that the page saw for %s, and nothing else',
    (channel) => {
      const takes = (payload: unknown): boolean => validateInvoke(channel, payload).ok;
      expect(takes({ revision: 0 })).toBe(true);
      expect(takes({ revision: 7 })).toBe(true);
      for (const bad of [
        undefined,
        {},
        { revision: -1 },
        { revision: 0.5 },
        { revision: '0' },
        { revision: null },
        { revision: Number.POSITIVE_INFINITY },
        { id: ID },
        { revision: 1, id: ID },
        { revision: 1, confirm: true },
      ]) {
        expect(takes(bad), JSON.stringify(bad)).toBe(false);
      }
    },
  );

  it.each(['workflows:clearHistory', 'workflows:startFreshHistory'] as const)(
    'takes the stamp of the history that the page saw for %s, as the service writes it, and nothing else',
    (channel) => {
      const takes = (payload: unknown): boolean => validateInvoke(channel, payload).ok;
      for (const good of [
        'ready|0|0|',
        'ready|3|200|run-000001',
        `damaged|999999999|0|${'Z'.repeat(40)}`,
        'locked|0|0|',
        'unavailable|12|7|A_b-c-1234567890',
      ]) {
        expect(takes({ stamp: good }), good).toBe(true);
      }
      for (const bad of [
        undefined,
        {},
        { stamp: '' },
        { stamp: 7 },
        { stamp: null },
        { stamp: 'ready|0|0' },
        { stamp: 'ready|0|0|run 1' },
        { stamp: 'ready|0|0|run-1\n' },
        { stamp: 'absent|0|0|' },
        { stamp: 'ready|-1|0|' },
        { stamp: 'ready|1000000000|0|' },
        { stamp: 'ready|0|1000|' },
        { stamp: `ready|0|0|${'Z'.repeat(41)}` },
        { stamp: 'ready|0|0|', revision: 1 },
        { stamp: 'ready|0|0|', confirm: true },
        { revision: 1 },
      ]) {
        expect(takes(bad), JSON.stringify(bad)).toBe(false);
      }
    },
  );

  it('asks the service to delete, clear, repair and start again as the settings window, for the revision that was sent, and hands it nothing else', () => {
    const { call, service } = setup();
    expect(call('workflows:delete', { id: ID, revision: 4 })).toEqual({ ok: true });
    expect(service.delete).toHaveBeenCalledWith(ID, 4, 'settings');
    expect(call('workflows:clear', { revision: 5 })).toEqual({ ok: true });
    expect(service.clear).toHaveBeenCalledWith(5, 'settings');
    expect(call('workflows:repair', { revision: 6 })).toEqual({ ok: true });
    expect(service.repair).toHaveBeenCalledWith(6, 'settings');
    expect(call('workflows:startFresh', { revision: 7 })).toEqual({ ok: true });
    expect(service.startFresh).toHaveBeenCalledWith(7, 'settings');
    for (const one of [service.delete, service.clear, service.repair, service.startFresh]) {
      expect(one).toHaveBeenCalledTimes(1);
    }
  });

  it('asks the service to delete the history and to start it again as the settings window, for the stamp that was sent, and hands it nothing else', () => {
    const { call, service } = setup();
    expect(call('workflows:clearHistory', { stamp: 'ready|2|5|run-000005' })).toEqual({ ok: true });
    expect(service.clearHistory).toHaveBeenCalledWith('ready|2|5|run-000005', 'settings');
    expect(call('workflows:startFreshHistory', { stamp: 'damaged|0|0|' })).toEqual({ ok: true });
    expect(service.startFreshHistory).toHaveBeenCalledWith('damaged|0|0|', 'settings');
    for (const one of [service.clearHistory, service.startFreshHistory]) {
      expect(one).toHaveBeenCalledTimes(1);
    }
    expect(service.delete).not.toHaveBeenCalled();
    expect(service.clear).not.toHaveBeenCalled();
  });
});
