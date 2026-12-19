import { describe, expect, it, vi } from 'vitest';
import type { TaskView } from '@shared/hive/task';
import { HIVE_EVENTS, HIVE_INVOKE } from '@shared/ipc/areas/hive.channels';
import { canInvoke, canReceive, EVENT_CHANNELS, INVOKE_CHANNELS } from '@shared/ipc/channels';
import { validateInvoke } from '@main/ipc/validate';
import { registerHiveHandlers } from '@main/hive/handlers';

type Handler = (input: unknown, context: { role: string; sender: { id: number } }) => unknown;

const OTHERS = [
  'settings',
  'circle',
  'edgeGlow',
  'onboarding',
  'worker',
  'studio',
  'pin',
  'dictation',
];

const VIEW: TaskView = {
  id: 't1',
  instruction: 'open the report',
  state: 'running',
  steps: [],
  startedAt: 1,
};

function setup() {
  const handlers = new Map<string, Handler>();
  const router = {
    handle: (channel: string, handler: Handler) => {
      handlers.set(channel, handler);
    },
  };
  const control = vi.fn((_taskId: string, _action: string) => true);
  const amend = vi.fn((_taskId: string, _text: string) => true);
  const answer = vi.fn((_taskId: string, _questionId: number, _text: string | null) => true);
  const list = vi.fn((): TaskView[] => [VIEW]);
  registerHiveHandlers({ router: router as never, manager: { control, amend, answer, list } });
  const call = (channel: string, input?: unknown): unknown => {
    const handler = handlers.get(channel);
    if (!handler) throw new Error(`no handler for ${channel}`);
    return handler(input, { role: 'assistant', sender: { id: 1 } });
  };
  return { handlers, control, amend, answer, list, call };
}

describe('the IPC of the Queen', () => {
  it('has a handler for every channel of its area, and for nothing else', () => {
    const { handlers } = setup();
    expect([...handlers.keys()].sort()).toEqual(Object.keys(HIVE_INVOKE).sort());
    for (const channel of Object.keys(HIVE_INVOKE)) {
      expect(Object.keys(INVOKE_CHANNELS)).toContain(channel);
    }
    expect(Object.keys(HIVE_EVENTS)).toEqual(['hive:task']);
    expect(Object.keys(EVENT_CHANNELS)).toContain('hive:task');
  });

  it('is for the bar alone: no other window may steer a task or hear about one', () => {
    for (const channel of Object.keys(HIVE_INVOKE)) {
      expect(canInvoke('assistant', channel), channel).toBe(true);
      for (const role of OTHERS)
        expect(canInvoke(role as never, channel), `${role} ${channel}`).toBe(false);
    }
    expect(canReceive('assistant', 'hive:task')).toBe(true);
    for (const role of OTHERS) expect(canReceive(role as never, 'hive:task'), role).toBe(false);
  });

  it('takes a task, and one of the three controls, and nothing else', () => {
    for (const action of ['pause', 'resume', 'cancel']) {
      expect(validateInvoke('hive:control', { taskId: 't1', action }).ok, action).toBe(true);
    }
    for (const bad of [
      { taskId: 't1', action: 'delete' },
      { taskId: 't1', action: 'PAUSE' },
      { taskId: '', action: 'pause' },
      { taskId: 'x'.repeat(81), action: 'pause' },
      { taskId: 't1' },
      { action: 'pause' },
      { taskId: 't1', action: 'pause', force: true },
      undefined,
    ]) {
      expect(validateInvoke('hive:control', bad).ok, JSON.stringify(bad)).toBe(false);
    }
  });

  it('takes a change of the request of one to 500 characters, trimmed', () => {
    expect(validateInvoke('hive:amend', { taskId: 't1', text: '  to Sam  ' })).toEqual({
      ok: true,
      data: { taskId: 't1', text: 'to Sam' },
    });
    expect(validateInvoke('hive:amend', { taskId: 't1', text: 'x'.repeat(500) }).ok).toBe(true);
    for (const bad of [
      { taskId: 't1', text: '   ' },
      { taskId: 't1', text: 'x'.repeat(501) },
      { taskId: 't1', text: 7 },
      { text: 'to Sam' },
    ]) {
      expect(validateInvoke('hive:amend', bad).ok, JSON.stringify(bad)).toBe(false);
    }
  });

  it('takes an answer of up to 500 characters, or null for a question turned down, with the number of the question', () => {
    for (const text of ['priya@example.com', '', null, 'x'.repeat(500)]) {
      expect(
        validateInvoke('hive:answer', { taskId: 't1', questionId: 1, text }).ok,
        String(text),
      ).toBe(true);
    }
    for (const bad of [
      { taskId: 't1', questionId: 1, text: 'x'.repeat(501) },
      { taskId: 't1', questionId: 1 },
      { taskId: 't1', questionId: 1, text: 5 },
      // An answer says which question it is for: one that does not is not passed on.
      { taskId: 't1', text: 'yes' },
      { taskId: 't1', questionId: 0, text: 'yes' },
      { taskId: 't1', questionId: -1, text: 'yes' },
      { taskId: 't1', questionId: 1.5, text: 'yes' },
      { taskId: 't1', questionId: '1', text: 'yes' },
    ]) {
      expect(validateInvoke('hive:answer', bad).ok, JSON.stringify(bad)).toBe(false);
    }
  });

  it('takes no payload to list the tasks', () => {
    expect(validateInvoke('hive:tasks', undefined).ok).toBe(true);
    expect(validateInvoke('hive:tasks', { all: true }).ok).toBe(false);
  });

  it('hands each request to the task manager, and says whether the task took it', () => {
    const { call, control, amend, answer, list } = setup();
    expect(call('hive:control', { taskId: 't1', action: 'pause' })).toEqual({ ok: true });
    expect(control).toHaveBeenCalledWith('t1', 'pause');
    expect(call('hive:amend', { taskId: 't1', text: 'to Sam' })).toEqual({ ok: true });
    expect(amend).toHaveBeenCalledWith('t1', 'to Sam');
    expect(call('hive:answer', { taskId: 't1', questionId: 3, text: null })).toEqual({ ok: true });
    expect(answer).toHaveBeenCalledWith('t1', 3, null);
    expect(call('hive:tasks')).toEqual([VIEW]);
    expect(list).toHaveBeenCalledTimes(1);

    control.mockReturnValueOnce(false);
    answer.mockReturnValueOnce(false);
    expect(call('hive:control', { taskId: 'gone', action: 'cancel' })).toEqual({ ok: false });
    expect(call('hive:answer', { taskId: 'gone', questionId: 1, text: 'x' })).toEqual({
      ok: false,
    });
  });
});
