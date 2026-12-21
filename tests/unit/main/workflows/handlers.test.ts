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
  };
  registerWorkflowHandlers({ router: router as never, service: service as never });
  const call = (channel: string, input?: unknown, role = 'settings'): unknown => {
    const handler = handlers.get(channel);
    if (!handler) throw new Error(`no handler for ${channel}`);
    return handler(input, { role, sender: { id: 1 } });
  };
  return { handlers, service, call };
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

  it('is for the settings window, but for the button of the card, which is the assistant’s: no other window lists, runs or keeps anything', () => {
    for (const role of WINDOW_ROLES) {
      expect(canInvoke(role, 'workflows:view'), `${role} view`).toBe(role === 'settings');
      expect(canInvoke(role, 'workflows:run'), `${role} run`).toBe(role === 'settings');
      expect(canInvoke(role, 'workflows:saveTask'), `${role} saveTask`).toBe(role === 'assistant');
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
});
